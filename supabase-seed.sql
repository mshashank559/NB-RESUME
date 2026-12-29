-- NetBounce Resume Tracker — demo seed for a fresh NON-PRODUCTION Supabase project.
-- Run supabase-schema.sql, supabase-migration.sql and supabase-chats.sql first.
-- The script refuses to run when any application table already contains a row.
-- All demo users, including Admin, use the password: Welcome@123
-- It creates database records only; upload demo documents/resumes through the UI.

do $$
declare
  v_now bigint := (extract(epoch from now()) * 1000)::bigint;
  v_pass text := '00112233445566778899aabbccddeeff:807239b1c7ec764ef1982e7cfe206502e9955fe8e501ce294af31cb915008dd5e1e8441e2aa728301888530d5c689000b0cd0a41240834706199bfcc6c9236e2';
  r_admin, r_manager, r_sales, r_internal, r_external, r_mm, r_tl, r_sr bigint;
  u_admin, u_sales_lead, u_sales, u_sachin, u_ankita, u_nikhil, u_shivam_external, u_pratik,
    u_rudra, u_shilp, u_mukesh, u_shivam_tl, u_aman, u_riya, u_karthik, u_divya bigint;
  c_rohit, c_priya, c_arjun, c_karan, c_anita, c_neha, c_meera bigint;
  q_rohit, q_priya, q_arjun, q_karan, q_anita, q_neha, q_meera_v1, q_meera_v2, q_meera_change bigint;
begin
  if exists (select 1 from roles) or exists (select 1 from users)
    or exists (select 1 from candidates) or exists (select 1 from requests)
    or exists (select 1 from files) or exists (select 1 from events) then
    raise exception 'Demo seed skipped: the Supabase database is not empty. Use a fresh non-production project.';
  end if;

  insert into roles(name, permissions, created_at) values ('Admin', '["admin.all"]'::jsonb, v_now) returning id into r_admin;
  insert into roles(name, permissions, created_at) values ('Manager', '["desk.manage"]'::jsonb, v_now) returning id into r_manager;
  insert into roles(name, permissions, created_at) values ('Sales', '["candidate.create"]'::jsonb, v_now) returning id into r_sales;
  insert into roles(name, permissions, created_at) values ('Internal Resume Team', '["resume.work"]'::jsonb, v_now) returning id into r_internal;
  insert into roles(name, permissions, created_at) values ('External Resume Team', '["resume.external"]'::jsonb, v_now) returning id into r_external;
  insert into roles(name, permissions, created_at) values ('Marketing Manager', '["profile.assign"]'::jsonb, v_now) returning id into r_mm;
  insert into roles(name, permissions, created_at) values ('Marketing TL', '["profile.assign_sr"]'::jsonb, v_now) returning id into r_tl;
  insert into roles(name, permissions, created_at) values ('SR', '["profile.own"]'::jsonb, v_now) returning id into r_sr;

  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Admin', 'admin@netbounceplacement.com', v_pass, r_admin, null, true, v_now, false) returning id into u_admin;
  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Sales Lead', 'sales.lead@netbounceplacement.com', v_pass, r_sales, null, true, v_now, false) returning id into u_sales_lead;
  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Sales Member', 'sales@netbounceplacement.com', v_pass, r_sales, u_sales_lead, true, v_now, false) returning id into u_sales;
  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Sachin', 'sachin@netbounceplacement.com', v_pass, r_manager, null, true, v_now, false) returning id into u_sachin;
  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Ankita Desai', 'resume@netbounceplacement.com', v_pass, r_internal, null, true, v_now, false) returning id into u_ankita;
  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Nikhil', 'nikhil@netbounceplacement.com', v_pass, r_internal, null, true, v_now, false) returning id into u_nikhil;
  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Shivam', 'shivam.external@netbounceplacement.com', v_pass, r_external, null, true, v_now, false) returning id into u_shivam_external;
  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Pratik', 'pratik@netbounceplacement.com', v_pass, r_external, null, true, v_now, false) returning id into u_pratik;
  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Rudra', 'rudra@netbounceplacement.com', v_pass, r_mm, null, true, v_now, false) returning id into u_rudra;
  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Shilp', 'shilp@netbounceplacement.com', v_pass, r_mm, null, true, v_now, false) returning id into u_shilp;
  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Mukesh', 'mukesh@netbounceplacement.com', v_pass, r_tl, u_rudra, true, v_now, false) returning id into u_mukesh;
  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Shivam Barot', 'shivam.tl@netbounceplacement.com', v_pass, r_tl, u_shilp, true, v_now, false) returning id into u_shivam_tl;
  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Aman', 'aman@netbounceplacement.com', v_pass, r_sr, u_mukesh, true, v_now, false) returning id into u_aman;
  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Riya', 'riya@netbounceplacement.com', v_pass, r_sr, u_mukesh, true, v_now, false) returning id into u_riya;
  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Karthik', 'karthik@netbounceplacement.com', v_pass, r_sr, u_shivam_tl, true, v_now, false) returning id into u_karthik;
  insert into users(name, email, pass, role_id, reports_to, active, created_at, must_change)
    values ('Divya', 'divya@netbounceplacement.com', v_pass, r_sr, u_shivam_tl, true, v_now, false) returning id into u_divya;

  insert into candidates(name, phone, technology, created_by, created_at)
    values ('Rohit Verma', '+91 98XXX XXX12', 'Java Full Stack', u_sales, v_now - 5 * 3600000) returning id into c_rohit;
  insert into requests(candidate_id, type, raised_by, created_at, tech_change, special, team, status)
    values (c_rohit, 'new', u_sales, v_now - 5 * 3600000, 0, '', null, 'unassigned') returning id into q_rohit;
  insert into events(candidate_id, request_id, actor_id, action, detail, at)
    values (c_rohit, q_rohit, u_sales, 'Added', 'New lead with template and documents', v_now - 5 * 3600000);

  insert into candidates(name, phone, technology, created_by, created_at)
    values ('Priya Nair', '+91 97XXX XXX40', 'Data Engineer', u_sales, v_now - 30 * 3600000) returning id into c_priya;
  insert into requests(candidate_id, type, raised_by, created_at, tech_change, special, team, status, assigned_by, assigned_at, assignee_id, deadline_h, accepted_at, due_at)
    values (c_priya, 'new', u_sales, v_now - 30 * 3600000, 1, '', 'internal', 'accepted', u_sachin, v_now - 29 * 3600000, u_ankita, 48, v_now - 29 * 3600000, v_now + 19 * 3600000) returning id into q_priya;
  insert into events(candidate_id, request_id, actor_id, action, detail, at) values
    (c_priya, q_priya, u_sales, 'Added', 'New lead', v_now - 30 * 3600000),
    (c_priya, q_priya, u_sachin, 'Sent', 'Internal · Ankita Desai', v_now - 29 * 3600000);

  insert into candidates(name, phone, technology, created_by, created_at)
    values ('Arjun Mehta', '+91 99XXX XXX08', 'DevOps / AWS', u_sales, v_now - 60 * 3600000) returning id into c_arjun;
  insert into requests(candidate_id, type, raised_by, created_at, tech_change, special, team, status, assigned_by, assigned_at, assignee_id, deadline_h, accepted_at, due_at)
    values (c_arjun, 'new', u_sales, v_now - 60 * 3600000, 0, '', 'external', 'accepted', u_sachin, v_now - 58 * 3600000, u_pratik, 48, v_now - 58 * 3600000, v_now - 10 * 3600000) returning id into q_arjun;
  insert into events(candidate_id, request_id, actor_id, action, detail, at) values
    (c_arjun, q_arjun, u_sales, 'Added', 'New lead', v_now - 60 * 3600000),
    (c_arjun, q_arjun, u_sachin, 'Sent', 'External · Pratik', v_now - 58 * 3600000);

  insert into candidates(name, phone, technology, created_by, created_at)
    values ('Karan Singh', '+91 95XXX XXX31', '.NET Developer', u_sales, v_now - 8 * 3600000) returning id into c_karan;
  insert into requests(candidate_id, type, raised_by, created_at, tech_change, special, team, status, assigned_by, assigned_at, assignee_id, deadline_h, accepted_at, due_at)
    values (c_karan, 'new', u_sales, v_now - 8 * 3600000, 0, '', 'external', 'accepted', u_sachin, v_now - 7 * 3600000, u_shivam_external, 48, v_now - 7 * 3600000, v_now + 41 * 3600000) returning id into q_karan;
  insert into events(candidate_id, request_id, actor_id, action, detail, at) values
    (c_karan, q_karan, u_sales, 'Added', 'New lead', v_now - 8 * 3600000),
    (c_karan, q_karan, u_sachin, 'Sent', 'External · Shivam', v_now - 7 * 3600000);

  insert into candidates(name, phone, technology, created_by, created_at)
    values ('Anita Rao', '+91 91XXX XXX02', 'Python Developer', u_sales, v_now - 22 * 3600000) returning id into c_anita;
  insert into requests(candidate_id, type, raised_by, created_at, tech_change, special, team, status, assigned_by, assigned_at, assignee_id, deadline_h, accepted_at, due_at)
    values (c_anita, 'new', u_sales, v_now - 22 * 3600000, 0, '', 'internal', 'accepted', u_sachin, v_now - 21 * 3600000, u_nikhil, 48, v_now - 21 * 3600000, v_now + 27 * 3600000) returning id into q_anita;
  insert into events(candidate_id, request_id, actor_id, action, detail, at) values
    (c_anita, q_anita, u_sales, 'Added', 'New lead', v_now - 22 * 3600000),
    (c_anita, q_anita, u_sachin, 'Sent', 'Internal · Nikhil', v_now - 21 * 3600000);

  insert into candidates(name, phone, technology, created_by, created_at, version)
    values ('Neha Joshi', '+91 94XXX XXX55', 'QA Automation', u_sales, v_now - 80 * 3600000, 1) returning id into c_neha;
  insert into requests(candidate_id, type, raised_by, created_at, tech_change, special, team, status, assigned_by, assigned_at, assignee_id, deadline_h, accepted_at, due_at, done_at)
    values (c_neha, 'new', u_sales, v_now - 80 * 3600000, 0, '', 'internal', 'done', u_sachin, v_now - 79 * 3600000, u_ankita, 48, v_now - 79 * 3600000, v_now - 31 * 3600000, v_now - 26 * 3600000) returning id into q_neha;
  insert into events(candidate_id, request_id, actor_id, action, detail, at) values
    (c_neha, q_neha, u_sales, 'Added', 'New lead', v_now - 80 * 3600000),
    (c_neha, q_neha, u_sachin, 'Sent', 'Internal · Ankita Desai', v_now - 79 * 3600000),
    (c_neha, q_neha, u_ankita, 'Done', 'Resume v1 uploaded', v_now - 26 * 3600000);

  insert into candidates(name, phone, technology, created_by, created_at, mm_id, tl_id, sr_id, profile_at, sr_at, version)
    values ('Meera Iyer', '+91 93XXX XXX21', 'Business Analyst', u_sales, v_now - 120 * 3600000, u_rudra, u_mukesh, u_aman, v_now - 90 * 3600000, v_now - 85 * 3600000, 2) returning id into c_meera;
  insert into requests(candidate_id, type, raised_by, created_at, tech_change, special, team, status, assigned_by, assigned_at, assignee_id, deadline_h, accepted_at, due_at, done_at)
    values (c_meera, 'new', u_sales, v_now - 120 * 3600000, 0, '', 'internal', 'done', u_sachin, v_now - 119 * 3600000, u_ankita, 48, v_now - 119 * 3600000, v_now - 71 * 3600000, v_now - 110 * 3600000) returning id into q_meera_v1;
  insert into events(candidate_id, request_id, actor_id, action, detail, at) values
    (c_meera, q_meera_v1, u_sales, 'Added', 'New lead', v_now - 120 * 3600000),
    (c_meera, q_meera_v1, u_sachin, 'Sent', 'Internal · Ankita Desai', v_now - 119 * 3600000),
    (c_meera, q_meera_v1, u_ankita, 'Done', 'Resume v1 uploaded', v_now - 110 * 3600000);

  insert into requests(candidate_id, type, raised_by, created_at, tech_change, special, team, status, assigned_by, assigned_at, assignee_id, mm_id, deadline_h, accepted_at, due_at, done_at)
    values (c_meera, 'change', u_aman, v_now - 95 * 3600000, 1, 'Add the recent banking project', 'internal', 'done', u_sachin, v_now - 94 * 3600000, u_nikhil, u_rudra, 48, v_now - 94 * 3600000, v_now - 46 * 3600000, v_now - 90 * 3600000) returning id into q_meera_v2;
  insert into events(candidate_id, request_id, actor_id, action, detail, at) values
    (c_meera, q_meera_v2, u_aman, 'Change requested', 'Add the recent banking project', v_now - 95 * 3600000),
    (c_meera, q_meera_v2, u_sachin, 'Sent', 'Internal · Nikhil', v_now - 94 * 3600000),
    (c_meera, q_meera_v2, u_nikhil, 'Done', 'Resume v2 uploaded · sent back to Rudra', v_now - 90 * 3600000),
    (c_meera, null, u_mukesh, 'Given to SR', 'Aman', v_now - 85 * 3600000);

  insert into requests(candidate_id, type, raised_by, created_at, tech_change, special, team, status, assigned_by, assigned_at, assignee_id, mm_id, deadline_h, accepted_at, due_at)
    values (c_meera, 'change', u_aman, v_now - 52 * 3600000, 0, 'Add the recent banking project', 'internal', 'accepted', u_sachin, v_now - 51 * 3600000, u_ankita, u_rudra, 48, v_now - 51 * 3600000, v_now - 3 * 3600000) returning id into q_meera_change;
  insert into events(candidate_id, request_id, actor_id, action, detail, at) values
    (c_meera, q_meera_change, u_aman, 'Change requested', 'Add the recent banking project', v_now - 52 * 3600000),
    (c_meera, q_meera_change, u_sachin, 'Sent', 'Internal · Ankita Desai', v_now - 51 * 3600000);

  raise notice 'Demo seed created: 16 users, 7 candidates, 9 requests.';
end $$;
