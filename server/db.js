// SQLite database (sql.js: pure JavaScript, no native build needed).
// The whole database is kept in memory and written to data/resume-tracker.sqlite after every change.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'resume-tracker.sqlite');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

let db;
let saveTimer;

const PERMS = {
  'admin.all': 'Admin: see everything, manage users, roles, settings and login activity',
  'desk.manage': 'Resume desk: assign to resume teams, update the External timeline, extend deadlines',
  'candidate.create': 'Sales: add candidates and follow their own team\'s candidates',
  'resume.work': 'Internal resume team: work on assigned requests and upload finished resumes',
  'profile.assign': 'Marketing manager: receive finished profiles and give them to a TL or SR',
  'profile.assign_sr': 'Marketing team lead: give profiles to SRs',
  'profile.own': 'SR: work on own profiles and raise change requests',
};

const DEFAULT_SETTINGS = {
  admin_after_h: 24,
  sr_assign_h: 24,
  documents: [
    { key: 'resume_checklist', label: 'Resume Checklist', required: true, restricted: false },
    { key: 'us_id', label: 'US ID Proof', required: true, restricted: true },
    { key: 'indian_id', label: 'Indian ID Proof', required: true, restricted: true },
    { key: 'ead', label: 'EAD Proof', required: true, restricted: true },
    { key: 'other', label: 'Other Document', required: false, restricted: true },
  ],
};

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}
function verifyPassword(pw, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, h] = stored.split(':');
  const a = crypto.scryptSync(pw, salt, 64);
  const b = Buffer.from(h, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const clean = (p) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
function all(sql, params = []) {
  const st = db.prepare(sql);
  st.bind(clean(params));
  const out = [];
  while (st.step()) out.push(st.getAsObject());
  st.free();
  return out;
}
function get(sql, params = []) { return all(sql, params)[0]; }
function run(sql, params = []) {
  db.run(sql, clean(params));
  const id = db.exec('SELECT last_insert_rowid()')[0].values[0][0];
  save();
  return id;
}
function save() { clearTimeout(saveTimer); saveTimer = setTimeout(flush, 120); }
function flush() {
  const data = Buffer.from(db.export());
  fs.writeFileSync(DB_FILE + '.tmp', data);
  fs.renameSync(DB_FILE + '.tmp', DB_FILE);
}

function settings() {
  const s = { ...DEFAULT_SETTINGS };
  for (const r of all('SELECT key, value FROM settings')) {
    if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, r.key)) s[r.key] = JSON.parse(r.value);
  }
  return s;
}
function setSetting(key, value) {
  run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, JSON.stringify(value)]);
}

function migrate() {
  db.run(`
  CREATE TABLE IF NOT EXISTS roles (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, permissions TEXT NOT NULL DEFAULT '[]', created_at INTEGER);
  CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, pass TEXT NOT NULL,
    role_id INTEGER, reports_to INTEGER, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER);
  CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER, login_id INTEGER, created_at INTEGER);
  CREATE TABLE IF NOT EXISTS logins (id INTEGER PRIMARY KEY, user_id INTEGER, email TEXT, success INTEGER, reason TEXT,
    ip TEXT, agent TEXT, at INTEGER, logout_at INTEGER);
  CREATE TABLE IF NOT EXISTS candidates (id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT, technology TEXT,
    created_by INTEGER, created_at INTEGER, checklist TEXT, mm_id INTEGER, tl_id INTEGER, sr_id INTEGER,
    profile_at INTEGER, sr_at INTEGER, version INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, candidate_id INTEGER NOT NULL, type TEXT NOT NULL,
    raised_by INTEGER, created_at INTEGER, tech_change INTEGER DEFAULT 0, special TEXT, team TEXT,
    status TEXT NOT NULL DEFAULT 'unassigned', assigned_by INTEGER, assigned_at INTEGER, mm_id INTEGER,
    deadline_h INTEGER, accepted_at INTEGER, due_at INTEGER, done_at INTEGER, extended_h INTEGER DEFAULT 0, extend_reason TEXT);
  CREATE TABLE IF NOT EXISTS files (id INTEGER PRIMARY KEY, candidate_id INTEGER, request_id INTEGER, kind TEXT,
    label TEXT, name TEXT, stored TEXT, size INTEGER, version INTEGER, by INTEGER, at INTEGER, doc_key TEXT);
  CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, candidate_id INTEGER, request_id INTEGER, actor_id INTEGER,
    action TEXT, detail TEXT, at INTEGER);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
  `);
  const cols = all('PRAGMA table_info(users)').map((c) => c.name);
  if (!cols.includes('must_change')) db.run('ALTER TABLE users ADD COLUMN must_change INTEGER NOT NULL DEFAULT 0');
  const fileCols = all('PRAGMA table_info(files)').map((c) => c.name);
  if (!fileCols.includes('doc_key')) db.run('ALTER TABLE files ADD COLUMN doc_key TEXT');
  db.run('INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)', ['documents', JSON.stringify(DEFAULT_SETTINGS.documents)]);
}

const H = 3600e3;
function seed() {
  if (get('SELECT COUNT(*) AS n FROM roles').n > 0) return;
  const now = Date.now();
  const role = (name, perms) => run('INSERT INTO roles(name, permissions, created_at) VALUES(?,?,?)', [name, JSON.stringify(perms), now]);
  const R = { admin: role('Admin', ['admin.all']) };
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) setSetting(k, v);

  // The one account that exists on a fresh install.
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@netbounceplacement.com').toLowerCase();
  const adminPass = process.env.ADMIN_PASSWORD || 'Admin@NB2026';
  const adminId = run('INSERT INTO users(name, email, pass, role_id, reports_to, created_at, must_change) VALUES(?,?,?,?,?,?,0)', [process.env.ADMIN_NAME || 'Admin', adminEmail, hashPassword(adminPass), R.admin, null, now]);
  console.log(`\n  Admin account created\n  ID:       ${adminEmail}\n  Password: use ADMIN_PASSWORD from your environment.\n`);

  if (process.env.SEED_DEMO !== 'true') return;
  Object.assign(R, {
    mgr: role('Manager', ['desk.manage']),
    rt: role('Resume Team', ['resume.work']),
    mm: role('Marketing Manager', ['profile.assign']),
    tl: role('Marketing TL', ['profile.assign_sr']),
    sr: role('SR', ['profile.own']),
  });
  // Optional sample team and candidates (start with SEED_DEMO=true). Sample users share the password Welcome@123.
  const pw = hashPassword('Welcome@123');
  const user = (name, email, r, to = null) => run('INSERT INTO users(name, email, pass, role_id, reports_to, created_at) VALUES(?,?,?,?,?,?)', [name, email, pw, r, to, now]);
  const d = '@netbounceplacement.com';
  const U = { admin: adminId };
  U.sachin = user('Sachin', 'sachin' + d, R.mgr);
  U.ankita = user('Ankita Desai', 'resume' + d, R.rt);
  U.rudra = user('Rudra', 'rudra' + d, R.mm);
  U.shilp = user('Shilp', 'shilp' + d, R.mm);
  U.mukesh = user('Mukesh', 'mukesh' + d, R.tl, U.rudra);
  U.shivam = user('Shivam Barot', 'shivam' + d, R.tl, U.shilp);
  U.aman = user('Aman', 'aman' + d, R.sr, U.mukesh);
  U.riya = user('Riya', 'riya' + d, R.sr, U.mukesh);
  U.karthik = user('Karthik', 'karthik' + d, R.sr, U.shivam);
  U.divya = user('Divya', 'divya' + d, R.sr, U.shivam);

  // A few demo candidates at different stages, so every dashboard has something to show.
  const cand = (name, phone, tech, by, at) => run('INSERT INTO candidates(name, phone, technology, created_by, created_at) VALUES(?,?,?,?,?)', [name, phone, tech, by, at]);
  const req = (c, by, at, extra = {}) => {
    const r = { type: 'new', tech_change: 0, special: '', team: null, status: 'unassigned', ...extra };
    return run(`INSERT INTO requests(candidate_id, type, raised_by, created_at, tech_change, special, team, status, assigned_by, assigned_at, mm_id, deadline_h, accepted_at, due_at, done_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [c, r.type, by, at, r.tech_change, r.special, r.team, r.status, r.assigned_by, r.assigned_at, r.mm_id, r.deadline_h, r.accepted_at, r.due_at, r.done_at]);
  };
  const ev = (c, rq, actor, action, detail, at) => run('INSERT INTO events(candidate_id, request_id, actor_id, action, detail, at) VALUES(?,?,?,?,?,?)', [c, rq, actor, action, detail, at]);

  let c = cand('Rohit Verma', '+91 98XXX XXX12', 'Java Full Stack', U.admin, now - 5 * H);
  let r = req(c, U.admin, now - 5 * H); ev(c, r, U.admin, 'Added', 'New lead with template and documents', now - 5 * H);

  c = cand('Priya Nair', '+91 97XXX XXX40', 'Data Engineer', U.admin, now - 30 * H);
  r = req(c, U.admin, now - 30 * H, { tech_change: 1, team: 'internal', status: 'accepted', assigned_by: U.sachin, assigned_at: now - 29 * H, deadline_h: 48, accepted_at: now - 29 * H, due_at: now + 19 * H });
  ev(c, r, U.admin, 'Added', 'New lead', now - 30 * H); ev(c, r, U.sachin, 'Sent', 'Internal team', now - 29 * H);

  c = cand('Arjun Mehta', '+91 99XXX XXX08', 'DevOps / AWS', U.admin, now - 60 * H);
  r = req(c, U.admin, now - 60 * H, { team: 'external', status: 'accepted', assigned_by: U.sachin, assigned_at: now - 58 * H, deadline_h: 48, accepted_at: now - 58 * H, due_at: now - 10 * H });
  ev(c, r, U.admin, 'Added', 'New lead', now - 60 * H); ev(c, r, U.sachin, 'Sent', 'External team', now - 58 * H);

  c = cand('Karan Singh', '+91 95XXX XXX31', '.NET Developer', U.admin, now - 8 * H);
  r = req(c, U.admin, now - 8 * H, { team: 'external', status: 'accepted', assigned_by: U.sachin, assigned_at: now - 7 * H, deadline_h: 48, accepted_at: now - 7 * H, due_at: now + 41 * H });
  ev(c, r, U.admin, 'Added', 'New lead', now - 8 * H); ev(c, r, U.sachin, 'Sent', 'External team', now - 7 * H);

  c = cand('Anita Rao', '+91 91XXX XXX02', 'Python Developer', U.admin, now - 22 * H);
  r = req(c, U.admin, now - 22 * H, { team: 'internal', status: 'accepted', assigned_by: U.sachin, assigned_at: now - 21 * H, deadline_h: 48, accepted_at: now - 21 * H, due_at: now + 27 * H });
  ev(c, r, U.admin, 'Added', 'New lead', now - 22 * H); ev(c, r, U.sachin, 'Sent', 'Internal team', now - 21 * H);

  c = cand('Neha Joshi', '+91 94XXX XXX55', 'QA Automation', U.admin, now - 80 * H);
  r = req(c, U.admin, now - 80 * H, { team: 'internal', status: 'done', assigned_by: U.sachin, assigned_at: now - 79 * H, deadline_h: 48, accepted_at: now - 79 * H, due_at: now - 31 * H, done_at: now - 26 * H });
  run('UPDATE candidates SET version=1 WHERE id=?', [c]);
  ev(c, r, U.admin, 'Added', 'New lead', now - 80 * H); ev(c, r, U.sachin, 'Sent', 'Internal team', now - 79 * H); ev(c, r, U.ankita, 'Done', 'Resume v1 uploaded', now - 26 * H);

  c = cand('Meera Iyer', '+91 93XXX XXX21', 'Business Analyst', U.admin, now - 120 * H);
  r = req(c, U.admin, now - 120 * H, { team: 'internal', status: 'done', assigned_by: U.sachin, assigned_at: now - 119 * H, deadline_h: 48, accepted_at: now - 119 * H, due_at: now - 71 * H, done_at: now - 90 * H });
  run('UPDATE candidates SET mm_id=?, tl_id=?, sr_id=?, profile_at=?, sr_at=?, version=1 WHERE id=?', [U.rudra, U.mukesh, U.aman, now - 90 * H, now - 85 * H, c]);
  ev(c, r, U.admin, 'Added', 'New lead', now - 120 * H); ev(c, r, U.sachin, 'Sent', 'Internal team, for Rudra', now - 119 * H); ev(c, r, U.ankita, 'Done', 'Resume v1 uploaded', now - 90 * H); ev(c, null, U.mukesh, 'Given to SR', 'Aman', now - 85 * H);
  // Aman asked for a change on this profile; the resume desk is now 3 h past the 48 h deadline.
  r = req(c, U.aman, now - 52 * H, { type: 'change', special: 'Add the recent banking project', team: 'internal', status: 'accepted', assigned_by: U.sachin, assigned_at: now - 51 * H, mm_id: U.rudra, deadline_h: 48, accepted_at: now - 51 * H, due_at: now - 3 * H });
  ev(c, r, U.aman, 'Change requested', 'Add the recent banking project', now - 52 * H); ev(c, r, U.sachin, 'Sent', 'Internal team, for Rudra', now - 51 * H);
}

async function open() {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const SQL = await initSqlJs();
  db = fs.existsSync(DB_FILE) ? new SQL.Database(fs.readFileSync(DB_FILE)) : new SQL.Database();
  migrate();
  seed();
  flush();
  module.exports.ready = true;
}

module.exports = { open, all, get, run, flush, settings, setSetting, hashPassword, verifyPassword, PERMS, UPLOAD_DIR, DATA_DIR, DB_FILE };
