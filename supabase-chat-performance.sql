-- NBChats performance only. Safe to run repeatedly; no data is changed.
-- Run in the Supabase SQL Editor before deploying the optimized chat API.

-- Cursor history and last-message lookups both use (chat_id, id).
create index if not exists idx_messages_chat on messages(chat_id, id);

-- Unread counts and read-all updates filter by user + chat + read_at.
create index if not exists idx_notifications_user_chat_unread
  on notifications(user_id, chat_id, id)
  where read_at is null;

-- Return only the latest message preview for each requested chat.
-- The existing idx_messages_chat (chat_id, id) index supports this query.
create or replace function public.get_chat_last_messages(chat_ids bigint[])
returns table (
  chat_id bigint,
  id bigint,
  sender_id bigint,
  body text,
  created_at bigint
)
language sql
stable
as $$
  select distinct on (m.chat_id)
    m.chat_id, m.id, m.sender_id, left(m.body, 200), m.created_at
  from public.messages m
  where m.chat_id = any(chat_ids)
  order by m.chat_id, m.id desc;
$$;

revoke all on function public.get_chat_last_messages(bigint[]) from public, anon, authenticated;
grant execute on function public.get_chat_last_messages(bigint[]) to service_role;

-- Notification previews use the same bounded payload without sending full bodies.
create or replace function public.get_message_previews(message_ids bigint[])
returns table (
  id bigint,
  body text
)
language sql
stable
as $$
  select m.id, left(m.body, 200)
  from public.messages m
  where m.id = any(message_ids);
$$;

revoke all on function public.get_message_previews(bigint[]) from public, anon, authenticated;
grant execute on function public.get_message_previews(bigint[]) to service_role;

-- Ask PostgREST to refresh its schema cache after creating the function.
notify pgrst, 'reload schema';
