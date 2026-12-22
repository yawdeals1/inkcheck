# Inkcheck's MCP server

`POST <app>/mcp` (Streamable HTTP, JSON answers, no sessions). It lets Claude, Claude Code, ChatGPT, Codex and other MCP
clients use Inkcheck as the person who connected them.

## Connect

People find these steps in Settings → Connections.

| Client | How |
|---|---|
| Claude | Customize → Connectors → Add custom connector, paste `<app>/mcp`, Connect |
| Claude Code | `claude mcp add --transport http --scope user inkcheck <app>/mcp`, then `/mcp` → inkcheck → Authenticate |
| ChatGPT | chatgpt.com/plugins → + → Add custom MCP server, Server URL `<app>/mcp`, OAuth |
| Codex | `codex mcp add inkcheck --url <app>/mcp` (opens the sign-in; again later: `codex mcp login inkcheck`) |

## Tools (`web/lib/mcp/tools.ts`)

`detect_ai`, `save_scan`, `humanize_text`, `natural_rewrite`, `check_plagiarism`, `check_citations`, `check_claims`,
`find_sources`, `proofread`, `list_reviewers`, `review_writing`, `find_ai_vocabulary`, `get_result`, `list_scans`, `get_scan`.

Only `save_scan` changes something a person keeps. No tool deletes, changes settings or invites. Tools with a language
model use the person's own OpenCode Go key. `natural_rewrite` needs an engine deployed with `INKCHECK_NATURAL=1`.

## Slow tools (`web/lib/mcp/jobs.ts`)

Codex stops waiting after 60 s by default, and a Worker lives at most 30 s after its answer. So every call answers within
45 s: with the result, or with `{status: "working", job_id}`. `get_result` waits for the job, or runs it again when it was
cut off (3 tries). The humanizer saves its state after each step, and `get_result` does the next steps.

- Jobs are rows of `inkcheck_mcp_jobs`. They hold the text (cleared when a one-step job ends; a humanizer run keeps the
  original and the rewrite). Rows older than a day are deleted when anyone starts the next job.
- The plagiarism and claim checks get `options.seconds` = 55, so the engine ends them in time with what it has. An engine
  deployed before 2026-12-22 ignores it: long texts can then run out of time. Redeploy the engine with the web app.

## Sign-in (`web/lib/mcp/oauth.ts`, adapted from PX Rank)

OAuth 2.1 with PKCE (S256). `/mcp` answers 401 with a pointer to `/.well-known/oauth-protected-resource/mcp`, which leads to
`/.well-known/oauth-authorization-server`. A client names itself by a metadata document URL (Claude, Claude Code, Codex,
ChatGPT) or registers at `/api/oauth/register` (30 an hour per IP). The person signs in and approves at `/oauth/authorize`.

- Access tokens last 1 hour, refresh tokens 30 days and are replaced on each use. Only SHA-256 hashes are stored.
- Every request checks the invite list again: removing a member stops their assistants within 30 seconds.
- A code used twice, or an old refresh token used a minute or more after it was replaced, ends that sign-in.
- `INKCHECK_PUBLIC_URL` (optional) fixes the origin in the OAuth documents; without it, the Host header is used.

## Tests

`cd web && pnpm test`: tokens, PKCE, redirect rules, client documents, tool arguments and the humanizer schedule.
