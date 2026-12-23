-- NetBounce Resume Tracker — migration for the assign-to-person changes
-- Safe to run: IF NOT EXISTS everywhere, no data is dropped or changed.

-- Change 3: save the chosen person on each request.
-- Old requests keep assignee_id = NULL and will show "Not recorded".
alter table requests
  add column if not exists assignee_id bigint references users(id);

-- Fast lookup of a person's assigned requests (My queue / workload card).
create index if not exists idx_requests_assignee on requests(assignee_id);

-- No other table changes are needed:
-- - Fix 1 / Fix 2 (document permissions) are logic-only, no schema change.
-- - Change 4 (resume history) is built from the existing requests, files
--   and events tables plus the assignee_id column above.
-- - Change 5 (Marketing Manager assigns SR) uses the existing
--   candidates.sr_id / tl_id columns.
-- - The new "resume.external" permission is app-level: permissions are
--   stored in roles.permissions (jsonb array), so no column is required.
--   External team members are simply users whose role has that permission.
