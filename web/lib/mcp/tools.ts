// The tools Inkcheck offers to AI assistants (pure data, no imports: `node --test` loads it directly).
// readOnlyHint is true when a tool changes nothing the person keeps in Inkcheck; ChatGPT asks before any other tool.

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, Record<string, unknown>>; required?: string[]; additionalProperties: false };
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
}

export const MAX_CHARS = 60_000;

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const readWeb = { ...read, openWorldHint: true };
const text = (extra = "") => ({
  type: "string",
  maxLength: MAX_CHARS,
  description: `The full text, word for word: do not summarize or fix it first.${extra ? ` ${extra}` : ""}`,
});
const LONG = " Can take a minute or more: if the answer has status \"working\", call get_result with its job_id.";
const LLM = " Runs on the person's own OpenCode Go model.";

export const TOOLS: ToolDef[] = [
  {
    name: "detect_ai",
    title: "Check a text for AI writing",
    description:
      "Use this when someone asks if a text was written by AI. Gives a verdict (human, mixed or ai), the chance of AI text, the confidence, the sentences that look AI-written, and writing statistics. The result is a probability, not proof. Saves nothing; use save_scan to keep the result.",
    inputSchema: { type: "object", properties: { text: text("250 to 60,000 characters and at least 40 words.") }, required: ["text"], additionalProperties: false },
    annotations: read,
  },
  {
    name: "save_scan",
    title: "Check a text and save the scan",
    description: "The same check as detect_ai, and the text and its result are saved in the person's Inkcheck scan history. Use this only when they want to keep the scan.",
    inputSchema: {
      type: "object",
      properties: {
        text: text("250 to 60,000 characters and at least 40 words."),
        title: { type: "string", maxLength: 200, description: "Title in the scan history." },
      },
      required: ["text"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "humanize_text",
    title: "Humanize a text",
    description:
      "Use this to rewrite a text so it reads less like AI writing while it keeps its meaning. Runs up to 5 rounds of rewriting, a meaning check and an AI scan, over several minutes: keep calling get_result with the job_id until status is \"done\". Every answer has the best text so far. Read the result before use: a rewrite can change facts." + LLM,
    inputSchema: { type: "object", properties: { text: text("250 characters to 3,000 words.") }, required: ["text"], additionalProperties: false },
    annotations: { ...read, idempotentHint: false },
  },
  {
    name: "natural_rewrite",
    title: "Natural rewrite",
    description:
      "Rewrites a text with a separate writing model and gives up to 3 versions, each with a list of possible changes of fact. Not every Inkcheck server has it turned on." + LONG,
    inputSchema: { type: "object", properties: { text: text("250 characters to 1,500 words.") }, required: ["text"], additionalProperties: false },
    annotations: { ...read, idempotentHint: false },
  },
  {
    name: "check_plagiarism",
    title: "Check for copied text",
    description: "Searches the open web for passages of a text that also appear elsewhere. Gives the share of matched words, and the matching passages with their sources. Sends short search phrases from the text to public search services." + LONG,
    inputSchema: { type: "object", properties: { text: text("At least 15 words.") }, required: ["text"], additionalProperties: false },
    annotations: readWeb,
  },
  {
    name: "check_citations",
    title: "Check references",
    description: "Looks up each reference of a text's bibliography in public catalogs (Crossref, OpenAlex, arXiv and others) to find invented, wrong or retracted sources, and in-text citations with no entry." + LONG,
    inputSchema: { type: "object", properties: { text: text("Include the reference list.") }, required: ["text"], additionalProperties: false },
    annotations: readWeb,
  },
  {
    name: "check_claims",
    title: "Fact-check claims",
    description: "Finds the checkable claims of a text and compares each with public sources: Support, Conflict or No clear answer, with the evidence." + LLM + LONG,
    inputSchema: { type: "object", properties: { text: text() }, required: ["text"], additionalProperties: false },
    annotations: readWeb,
  },
  {
    name: "find_sources",
    title: "Find sources for a claim",
    description: "Suggests published sources for one claim and says if each supports or contradicts it." + LONG,
    inputSchema: {
      type: "object",
      properties: {
        claim: { type: "string", maxLength: 600, description: "One claim, in a full sentence." },
        context: { type: "string", maxLength: 600, description: "The sentences before the claim, when it needs them." },
        limit: { type: "integer", minimum: 1, maximum: 8, description: "Most sources to give (default 5)." },
      },
      required: ["claim"],
      additionalProperties: false,
    },
    annotations: readWeb,
  },
  {
    name: "proofread",
    title: "Proofread a text",
    description: "Grammar and clarity suggestions, each with the original words, a replacement and the reason. Changes nothing itself." + LLM + LONG,
    inputSchema: {
      type: "object",
      properties: {
        text: text("At least 250 characters."),
        focus: { type: "string", enum: ["all", "grammar", "clarity"], description: "Default: all." },
      },
      required: ["text"],
      additionalProperties: false,
    },
    annotations: read,
  },
  {
    name: "list_reviewers",
    title: "List reviewers",
    description: "The reviewers that review_writing can use (for example a college essay or a cover letter), with their ids.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: read,
  },
  {
    name: "review_writing",
    title: "Get expert feedback",
    description: "Reviews a text against a rubric: a score for each criterion, comments tied to quotes, and what to improve first. Get reviewer ids from list_reviewers." + LLM + LONG,
    inputSchema: {
      type: "object",
      properties: {
        text: text("At least 250 characters."),
        reviewer_id: { type: "string", maxLength: 100, description: "From list_reviewers (default college-essay)." },
      },
      required: ["text"],
      additionalProperties: false,
    },
    annotations: read,
  },
  {
    name: "find_ai_vocabulary",
    title: "Find AI vocabulary",
    description: "Marks the words and phrases of a text that language models use much more often than people do. A writing hint, not a detector.",
    inputSchema: { type: "object", properties: { text: text() }, required: ["text"], additionalProperties: false },
    annotations: read,
  },
  {
    name: "get_result",
    title: "Get the result of a running job",
    description: "Continues or waits for a tool call that answered with status \"working\", and gives its result. Waits up to 45 seconds; call it again while the status is still \"working\". Results are kept for a day.",
    inputSchema: { type: "object", properties: { job_id: { type: "string", format: "uuid" } }, required: ["job_id"], additionalProperties: false },
    annotations: read,
  },
  {
    name: "list_scans",
    title: "List saved scans",
    description: "The person's saved Inkcheck scans, newest first, with their verdicts. Read one with get_scan.",
    inputSchema: {
      type: "object",
      properties: {
        search: { type: "string", maxLength: 200, description: "Only scans whose title contains this." },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Most scans to give (default 25)." },
      },
      additionalProperties: false,
    },
    annotations: read,
  },
  {
    name: "get_scan",
    title: "Read a saved scan",
    description: "One saved scan: its full text and its AI, plagiarism and feedback results.",
    inputSchema: { type: "object", properties: { scan_id: { type: "string", maxLength: 60 } }, required: ["scan_id"], additionalProperties: false },
    annotations: read,
  },
];

/** What the assistant reads when it connects. The first sentences must stand alone (ChatGPT reads 512 characters). */
export const INSTRUCTIONS =
  "Inkcheck checks whether a text was written by a person or by AI, and helps improve it. Use detect_ai for a verdict, humanize_text or natural_rewrite to rewrite, check_plagiarism, check_citations and check_claims for sources, proofread and review_writing for feedback. When an answer has status \"working\", call get_result with its job_id until it is done. " +
  "Pass the person's text word for word. A detection result is a probability, not proof: never present it as the only evidence against someone. " +
  "Tools that need a language model use the person's own OpenCode Go key, set in Inkcheck under Settings, AI model.";

/** Checks arguments against a tool's schema (only what the schemas above use). Gives the problem, or null. */
export function argumentProblem(tool: ToolDef, args: Record<string, unknown>): string | null {
  const { properties, required = [] } = tool.inputSchema;
  for (const key of required) if (args[key] === undefined) return `${key} is required.`;
  for (const [key, value] of Object.entries(args)) {
    const rule = properties[key];
    if (!rule) return `Unknown argument ${key}. ${tool.name} takes: ${Object.keys(properties).join(", ") || "nothing"}.`;
    if (rule.type === "string") {
      if (typeof value !== "string") return `${key} must be a string.`;
      if (required.includes(key) && !value.trim()) return `${key} is empty.`;
      if (value.length > (rule.maxLength as number ?? Infinity)) return `${key} is too long: at most ${(rule.maxLength as number).toLocaleString("en-US")} characters.`;
      if (Array.isArray(rule.enum) && !rule.enum.includes(value)) return `${key} must be one of: ${rule.enum.join(", ")}.`;
      if (rule.format === "uuid" && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) return `${key} must be the id from an earlier answer.`;
    } else if (rule.type === "integer") {
      if (!Number.isInteger(value) || (value as number) < (rule.minimum as number) || (value as number) > (rule.maximum as number)) return `${key} must be a whole number from ${rule.minimum} to ${rule.maximum}.`;
    }
  }
  return null;
}
