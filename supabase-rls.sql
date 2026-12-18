-- Run this in Supabase SQL Editor to lock the tables down.
-- After this, the publishable (anon) key cannot read/write any table directly.
-- The app server uses the secret key (service role), which bypasses RLS,
-- so login and all app features keep working unchanged.

alter table roles      enable row level security;
alter table users      enable row level security;
alter table sessions   enable row level security;
alter table logins     enable row level security;
alter table candidates enable row level security;
alter table requests   enable row level security;
alter table files      enable row level security;
alter table events     enable row level security;
alter table settings   enable row level security;

-- Intentionally no policies: direct public access is denied for every table.
-- If you ever want browser-direct access to a table, add a policy for it here.
