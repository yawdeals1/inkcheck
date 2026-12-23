import type { Mark } from "./types";

/** One contiguous edit: the code points [p, oldEnd) of the text before the edit were replaced, and the length changed by `delta`. */
export interface EditStep {
  p: number;
  oldEnd: number;
  delta: number;
}

/** The single changed region between two versions of a text (offsets in Unicode code points, like the engine offsets). */
export function diffStep(before: string, after: string): EditStep {
  const a = Array.from(before);
  const b = Array.from(after);
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a[p] === b[p]) p++;
  let s = 0;
  while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return { p, oldEnd: a.length - s, delta: b.length - a.length };
}

/**
 * Move marks from the scanned text to the edited text through the list of edits.
 * A mark before an edit stays, a mark after it shifts, and a mark that the edit
 * touches is dropped: an edited sentence has no valid score until the next scan.
 */
export function applySteps(marks: Mark[], steps: EditStep[]): Mark[] {
  if (!steps.length || !marks.length) return marks;
  let out = marks;
  for (const st of steps) {
    const next: Mark[] = [];
    for (const m of out) {
      if (m.end <= st.p) next.push(m);
      else if (m.start >= st.oldEnd) next.push(st.delta ? { ...m, start: m.start + st.delta, end: m.end + st.delta } : m);
    }
    out = next;
  }
  return out;
}

/** Add an edit to the list. Long lists are folded into one step (less exact, but bounded work on each key press). */
export function pushStep(steps: EditStep[], step: EditStep, scanned: string, edited: string): EditStep[] {
  if (edited === scanned) return [];
  const last = steps[steps.length - 1];
  // Typing in one place: join the insertions into one step.
  if (last && last.oldEnd === last.p && step.oldEnd === step.p && step.p >= last.p && step.p <= last.p + last.delta) {
    return [...steps.slice(0, -1), { p: last.p, oldEnd: last.p, delta: last.delta + step.delta }];
  }
  if (steps.length >= 400) return [diffStep(scanned, edited)];
  return [...steps, step];
}
