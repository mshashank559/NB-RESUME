-- NetBounce Resume Tracker — Supabase (PostgreSQL) schema
-- Run this in Supabase SQL Editor to create all tables.
-- Timestamps are epoch milliseconds (bigint) to match the current app code.

create table if not exists roles (
  id          bigint generated always as identity primary key,
  name        text unique not null,
  permissions jsonb not null default '[]'::jsonb,
  created_at  bigint not null
);

create table if not exists users (
  id         bigint generated always as identity primary key,
  name       text not null,
  email      text unique not null,
  pass       text not null,               -- scrypt hash "salt:hash" from the app
  role_id    bigint references roles(id),
  reports_to bigint references users(id),
  active     boolean not null default true,
  created_at bigint not null,
  must_change boolean not null default false
);

create table if not exists sessions (
  token      text primary key,
  user_id    bigint references users(id),
  login_id   bigint,
  created_at bigint not null
);

create table if not exists logins (
  id        bigint generated always as identity primary key,
  user_id   bigint,
  email     text,
  success   integer not null default 0,
  reason    text,
  ip        text,
  agent     text,
  at        bigint not null,
  logout_at bigint
);

create table if not exists candidates (
  id           bigint generated always as identity primary key,
  name         text not null,
  phone        text,
  technology   text,
  created_by   bigint references users(id),
  created_at   bigint not null,
  checklist    jsonb,
  mm_id        bigint references users(id),  -- marketing manager
  tl_id        bigint references users(id),  -- marketing team lead
  sr_id        bigint references users(id),  -- SR
  profile_at   bigint,
  sr_at        bigint,
  version      integer not null default 0
);

create table if not exists requests (
  id            bigint generated always as identity primary key,
  candidate_id  bigint not null references candidates(id),
  type          text not null,               -- 'new' | 'change'
  raised_by     bigint references users(id),
  created_at    bigint not null,
  tech_change   integer not null default 0,
  special       text,
  team          text,                        -- 'internal' | 'external'
  status        text not null default 'unassigned',
  assigned_by   bigint references users(id),
  assigned_at   bigint,
  assignee_id   bigint references users(id),
  mm_id         bigint references users(id),
  deadline_h    integer,
  accepted_at   bigint,
  due_at        bigint,
  done_at       bigint,
  extended_h    integer not null default 0,
  extend_reason text
);

create table if not exists files (
  id          bigint generated always as identity primary key,
  candidate_id bigint references candidates(id),
  request_id  bigint references requests(id),
  kind        text,                          -- 'document' | 'resume'
  label       text,
  name        text not null,
  stored      text,                          -- storage path in Supabase Storage
  size        bigint,
  version     integer,
  by          bigint references users(id),
  at          bigint not null,
  doc_key     text                            -- resume_checklist | us_id | indian_id | ead | other
);

create table if not exists events (
  id          bigint generated always as identity primary key,
  candidate_id bigint references candidates(id),
  request_id  bigint references requests(id),
  actor_id    bigint references users(id),
  action      text not null,
  detail      text,
  at          bigint not null
);

create table if not exists settings (
  key   text primary key,
  value jsonb not null
);

-- Indexes for the queries the dashboards run most
create index if not exists idx_candidates_created_by on candidates(created_by);
create index if not exists idx_candidates_mm on candidates(mm_id);
create index if not exists idx_candidates_tl on candidates(tl_id);
create index if not exists idx_candidates_sr on candidates(sr_id);
create index if not exists idx_requests_candidate on requests(candidate_id);
create index if not exists idx_requests_assignee on requests(assignee_id);
create index if not exists idx_events_candidate on events(candidate_id);

-- Supabase Storage: create a bucket named "uploads" for resumes/documents
-- (Storage -> New bucket -> name: uploads, public: false).

-- Suggested: enable RLS on all tables and write policies per role.
-- alter table users enable row level security; -- etc.
