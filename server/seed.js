const H = 3600e3;
const DEMO_PASSWORD = 'Welcome@123';
const DEMO_DOMAIN = '@netbounceplacement.com';

// Demo seed is deliberately restricted to a completely empty application dataset.
// It never updates or deletes an existing row.
async function seedDemo({ supabase, hashPassword, env = process.env, now = Date.now() }) {
  if (env.SEED_DEMO !== 'true') return { skipped: 'disabled' };

  const tables = ['roles', 'users', 'candidates', 'requests', 'files', 'events'];
  const checks = await Promise.all(tables.map((table) => supabase.from(table).select('id').limit(1)));
  for (let i = 0; i < checks.length; i++) {
    if (checks[i].error) throw new Error(`Demo seed could not check ${tables[i]}: ${checks[i].error.message}`);
  }
  if (checks.some((result) => (result.data || []).length)) return { skipped: 'not-empty' };

  const insert = async (table, row) => {
    const { data, error } = await supabase.from(table).insert(row).select('id').single();
    if (error) throw error;
    return data.id;
  };
  const role = (name, permissions) => insert('roles', { name, permissions, created_at: now });
  const R = {};
  for (const [key, name, permissions] of [
    ['admin', 'Admin', ['admin.all']],
    ['manager', 'Manager', ['desk.manage']],
    ['sales', 'Sales', ['candidate.create']],
    ['internal', 'Internal Resume Team', ['resume.work']],
    ['external', 'External Resume Team', ['resume.external']],
    ['mm', 'Marketing Manager', ['profile.assign']],
    ['tl', 'Marketing TL', ['profile.assign_sr']],
    ['sr', 'SR', ['profile.own']],
  ]) R[key] = await role(name, permissions);

  const demoHash = hashPassword(DEMO_PASSWORD);
  const adminHash = hashPassword(env.ADMIN_PASSWORD || DEMO_PASSWORD);
  const U = {};
  const user = async (key, name, email, roleId, reportsTo = null, password = demoHash) => {
    U[key] = await insert('users', {
      name, email: email.toLowerCase(), pass: password, role_id: roleId, reports_to: reportsTo,
      active: true, created_at: now, must_change: false,
    });
  };
  await user('admin', env.ADMIN_NAME || 'Admin', env.ADMIN_EMAIL || `admin${DEMO_DOMAIN}`, R.admin, null, adminHash);
  for (const [key, name, email, roleKey, reportsKey] of [
    ['salesLead', 'Sales Lead', `sales.lead${DEMO_DOMAIN}`, 'sales', null],
    ['sales', 'Sales Member', `sales${DEMO_DOMAIN}`, 'sales', 'salesLead'],
    ['sachin', 'Sachin', `sachin${DEMO_DOMAIN}`, 'manager', null],
    ['ankita', 'Ankita Desai', `resume${DEMO_DOMAIN}`, 'internal', null],
    ['nikhil', 'Nikhil', `nikhil${DEMO_DOMAIN}`, 'internal', null],
    ['shivamExternal', 'Shivam', `shivam.external${DEMO_DOMAIN}`, 'external', null],
    ['pratik', 'Pratik', `pratik${DEMO_DOMAIN}`, 'external', null],
    ['rudra', 'Rudra', `rudra${DEMO_DOMAIN}`, 'mm', null],
    ['shilp', 'Shilp', `shilp${DEMO_DOMAIN}`, 'mm', null],
    ['mukesh', 'Mukesh', `mukesh${DEMO_DOMAIN}`, 'tl', 'rudra'],
    ['shivamTl', 'Shivam Barot', `shivam.tl${DEMO_DOMAIN}`, 'tl', 'shilp'],
    ['aman', 'Aman', `aman${DEMO_DOMAIN}`, 'sr', 'mukesh'],
    ['riya', 'Riya', `riya${DEMO_DOMAIN}`, 'sr', 'mukesh'],
    ['karthik', 'Karthik', `karthik${DEMO_DOMAIN}`, 'sr', 'shivamTl'],
    ['divya', 'Divya', `divya${DEMO_DOMAIN}`, 'sr', 'shivamTl'],
  ]) await user(key, name, email, R[roleKey], reportsKey ? U[reportsKey] : null);

  const candidate = (name, phone, technology, createdBy, at, extra = {}) => insert('candidates', {
    name, phone, technology, created_by: createdBy, created_at: at, checklist: null,
    mm_id: null, tl_id: null, sr_id: null, profile_at: null, sr_at: null, version: 0, ...extra,
  });
  const request = (candidateId, raisedBy, at, extra = {}) => insert('requests', {
    candidate_id: candidateId, type: 'new', raised_by: raisedBy, created_at: at, tech_change: 0,
    special: '', team: null, status: 'unassigned', assigned_by: null, assigned_at: null,
    assignee_id: null, mm_id: null, deadline_h: null, accepted_at: null, due_at: null,
    done_at: null, extended_h: 0, extend_reason: null, ...extra,
  });
  const event = (candidateId, requestId, actorId, action, detail, at) => insert('events', {
    candidate_id: candidateId, request_id: requestId, actor_id: actorId, action, detail, at,
  });
  const label = (team, person) => `${team === 'internal' ? 'Internal' : 'External'} · ${person}`;

  const rohit = await candidate('Rohit Verma', '+91 98XXX XXX12', 'Java Full Stack', U.sales, now - 5 * H);
  const rohitRequest = await request(rohit, U.sales, now - 5 * H);
  await event(rohit, rohitRequest, U.sales, 'Added', 'New lead with template and documents', now - 5 * H);

  const priya = await candidate('Priya Nair', '+91 97XXX XXX40', 'Data Engineer', U.sales, now - 30 * H);
  const priyaRequest = await request(priya, U.sales, now - 30 * H, {
    tech_change: 1, team: 'internal', status: 'accepted', assigned_by: U.sachin, assigned_at: now - 29 * H,
    assignee_id: U.ankita, deadline_h: 48, accepted_at: now - 29 * H, due_at: now + 19 * H,
  });
  await event(priya, priyaRequest, U.sales, 'Added', 'New lead', now - 30 * H);
  await event(priya, priyaRequest, U.sachin, 'Sent', label('internal', 'Ankita Desai'), now - 29 * H);

  const arjun = await candidate('Arjun Mehta', '+91 99XXX XXX08', 'DevOps / AWS', U.sales, now - 60 * H);
  const arjunRequest = await request(arjun, U.sales, now - 60 * H, {
    team: 'external', status: 'accepted', assigned_by: U.sachin, assigned_at: now - 58 * H,
    assignee_id: U.pratik, deadline_h: 48, accepted_at: now - 58 * H, due_at: now - 10 * H,
  });
  await event(arjun, arjunRequest, U.sales, 'Added', 'New lead', now - 60 * H);
  await event(arjun, arjunRequest, U.sachin, 'Sent', label('external', 'Pratik'), now - 58 * H);

  const karan = await candidate('Karan Singh', '+91 95XXX XXX31', '.NET Developer', U.sales, now - 8 * H);
  const karanRequest = await request(karan, U.sales, now - 8 * H, {
    team: 'external', status: 'accepted', assigned_by: U.sachin, assigned_at: now - 7 * H,
    assignee_id: U.shivamExternal, deadline_h: 48, accepted_at: now - 7 * H, due_at: now + 41 * H,
  });
  await event(karan, karanRequest, U.sales, 'Added', 'New lead', now - 8 * H);
  await event(karan, karanRequest, U.sachin, 'Sent', label('external', 'Shivam'), now - 7 * H);

  const anita = await candidate('Anita Rao', '+91 91XXX XXX02', 'Python Developer', U.sales, now - 22 * H);
  const anitaRequest = await request(anita, U.sales, now - 22 * H, {
    team: 'internal', status: 'accepted', assigned_by: U.sachin, assigned_at: now - 21 * H,
    assignee_id: U.nikhil, deadline_h: 48, accepted_at: now - 21 * H, due_at: now + 27 * H,
  });
  await event(anita, anitaRequest, U.sales, 'Added', 'New lead', now - 22 * H);
  await event(anita, anitaRequest, U.sachin, 'Sent', label('internal', 'Nikhil'), now - 21 * H);

  const neha = await candidate('Neha Joshi', '+91 94XXX XXX55', 'QA Automation', U.sales, now - 80 * H, { version: 1 });
  const nehaRequest = await request(neha, U.sales, now - 80 * H, {
    team: 'internal', status: 'done', assigned_by: U.sachin, assigned_at: now - 79 * H,
    assignee_id: U.ankita, deadline_h: 48, accepted_at: now - 79 * H, due_at: now - 31 * H, done_at: now - 26 * H,
  });
  await event(neha, nehaRequest, U.sales, 'Added', 'New lead', now - 80 * H);
  await event(neha, nehaRequest, U.sachin, 'Sent', label('internal', 'Ankita Desai'), now - 79 * H);
  await event(neha, nehaRequest, U.ankita, 'Done', 'Resume v1 uploaded', now - 26 * H);

  const meera = await candidate('Meera Iyer', '+91 93XXX XXX21', 'Business Analyst', U.sales, now - 120 * H, {
    version: 2, mm_id: U.rudra, tl_id: U.mukesh, sr_id: U.aman, profile_at: now - 90 * H, sr_at: now - 85 * H,
  });
  const meeraV1 = await request(meera, U.sales, now - 120 * H, {
    team: 'internal', status: 'done', assigned_by: U.sachin, assigned_at: now - 119 * H,
    assignee_id: U.ankita, deadline_h: 48, accepted_at: now - 119 * H, due_at: now - 71 * H, done_at: now - 110 * H,
  });
  await event(meera, meeraV1, U.sales, 'Added', 'New lead', now - 120 * H);
  await event(meera, meeraV1, U.sachin, 'Sent', label('internal', 'Ankita Desai'), now - 119 * H);
  await event(meera, meeraV1, U.ankita, 'Done', 'Resume v1 uploaded', now - 110 * H);

  const meeraV2 = await request(meera, U.aman, now - 95 * H, {
    type: 'change', tech_change: 1, special: 'Add the recent banking project', team: 'internal', status: 'done',
    assigned_by: U.sachin, assigned_at: now - 94 * H, assignee_id: U.nikhil, mm_id: U.rudra,
    deadline_h: 48, accepted_at: now - 94 * H, due_at: now - 46 * H, done_at: now - 90 * H,
  });
  await event(meera, meeraV2, U.aman, 'Change requested', 'Add the recent banking project', now - 95 * H);
  await event(meera, meeraV2, U.sachin, 'Sent', label('internal', 'Nikhil'), now - 94 * H);
  await event(meera, meeraV2, U.nikhil, 'Done', 'Resume v2 uploaded · sent back to Rudra', now - 90 * H);
  await event(meera, null, U.mukesh, 'Given to SR', 'Aman', now - 85 * H);

  const meeraChange = await request(meera, U.aman, now - 52 * H, {
    type: 'change', special: 'Add the recent banking project', team: 'internal', status: 'accepted',
    assigned_by: U.sachin, assigned_at: now - 51 * H, assignee_id: U.ankita, mm_id: U.rudra,
    deadline_h: 48, accepted_at: now - 51 * H, due_at: now - 3 * H,
  });
  await event(meera, meeraChange, U.aman, 'Change requested', 'Add the recent banking project', now - 52 * H);
  await event(meera, meeraChange, U.sachin, 'Sent', label('internal', 'Ankita Desai'), now - 51 * H);

  return { seeded: true, users: Object.keys(U).length, candidates: 7 };
}

module.exports = { seedDemo, DEMO_PASSWORD };
