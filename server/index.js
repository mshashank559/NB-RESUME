const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const express = require('express');
const multer = require('multer');
const PDFDocument = require('pdfkit');
const db = require('./db');

const PORT = Number(process.env.PORT || 3000);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error('PORT must be a whole number between 1 and 65535.');
}
const H = 3600e3;
const RESUME_DEADLINE_H = 48;
const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '1mb' }));

const upload = multer({
  storage: multer.diskStorage({
    destination: db.UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(12).toString('hex') + path.extname(file.originalname).slice(0, 10)),
  }),
  limits: { fileSize: 20 * 1024 * 1024, files: 12 },
});

// ---------- live updates (Server-Sent Events) ----------
const clients = new Set();
function broadcast() {
  for (const res of clients) res.write('event: update\ndata: {}\n\n');
  setImmediate(() => typeof watchDeadlines === 'function' && watchDeadlines());
}
const pingTimer = setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000);
// Escalations depend on the clock, not on a click. The server wakes up at the exact moment the next
// deadline (or limit) passes and pushes an update, so every screen flips to "Escalated" straight away.
let lastEsc = '', escTimer;
function watchDeadlines() {
  clearTimeout(escTimer);
  let wait = 5000;
  if (db.ready) {
    const now = Date.now(); const S = db.settings(); const marks = [];
    const keys = [
      ...db.all("SELECT id, due_at FROM requests WHERE status = 'accepted' AND due_at IS NOT NULL").map((r) => { const a = r.due_at, b = r.due_at + S.admin_after_h * H; marks.push(a, b); return `r${r.id}:${now > a ? 1 : 0}${now > b ? 1 : 0}`; }),
      ...db.all('SELECT id, profile_at FROM candidates WHERE profile_at IS NOT NULL AND sr_id IS NULL').map((c) => { const a = c.profile_at + S.sr_assign_h * H; marks.push(a); return `c${c.id}:${now > a ? 1 : 0}`; }),
    ].join('|');
    if (keys !== lastEsc) { if (lastEsc) broadcast(); lastEsc = keys; }
    const next = Math.min(...marks.filter((t) => t > now));
    if (Number.isFinite(next)) wait = Math.max(50, Math.min(wait, next - now + 50));
  }
  escTimer = setTimeout(watchDeadlines, wait);
}
watchDeadlines();

// ---------- helpers ----------
class Fail extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new Fail(status, msg); };
const wrap = (fn) => (req, res) => {
  try {
    const out = fn(req, res);
    if (out !== undefined) res.json(out);
  } catch (e) {
    if (e instanceof Fail) return res.status(e.status).json({ error: e.message });
    console.error(e);
    res.status(500).json({ error: 'Something went wrong on the server.' });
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
function userRow(id) {
  const u = db.get('SELECT u.*, r.name AS role, r.permissions FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = ?', [id]);
  if (u) u.perms = JSON.parse(u.permissions || '[]');
  return u;
}
function auth(req, res, next) {
  const token = cookies(req).rt_session;
  const s = token && db.get('SELECT * FROM sessions WHERE token = ?', [token]);
  const u = s && userRow(s.user_id);
  if (!u || !u.active || Date.now() - s.created_at > 7 * 24 * H) return res.status(401).json({ error: 'Please sign in.' });
  req.user = u; req.session = s;
  next();
}
const can = (u, p) => u.perms.includes('admin.all') || u.perms.includes(p);
const need = (u, p) => { if (!can(u, p)) fail(403, 'Your role does not allow this.'); };
const log = (cand, reqId, actor, action, detail) => db.run('INSERT INTO events(candidate_id, request_id, actor_id, action, detail, at) VALUES(?,?,?,?,?,?)', [cand, reqId, actor, action, detail, Date.now()]);
const nameOf = (id) => (id ? (db.get('SELECT name FROM users WHERE id = ?', [id]) || {}).name || 'Removed user' : null);
function saveFile(f, candId, reqId, kind, label, version, by, docKey = null) {
  return db.run('INSERT INTO files(candidate_id, request_id, kind, label, name, stored, size, version, by, at, doc_key) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    [candId, reqId, kind, label, f.originalname, f.filename, f.size, version, by, Date.now(), docKey]);
}
const pick = (files, name) => (files || []).find((f) => f.fieldname === name);

// ---------- derived state ----------
function reqState(r, now) { return r.status === 'accepted' && r.due_at && now > r.due_at ? 'escalated' : r.status; }
function canSeeRestricted(u, c) {
  if (can(u, 'admin.all') || (c.mm_id && c.mm_id === u.id)) return true;
  if (!can(u, 'candidate.create')) return false;
  return c.created_by === u.id || !!db.get('SELECT id FROM users WHERE id = ? AND reports_to = ?', [c.created_by, u.id]);
}
function isRestrictedDocument(file, S) {
  if (file.kind !== 'doc') return false;
  if (!file.doc_key) return true;
  const doc = S.documents.find((item) => item.key === file.doc_key);
  return !doc || doc.restricted;
}
function buildCandidate(c, S, now, names, roles, u) {
  const candidate = { ...c };
  delete candidate.checklist;
  const displayName = (id) => id ? names[id] || 'Removed user' : null;
  const hideSalesName = can(u, 'resume.work') && !can(u, 'desk.manage') && !can(u, 'admin.all');
  const reqs = db.all('SELECT * FROM requests WHERE candidate_id = ? ORDER BY id', [c.id]).map((r) => {
    const state = reqState(r, now);
    return { ...r, state, raised_by_name: hideSalesName ? 'Hidden' : displayName(r.raised_by), mm_name: displayName(r.mm_id),
      esc_level: state === 'escalated' ? (now > r.due_at + S.admin_after_h * H ? 'admin' : 'manager') : null };
  });
  const cur = reqs[reqs.length - 1] || null;
  const open = cur && cur.status !== 'done' ? cur : null;
  const waiting_marketing = !c.mm_id && !!cur && cur.status === 'done';
  let profile_status = null;
  if (c.mm_id) profile_status = open && open.type === 'change' ? 'change' : !c.sr_id ? 'needs_sr' : 'with_sr';
  const mkt_escalated = !!(c.profile_at && !c.sr_id && now - c.profile_at > S.sr_assign_h * H);
  return {
    ...candidate, waiting_marketing, marketing_wait_ms: waiting_marketing ? now - cur.done_at : null,
    created_by_name: hideSalesName ? 'Hidden' : displayName(c.created_by), mm_name: displayName(c.mm_id), tl_name: displayName(c.tl_id), sr_name: displayName(c.sr_id),
    requests: reqs, current: cur, open_request: open,
    status: !cur ? 'unassigned' : cur.state,
    profile_status, mkt_escalated,
    files: db.all('SELECT id, request_id, kind, label, name, size, version, at, doc_key FROM files WHERE candidate_id = ? ORDER BY id', [c.id])
      .filter((f) => !isRestrictedDocument(f, S) || canSeeRestricted(u, c)),
    events: db.all('SELECT id, action, detail, at, actor_id FROM events WHERE candidate_id = ? ORDER BY at, id', [c.id]).map((e) => ({
      ...e,
      actor_name: hideSalesName && ['Added', 'Change requested'].includes(e.action) ? 'Hidden' : displayName(e.actor_id),
      actor_role: roles[e.actor_id],
    })),
  };
}
function visibleCandidates(u) {
  const all = db.all('SELECT * FROM candidates ORDER BY created_at DESC');
  if (can(u, 'desk.manage')) return all;
  const team = new Set([u.id, ...db.all('SELECT id FROM users WHERE reports_to = ?', [u.id]).map((x) => x.id)]);
  const internal = new Set(db.all("SELECT DISTINCT candidate_id AS id FROM requests WHERE team = 'internal'").map((x) => x.id));
  return all.filter((c) =>
    (u.perms.includes('candidate.create') && team.has(c.created_by)) ||
    (u.perms.includes('resume.work') && internal.has(c.id)) ||
    (u.perms.includes('profile.assign') && c.mm_id === u.id) ||
    (u.perms.includes('profile.assign_sr') && c.tl_id === u.id) ||
    (u.perms.includes('profile.own') && c.sr_id === u.id));
}
function directory() {
  return db.all('SELECT u.id, u.name, u.reports_to, u.active, r.name AS role, r.permissions FROM users u LEFT JOIN roles r ON r.id = u.role_id ORDER BY u.name')
    .map((u) => ({ id: u.id, name: u.name, reports_to: u.reports_to, active: !!u.active, role: u.role, perms: JSON.parse(u.permissions || '[]') }));
}
const publicMe = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, perms: u.perms, reports_to: u.reports_to });

// ---------- auth ----------
app.post('/api/login', wrap((req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const u = db.get('SELECT * FROM users WHERE lower(email) = ?', [email]);
  const ok = u && u.active && db.verifyPassword(String(req.body.password || ''), u.pass);
  const agent = String(req.headers['user-agent'] || '').slice(0, 300);
  const loginId = db.run('INSERT INTO logins(user_id, email, success, reason, ip, agent, at) VALUES(?,?,?,?,?,?,?)',
    [u ? u.id : null, email, ok ? 1 : 0, ok ? null : !u ? 'Unknown ID' : !u.active ? 'Inactive user' : 'Wrong password', req.ip, agent, Date.now()]);
  broadcast();
  if (!ok) fail(401, 'That ID and password do not match.');
  const token = crypto.randomBytes(32).toString('hex');
  db.run('INSERT INTO sessions(token, user_id, login_id, created_at) VALUES(?,?,?,?)', [token, u.id, loginId, Date.now()]);
  res.setHeader('Set-Cookie', `rt_session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${7 * 24 * 3600}`);
  return publicMe(userRow(u.id));
}));
app.use('/api', (req, res, next) => (req.path === '/login' ? next() : auth(req, res, next)));
app.post('/api/logout', wrap((req, res) => {
  db.run('UPDATE logins SET logout_at = ? WHERE id = ?', [Date.now(), req.session.login_id]);
  db.run('DELETE FROM sessions WHERE token = ?', [req.session.token]);
  res.setHeader('Set-Cookie', 'rt_session=; HttpOnly; Path=/; Max-Age=0');
  broadcast();
  return { ok: true };
}));
app.get('/api/me', wrap((req) => ({ ...publicMe(req.user), allPerms: db.PERMS })));

app.get('/api/events', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders && res.flushHeaders();
  res.write('retry: 2000\n\n');
  clients.add(res);
  req.on('close', () => clients.delete(res));
});

// ---------- state ----------
app.get('/api/state', wrap((req) => {
  const u = req.user; const now = Date.now(); const S = db.settings();
  const dir = directory();
  const names = Object.fromEntries(dir.map((x) => [x.id, x.name]));
  const roles = Object.fromEntries(dir.map((x) => [x.id, x.role]));
  const out = { now, settings: S, users: dir, candidates: visibleCandidates(u).map((c) => buildCandidate(c, S, now, names, roles, u)) };
  if (can(u, 'admin.all')) {
    out.roles = db.all('SELECT r.*, (SELECT COUNT(*) FROM users WHERE role_id = r.id) AS users FROM roles r ORDER BY r.id').map((r) => ({ ...r, permissions: JSON.parse(r.permissions) }));
    out.adminUsers = db.all('SELECT u.id, u.name, u.email, u.role_id, u.reports_to, u.active, u.created_at FROM users u ORDER BY u.name');
    out.logins = db.all('SELECT * FROM logins ORDER BY at DESC LIMIT 500').map((l) => ({ ...l, name: names[l.user_id] || null }));
    out.online = db.all('SELECT DISTINCT user_id FROM sessions').map((x) => x.user_id);
  }
  return out;
}));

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
    directory.writeUInt32LE(0, 38);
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
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="22" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${columns}</cols><sheetData>${sheetRows}</sheetData><autoFilter ref="A1:${lastColumn}${allRows.length}"/></worksheet>`,
  });
}
function candidateExportRows(candidates) {
  const statusLabels = { unassigned: 'Unassigned', sent: 'Sent', accepted: 'Accepted', done: 'Done', escalated: 'Escalated' };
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
    const visible = new Map(visibleCandidates(u).map((c) => [c.id, c]));
    if (ids.some((id) => !visible.has(id))) fail(403, 'Some selected candidates are not available to your role.');
    const dir = directory();
    const names = Object.fromEntries(dir.map((person) => [person.id, person.name]));
    const roles = Object.fromEntries(dir.map((person) => [person.id, person.role]));
    const candidates = ids.map((id) => buildCandidate(visible.get(id), db.settings(), Date.now(), names, roles, u));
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

// ---------- sales: add candidate ----------
app.post('/api/candidates', upload.any(), wrap((req) => {
  const u = req.user; need(u, 'candidate.create');
  const S = db.settings(); const b = req.body;
  for (const k of ['name', 'phone', 'technology']) if (!String(b[k] || '').trim()) fail(400, 'Please fill in name, contact number and technology.');
  const docs = S.documents.map((doc) => ({ ...doc, file: pick(req.files, `doc_${doc.key}`) }));
  const missingDoc = docs.find((doc) => doc.required && !doc.file);
  if (missingDoc) fail(400, `Please attach ${missingDoc.label}.`);
  const now = Date.now();
  const c = db.run('INSERT INTO candidates(name, phone, technology, created_by, created_at) VALUES(?,?,?,?,?)',
    [b.name.trim(), b.phone.trim(), b.technology.trim(), u.id, now]);
  const r = db.run('INSERT INTO requests(candidate_id, type, raised_by, created_at, tech_change, special, status) VALUES(?,?,?,?,?,?,?)',
    [c, 'new', u.id, now, 0, b.special || '', 'unassigned']);
  docs.filter((doc) => doc.file).forEach((doc) => saveFile(doc.file, c, r, 'doc', doc.label, 0, u.id, doc.key));
  log(c, r, u.id, 'Added', 'New lead with template and documents');
  broadcast();
  return { id: c };
}));

// ---------- resume desk ----------
function loadReq(id) { const r = db.get('SELECT * FROM requests WHERE id = ?', [id]); if (!r) fail(404, 'Request not found.'); return r; }
function canWork(u, r) { return r.team === 'external' ? can(u, 'desk.manage') : can(u, 'resume.work') || can(u, 'desk.manage'); }

app.post('/api/requests/:id/assign', wrap((req) => {
  const u = req.user; need(u, 'desk.manage');
  const r = loadReq(req.params.id);
  if (r.status !== 'unassigned') fail(400, 'This request is already assigned.');
  const team = req.body.team;
  if (!['internal', 'external'].includes(team)) fail(400, 'Choose Internal or External.');
  const now = Date.now();
  db.run(`UPDATE requests SET team = ?, status = 'accepted', assigned_by = ?, assigned_at = ?,
    deadline_h = ?, accepted_at = ?, due_at = ?, mm_id = CASE WHEN type = 'change' THEN mm_id ELSE NULL END WHERE id = ?`,
  [team, u.id, now, RESUME_DEADLINE_H, now, now + RESUME_DEADLINE_H * H, r.id]);
  log(r.candidate_id, r.id, u.id, 'Sent', `${team === 'internal' ? 'Internal' : 'External'} team`);
  broadcast(); return { ok: true };
}));
app.post('/api/requests/:id/done', upload.single('resume'), wrap((req) => {
  const u = req.user; const r = loadReq(req.params.id);
  if (!canWork(u, r)) fail(403, 'Your role does not allow this.');
  if (r.status !== 'accepted') fail(400, 'The request must be assigned before the final resume can be uploaded.');
  if (!req.file) fail(400, 'Please upload the final resume.');
  const now = Date.now();
  const cand = db.get('SELECT * FROM candidates WHERE id = ?', [r.candidate_id]);
  const version = cand.version + 1;
  db.run("UPDATE requests SET status = 'done', done_at = ? WHERE id = ?", [now, r.id]);
  db.run('UPDATE candidates SET version = ? WHERE id = ?', [version, cand.id]);
  saveFile(req.file, cand.id, r.id, 'final', 'Resume v' + version, version, u.id);
  log(cand.id, r.id, u.id, 'Done', `Resume v${version} uploaded${cand.mm_id ? ` · sent back to ${nameOf(cand.mm_id)}` : ''}`);
  broadcast(); return { ok: true };
}));
app.post('/api/requests/:id/extend', wrap((req) => {
  const u = req.user; need(u, 'desk.manage');
  const r = loadReq(req.params.id);
  if (r.status !== 'accepted') fail(400, 'Only a running deadline can be extended.');
  if (r.extended_h) fail(400, 'This deadline has already been extended once.');
  const hours = Number(req.body.hours); const reason = String(req.body.reason || '').trim();
  if (!(hours > 0 && hours <= 168)) fail(400, 'Enter how many hours to add.');
  if (!reason) fail(400, 'Please give a reason.');
  db.run('UPDATE requests SET extended_h = ?, extend_reason = ?, due_at = due_at + ? WHERE id = ?', [hours, reason, hours * H, r.id]);
  log(r.candidate_id, r.id, u.id, 'Extended', `+${hours} h · ${reason}`);
  broadcast(); return { ok: true };
}));

app.post('/api/candidates/:id/marketing', wrap((req) => {
  const u = req.user; need(u, 'desk.manage');
  const c = db.get('SELECT * FROM candidates WHERE id = ?', [req.params.id]);
  if (!c) fail(404, 'Candidate not found.');
  if (c.mm_id) fail(400, 'This candidate already has a marketing team.');
  const latest = db.get('SELECT * FROM requests WHERE candidate_id = ? ORDER BY id DESC LIMIT 1', [c.id]);
  if (!latest || latest.status !== 'done') fail(400, 'The latest resume request must be done first.');
  const people = directory();
  const mm = people.find((person) => person.id === Number(req.body.mm_id) && person.active && person.perms.includes('profile.assign'));
  if (!mm) fail(400, 'Choose an active Marketing Manager.');
  const tls = people.filter((person) => person.active && person.reports_to === mm.id && person.perms.includes('profile.assign_sr'));
  const assignedTl = tls.length === 1 ? tls[0] : null;
  const now = Date.now();
  db.run('UPDATE candidates SET mm_id = ?, profile_at = ?, tl_id = ?, sr_id = NULL, sr_at = NULL WHERE id = ?',
    [mm.id, now, assignedTl ? assignedTl.id : null, c.id]);
  log(c.id, latest.id, u.id, 'Sent to marketing', mm.name);
  if (assignedTl) log(c.id, latest.id, u.id, 'Given to TL', `${assignedTl.name} · automatically assigned on handoff`);
  broadcast(); return { ok: true, assigned_tl: assignedTl ? assignedTl.name : null };
}));

// ---------- marketing ----------
app.post('/api/candidates/:id/assign', wrap((req) => {
  const u = req.user;
  const c = db.get('SELECT * FROM candidates WHERE id = ?', [req.params.id]);
  if (!c || !c.mm_id) fail(404, 'Profile not found.');
  const dir = directory(); const target = dir.find((x) => x.id === Number(req.body.user_id) && x.active);
  if (!target) fail(400, 'Choose a person.');
  const isAdmin = can(u, 'admin.all');
  const byMM = u.perms.includes('profile.assign') && c.mm_id === u.id;
  const byTL = u.perms.includes('profile.assign_sr') && c.tl_id === u.id;
  if (!isAdmin && !byMM && !byTL) fail(403, 'This profile is not yours to assign.');
  const now = Date.now();
  if (target.perms.includes('profile.assign_sr')) {
    if (!isAdmin && !(byMM && target.reports_to === u.id)) fail(400, 'You can only choose a TL from your own team.');
    db.run('UPDATE candidates SET tl_id = ?, sr_id = NULL, sr_at = NULL WHERE id = ?', [target.id, c.id]);
    log(c.id, null, u.id, 'Given to TL', target.name);
  } else if (target.perms.includes('profile.own')) {
    const tl = dir.find((x) => x.id === target.reports_to);
    const ok = isAdmin || (byTL && target.reports_to === u.id) || (byMM && (target.reports_to === u.id || (tl && tl.reports_to === u.id)));
    if (!ok) fail(400, 'You can only choose an SR from your own team.');
    db.run('UPDATE candidates SET sr_id = ?, sr_at = ?, tl_id = ? WHERE id = ?', [target.id, now, tl && tl.perms.includes('profile.assign_sr') ? tl.id : c.tl_id, c.id]);
    log(c.id, null, u.id, 'Given to SR', target.name);
  } else fail(400, 'Choose a TL or an SR.');
  broadcast(); return { ok: true };
}));
app.post('/api/candidates/:id/change', upload.single('resume'), wrap((req) => {
  const u = req.user;
  const c = db.get('SELECT * FROM candidates WHERE id = ?', [req.params.id]);
  if (!c || !c.mm_id) fail(404, 'Profile not found.');
  const mine = can(u, 'admin.all') || c.sr_id === u.id || c.tl_id === u.id || c.mm_id === u.id;
  if (!mine) fail(403, 'This profile is not yours.');
  const open = db.get("SELECT id FROM requests WHERE candidate_id = ? AND status != 'done'", [c.id]);
  if (open) fail(400, 'There is already an open request for this profile.');
  if (!req.file) fail(400, 'Please attach the latest resume.');
  const b = req.body; const now = Date.now();
  const name = String(b.name || '').trim();
  const phone = String(b.phone || '').trim();
  const technology = String(b.technology || '').trim();
  if (!name || !phone || !technology) fail(400, 'Please fill in candidate name, contact number and technology.');
  if (name !== c.name) fail(400, 'Refresh the profile before raising a change request.');
  if (!['yes', 'no'].includes(String(b.tech_change || ''))) fail(400, 'Choose Yes or No for Technology Change.');
  db.run('UPDATE candidates SET phone = ?, technology = ? WHERE id = ?', [phone, technology, c.id]);
  const r = db.run('INSERT INTO requests(candidate_id, type, raised_by, created_at, tech_change, special, status, mm_id) VALUES(?,?,?,?,?,?,?,?)',
    [c.id, 'change', u.id, now, b.tech_change === 'yes' ? 1 : 0, b.special || '', 'unassigned', c.mm_id]);
  saveFile(req.file, c.id, r, 'input', 'Latest resume', c.version, u.id);
  log(c.id, r, u.id, 'Change requested', b.special ? String(b.special).slice(0, 140) : 'Resume change');
  broadcast(); return { id: r };
}));

// ---------- files ----------
app.get('/api/files/:id', (req, res) => {
  const f = db.get('SELECT * FROM files WHERE id = ?', [req.params.id]);
  if (!f) return res.status(404).send('Not found');
  const c = db.get('SELECT * FROM candidates WHERE id = ?', [f.candidate_id]);
  const visible = c && visibleCandidates(req.user).some((candidate) => candidate.id === f.candidate_id);
  if (!visible || (isRestrictedDocument(f, db.settings()) && !canSeeRestricted(req.user, c))) return res.status(403).send('Not allowed');
  res.download(path.join(db.UPLOAD_DIR, f.stored), f.name);
});

// ---------- admin ----------
const validPerms = (list) => [].concat(list || []).filter((p) => db.PERMS[p]);
app.post('/api/roles', wrap((req) => {
  need(req.user, 'admin.all');
  const name = String(req.body.name || '').trim(); if (!name) fail(400, 'Give the role a name.');
  if (db.get('SELECT id FROM roles WHERE lower(name) = lower(?)', [name])) fail(400, 'A role with this name already exists.');
  const id = db.run('INSERT INTO roles(name, permissions, created_at) VALUES(?,?,?)', [name, JSON.stringify(validPerms(req.body.permissions)), Date.now()]);
  broadcast(); return { id };
}));
app.put('/api/roles/:id', wrap((req) => {
  need(req.user, 'admin.all');
  const name = String(req.body.name || '').trim(); if (!name) fail(400, 'Give the role a name.');
  if (db.get('SELECT id FROM roles WHERE lower(name) = lower(?) AND id != ?', [name, req.params.id])) fail(400, 'A role with this name already exists.');
  const perms = validPerms(req.body.permissions);
  if (Number(req.params.id) === req.user.role_id && !perms.includes('admin.all')) fail(400, 'You cannot remove Admin access from your own role.');
  db.run('UPDATE roles SET name = ?, permissions = ? WHERE id = ?', [name, JSON.stringify(perms), req.params.id]);
  broadcast(); return { ok: true };
}));
app.delete('/api/roles/:id', wrap((req) => {
  need(req.user, 'admin.all');
  const n = db.get('SELECT COUNT(*) AS n FROM users WHERE role_id = ?', [req.params.id]).n;
  if (n) fail(400, `${n} user(s) still have this role. Move them to another role first.`);
  db.run('DELETE FROM roles WHERE id = ?', [req.params.id]);
  broadcast(); return { ok: true };
}));
// Which kind of user a role makes, from its access: SR, Marketing TL, or anything else.
function roleKind(perms) {
  if (perms.includes('admin.all')) return 'other';
  if (perms.includes('profile.own')) return 'sr';
  if (perms.includes('profile.assign_sr')) return 'tl';
  return 'other';
}
function userBody(b, id) {
  const name = String(b.name || '').trim(); const email = String(b.email || '').trim().toLowerCase();
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) fail(400, 'Enter a name and a valid email.');
  if (db.get('SELECT id FROM users WHERE lower(email) = ? AND id != ?', [email, id || 0])) fail(400, 'Another user already has this email.');
  const role = db.get('SELECT * FROM roles WHERE id = ?', [b.role_id]);
  if (!role) fail(400, 'Choose a role.');
  const dir = directory();
  const kind = roleKind(JSON.parse(role.permissions));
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
app.post('/api/users', wrap((req) => {
  need(req.user, 'admin.all');
  const v = userBody(req.body);
  if (String(req.body.password || '').length < 8) fail(400, 'Set a password of at least 8 characters.');
  const id = db.run('INSERT INTO users(name, email, pass, role_id, reports_to, active, created_at, must_change) VALUES(?,?,?,?,?,?,?,0)',
    [v.name, v.email, db.hashPassword(req.body.password), v.role_id, v.reports_to, v.active, Date.now()]);
  broadcast(); return { id };
}));
app.put('/api/users/:id', wrap((req) => {
  need(req.user, 'admin.all');
  const v = userBody(req.body, req.params.id);
  if (Number(req.params.id) === req.user.id && !v.active) fail(400, 'You cannot deactivate yourself.');
  db.run('UPDATE users SET name = ?, email = ?, role_id = ?, reports_to = ?, active = ? WHERE id = ?', [v.name, v.email, v.role_id, v.reports_to, v.active, req.params.id]);
  if (req.body.password) {
    if (String(req.body.password).length < 8) fail(400, 'Use at least 8 characters for the new password.');
    db.run('UPDATE users SET pass = ?, must_change = 0 WHERE id = ?', [db.hashPassword(req.body.password), req.params.id]);
  }
  if (!v.active) db.run('DELETE FROM sessions WHERE user_id = ?', [req.params.id]);
  broadcast(); return { ok: true };
}));
app.delete('/api/users/:id', wrap((req) => {
  need(req.user, 'admin.all');
  const id = Number(req.params.id);
  if (id === req.user.id) fail(400, 'You cannot remove yourself.');
  const used = db.get(`SELECT (SELECT COUNT(*) FROM candidates WHERE created_by = ?1 OR mm_id = ?1 OR tl_id = ?1 OR sr_id = ?1)
    + (SELECT COUNT(*) FROM requests WHERE raised_by = ?1) + (SELECT COUNT(*) FROM users WHERE reports_to = ?1) AS n`, [id]).n;
  if (used) fail(400, 'This user has history or a team. Make them inactive instead.');
  db.run('DELETE FROM sessions WHERE user_id = ?', [id]);
  db.run('DELETE FROM users WHERE id = ?', [id]);
  broadcast(); return { ok: true };
}));
app.put('/api/settings', wrap((req) => {
  need(req.user, 'admin.all');
  const b = req.body;
  if (b.admin_after_h !== undefined) db.setSetting('admin_after_h', Math.max(1, Number(b.admin_after_h) || 24));
  if (b.sr_assign_h !== undefined) db.setSetting('sr_assign_h', Math.max(1, Number(b.sr_assign_h) || 24));
  if (b.documents !== undefined) {
    if (!Array.isArray(b.documents) || b.documents.length !== db.settings().documents.length) fail(400, 'Update the labels for all five documents.');
    const labelsByKey = new Map(b.documents.map((doc) => [doc && doc.key, String(doc && doc.label || '').trim()]));
    const documents = db.settings().documents.map((doc) => {
      const label = labelsByKey.get(doc.key);
      if (!label) fail(400, 'Document labels cannot be empty.');
      return { ...doc, label };
    });
    db.setSetting('documents', documents);
  }
  broadcast(); return { ok: true };
}));

// ---------- static frontend ----------
app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

app.use((err, req, res, next) => res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'A file is larger than 20 MB.' : err.message }));

db.open().then(() => {
  const pending = db.all("SELECT id, assigned_at, created_at FROM requests WHERE status = 'sent' AND team IN ('internal', 'external')");
  for (const r of pending) {
    const assignedAt = r.assigned_at || r.created_at || Date.now();
    db.run("UPDATE requests SET status = 'accepted', deadline_h = ?, accepted_at = ?, due_at = ? WHERE id = ?",
      [RESUME_DEADLINE_H, assignedAt, assignedAt + RESUME_DEADLINE_H * H, r.id]);
  }
  if (pending.length) db.flush();
  const server = app.listen(PORT, () => console.log(`Resume Tracker running on http://localhost:${PORT}`));
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Stop the other app process or change PORT in .env.`);
    } else {
      console.error(`Could not start the server on port ${PORT}:`, error.message);
    }
    clearInterval(pingTimer);
    clearTimeout(escTimer);
    process.exitCode = 1;
  });
}).catch((error) => {
  console.error('Could not initialize the database:', error);
  clearInterval(pingTimer);
  clearTimeout(escTimer);
  process.exitCode = 1;
});
process.on('SIGINT', () => { db.flush(); process.exit(0); });
process.on('SIGTERM', () => { db.flush(); process.exit(0); });
