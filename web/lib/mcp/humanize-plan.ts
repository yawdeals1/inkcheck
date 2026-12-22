// The humanizer schedule for assistants (pure: `node --test` loads it). The same one as the web app's live run in
// lib/scan/humanizer-run.ts, as a state that is saved between requests:
//   round 1: styles. Each round: sweep while it helps, review, scan. Stop when the scan says human, or after 5 rounds.

export type Step = "styles" | "sweep" | "review" | "scan";
export const MAX_ROUNDS = 5;
export const MAX_SWEEPS = 6;
const SWEEP_TARGET = 0.2; // when the engine sends no target

export interface Verdict {
  class: string;
  ai_probability: number;
  confidence?: string;
}

export interface HumanizeState {
  original: string;
  text: string;
  round: number;
  step: Step;
  sweep: number;
  points?: unknown[];
  /** problems the newest meaning check left, for the current text */
  lost: string[];
  points_total?: number;
  points_kept?: number;
  /** false: the text changed after the last meaning check, or a check was skipped */
  meaningChecked: boolean;
  best: { text: string; scan: Verdict; lost: string[]; meaningChecked: boolean; points_total?: number; points_kept?: number } | null;
  done: boolean;
}

export interface StepAnswer {
  text: string;
  changed?: boolean;
  ai_probability?: number;
  target?: number;
  lost?: string[];
  points?: unknown[];
  points_total?: number;
  points_kept?: number;
  class?: string;
  confidence?: string;
}

export function startHumanize(original: string): HumanizeState {
  return { original, text: original, round: 1, step: "styles", sweep: 1, lost: [], meaningChecked: true, best: null, done: false };
}

/** The state after the current step answered. */
export function advance(s: HumanizeState, a: StepAnswer): HumanizeState {
  const next: HumanizeState = { ...s, text: a.text };
  switch (s.step) {
    case "styles":
      if (a.changed) next.meaningChecked = false;
      return { ...next, step: "sweep", sweep: 1 };
    case "sweep": {
      if (a.changed) next.meaningChecked = false;
      const more = Boolean(a.changed) && (a.ai_probability ?? 1) >= (a.target ?? SWEEP_TARGET) && s.sweep < MAX_SWEEPS;
      return more ? { ...next, sweep: s.sweep + 1 } : { ...next, step: "review" };
    }
    case "review":
      return { ...next, step: "scan", lost: a.lost ?? [], points: a.points ?? s.points, points_total: a.points_total, points_kept: a.points_kept, meaningChecked: true };
    case "scan": {
      const scan: Verdict = { class: a.class ?? "unknown", ai_probability: a.ai_probability ?? 1, confidence: a.confidence };
      const human = scan.class === "human";
      if (human || !s.best || scan.ai_probability < s.best.scan.ai_probability) {
        next.best = { text: next.text, scan, lost: next.lost, meaningChecked: next.meaningChecked, points_total: next.points_total, points_kept: next.points_kept };
      }
      if (human || s.round >= MAX_ROUNDS) return { ...next, done: true };
      return { ...next, round: s.round + 1, step: "sweep", sweep: 1 };
    }
  }
}

/** The state after a step that ran out of time twice: go on without it. A scan can't be skipped. */
export function skip(s: HumanizeState): HumanizeState | null {
  if (s.step === "styles") return { ...s, step: "sweep", sweep: 1 };
  if (s.step === "sweep") return { ...s, step: "review" };
  if (s.step === "review") return { ...s, step: "scan" };
  return null;
}

const LABEL: Record<Step, string> = { styles: "rewriting", sweep: "rewriting the sentences that look most like AI", review: "checking the meaning", scan: "scanning" };

/** What the assistant sees, at any point of the run. */
export function describeHumanize(s: HumanizeState): Record<string, unknown> {
  const from = s.best ?? { text: s.text, scan: null, lost: s.lost, meaningChecked: s.meaningChecked, points_total: s.points_total, points_kept: s.points_kept };
  const notes: string[] = [];
  if (from.lost.length) notes.push("The meaning check found problems that are still there: see possible_meaning_changes.");
  if (!from.meaningChecked) notes.push("This text has not been checked against the original for changes of meaning.");
  if (s.done && from.scan?.class !== "human") notes.push(`After ${MAX_ROUNDS} rounds the scan still does not say human. This is the version with the lowest AI score.`);
  return {
    text: from.text,
    changed: from.text.trim() !== s.original.trim(),
    scan: from.scan,
    possible_meaning_changes: from.lost,
    ...(from.points_total ? { points_kept: `${from.points_kept ?? 0} of ${from.points_total}` } : {}),
    ...(s.done ? {} : { progress: `Round ${s.round} of at most ${MAX_ROUNDS}: ${LABEL[s.step]}.` }),
    ...(notes.length ? { notes } : {}),
  };
}
