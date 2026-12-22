// Slow tool calls (server only). An assistant waits about a minute for a tool (Codex: 60 s by default), and a Worker
// lives at most 30 s after its answer. So a call answers after 45 s at the latest:
//   - work that ended by then: its result. Nothing is stored (except for humanize_text).
//   - else: a row in inkcheck_mcp_jobs with the input, and the answer { status: "working", job_id }. The work goes on
//     for up to 30 s and saves its result there. get_result waits for it, or runs it again when it was cut off.
// humanize_text has many steps: its state is saved after each one, and get_result does the next steps.
import { after } from "next/server";
import { studioDelete, studioGet, studioInsert, studioList, studioUpdate } from "@/lib/auth/studio";
import { logError } from "./http";
import { advance, describeHumanize, skip, startHumanize, type HumanizeState, type StepAnswer } from "./humanize-plan";

const TABLE = "inkcheck_mcp_jobs";
const ANSWER_MS = Number(process.env.INKCHECK_MCP_ANSWER_MS) || 45_000;
/** How long work can live after the answer. */
const TAIL_MS = 30_000;
/** No new humanizer step after this time in a request: the step needs time to end. */
const NEW_STEP_MS = ANSWER_MS / 2;
const MAX_ATTEMPTS = 3;
const KEEP_MS = 24 * 60 * 60_000;

type Json = Record<string, unknown>;
export type Work = () => Promise<Json>;
/** An error that the assistant can read and act on. */
export class ToolError extends Error {}

interface JobRow {
  id: string;
  user_id: string;
  tool: string;
  status: "working" | "done" | "error";
  input: Json | string;
  state: HumanizeState | string | null;
  result: Json | string | null;
  error: string | null;
  attempts: number;
  lease_until: string | null;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const inFuture = (ms: number) => new Date(Date.now() + ms).toISOString();
const parsed = <T,>(v: T | string): T => (typeof v === "string" ? (JSON.parse(v) as T) : v);
const messageOf = (e: unknown) => (e instanceof ToolError ? e.message : "Inkcheck could not finish this. Try again in a moment.");

const save = (id: string, values: Json) => studioUpdate(TABLE, id, { ...values, updated_at: new Date().toISOString() });

function working(id: string, more: Json = {}): Json {
  return { status: "working", job_id: id, next: "Call get_result with this job_id now. It waits for the result.", ...more };
}

/** Resolves to the value, or to null when the time is up. The work goes on. */
async function within<T>(work: Promise<T>, ms: number): Promise<{ value: T } | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work.then((value) => ({ value })), new Promise<null>((r) => { timer = setTimeout(() => r(null), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

/** Deletes finished and forgotten jobs (they hold texts), of everyone, a few at a time. */
async function prune() {
  const old = await studioList<{ id: string }>(TABLE, { filters: { created_at: { op: "lt", value: new Date(Date.now() - KEEP_MS).toISOString() } }, order: "created_at.asc", limit: 20 });
  await Promise.all(old.map((r) => studioDelete(TABLE, r.id)));
}

/** Saves how the work ends, after the answer went out. */
function finishLater(id: Promise<string>, work: Promise<Json>) {
  after(
    Promise.all([id, work.then((result) => ({ status: "done", result }), (e: unknown) => ({ status: "error", error: messageOf(e) }))])
      .then(([jobId, end]) => save(jobId, { ...end, input: {}, lease_until: null })) // the text is not needed any more
      .catch((e) => logError("mcp.job_save", e)),
  );
}

/** Runs one piece of work for a tool call. */
export async function runOrQueue(userId: string, tool: string, input: Json, work: Work): Promise<Json> {
  const run = work();
  run.catch(() => undefined); // read below or in finishLater
  const quick = await within(run, ANSWER_MS);
  if (quick) return quick.value;
  const id = studioInsert<{ id: string }>(TABLE, { user_id: userId, tool, status: "working", input, lease_until: inFuture(TAIL_MS + 5_000) }).then((r) => r.id);
  finishLater(id, run);
  after(() => prune().catch((e) => logError("mcp.prune", e)));
  return working(await id);
}

export type StepRunner = (s: HumanizeState) => Promise<StepAnswer>;

export async function startHumanizer(userId: string, text: string, step: StepRunner): Promise<Json> {
  const state = startHumanize(text);
  const started = Date.now();
  const row = await studioInsert<{ id: string }>(TABLE, { user_id: userId, tool: "humanize_text", status: "working", input: {}, state, lease_until: inFuture(ANSWER_MS + TAIL_MS) });
  after(() => prune().catch((e) => logError("mcp.prune", e)));
  return humanizeSteps(row.id, state, 1, step, started);
}

async function humanizeSteps(id: string, from: HumanizeState, firstAttempt: number, step: StepRunner, started: number): Promise<Json> {
  let state = from;
  let attempts = firstAttempt;
  let answered = false;
  const run = (async () => {
    while (!state.done) {
      const current = state;
      let a: StepAnswer;
      try {
        a = await step(current);
      } catch (e) {
        // The state stays, so get_result can try this step again.
        await save(id, { lease_until: null, attempts: attempts + 1, error: messageOf(e) });
        throw e;
      }
      state = advance(current, a);
      attempts = 1;
      const goOn = !state.done && !answered && Date.now() - started < NEW_STEP_MS;
      await save(id, { state, attempts, error: null, status: state.done ? "done" : "working", lease_until: goOn ? inFuture(ANSWER_MS + TAIL_MS) : null });
      if (!goOn) break;
    }
  })();
  run.catch(() => undefined);
  after(run.catch(() => undefined));
  let failure: string | null = null;
  try {
    await within(run, ANSWER_MS - (Date.now() - started));
  } catch (e) {
    if (state === from && from.round === 1 && from.step === "styles") throw e; // nothing to show yet
    failure = messageOf(e);
  }
  answered = true;
  if (state.done) return { status: "done", ...describeHumanize(state) };
  return working(id, { ...describeHumanize(state), ...(failure ? { problem: failure } : {}) });
}

/** get_result: the saved result, or the next part of the work. */
export async function continueJob(userId: string, id: string, workFor: (tool: string, input: Json) => Work, step: StepRunner): Promise<Json> {
  const started = Date.now();
  for (;;) {
    const row = await studioGet<JobRow>(TABLE, id);
    if (!row || row.user_id !== userId) throw new ToolError("There is no job with this id. Results are kept for a day: start again with the first tool.");
    const state = row.state ? parsed<HumanizeState>(row.state) : null;
    if (row.status === "error") throw new ToolError(row.error ?? "This job failed. Start it again.");
    if (row.status === "done") return { status: "done", ...(state ? describeHumanize(state) : parsed<Json>(row.result ?? {})) };

    if (row.lease_until && Date.parse(row.lease_until) > Date.now()) {
      // Another request still works on it.
      if (Date.now() - started > ANSWER_MS - 3_000) return working(id, state ? describeHumanize(state) : {});
      await sleep(2_000);
      continue;
    }

    // Nobody works on it: it was cut off (the lease ran out), or the next humanizer step is due (no lease).
    const cutOff = Boolean(row.lease_until);
    const attempts = row.attempts + (cutOff ? 1 : 0);
    if (state) {
      let next = state;
      let tries = attempts;
      if (tries > 2) {
        const skipped = skip(state);
        if (!skipped) {
          await save(id, { status: "error", error: "The scan of the rewrite failed several times. Start again later." });
          continue;
        }
        next = skipped;
        tries = 1;
      }
      await save(id, { state: next, attempts: tries, lease_until: inFuture(ANSWER_MS + TAIL_MS) });
      return humanizeSteps(id, next, tries, step, started);
    }
    if (attempts > MAX_ATTEMPTS) {
      await save(id, { status: "error", lease_until: null, error: "This text takes too long for an assistant to wait for. Send a shorter part of it, or run it in the Inkcheck app." });
      continue;
    }
    await save(id, { attempts, lease_until: inFuture(ANSWER_MS + TAIL_MS) });
    const run = workFor(row.tool, parsed<Json>(row.input))();
    run.catch(() => undefined);
    finishLater(Promise.resolve(id), run);
    const quick = await within(run, ANSWER_MS - (Date.now() - started));
    return quick ? { status: "done", ...quick.value } : working(id);
  }
}
