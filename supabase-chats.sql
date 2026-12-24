-- ============================================================
-- NBChats: direct chat + groups + avatars + mentions + notifications
-- Safe to run multiple times. No existing data is changed.
-- Run in Supabase SQL Editor. Choose "Run without RLS" for now;
-- add RLS policies for these tables before going public with chat.
-- ============================================================

-- 1) User avatar (PFP) ka column
alter table users add column if not exists avatar_url text;

-- 2) Chats: direct (is_group=false) ya group (is_group=true, name zaroori)
create table if not exists chats (
  id          bigint generated always as identity primary key,
  is_group    boolean not null default false,
  name        text,
  created_by  bigint references users(id) on delete set null,
  created_at  bigint not null default (extract(epoch from now()) * 1000)::bigint
);

-- 3) Chat members
create table if not exists chat_members (
  chat_id bigint not null references chats(id) on delete cascade,
  user_id bigint not null references users(id) on delete cascade,
  primary key (chat_id, user_id)
);

-- 4) Messages
create table if not exists messages (
  id         bigint generated always as identity primary key,
  chat_id    bigint not null references chats(id) on delete cascade,
  sender_id  bigint references users(id) on delete set null,
  body       text not null,
  created_at bigint not null default (extract(epoch from now()) * 1000)::bigint
);

-- 5) @mentions
create table if not exists message_mentions (
  message_id bigint not null references messages(id) on delete cascade,
  user_id    bigint not null references users(id) on delete cascade,
  primary key (message_id, user_id)
);

-- 6) In-app notifications (mention hone par; read_at se read/unread)
create table if not exists notifications (
  id         bigint generated always as identity primary key,
  user_id    bigint not null references users(id) on delete cascade,
  chat_id    bigint not null references chats(id) on delete cascade,
  message_id bigint not null references messages(id) on delete cascade,
  actor_id   bigint references users(id) on delete set null,
  read_at    bigint,
  created_at bigint not null default (extract(epoch from now()) * 1000)::bigint,
  unique (message_id, user_id)
);

-- 7) Indexes
create index if not exists idx_messages_chat on messages(chat_id, id);
create index if not exists idx_chat_members_user on chat_members(user_id);
create index if not exists idx_mentions_user on message_mentions(user_id);
create index if not exists idx_notifications_user on notifications(user_id, read_at, id);

-- 8) API access ke liye permissions (RLS abhi disabled hai)
grant select, insert, update, delete on chats, chat_members, messages, message_mentions, notifications
  to anon, authenticated, service_role;
grant usage, select on all sequences in schema public to anon, authenticated, service_role;

-- 9) Avatar uploads ke liye public Storage bucket
insert into storage.buckets (id, name, public)
values ('avatars', 'avatars', true)
on conflict (id) do nothing;

-- 10) Supabase Realtime: instant messages + notifications
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chats') then
    alter publication supabase_realtime add table public.chats;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chat_members') then
    alter publication supabase_realtime add table public.chat_members;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'messages') then
    alter publication supabase_realtime add table public.messages;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;

-- ============================================================
-- NBChats v2: group posting permission, emoji reactions, seen receipts
-- Run this after the first NBChats schema.
-- ============================================================

-- 11) Group mein kaun message kar sakta hai: all | admins | custom
alter table chats add column if not exists message_permission text not null default 'all';
-- custom permission ke liye har member ka apna can_post flag
alter table chat_members add column if not exists can_post boolean not null default true;

-- 12) Emoji reactions: har user apne reaction se toggle kar sakta hai
create table if not exists message_reactions (
  message_id bigint not null references messages(id) on delete cascade,
  user_id    bigint not null references users(id) on delete cascade,
  emoji      text not null,
  primary key (message_id, user_id, emoji)
);

-- 13) Seen receipts: kaun-kaun users ne kaunsa message dekha
create table if not exists message_reads (
  message_id bigint not null references messages(id) on delete cascade,
  user_id    bigint not null references users(id) on delete cascade,
  read_at    bigint not null default (extract(epoch from now()) * 1000)::bigint,
  primary key (message_id, user_id)
);

grant select, insert, update, delete on message_reactions, message_reads to anon, authenticated, service_role;

-- Realtime ke liye bhi add karo (agar pehle se na ho)
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'message_reactions') then
    alter publication supabase_realtime add table public.message_reactions;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'message_reads') then
    alter publication supabase_realtime add table public.message_reads;
  end if;
end $$;
