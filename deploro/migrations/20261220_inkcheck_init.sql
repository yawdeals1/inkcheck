-- Inkcheck: invite list, per-person AI settings, per-person dashboard store.
-- RLS is on with no policies: end users can't reach these tables through /data. Only the web app's server
-- (Studio API with the project token) reads and writes them.

create table inkcheck_access (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  role text not null default 'user' check (role in ('admin', 'user')),
  invited_by text,
  invited_at timestamptz not null default now(),
  joined_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table inkcheck_settings (
  user_id text primary key,
  email text not null,
  opencode_key_enc text,
  key_hint text,
  model text,
  model_api text,
  share_with_members boolean not null default false,
  updated_at timestamptz not null default now()
);

create table inkcheck_dashboard (
  user_id text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table inkcheck_access enable row level security;
alter table inkcheck_settings enable row level security;
alter table inkcheck_dashboard enable row level security
