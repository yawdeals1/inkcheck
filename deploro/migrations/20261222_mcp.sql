-- AI assistants (Claude, Claude Code, ChatGPT, Codex) connect to Inkcheck's MCP server at /mcp.
-- RLS is on with no policies, as in 20261220_inkcheck_init: only the web app's server reads and writes these tables.

-- OAuth clients that registered themselves, and copies of approved clients that are named by a metadata document URL.
-- They are public clients: no secret, PKCE protects every code.
create table inkcheck_mcp_clients (
  id uuid primary key default gen_random_uuid(),
  client_id text not null unique,
  client_name text not null check (char_length(client_name) between 1 and 100),
  redirect_uris jsonb not null check (jsonb_typeof(redirect_uris) = 'array'),
  created_at timestamptz not null default now()
);

-- Credentials, only as SHA-256 hashes: authorization codes (single use, 5 minutes), access tokens (1 hour) and refresh
-- tokens (30 days, replaced on each use). One sign-in shares a grant_id, so it is revoked as a whole.
-- parent_id is the code or refresh token a refresh token was made from. It is unique: two requests that race with the
-- same code or token cannot both get a new one.
create table inkcheck_mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id text not null,
  user_email text not null,
  kind text not null check (kind in ('code', 'access', 'refresh')),
  token_hash text not null unique,
  grant_id uuid not null,
  parent_id uuid unique,
  client_id text not null,
  client_name text not null check (char_length(client_name) between 1 and 100),
  redirect_uri text,
  code_challenge text,
  expires_at timestamptz not null,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (kind <> 'code' or (redirect_uri is not null and code_challenge is not null))
);
create index inkcheck_mcp_tokens_user_idx on inkcheck_mcp_tokens (user_id, created_at desc);
create index inkcheck_mcp_tokens_grant_idx on inkcheck_mcp_tokens (grant_id);

-- Tool calls that take longer than an assistant waits (about a minute). The row holds the text while the work runs, and
-- the result until it is picked up. Rows older than a day are deleted.
create table inkcheck_mcp_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id text not null,
  tool text not null,
  status text not null check (status in ('working', 'done', 'error')),
  input jsonb not null,
  state jsonb,
  result jsonb,
  error text,
  attempts integer not null default 1,
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index inkcheck_mcp_jobs_user_idx on inkcheck_mcp_jobs (user_id, created_at desc);
create index inkcheck_mcp_jobs_created_idx on inkcheck_mcp_jobs (created_at);

-- Attempt limits for client registration, which is open to anyone (key: "<kind>:<ip>").
create table inkcheck_attempts (
  id uuid primary key default gen_random_uuid(),
  key text not null check (char_length(key) between 3 and 400),
  at timestamptz not null default now()
);
create index inkcheck_attempts_key_at_idx on inkcheck_attempts (key, at desc);
create index inkcheck_attempts_at_idx on inkcheck_attempts (at);

alter table inkcheck_mcp_clients enable row level security;
alter table inkcheck_mcp_tokens enable row level security;
alter table inkcheck_mcp_jobs enable row level security;
alter table inkcheck_attempts enable row level security
