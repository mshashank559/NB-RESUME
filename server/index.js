const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const express = require('express');
const multer = require('multer');
const db = require('./db');

const H = 3600e3;
const RESUME_DEADLINE_H = 48;
const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '1mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 12 },
});
const maybeUpload = (mw) => (req, res, next) => (req.is('application/json') ? next() : mw(req, res, next));

// ---------- helpers ----------
// Unwrap a Supabase PostgREST promise into data (throws on error).
const q = (promise) => promise.then(({ data, error }) => { if (error) throw error; return data; });
const parsePerms = (v) => (Array.isArray(v) ? v : JSON.parse(v || '[]'));

class Fail extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new Fail(status, msg); };
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const CHAT_API_PATH = /^\/api\/(chats|messages|notifications)(?:\/|$)/;
const isChatApi = (req) => CHAT_API_PATH.test(req.path || req.url || '');
// Reuse the existing NBChats Realtime channel for non-chat writes. Chat writes
// already use table-level Realtime events and must not wait for this broadcast.
async function broadcast() {
  let timer;
  try {
    await Promise.race([
      db.supabase.channel('nb-chats').httpSend('state-changed', { at: Date.now() }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Realtime broadcast timed out')), 1000);
      }),
    ]);
  } catch (e) {
    // A Realtime outage must not undo a successful database write; polling remains a fallback.
    console.error('Realtime state broadcast failed:', e.message);
  } finally {
    clearTimeout(timer);
  }
}
const wrap = (fn) => async (req, res) => {
  try {
    const out = await fn(req, res);
    if (WRITE_METHODS.has(req.method) && !isChatApi(req) && res.statusCode >= 200 && res.statusCode < 400) await broadcast();
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (e) {
    if (e instanceof Fail) return res.status(e.status).json({ error: e.message });
    console.error(e);
    if (!res.headersSent) res.status(500).json({ error: 'Something went wrong on the server.' });
  }
};
function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
async function userRow(id) {
  const u = await q(db.supabase.from('users').select('*, roles(name, permissions)').eq('id', id).maybeSingle());
  if (u) {
    u.role = u.roles ? u.roles.name : null;
    u.perms = u.roles ? parsePerms(u.roles.permissions) : [];
    delete u.roles;
  }
  return u;
}
async function auth(req, res, next) {
  try {
    const token = cookies(req).rt_session;
    // one round-trip: session + user + role joined
    const s = token ? await q(db.supabase.from('sessions').select('*, users(*, roles(name, permissions))').eq('token', token).maybeSingle()) : null;
    let u = null;
    if (s && s.users) {
      u = s.users;
      u.role = u.roles ? u.roles.name : null;
      u.perms = u.roles ? parsePerms(u.roles.permissions) : [];
      delete u.roles;
    }
    if (!u || !u.active || Date.now() - s.created_at > 7 * 24 * H) return res.status(401).json({ error: 'Please sign in.' });
    req.user = u; req.session = s;
    next();
  } catch (e) { next(e); }
}
const can = (u, p) => u.perms.includes('admin.all') || u.perms.includes(p);
const need = (u, p) => { if (!can(u, p)) fail(403, 'Your role does not allow this.'); };
const log = (cand, reqId, actor, action, detail) =>
  q(db.supabase.from('events').insert({ candidate_id: cand, request_id: reqId, actor_id: actor, action, detail, at: Date.now() }));
async function nameOf(id) {
  if (!id) return null;
  const u = await q(db.supabase.from('users').select('name').eq('id', id).maybeSingle());
  return (u && u.name) || 'Removed user';
}
async function saveFile(f, candId, reqId, kind, label, version, by, docKey = null) {
  const stored = f.stored || await db.uploadFile(f.buffer, f.originalname, f.mimetype);
  const name = f.originalname || f.name || 'file';
  return q(db.supabase.from('files').insert({
    candidate_id: candId, request_id: reqId, kind, label, name,
    stored, size: Number(f.size) || 0, version, by, at: Date.now(), doc_key: docKey,
  }));
}
function validUploaded(u) {
  if (!u || typeof u !== 'object') return null;
  const stored = String(u.stored || '').trim();
  const name = String(u.name || '').trim();
  const size = Number(u.size);
  if (!/^[a-f0-9]{24}(\.[a-zA-Z0-9._-]{1,9})?$/.test(stored) || !name || !(size > 0 && size <= 20 * 1024 * 1024)) return null;
  return { stored, name, size };
}
const pick = (files, name) => (files || []).find((f) => f.fieldname === name);

// ---------- derived state ----------
// One bulk decision for every restricted-document check in /api/state.
// Single-file downloads use canSeeRestricted() below.
async function restrictedCandidateIds(u, candidates) {
  if (can(u, 'admin.all') || can(u, 'desk.manage')) return new Set(candidates.map((c) => c.id));
  const allowed = new Set();
  const needsSales = can(u, 'candidate.create') && candidates.some((c) => c.mm_id !== u.id);
  const reports = needsSales ? await q(db.supabase.from('users').select('id').eq('reports_to', u.id)) : [];
  const salesTeam = new Set([u.id, ...reports.map((x) => x.id)]);
  for (const c of candidates) {
    if (c.mm_id && c.mm_id === u.id) allowed.add(c.id);
    else if (needsSales && salesTeam.has(c.created_by)) allowed.add(c.id);
  }
  return allowed;
}
async function canSeeRestricted(u, c) {
  return (await restrictedCandidateIds(u, [c])).has(c.id);
}
function isRestrictedDocument(file, S) {
  if (file.kind !== 'doc') return false;
  if (!file.doc_key) return true;
  const doc = S.documents.find((item) => item.key === file.doc_key);
  return !doc || doc.restricted;
}
async function buildCandidate(c, S, now, names, roles, u, data, restrictedOk) {
  const candidate = { ...c };
  delete candidate.checklist;
  const displayName = (id) => id ? names[id] || 'Removed user' : null;
  const hideSalesName = can(u, 'resume.work') && !can(u, 'desk.manage') && !can(u, 'admin.all');
  // data = preloaded { requests, files, events } for this candidate (batch path in /api/state)
  const [reqRows, fileRows, eventRows] = data ? [data.requests, data.files, data.events] : await Promise.all([
    q(db.supabase.from('requests').select('*').eq('candidate_id', c.id).order('id')),
    q(db.supabase.from('files').select('id, request_id, kind, label, name, size, version, at, doc_key').eq('candidate_id', c.id).order('id')),
    q(db.supabase.from('events').select('id, action, detail, at, actor_id').eq('candidate_id', c.id).order('at').order('id')),
  ]);
  const reqs = reqRows.map((r) => ({
    ...r,
    state: r.status,
    raised_by_name: hideSalesName ? 'Hidden' : displayName(r.raised_by),
    mm_name: displayName(r.mm_id),
    assignee_name: displayName(r.assignee_id),
  }));
  const cur = reqs[reqs.length - 1] || null;
  const open = cur && cur.status !== 'done' ? cur : null;
  const waiting_marketing = !c.mm_id && !!cur && cur.status === 'done';
  let profile_status = null;
  if (c.mm_id) profile_status = open && open.type === 'change' ? 'change' : !c.sr_id ? 'needs_sr' : 'with_sr';
  const restrictedOkNow = restrictedOk !== undefined ? restrictedOk : await canSeeRestricted(u, c);
  return {
    ...candidate, waiting_marketing, marketing_wait_ms: waiting_marketing ? now - cur.done_at : null,
    created_by_name: hideSalesName ? 'Hidden' : displayName(c.created_by), mm_name: displayName(c.mm_id), tl_name: displayName(c.tl_id), sr_name: displayName(c.sr_id),
    requests: reqs, current: cur, open_request: open,
    status: !cur ? 'unassigned' : cur.status,
    profile_status,
    files: fileRows.filter((f) => !isRestrictedDocument(f, S) || restrictedOkNow),
    events: eventRows.map((e) => ({
      ...e,
      actor_name: hideSalesName && ['Added', 'Change requested'].includes(e.action) ? 'Hidden' : displayName(e.actor_id),
      actor_role: roles[e.actor_id],
    })),
  };
}
async function visibleCandidates(u) {
  const all = await q(db.supabase.from('candidates').select('*').order('created_at', { ascending: false }));
  if (can(u, 'desk.manage')) return all;
  const [reports, internalRows] = await Promise.all([
    q(db.supabase.from('users').select('id').eq('reports_to', u.id)),
    q(db.supabase.from('requests').select('candidate_id').eq('team', 'internal').eq('assignee_id', u.id)),
  ]);
  const team = new Set([u.id, ...reports.map((x) => x.id)]);
  // Data isolation: an Internal resume team member only sees profiles assigned to them.
  // Other internal members cannot see the profile, its notes or its files.
  const internal = new Set(internalRows.map((x) => x.candidate_id));
  return all.filter((c) =>
    (u.perms.includes('candidate.create') && team.has(c.created_by)) ||
    (u.perms.includes('resume.work') && internal.has(c.id)) ||
    (u.perms.includes('profile.assign') && c.mm_id === u.id) ||
    (u.perms.includes('profile.assign_sr') && c.tl_id === u.id) ||
    (u.perms.includes('profile.own') && c.sr_id === u.id));
}
let dirCache = { at: 0, data: null };
function invalidateDirectory() { dirCache.data = null; }
async function directory() {
  if (dirCache.data && Date.now() - dirCache.at < 5000) return dirCache.data;
  const rows = await q(db.supabase.from('users').select('id, name, email, avatar_url, reports_to, active, role_id, roles(name, permissions)').order('name'));
  dirCache = { at: Date.now(), data: rows.map((u) => ({ id: u.id, name: u.name, email: u.email, avatar_url: u.avatar_url || null, reports_to: u.reports_to, active: !!u.active, role: u.roles ? u.roles.name : null, perms: u.roles ? parsePerms(u.roles.permissions) : [] })) };
  return dirCache.data;
}
const publicMe = (u) => ({ id: u.id, name: u.name, email: u.email, avatar_url: u.avatar_url || null, role: u.role, perms: u.perms, reports_to: u.reports_to });

// ---------- auth ----------
app.post('/api/login', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const u = await q(db.supabase.from('users').select('*, roles(name, permissions)').ilike('email', email).maybeSingle());
  const perms = u && u.roles ? parsePerms(u.roles.permissions) : [];
  // External team members are recorded by the Manager; they never sign in.
  const externalOnly = !!u && perms.length > 0 && perms.every((p) => p === 'resume.external');
  const passwordOk = u && u.active && db.verifyPassword(String(req.body.password || ''), u.pass);
  if (externalOnly && passwordOk) fail(403, "External team members don't sign in. The Manager records your work.");
  const ok = passwordOk && !externalOnly;
  const agent = String(req.headers['user-agent'] || '').slice(0, 300);
  const loginRow = await q(db.supabase.from('logins').insert({
    user_id: u ? u.id : null, email, success: ok ? 1 : 0,
    reason: ok ? null : !u ? 'Unknown ID' : !u.active ? 'Inactive user' : 'Wrong password',
    ip: req.ip, agent, at: Date.now(),
  }).select('id').single());
  if (!ok) fail(401, 'That ID and password do not match.');
  const token = crypto.randomBytes(32).toString('hex');
  await q(db.supabase.from('sessions').insert({ token, user_id: u.id, login_id: loginRow.id, created_at: Date.now() }));
  res.setHeader('Set-Cookie', `rt_session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${7 * 24 * 3600}`);
  return publicMe(await userRow(u.id));
}));
app.use('/api', auth);
app.post('/api/logout', wrap(async (req, res) => {
  await Promise.all([
    q(db.supabase.from('logins').update({ logout_at: Date.now() }).eq('id', req.session.login_id)),
    q(db.supabase.from('sessions').delete().eq('token', req.session.token)),
  ]);
  res.setHeader('Set-Cookie', 'rt_session=; HttpOnly; Path=/; Max-Age=0');
  return { ok: true };
}));
app.get('/api/me', wrap((req) => ({ ...publicMe(req.user), allPerms: db.PERMS })));

let messagePreviewsRpcMissing = false;
async function messagePreviews(ids) {
  if (!messagePreviewsRpcMissing) {
    try {
      return (await q(db.supabase.rpc('get_message_previews', { message_ids: ids }))) || [];
    } catch (error) {
      messagePreviewsRpcMissing = true;
      console.warn('Message preview RPC unavailable; using fallback:', error.message);
    }
  }
  return q(db.supabase.from('messages').select('id, body').in('id', ids));
}
async function notificationState(u, dir) {
  const notifRows = await q(db.supabase.from('notifications').select('*').eq('user_id', u.id).is('read_at', null).order('id', { ascending: false }).limit(30));
  const msgIds = [...new Set(notifRows.map((n) => n.message_id).filter(Boolean))];
  const chatIds = [...new Set(notifRows.map((n) => n.chat_id).filter(Boolean))];
  const [msgRows, chatRows] = await Promise.all([
    msgIds.length ? messagePreviews(msgIds) : [],
    chatIds.length ? q(db.supabase.from('chats').select('id, name').in('id', chatIds)) : [],
  ]);
  const chatNames = new Map(chatRows.map((c) => [c.id, c.name]));
  return notifRows.map((n) => {
    const msg = msgRows.find((m) => m.id === n.message_id);
    const groupAdd = msg && typeof msg.body === 'string' && msg.body.startsWith('Group created by ');
    return {
      ...n,
      actor_name: (dir.find((x) => x.id === n.actor_id) || {}).name || 'Someone',
      chat_name: chatNames.get(n.chat_id) || null,
      preview: groupAdd ? `You were added to group ${chatNames.get(n.chat_id) || 'the group'}` : (msg && msg.body ? msg.body.slice(0, 200) : ''),
    };
  });
}

// ---------- state ----------
app.get('/api/state', wrap(async (req) => {
  const u = req.user; const now = Date.now(); const S = db.settings();
  const [dir, visible] = await Promise.all([directory(), visibleCandidates(u)]);
  const names = Object.fromEntries(dir.map((x) => [x.id, x.name]));
  const roles = Object.fromEntries(dir.map((x) => [x.id, x.role]));
  // Batch every candidate's requests/files/events in 3 queries instead of one set per candidate.
  const ids = visible.map((c) => c.id);
  const [reqRows, fileRows, eventRows, restricted] = ids.length ? await Promise.all([
    q(db.supabase.from('requests').select('*').in('candidate_id', ids).order('id')),
    q(db.supabase.from('files').select('id, candidate_id, request_id, kind, label, name, size, version, at, doc_key').in('candidate_id', ids).order('id')),
    q(db.supabase.from('events').select('id, candidate_id, action, detail, at, actor_id').in('candidate_id', ids).order('at').order('id')),
    restrictedCandidateIds(u, visible),
  ]) : [[], [], [], new Set()];
  const groupByCand = (rows) => {
    const map = new Map();
    for (const row of rows) { if (!map.has(row.candidate_id)) map.set(row.candidate_id, []); map.get(row.candidate_id).push(row); }
    return map;
  };
  const reqs = groupByCand(reqRows); const files = groupByCand(fileRows); const events = groupByCand(eventRows);
  const out = { now, settings: S, users: dir, realtime: { url: db.SUPABASE_URL, key: db.SUPABASE_PUBLISHABLE_KEY }, candidates: await Promise.all(visible.map((c) => buildCandidate(c, S, now, names, roles, u,
    { requests: reqs.get(c.id) || [], files: files.get(c.id) || [], events: events.get(c.id) || [] }, restricted.has(c.id)))) };
  if (can(u, 'admin.all')) {
    const [roleRows, userRows, adminUsers, logins, sessions] = await Promise.all([
      q(db.supabase.from('roles').select('*').order('id')),
      q(db.supabase.from('users').select('id, role_id')),
      q(db.supabase.from('users').select('id, name, email, role_id, reports_to, active, created_at').order('name')),
      q(db.supabase.from('logins').select('*').order('at', { ascending: false }).limit(500)),
      q(db.supabase.from('sessions').select('user_id')),
    ]);
    out.roles = roleRows.map((r) => ({ ...r, permissions: parsePerms(r.permissions), users: userRows.filter((x) => x.role_id === r.id).length }));
    out.adminUsers = adminUsers;
    out.logins = logins.map((l) => ({ ...l, name: names[l.user_id] || null }));
    out.online = [...new Set(sessions.map((x) => x.user_id))];
  }
  out.notifications = await notificationState(u, dir);
  return out;
}));
app.get('/api/notifications', wrap(async (req) => ({
  notifications: await notificationState(req.user, await directory()),
})));

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xEDB88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});
function zipFiles(files) {
  const locals = []; const central = []; let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const crc32 = (data) => {
    let crc = 0xFFFFFFFF;
    for (const byte of data) crc = crcTable[(crc ^ byte) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  };
  for (const [name, content] of Object.entries(files)) {
    const filename = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const compressed = zlib.deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30 + filename.length);
    local.writeUInt32LE(0x04034B50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    local.writeUInt16LE(0, 28);
    filename.copy(local, 30);
    locals.push(local, compressed);

    const directory = Buffer.alloc(46 + filename.length);
    directory.writeUInt32LE(0x02014B50, 0);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(0x0800, 8);
    directory.writeUInt16LE(8, 10);
    directory.writeUInt16LE(dosTime, 12);
    directory.writeUInt16LE(dosDate, 14);
    directory.writeUInt32LE(crc, 16);
    directory.writeUInt32LE(compressed.length, 20);
    directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(filename.length, 28);
    directory.writeUInt16LE(0, 30);
    directory.writeUInt16LE(0, 32);
    directory.writeUInt16LE(0, 34);
    directory.writeUInt16LE(0, 36);
    directory.writeUInt32LE(offset, 42);
    filename.copy(directory, 46);
    central.push(directory);
    offset += local.length + compressed.length;
  }
  const centralSize = central.reduce((size, item) => size + item.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054B50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, ...central, end]);
}
function candidatesXlsx(rows) {
  const headers = Object.keys(rows[0]);
  const columnName = (index) => {
    let name = '';
    for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
    return name;
  };
  const xml = (value) => String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[char]));
  const cell = (value, reference, header) => {
    if (value instanceof Date) {
      const local = Date.UTC(value.getFullYear(), value.getMonth(), value.getDate(), value.getHours(), value.getMinutes(), value.getSeconds());
      return `<c r="${reference}" s="1"><v>${local / 86400000 + 25569}</v></c>`;
    }
    if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${reference}"><v>${value}</v></c>`;
    return `<c r="${reference}" s="${header ? 2 : 0}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
  };
  const allRows = [headers, ...rows.map((row) => headers.map((header) => row[header]))];
  const sheetRows = allRows.map((row, rowIndex) => `<row r="${rowIndex + 1}">${row.map((value, colIndex) => cell(value, `${columnName(colIndex)}${rowIndex + 1}`, rowIndex === 0)).join('')}</row>`).join('');
  const lastColumn = columnName(headers.length - 1);
  const columns = headers.map((header, index) => {
    const width = Math.min(42, Math.max(12, header.length, ...rows.map((row) => String(row[header] ?? '').length)) + 2);
    return `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`;
  }).join('');
  return zipFiles({
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Candidates" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="22" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${columns}</cols><sheetData>${sheetRows}</sheetData><autoFilter ref="A1:${lastColumn}${allRows.length}"/></worksheet>`,
  });
}
function candidateExportRows(candidates) {
  const statusLabels = { unassigned: 'Unassigned', sent: 'Sent', accepted: 'Accepted', done: 'Done' };
  const asDate = (value) => value ? new Date(value) : null;
  return candidates.map((c) => ({
    Candidate: c.name,
    Phone: c.phone,
    Technology: c.technology,
    'Added by': c.created_by_name || '',
    Added: asDate(c.created_at),
    Status: statusLabels[c.status] || c.status,
    Team: c.current && c.current.team || '',
    'Deadline (hours)': c.current && c.current.deadline_h || '',
    Due: asDate(c.current && c.current.due_at),
    'Marketing Manager': c.mm_name || '',
    TL: c.tl_name || '',
    SR: c.sr_name || '',
  }));
}
function candidatesPdf(rows) {
  const PDFDocument = require('pdfkit'); // lazy: keeps cold starts fast
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.font('Helvetica-Bold').fontSize(18).text('Resume Tracker · Candidate Export');
    doc.moveDown(0.4).font('Helvetica').fontSize(9).fillColor('#56607e').text(`Exported ${new Date().toLocaleString('en-IN')}`);
    doc.moveDown(1).fillColor('#0b1236');
    const textValue = (value) => value instanceof Date ? value.toLocaleString('en-IN') : String(value || '-');
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    for (const row of rows) {
      const heading = `${textValue(row.Candidate)} · ${textValue(row.Phone)}`;
      const details = [
        `Technology: ${textValue(row.Technology)} · Added by: ${textValue(row['Added by'])}`,
        `Added: ${textValue(row.Added)} · Status: ${textValue(row.Status)} · Team: ${textValue(row.Team)}`,
        `Deadline: ${textValue(row['Deadline (hours)'])} h · Due: ${textValue(row.Due)}`,
        `Marketing Manager: ${textValue(row['Marketing Manager'])} · TL: ${textValue(row.TL)} · SR: ${textValue(row.SR)}`,
      ].join('\n');
      const height = doc.heightOfString(heading, { width, font: 'Helvetica-Bold', fontSize: 10 })
        + doc.heightOfString(details, { width, font: 'Helvetica', fontSize: 8, lineGap: 2 }) + 16;
      if (doc.y + height > doc.page.height - doc.page.margins.bottom) doc.addPage();
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#0b1236').text(heading, { width });
      doc.font('Helvetica').fontSize(8).fillColor('#3b4566').text(details, { width, lineGap: 2 });
      doc.moveDown(0.6);
    }
    doc.end();
  });
}
app.post('/api/exports/candidates', async (req, res) => {
  try {
    const u = req.user;
    if (!can(u, 'profile.assign') && !can(u, 'profile.assign_sr')) fail(403, 'Only Admin, Marketing Manager and Marketing TL can export candidate data.');
    const { ids, format } = req.body || {};
    if (!Array.isArray(ids) || !ids.length || ids.length > 10000
      || ids.some((id) => !Number.isSafeInteger(id) || id < 1)
      || new Set(ids).size !== ids.length) fail(400, 'Choose a non-empty filtered list to export.');
    if (!['xlsx', 'pdf'].includes(format)) fail(400, 'Choose Excel or PDF format.');
    const visible = new Map((await visibleCandidates(u)).map((c) => [c.id, c]));
    if (ids.some((id) => !visible.has(id))) fail(403, 'Some selected candidates are not available to your role.');
    const dir = await directory();
    const names = Object.fromEntries(dir.map((person) => [person.id, person.name]));
    const roles = Object.fromEntries(dir.map((person) => [person.id, person.role]));
    const candidates = [];
    for (const id of ids) candidates.push(await buildCandidate(visible.get(id), db.settings(), Date.now(), names, roles, u));
    const rows = candidateExportRows(candidates);
    const filename = `resume-tracker-candidates-${new Date().toISOString().slice(0, 10)}`;
    if (format === 'xlsx') {
      return res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .attachment(`${filename}.xlsx`).send(candidatesXlsx(rows));
    }
    const buffer = await candidatesPdf(rows);
    return res.type('application/pdf').attachment(`${filename}.pdf`).send(buffer);
  } catch (error) {
    if (error instanceof Fail) return res.status(error.status).json({ error: error.message });
    console.error(error);
    return res.status(500).json({ error: 'Could not export candidate data.' });
  }
});

// ---------- direct storage uploads ----------
app.post('/api/uploads/sign', wrap(async (req) => {
  const files = req.body && req.body.files;
  if (!Array.isArray(files) || !files.length || files.length > 12) fail(400, 'Choose between 1 and 12 files.');
  const uploads = [];
  for (const f of files) {
    const size = Number(f && f.size);
    if (!(size > 0 && size <= 20 * 1024 * 1024)) fail(400, 'Each file must be under 20 MB.');
    const signed = await db.createSignedUpload(String((f && f.name) || 'file'));
    uploads.push({ field: String((f && f.field) || ''), ...signed });
  }
  return { uploads };
}));

// ---------- sales: add candidate ----------
app.post('/api/candidates', maybeUpload(upload.any()), wrap(async (req) => {
  const u = req.user; need(u, 'candidate.create');
  const S = db.settings(); const b = req.body || {};
  for (const k of ['name', 'phone', 'technology']) if (!String(b[k] || '').trim()) fail(400, 'Please fill in name, contact number and technology.');
  const uploadedMap = b.uploads && typeof b.uploads === 'object' ? b.uploads : null;
  const docs = S.documents.map((doc) => ({
    ...doc,
    file: uploadedMap ? validUploaded(uploadedMap[`doc_${doc.key}`]) : pick(req.files, `doc_${doc.key}`),
  }));
  const missingDoc = docs.find((doc) => doc.required && !doc.file);
  if (missingDoc) fail(400, `Please attach ${missingDoc.label}.`);
  const now = Date.now();
  const c = await q(db.supabase.from('candidates').insert({
    name: b.name.trim(), phone: b.phone.trim(), technology: b.technology.trim(), created_by: u.id, created_at: now,
  }).select('id').single());
  const r = await q(db.supabase.from('requests').insert({
    candidate_id: c.id, type: 'new', raised_by: u.id, created_at: now, tech_change: 0, special: b.special || '', status: 'unassigned',
  }).select('id').single());
  for (const doc of docs.filter((doc) => doc.file)) await saveFile(doc.file, c.id, r.id, 'doc', doc.label, 0, u.id, doc.key);
  await log(c.id, r.id, u.id, 'Added', 'New lead with template and documents');
  return { id: c.id };
}));

// ---------- resume desk ----------
async function loadReq(id) {
  const r = await q(db.supabase.from('requests').select('*').eq('id', id).maybeSingle());
  if (!r) fail(404, 'Request not found.');
  return r;
}
function canWork(u, r) {
  // Manager/Admin can record External work and upload any resume.
  if (can(u, 'desk.manage')) return true;
  // Internal uploads: only the person this request is assigned to.
  return can(u, 'resume.work') && r.assignee_id === u.id;
}

// Admin / CV Manager only: permanently delete a profile and everything attached to it.
app.delete('/api/candidates/:id', wrap(async (req) => {
  const u = req.user;
  if (!can(u, 'desk.manage') && !can(u, 'admin.all')) fail(403, 'Only Admin or the CV Manager can delete a profile.');
  const c = await q(db.supabase.from('candidates').select('id, name').eq('id', req.params.id).maybeSingle());
  if (!c) fail(404, 'Profile not found.');
  const fileRows = await q(db.supabase.from('files').select('stored').eq('candidate_id', c.id));
  // children first so foreign keys stay satisfied
  await q(db.supabase.from('events').delete().eq('candidate_id', c.id));
  await q(db.supabase.from('files').delete().eq('candidate_id', c.id));
  await q(db.supabase.from('requests').delete().eq('candidate_id', c.id));
  await q(db.supabase.from('candidates').delete().eq('id', c.id));
  try {
    await db.deleteFiles(fileRows.map((f) => f.stored));
  } catch (e) {
    // DB rows are already gone; log orphaned storage objects for Admin to clean up.
    console.error(`Storage cleanup failed for deleted candidate ${c.id}: ${e.message}`);
  }
  return { ok: true };
}));
app.post('/api/requests/:id/assign', wrap(async (req) => {
  const u = req.user; need(u, 'desk.manage');
  const r = await loadReq(req.params.id);
  if (r.status === 'done') fail(400, 'This request is already done.');
  const team = req.body.team;
  if (!['internal', 'external'].includes(team)) fail(400, 'Choose Internal or External.');
  const assigneeId = Number(req.body.assignee_id);
  if (!assigneeId) fail(400, 'Choose a team member.');
  const person = await q(db.supabase.from('users').select('id, name, active, roles(name, permissions)').eq('id', assigneeId).maybeSingle());
  if (!person || !person.active) fail(400, 'Choose an active team member.');
  const perms = person.roles ? parsePerms(person.roles.permissions) : [];
  if (team === 'internal' && !perms.includes('resume.work')) fail(400, 'Internal assignments need a user with Resume team access.');
  if (team === 'external' && !perms.includes('resume.external')) fail(400, 'External assignments need a user with the External resume team permission.');
  const now = Date.now();
  const label = `${team === 'internal' ? 'Internal' : 'External'} · ${person.name}`;
  if (r.status === 'unassigned') {
    await q(db.supabase.from('requests').update({
      team, assignee_id: person.id, status: 'accepted', assigned_by: u.id, assigned_at: now,
      deadline_h: RESUME_DEADLINE_H, accepted_at: now, due_at: now + RESUME_DEADLINE_H * H,
      mm_id: r.type === 'change' ? r.mm_id : null,
    }).eq('id', r.id));
    await log(r.candidate_id, r.id, u.id, 'Sent', label);
  } else {
    // Reassign an open request to another person; the deadline is not restarted.
    await q(db.supabase.from('requests').update({ team, assignee_id: person.id }).eq('id', r.id));
    await log(r.candidate_id, r.id, u.id, 'Reassigned', label);
  }
  return { ok: true };
}));
app.post('/api/requests/:id/done', maybeUpload(upload.single('resume')), wrap(async (req) => {
  const u = req.user; const r = await loadReq(req.params.id);
  if (!canWork(u, r)) fail(403, 'Your role does not allow this.');
  if (r.status !== 'accepted') fail(400, 'The request must be assigned before the final resume can be uploaded.');
  const file = validUploaded(req.body && req.body.uploaded) || req.file;
  if (!file) fail(400, 'Please upload the final resume.');
  const now = Date.now();
  const cand = await q(db.supabase.from('candidates').select('*').eq('id', r.candidate_id).single());
  const version = cand.version + 1;
  await q(db.supabase.from('requests').update({ status: 'done', done_at: now }).eq('id', r.id));
  await q(db.supabase.from('candidates').update({ version }).eq('id', cand.id));
  await saveFile(file, cand.id, r.id, 'final', 'Resume v' + version, version, u.id);
  await log(cand.id, r.id, u.id, 'Done', `Resume v${version} uploaded${cand.mm_id ? ` · sent back to ${await nameOf(cand.mm_id)}` : ''}`);
  return { ok: true };
}));
app.post('/api/candidates/:id/marketing', wrap(async (req) => {
  const u = req.user; need(u, 'desk.manage');
  const c = await q(db.supabase.from('candidates').select('*').eq('id', req.params.id).maybeSingle());
  if (!c) fail(404, 'Candidate not found.');
  if (c.mm_id) fail(400, 'This candidate already has a marketing team.');
  const latest = await q(db.supabase.from('requests').select('*').eq('candidate_id', c.id).order('id', { ascending: false }).limit(1).maybeSingle());
  if (!latest || latest.status !== 'done') fail(400, 'The latest resume request must be done first.');
  const people = await directory();
  const mm = people.find((person) => person.id === Number(req.body.mm_id) && person.active && person.perms.includes('profile.assign'));
  if (!mm) fail(400, 'Choose an active Marketing Manager.');
  const tls = people.filter((person) => person.active && person.reports_to === mm.id && person.perms.includes('profile.assign_sr'));
  const assignedTl = tls.length === 1 ? tls[0] : null;
  const now = Date.now();
  await q(db.supabase.from('candidates').update({ mm_id: mm.id, profile_at: now, tl_id: assignedTl ? assignedTl.id : null, sr_id: null, sr_at: null }).eq('id', c.id));
  await log(c.id, latest.id, u.id, 'Sent to marketing', mm.name);
  if (assignedTl) await log(c.id, latest.id, u.id, 'Given to TL', `${assignedTl.name} · automatically assigned on handoff`);
  return { ok: true, assigned_tl: assignedTl ? assignedTl.name : null };
}));

// ---------- marketing ----------
app.post('/api/candidates/:id/assign', wrap(async (req) => {
  const u = req.user;
  const c = await q(db.supabase.from('candidates').select('*').eq('id', req.params.id).maybeSingle());
  if (!c || !c.mm_id) fail(404, 'Profile not found.');
  const dir = await directory(); const target = dir.find((x) => x.id === Number(req.body.user_id) && x.active);
  if (!target) fail(400, 'Choose a person.');
  const isAdmin = can(u, 'admin.all');
  const byMM = u.perms.includes('profile.assign') && c.mm_id === u.id;
  const byTL = u.perms.includes('profile.assign_sr') && c.tl_id === u.id;
  if (!isAdmin && !byMM && !byTL) fail(403, 'This profile is not yours to assign.');
  const now = Date.now();
  if (target.perms.includes('profile.assign_sr')) {
    if (!isAdmin && !(byMM && target.reports_to === u.id)) fail(400, 'You can only choose a TL from your own team.');
    await q(db.supabase.from('candidates').update({ tl_id: target.id, sr_id: null, sr_at: null }).eq('id', c.id));
    await log(c.id, null, u.id, 'Given to TL', target.name);
  } else if (target.perms.includes('profile.own')) {
    const tl = dir.find((x) => x.id === target.reports_to);
    const ok = isAdmin || (byTL && target.reports_to === u.id) || (byMM && (target.reports_to === u.id || (tl && tl.reports_to === u.id)));
    if (!ok) fail(400, 'You can only choose an SR from your own team.');
    await q(db.supabase.from('candidates').update({
      sr_id: target.id, sr_at: now, tl_id: tl && tl.perms.includes('profile.assign_sr') ? tl.id : c.tl_id,
    }).eq('id', c.id));
    await log(c.id, null, u.id, 'Given to SR', target.name);
  } else fail(400, 'Choose a TL or an SR.');
  return { ok: true };
}));
app.post('/api/candidates/:id/change', maybeUpload(upload.single('resume')), wrap(async (req) => {
  const u = req.user;
  const c = await q(db.supabase.from('candidates').select('*').eq('id', req.params.id).maybeSingle());
  if (!c || !c.mm_id) fail(404, 'Profile not found.');
  const mine = can(u, 'admin.all') || c.sr_id === u.id || c.tl_id === u.id || c.mm_id === u.id;
  if (!mine) fail(403, 'This profile is not yours.');
  const open = await q(db.supabase.from('requests').select('id').eq('candidate_id', c.id).neq('status', 'done').maybeSingle());
  if (open) fail(400, 'There is already an open request for this profile.');
  const file = validUploaded(req.body && req.body.uploaded) || req.file;
  if (!file) fail(400, 'Please attach the latest resume.');
  const b = req.body; const now = Date.now();
  const name = String(b.name || '').trim();
  const phone = String(b.phone || '').trim();
  const technology = String(b.technology || '').trim();
  if (!name || !phone || !technology) fail(400, 'Please fill in candidate name, contact number and technology.');
  if (name !== c.name) fail(400, 'Refresh the profile before raising a change request.');
  if (!['yes', 'no'].includes(String(b.tech_change || ''))) fail(400, 'Choose Yes or No for Technology Change.');
  await q(db.supabase.from('candidates').update({ phone, technology }).eq('id', c.id));
  const r = await q(db.supabase.from('requests').insert({
    candidate_id: c.id, type: 'change', raised_by: u.id, created_at: now,
    tech_change: b.tech_change === 'yes' ? 1 : 0, special: b.special || '', status: 'unassigned', mm_id: c.mm_id,
  }).select('id').single());
  await saveFile(file, c.id, r.id, 'input', 'Latest resume', c.version, u.id);
  await log(c.id, r.id, u.id, 'Change requested', b.special ? String(b.special).slice(0, 140) : 'Resume change');
  return { id: r.id };
}));

// ---------- files ----------
const INLINE_TYPES = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', txt: 'text/plain',
};
app.get('/api/files/:id', wrap(async (req, res) => {
  const f = await q(db.supabase.from('files').select('*').eq('id', req.params.id).maybeSingle());
  if (!f) return res.status(404).send('This file is missing. Ask the uploader to upload it again.');
  const c = await q(db.supabase.from('candidates').select('*').eq('id', f.candidate_id).maybeSingle());
  const visible = c && (await visibleCandidates(req.user)).some((candidate) => candidate.id === f.candidate_id);
  if (!visible || (isRestrictedDocument(f, db.settings()) && !(await canSeeRestricted(req.user, c)))) {
    return res.status(403).send("You don't have access to this document.");
  }
  let buffer;
  try {
    buffer = await db.downloadFile(f.stored);
  } catch (e) {
    // Keep the database row: Admin can ask the uploader to upload it again.
    console.error(`Missing stored file "${f.stored}" for files.id ${f.id} (candidate ${f.candidate_id})`);
    return res.status(404).send('This file is missing. Ask the uploader to upload it again.');
  }
  const ext = String(f.name || '').split('.').pop().toLowerCase();
  const inline = Boolean(INLINE_TYPES[ext]);
  res.setHeader('Content-Type', INLINE_TYPES[ext] || 'application/octet-stream');
  // filename* keeps spaces and non-English characters intact
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  return res.send(buffer);
}));

// ---------- chats (NBChats) ----------
async function chatMemberIds(chatId) {
  const rows = await q(db.supabase.from('chat_members').select('user_id').eq('chat_id', chatId));
  return rows.map((r) => r.user_id);
}
async function requireChatMember(u, chatId) {
  const chat = await q(db.supabase.from('chats').select('*').eq('id', chatId).maybeSingle());
  if (!chat) fail(404, 'Chat not found.');
  const members = await chatMemberIds(chatId);
  if (!members.includes(u.id)) fail(403, 'You are not a member of this chat.');
  return { chat, members };
}
const chatPerson = (x) => (x ? { id: x.id, name: x.name, email: x.email, avatar_url: x.avatar_url || null } : null);
let chatLastMessagesRpcMissing = false;
async function chatLastMessages(ids) {
  if (!chatLastMessagesRpcMissing) {
    try {
      return (await q(db.supabase.rpc('get_chat_last_messages', { chat_ids: ids }))) || [];
    } catch (error) {
      // The SQL helper is optional during a rolling deployment.
      chatLastMessagesRpcMissing = true;
      console.warn('Chat last-message RPC unavailable; using fallback:', error.message);
    }
  }
  return Promise.all(ids.map(async (chatId) => {
    const rows = await q(db.supabase.from('messages').select('id, chat_id, sender_id, body, created_at').eq('chat_id', chatId).order('id', { ascending: false }).limit(1));
    return rows[0] || null;
  })).then((rows) => rows.filter(Boolean));
}

app.get('/api/chats', wrap(async (req) => {
  const u = req.user;
  const mine = await q(db.supabase.from('chat_members').select('chat_id').eq('user_id', u.id));
  const ids = mine.map((r) => r.chat_id);
  if (!ids.length) return { chats: [] };
  const [chatRows, memberRows, msgRows, notifRows, dir] = await Promise.all([
    q(db.supabase.from('chats').select('*').in('id', ids)),
    q(db.supabase.from('chat_members').select('chat_id, user_id, can_post').in('chat_id', ids)),
    chatLastMessages(ids),
    q(db.supabase.from('notifications').select('chat_id').eq('user_id', u.id).is('read_at', null)),
    directory(),
  ]);
  const chats = chatRows.map((c) => {
    const members = memberRows.filter((m) => m.chat_id === c.id).map((m) => {
      const p = chatPerson(dir.find((x) => x.id === m.user_id));
      return p ? { ...p, can_post: m.can_post !== false } : null;
    }).filter(Boolean);
    const other = c.is_group ? null : members.find((m) => m.id !== u.id) || null;
    const last = msgRows.find((m) => m.chat_id === c.id) || null;
    return {
      id: c.id, is_group: c.is_group, message_permission: c.message_permission || 'all',
      name: c.is_group ? c.name : (other ? other.name : 'Chat'),
      other, members,
      last_message: last ? { body: String(last.body || '').slice(0, 200), sender_id: last.sender_id, created_at: last.created_at } : null,
      unread: notifRows.filter((n) => n.chat_id === c.id).length,
    };
  });
  chats.sort((a, b) => ((b.last_message || {}).created_at || 0) - ((a.last_message || {}).created_at || 0));
  return { chats };
}));

app.post('/api/chats/direct', wrap(async (req) => {
  const u = req.user;
  const otherId = Number(req.body.user_id);
  if (!otherId || otherId === u.id) fail(400, 'Choose another user.');
  const other = await q(db.supabase.from('users').select('id').eq('id', otherId).eq('active', true).maybeSingle());
  if (!other) fail(404, 'User not found.');
  const [myRows, theirRows] = await Promise.all([
    q(db.supabase.from('chat_members').select('chat_id').eq('user_id', u.id)),
    q(db.supabase.from('chat_members').select('chat_id').eq('user_id', otherId)),
  ]);
  const common = myRows.map((r) => r.chat_id).filter((id) => theirRows.some((t) => t.chat_id === id));
  if (common.length) {
    const existing = await q(db.supabase.from('chats').select('id').in('id', common).eq('is_group', false));
    for (const c of existing) {
      if ((await chatMemberIds(c.id)).length === 2) return { chat_id: c.id };
    }
  }
  const chat = await q(db.supabase.from('chats').insert({ is_group: false, created_by: u.id, created_at: Date.now() }).select('id').single());
  await q(db.supabase.from('chat_members').insert([{ chat_id: chat.id, user_id: u.id }, { chat_id: chat.id, user_id: otherId }]));
  return { chat_id: chat.id };
}));

app.post('/api/chats/group', wrap(async (req) => {
  const u = req.user; need(u, 'admin.all');
  const name = String(req.body.name || '').trim();
  const memberIds = [...new Set((req.body.member_ids || []).map(Number).filter((id) => id && id !== u.id))];
  if (!name) fail(400, 'Give the group a name.');
  if (!memberIds.length) fail(400, 'Add at least one member.');
  const permission = ['all', 'admins', 'custom'].includes(req.body.message_permission) ? req.body.message_permission : 'all';
  const chat = await q(db.supabase.from('chats').insert({ is_group: true, name, message_permission: permission, created_by: u.id, created_at: Date.now() }).select('id').single());
  await q(db.supabase.from('chat_members').insert([{ chat_id: chat.id, user_id: u.id }, ...memberIds.map((id) => ({ chat_id: chat.id, user_id: id }))]));
  const systemMessage = await q(db.supabase.from('messages').insert({
    chat_id: chat.id, sender_id: u.id, body: `Group created by ${u.name}`, created_at: Date.now(),
  }).select().single());
  await q(db.supabase.from('notifications').insert(memberIds.map((id) => ({
    user_id: id, chat_id: chat.id, message_id: systemMessage.id, actor_id: u.id, created_at: Date.now(),
  }))));
  return { chat_id: chat.id };
}));

app.get('/api/chats/:id/messages', wrap(async (req) => {
  const u = req.user;
  await requireChatMember(u, Number(req.params.id));
  const readId = (name) => {
    if (req.query[name] === undefined || req.query[name] === '') return null;
    const value = Number(req.query[name]);
    if (!Number.isSafeInteger(value) || value <= 0) fail(400, `Invalid ${name}.`);
    return value;
  };
  const afterId = readId('after_id'), beforeId = readId('before_id');
  const fromId = readId('from_id'), toId = readId('to_id');
  if ([afterId, beforeId, fromId || toId].filter(Boolean).length > 1) fail(400, 'Use one message pagination mode.');
  if (fromId && toId && fromId > toId) fail(400, 'Invalid message range.');
  const requestedLimit = Number(req.query.limit || 100);
  if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) fail(400, 'Invalid limit.');
  const limit = Math.min(requestedLimit, 100);
  let messageQuery = db.supabase.from('messages').select('*').eq('chat_id', req.params.id);
  let reverseRows = false;
  if (afterId) messageQuery = messageQuery.gt('id', afterId).order('id').limit(limit + 1);
  else if (beforeId) {
    messageQuery = messageQuery.lt('id', beforeId).order('id', { ascending: false }).limit(limit + 1);
    reverseRows = true;
  } else if (fromId || toId) {
    if (fromId) messageQuery = messageQuery.gte('id', fromId);
    if (toId) messageQuery = messageQuery.lte('id', toId);
    messageQuery = messageQuery.order('id').limit(limit);
  } else {
    messageQuery = messageQuery.order('id', { ascending: false }).limit(limit + 1);
    reverseRows = true;
  }
  const [rowResult, dir] = await Promise.all([q(messageQuery), directory()]);
  const hasMore = rowResult.length > limit;
  const rows = rowResult.slice(0, limit);
  if (reverseRows) rows.reverse();
  const ranged = Boolean(fromId || toId);
  const hasOlder = afterId ? true : (beforeId || !ranged) ? hasMore : false;
  const hasNewer = afterId ? hasMore : (beforeId ? true : false);
  const ids = rows.map((m) => m.id);
  const [mentions, reactions, reads] = await Promise.all([
    ids.length ? q(db.supabase.from('message_mentions').select('message_id, user_id').in('message_id', ids)) : [],
    ids.length ? q(db.supabase.from('message_reactions').select('message_id, user_id, emoji').in('message_id', ids)) : [],
    ids.length ? q(db.supabase.from('message_reads').select('message_id, user_id').in('message_id', ids)) : [],
  ]);
  return {
    messages: rows.map((m) => ({
      ...m,
      sender: chatPerson(dir.find((x) => x.id === m.sender_id)),
      mentions: mentions.filter((x) => x.message_id === m.id).map((x) => x.user_id),
      reactions: reactions.filter((x) => x.message_id === m.id).map((x) => ({ user_id: x.user_id, emoji: x.emoji })),
      read_by: reads.filter((x) => x.message_id === m.id).map((x) => x.user_id),
    })),
    has_older: hasOlder,
    has_newer: hasNewer,
    has_more: afterId ? hasNewer : hasOlder,
  };
}));

app.post('/api/chats/:id/messages', wrap(async (req) => {
  const u = req.user;
  const { chat, members } = await requireChatMember(u, Number(req.params.id));
  if (chat.is_group) {
    if (chat.message_permission === 'admins' && !can(u, 'admin.all') && !can(u, 'desk.manage')) {
      fail(403, 'Only Admin and Manager can send messages in this group.');
    }
    if (chat.message_permission === 'custom') {
      const me = await q(db.supabase.from('chat_members').select('can_post').eq('chat_id', chat.id).eq('user_id', u.id).maybeSingle());
      if (!me || !me.can_post) fail(403, 'You do not have permission to send messages in this group.');
    }
  }
  const body = String(req.body.body || '').trim();
  if (!body) fail(400, 'Write a message.');
  if (body.length > 10000) fail(400, 'Message is too long. Keep it under 10,000 characters.');
  const msg = await q(db.supabase.from('messages').insert({ chat_id: chat.id, sender_id: u.id, body, created_at: Date.now() }).select().single());
  // @mentions: match active users by their full name, e.g. "@Shivam Barot".
  // Avoid a users query and a full-text scan for ordinary long messages.
  let mentioned = [];
  if (body.includes('@')) {
    const { data: people } = await db.supabase.from('users').select('id, name').eq('active', true);
    const lower = body.toLowerCase();
    mentioned = (people || []).filter((p) => lower.includes('@' + p.name.toLowerCase())).map((p) => p.id).filter((id) => id !== u.id);
  }
  if (mentioned.length) {
    await q(db.supabase.from('message_mentions').insert(mentioned.map((id) => ({ message_id: msg.id, user_id: id }))));
  }
  const recipients = members.filter((id) => id !== u.id);
  if (recipients.length) {
    await q(db.supabase.from('notifications').insert(recipients.map((id) => ({
      user_id: id, chat_id: chat.id, message_id: msg.id, actor_id: u.id, created_at: Date.now(),
    }))));
  }
  return { message: msg, mentioned };
}));

app.post('/api/chats/:id/read', wrap(async (req) => {
  const u = req.user;
  await requireChatMember(u, Number(req.params.id));
  await q(db.supabase.from('notifications').update({ read_at: Date.now() }).eq('user_id', u.id).eq('chat_id', req.params.id).is('read_at', null));
  // WhatsApp-style seen receipts: mark every message not sent by me as read by this user.
  const msgs = await q(db.supabase.from('messages').select('id').eq('chat_id', req.params.id).neq('sender_id', u.id));
  if (msgs.length) {
    await q(db.supabase.from('message_reads').upsert(
      msgs.map((m) => ({ message_id: m.id, user_id: u.id, read_at: Date.now() })),
      { onConflict: 'message_id,user_id', ignoreDuplicates: true },
    ));
  }
  return { ok: true };
}));

app.post('/api/messages/:id/reactions', wrap(async (req) => {
  const u = req.user;
  const msg = await q(db.supabase.from('messages').select('id, chat_id').eq('id', req.params.id).maybeSingle());
  if (!msg) fail(404, 'Message not found.');
  await requireChatMember(u, msg.chat_id);
  const emoji = String(req.body.emoji || '').slice(0, 8);
  if (!emoji) fail(400, 'Choose an emoji.');
  const existing = await q(db.supabase.from('message_reactions').select('message_id').eq('message_id', msg.id).eq('user_id', u.id).eq('emoji', emoji).maybeSingle());
  if (existing) {
    await q(db.supabase.from('message_reactions').delete().eq('message_id', msg.id).eq('user_id', u.id).eq('emoji', emoji));
  } else {
    await q(db.supabase.from('message_reactions').insert({ message_id: msg.id, user_id: u.id, emoji }));
  }
  const reactions = await q(db.supabase.from('message_reactions').select('user_id, emoji').eq('message_id', msg.id));
  return { reactions };
}));

// Admin only: edit group name / posting permission / members, or delete the group.
app.put('/api/chats/:id', wrap(async (req) => {
  const u = req.user; need(u, 'admin.all');
  const chat = await q(db.supabase.from('chats').select('*').eq('id', req.params.id).maybeSingle());
  if (!chat) fail(404, 'Chat not found.');
  if (!chat.is_group) fail(400, 'Only groups can be edited.');
  const name = String(req.body.name || '').trim() || chat.name;
  const permission = ['all', 'admins', 'custom'].includes(req.body.message_permission) ? req.body.message_permission : (chat.message_permission || 'all');
  await q(db.supabase.from('chats').update({ name, message_permission: permission }).eq('id', chat.id));
  if (Array.isArray(req.body.member_ids)) {
    const ids = [...new Set(req.body.member_ids.map(Number).filter(Boolean))];
    if (!ids.length) fail(400, 'Add at least one member.');
    const canPost = req.body.can_post || {};
    await q(db.supabase.from('chat_members').delete().eq('chat_id', chat.id));
    await q(db.supabase.from('chat_members').insert(ids.map((id) => ({
      chat_id: chat.id, user_id: id, can_post: permission === 'custom' ? canPost[String(id)] !== false : true,
    }))));
  }
  return { ok: true };
}));

app.delete('/api/chats/:id', wrap(async (req) => {
  const u = req.user; need(u, 'admin.all');
  const chat = await q(db.supabase.from('chats').select('id, is_group').eq('id', req.params.id).maybeSingle());
  if (!chat) fail(404, 'Chat not found.');
  if (!chat.is_group) fail(400, 'Use the user list to start a different direct chat; direct chats cannot be deleted here.');
  // cascades: members, messages, mentions, reactions, reads and notifications
  await q(db.supabase.from('chats').delete().eq('id', chat.id));
  return { ok: true };
}));

app.post('/api/notifications/read-all', wrap(async (req) => {
  await q(db.supabase.from('notifications').update({ read_at: Date.now() }).eq('user_id', req.user.id).is('read_at', null));
  return { ok: true };
}));

app.post('/api/me/avatar', upload.single('avatar'), wrap(async (req) => {
  const u = req.user;
  if (!req.file) fail(400, 'Choose an image.');
  if (!/^image\//.test(req.file.mimetype)) fail(400, 'Only image files are allowed.');
  const ext = path.extname(req.file.originalname).slice(0, 10) || '.png';
  const filename = 'u' + u.id + '-' + crypto.randomBytes(8).toString('hex') + ext;
  const { error } = await db.supabase.storage.from('avatars').upload(filename, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
  if (error) throw error;
  const url = `${db.SUPABASE_URL}/storage/v1/object/public/avatars/${filename}`;
  await q(db.supabase.from('users').update({ avatar_url: url }).eq('id', u.id));
  invalidateDirectory();
  return { avatar_url: url };
}));

// ---------- admin ----------
const validPerms = (list) => [].concat(list || []).filter((p) => db.PERMS[p]);
app.post('/api/roles', wrap(async (req) => {
  need(req.user, 'admin.all');
  const name = String(req.body.name || '').trim(); if (!name) fail(400, 'Give the role a name.');
  const dup = await q(db.supabase.from('roles').select('id').ilike('name', name).maybeSingle());
  if (dup) fail(400, 'A role with this name already exists.');
  const row = await q(db.supabase.from('roles').insert({ name, permissions: validPerms(req.body.permissions), created_at: Date.now() }).select('id').single());
  invalidateDirectory();
  return { id: row.id };
}));
app.put('/api/roles/:id', wrap(async (req) => {
  need(req.user, 'admin.all');
  const name = String(req.body.name || '').trim(); if (!name) fail(400, 'Give the role a name.');
  const dup = await q(db.supabase.from('roles').select('id').ilike('name', name).neq('id', req.params.id).maybeSingle());
  if (dup) fail(400, 'A role with this name already exists.');
  const perms = validPerms(req.body.permissions);
  const role = await q(db.supabase.from('roles').select('id').eq('id', req.params.id).single());
  if (Number(req.params.id) === req.user.role_id && !perms.includes('admin.all')) fail(400, 'You cannot remove Admin access from your own role.');
  await q(db.supabase.from('roles').update({ name, permissions: perms }).eq('id', role.id));
  invalidateDirectory();
  return { ok: true };
}));
app.delete('/api/roles/:id', wrap(async (req) => {
  need(req.user, 'admin.all');
  const users = await q(db.supabase.from('users').select('id').eq('role_id', req.params.id));
  if (users.length) fail(400, `${users.length} user(s) still have this role. Move them to another role first.`);
  await q(db.supabase.from('roles').delete().eq('id', req.params.id));
  invalidateDirectory();
  return { ok: true };
}));
// Which kind of user a role makes, from its access: SR, Marketing TL, or anything else.
function roleKind(perms) {
  if (perms.includes('admin.all')) return 'other';
  if (perms.includes('profile.own')) return 'sr';
  if (perms.includes('profile.assign_sr')) return 'tl';
  return 'other';
}
async function userBody(b, id) {
  const name = String(b.name || '').trim(); const email = String(b.email || '').trim().toLowerCase();
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) fail(400, 'Enter a name and a valid email.');
  const dup = await q(db.supabase.from('users').select('id').ilike('email', email).neq('id', id || 0).maybeSingle());
  if (dup) fail(400, 'Another user already has this email.');
  const role = await q(db.supabase.from('roles').select('*').eq('id', b.role_id).maybeSingle());
  if (!role) fail(400, 'Choose a role.');
  const dir = await directory();
  const kind = roleKind(parsePerms(role.permissions));
  let reportsTo = null;
  if (kind === 'sr' || kind === 'tl') {
    const mm = dir.find((x) => x.id === Number(b.mm_id) && x.perms.includes('profile.assign'));
    if (!mm) fail(400, 'Choose the Marketing Manager.');
    reportsTo = mm.id;
    if (kind === 'sr') {
      const tl = dir.find((x) => x.id === Number(b.tl_id) && x.perms.includes('profile.assign_sr'));
      if (!tl) fail(400, 'Choose the Marketing TL.');
      if (tl.reports_to !== mm.id) fail(400, `${tl.name} is not a TL under ${mm.name}. Pick a TL from that manager's team.`);
      reportsTo = tl.id;
    }
  } else if (b.reports_to) reportsTo = Number(b.reports_to);
  if (reportsTo && reportsTo === Number(id)) fail(400, 'A user cannot report to themselves.');
  return { name, email, role_id: role.id, reports_to: reportsTo, active: b.active === false || b.active === 'false' ? 0 : 1 };
}
app.post('/api/users', wrap(async (req) => {
  need(req.user, 'admin.all');
  const v = await userBody(req.body);
  if (String(req.body.password || '').length < 8) fail(400, 'Set a password of at least 8 characters.');
  const row = await q(db.supabase.from('users').insert({
    name: v.name, email: v.email, pass: db.hashPassword(req.body.password), role_id: v.role_id,
    reports_to: v.reports_to, active: v.active, created_at: Date.now(), must_change: false,
  }).select('id').single());
  invalidateDirectory();
  return { id: row.id };
}));
app.put('/api/users/:id', wrap(async (req) => {
  need(req.user, 'admin.all');
  const v = await userBody(req.body, req.params.id);
  if (Number(req.params.id) === req.user.id && !v.active) fail(400, 'You cannot deactivate yourself.');
  await q(db.supabase.from('users').update({
    name: v.name, email: v.email, role_id: v.role_id, reports_to: v.reports_to, active: v.active,
  }).eq('id', req.params.id));
  if (req.body.password) {
    if (String(req.body.password).length < 8) fail(400, 'Use at least 8 characters for the new password.');
    await q(db.supabase.from('users').update({ pass: db.hashPassword(req.body.password), must_change: false }).eq('id', req.params.id));
  }
  if (!v.active) await q(db.supabase.from('sessions').delete().eq('user_id', req.params.id));
  invalidateDirectory();
  return { ok: true };
}));
app.delete('/api/users/:id', wrap(async (req) => {
  need(req.user, 'admin.all');
  const id = Number(req.params.id);
  if (id === req.user.id) fail(400, 'You cannot remove yourself.');
  const [cands, reqs, reports] = await Promise.all([
    q(db.supabase.from('candidates').select('id').or(`created_by.eq.${id},mm_id.eq.${id},tl_id.eq.${id},sr_id.eq.${id}`)),
    q(db.supabase.from('requests').select('id').eq('raised_by', id)),
    q(db.supabase.from('users').select('id').eq('reports_to', id)),
  ]);
  const used = cands.length + reqs.length + reports.length;
  if (used) fail(400, 'This user has history or a team. Make them inactive instead.');
  await q(db.supabase.from('sessions').delete().eq('user_id', id));
  await q(db.supabase.from('users').delete().eq('id', id));
  invalidateDirectory();
  return { ok: true };
}));
app.put('/api/settings', wrap(async (req) => {
  need(req.user, 'admin.all');
  const b = req.body;
  if (b.documents !== undefined) {
    if (!Array.isArray(b.documents) || b.documents.length !== db.settings().documents.length) fail(400, 'Update the labels for all five documents.');
    const labelsByKey = new Map(b.documents.map((doc) => [doc && doc.key, String(doc && doc.label || '').trim()]));
    const documents = db.settings().documents.map((doc) => {
      const label = labelsByKey.get(doc.key);
      if (!label) fail(400, 'Document labels cannot be empty.');
      return { ...doc, label };
    });
    await db.setSetting('documents', documents);
  }
  return { ok: true };
}));

// ---------- static frontend (local dev; Vercel serves public/ itself) ----------
app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

app.use((err, req, res, next) => res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'A file is larger than 20 MB.' : err.message }));

// Load the settings cache. Vercel cold starts stay cheap: no extra queries here.
async function init() {
  await db.init();
}

if (require.main === module) {
  const PORT = Number(process.env.PORT || 3000);
  init().then(() => {
    const server = app.listen(PORT, () => console.log(`Resume Tracker running on http://localhost:${PORT}`));
    server.on('error', (error) => {
      if (error.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Stop the other app process or change PORT in .env.`);
      else console.error('Could not start the server on port', PORT, error.message);
      process.exitCode = 1;
    });
  }).catch((error) => {
    console.error('Could not initialize the database:', error);
    process.exitCode = 1;
  });
}

module.exports = app;
module.exports.init = init;
