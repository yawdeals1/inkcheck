// What each MCP tool does (server only): the same engine routes and the same scan history as the web app, as the person
// who approved the connection. Answers are cut to what an assistant can use: quotes instead of offsets, longest lists cut.
import { createScan, getScan, listScans } from "@/lib/dashboard/server-store";
import { dashboardScope } from "@/lib/dashboard/scope";
import type { ScanListItem } from "@/lib/dashboard/types";
import { EngineCallError, engineCall } from "@/lib/engine-server";
import { llmConfigFor } from "@/lib/llm/settings";
import type { PlagiarismResponse } from "@/lib/scan/source-check";
import type { DetectResult } from "@/lib/scan/types";
import type { EngineSuggestion, Reviewer, ReviewResult, VocabResponse } from "@/lib/writing-studio/types";
import type { AssistantUser } from "./oauth";
import { ToolError, continueJob, runOrQueue, startHumanizer, type StepRunner, type Work } from "./jobs";
import type { StepAnswer } from "./humanize-plan";

type Json = Record<string, unknown>;
export interface ToolContext {
  user: AssistantUser;
  origin: string;
}

/** The engine ends these checks by then, with what it has: a tool call can't run longer (see jobs.ts). */
const CHECK_SECONDS = 55;

const pct = (p: number) => Math.round(p * 100);
const cut = (s: string | undefined, n: number) => (s && s.length > n ? `${s.slice(0, n)}…` : s ?? "");
/** Engine offsets count code points, not UTF-16 units. */
const slicer = (text: string) => {
  const points = Array.from(text);
  return (start: number, end: number) => points.slice(start, end).join("");
};
function firstOf<T>(list: T[] | undefined, n: number): { items: T[]; total: number } {
  return { items: (list ?? []).slice(0, n), total: list?.length ?? 0 };
}

/** Engine errors in words that an assistant can pass on. */
async function engine<T>(ctx: ToolContext, route: string, body?: unknown): Promise<T> {
  try {
    return await engineCall<T>(ctx.user.id, route, body);
  } catch (e) {
    if (!(e instanceof EngineCallError)) throw e;
    if (e.code === "sign_in_required") throw new ToolError(noKey(ctx));
    if (e.code === "unauthorized" || e.code === "not_configured") throw new Error(`engine: ${e.code}`); // ours to fix
    throw new ToolError(e.message);
  }
}

const noKey = (ctx: ToolContext) =>
  `This tool needs a language model. Add an OpenCode Go API key and pick a model at ${ctx.origin}/dashboard/settings/ai, then try again. If there is a key already, OpenCode refused it: check it there with Test connection.`;

async function needModel(ctx: ToolContext) {
  if (!(await llmConfigFor(ctx.user.id))) throw new ToolError(noKey(ctx));
}

function detection(r: DetectResult): Json {
  const flagged = (r.sentences ?? []).filter((s) => s.highlight && !s.excluded).sort((a, b) => b.ai_probability - a.ai_probability);
  const top = firstOf(flagged, 40);
  const st = r.stats;
  return {
    verdict: r.document.class,
    summary: r.document.result_message,
    ai_probability_percent: pct(r.document.ai_probability),
    confidence: r.document.confidence,
    share_of_words_in_ai_like_sentences_percent: pct(r.document.ai_share),
    ai_like_sentences: top.items.map((s) => ({ text: cut(s.text, 400), ai_probability_percent: pct(s.ai_probability) })),
    ai_like_sentences_total: top.total,
    ...(st
      ? {
          statistics: {
            words: st.words, sentences: st.sentences, average_words_per_sentence: st.avg_words_per_sentence, burstiness: st.burstiness,
            flesch_reading_ease: st.flesch_reading_ease, flesch_kincaid_grade: st.flesch_kincaid_grade,
          },
        }
      : {}),
    note: "A probability, not proof. Single-sentence scores are less reliable than the verdict for the whole text.",
  };
}

function plagiarism(r: PlagiarismResponse & { total_words?: number }, text: string): Json {
  const at = slicer(text);
  const passages = firstOf(r.passages, 40);
  const missing = firstOf(r.missing_citations, 40);
  return {
    matched_percent: pct(r.similarity <= 1 ? r.similarity : r.similarity / 100),
    matched_words: r.matched_words,
    total_words: r.total_words,
    passages: passages.items.map((p) => ({ text: cut(at(p.start, p.end), 500), source_id: p.source_id })),
    passages_total: passages.total,
    sources: firstOf(r.sources, 25).items.map((s) => ({ id: s.id, title: s.title, url: s.url, publisher: s.publisher, matched_words: s.matched_words })),
    sentences_to_cite: missing.items.map((m) => ({ text: cut(at(m.start, m.end), 400), why: m.kind })),
    note: "Finds word-for-word and nearly word-for-word matches on the open web only.",
  };
}

function review(r: ReviewResult): Json {
  return {
    reviewer: r.reviewer.name,
    overall: r.overall,
    summary: r.summary,
    criteria: r.criteria.map((c) => ({ name: c.name, score: c.score, out_of: c.max, why: c.rationale })),
    comments: firstOf(r.annotations, 40).items.map((a) => ({ quote: cut(a.quote, 300), kind: a.kind, comment: a.comment, suggestion: a.suggestion })),
    recommendations: r.recommendations,
    ...(r.truncated ? { note: `Only the first ${r.reviewed_chars ?? ""} characters were reviewed.` } : {}),
  };
}

const scanUrl = (ctx: ToolContext, id: string) => `${ctx.origin}/dashboard/scans/${id}`;
const scanItem = (ctx: ToolContext, s: ScanListItem) => ({
  id: s.id, title: s.title, created: s.created, words: s.words, verdict: s.summary.aiClass,
  ai_probability_percent: s.summary.aiProbability, plagiarism_percent: s.summary.plagiarism, feedback_score: s.summary.reviewer, url: scanUrl(ctx, s.id),
});

/**
 * The work of every tool that can outlast one answer. get_result finds it here again by the tool's name.
 * The engine's answers for citations, claims and sources have no shared type, so they are `any` here.
 */
function workFor(ctx: ToolContext, tool: string, a: Json): Work {
  const text = String(a.text ?? "");
  switch (tool) {
    case "detect_ai":
      return async () => detection(await engine<DetectResult>(ctx, "detect", { text }));
    case "save_scan":
      return async () => {
        const result = await engine<DetectResult>(ctx, "detect", { text });
        const words = text.trim().split(/\s+/).length;
        const scan = await dashboardScope.run(ctx.user.id, () =>
          createScan({ title: String(a.title ?? ""), text, words, credits: words, selected: ["ai"], result: { ai: result } }));
        return { saved: true, scan_id: scan.id, title: scan.title, url: scanUrl(ctx, scan.id), ...detection(result) };
      };
    case "natural_rewrite":
      return async () => {
        const r = await engine<{ checked: boolean; versions: { text: string; checked: boolean; issues: string[]; points_total?: number; points_kept?: number }[] }>(ctx, "humanizer/natural", { text });
        return {
          versions: r.versions.map((v) => ({ text: v.text, possible_changes_of_fact: v.issues, meaning_checked: v.checked })),
          note: r.checked ? "Read a version before use: the check can miss a change." : "Only the numbers were checked, not the meaning: compare each version with the original.",
        };
      };
    case "check_plagiarism":
      return async () => plagiarism(await engine<PlagiarismResponse>(ctx, "source-check/plagiarism", { text, options: { claims: false, seconds: CHECK_SECONDS } }), text);
    case "check_citations":
      return async () => {
        const r = await engine<any>(ctx, "source-check/citations", { text });
        return {
          bibliography_found: Boolean(r.bibliography?.found),
          summary: r.summary,
          references: firstOf<any>(r.references, 100).items.map(({ start: _s, end: _e, csl: _c, ...ref }) => ref),
          flagged_sentences: firstOf<any>(r.flagged_sentences, 60).items.map((f) => ({ text: cut(f.text, 400), citation: f.citation, problem: f.reason })),
        };
      };
    case "check_claims":
      return async () => {
        const r = await engine<any>(ctx, "source-check/claims", { text, options: { seconds: CHECK_SECONDS } });
        return {
          summary: r.summary,
          claims: firstOf<any>(r.claims, 30).items.map((c) => ({
            claim: c.claim, verdict: c.verdict, explanation: c.explanation, already_cited: c.cited,
            sources: firstOf<any>(c.evidence, 5).items.map((s) => ({ title: s.title, url: s.url, stance: s.stance, excerpt: cut(s.snippet, 300) })),
          })),
          engine_notes: r.meta?.notes ?? [],
          note: "A language model compared the claims with search results. Open the sources before you rely on a verdict.",
        };
      };
    case "find_sources":
      return async () => {
        const r = await engine<any>(ctx, "source-check/sources", { claim: a.claim, context: a.context ?? "", limit: a.limit ?? 5 });
        return {
          claim: r.claim,
          engine_notes: r.meta?.notes ?? [],
          sources: firstOf<any>(r.suggestions, 8).items.map((s) => ({ title: s.title, url: s.url, stance: s.stance, why: s.why, relevance: s.relevance, excerpt: cut(s.snippet, 400) })),
        };
      };
    case "proofread":
      return async () => {
        const r = await engine<{ suggestions: EngineSuggestion[] }>(ctx, "writing-studio/proofread", { text, focus: a.focus ?? "all" });
        const list = firstOf(r.suggestions, 150);
        return { suggestions: list.items.map((s) => ({ original: s.original, replacement: s.replacement, why: s.note, group: s.group, kind: s.kind })), total: list.total };
      };
    case "review_writing":
      return async () => review(await engine<ReviewResult>(ctx, "writing-studio/review", { text, template_id: a.reviewer_id ?? "college-essay" }));
    case "find_ai_vocabulary":
      return async () => {
        const r = await engine<VocabResponse>(ctx, "writing-studio/vocab", { text });
        return {
          per_1000_words: r.per_1000_words,
          phrases: firstOf([...r.phrases].sort((x, y) => (y.ratio ?? 0) - (x.ratio ?? 0)), 80).items.map((p) => ({ phrase: p.phrase, count: p.count, times_more_common_in_ai_text: p.ratio, level: p.band })),
          phrases_total: r.phrases.length,
          note: "People use these words too. This is a writing hint, not a sign of who wrote the text.",
        };
      };
    default:
      throw new ToolError(`Unknown tool ${tool}.`);
  }
}

const NEEDS_MODEL = new Set(["humanize_text", "check_claims", "proofread", "review_writing"]);

/** Runs one tool. Arguments were checked against its schema. Problems the assistant can fix are ToolErrors. */
export async function callTool(ctx: ToolContext, name: string, a: Json): Promise<Json> {
  const step: StepRunner = (s) =>
    engine<StepAnswer>(ctx, "humanizer/step", { original: s.original, text: s.text, step: s.step, round: s.round, ...(s.step === "review" && s.points?.length ? { points: s.points } : {}) });
  if (NEEDS_MODEL.has(name)) await needModel(ctx);

  switch (name) {
    case "humanize_text":
      return startHumanizer(ctx.user.id, String(a.text), step);
    case "get_result":
      return continueJob(ctx.user.id, String(a.job_id), (tool, input) => workFor(ctx, tool, input), step);
    case "list_reviewers": {
      const r = await engine<{ templates: Reviewer[] }>(ctx, "writing-studio/templates");
      return { reviewers: r.templates.map((t) => ({ id: t.id, name: t.name, category: t.category, summary: t.summary })) };
    }
    case "list_scans": {
      const q = String(a.search ?? "").trim().toLowerCase();
      const all = (await dashboardScope.run(ctx.user.id, () => listScans())).filter((s) => !q || s.title.toLowerCase().includes(q));
      return { total: all.length, scans: all.slice(0, Number(a.limit ?? 25)).map((s) => scanItem(ctx, s)) };
    }
    case "get_scan": {
      const s = await dashboardScope.run(ctx.user.id, () => getScan(String(a.scan_id)));
      if (!s) throw new ToolError("There is no saved scan with this id. Use list_scans.");
      return {
        ...scanItem(ctx, s),
        text: s.text,
        ...(s.result.ai ? { ai: detection(s.result.ai) } : {}),
        ...(s.result.plagiarism ? { plagiarism: plagiarism(s.result.plagiarism, s.text) } : {}),
        ...(s.result.feedback ? { feedback: s.result.feedback.raw ? review(s.result.feedback.raw) : { score: s.result.feedback.score, summary: s.result.feedback.summary } } : {}),
      };
    }
    default:
      return runOrQueue(ctx.user.id, name, a, workFor(ctx, name, a));
  }
}
