import { renderLogin } from './login.js';

// ============ core ============
const root = document.getElementById('app');
const modalRoot = document.getElementById('modal-root');
const H = 3600e3, DAY = 24 * H, RESUME_DEADLINE_H = 48;
let ME = null, S = null, offset = 0, dirtyForm = false, pending = false, poll = null;
const F = {};   // filter state per view
const UI = {};  // selections (timeline row, external candidate, etc.)
let Q = '';     // header search
let CHATS = [], CHAT_MSGS = [], ACTIVE_CHAT = null, NOTIFS = [], sbClient = null, chatChannel = null;
let chatsSig = null, knownNotificationIds = new Set(), notificationsReady = false, notificationsSig = '';
let chatSending = false;
let chatMessagesLoaded = false, chatHasOlder = false, chatHasNewer = false, chatPageLoading = false;
const expandedChatMessages = new Set();
const TYPING = new Map();
let typingTimer = null, typingActive = false;

async function api(url, { method = 'GET', body, form } = {}) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (form) opts.body = form;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && url !== '/api/login' && ME) { ME = null; if (poll) clearInterval(poll); showLogin(); throw new Error('Please sign in again.'); }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
const now = () => Date.now() + offset;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = (n) => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const av = (n, s = 34, url) => url ? `<img class="av" src="${esc(url)}" alt="" style="width:${s}px;height:${s}px">` : `<div class="av" style="width:${s}px;height:${s}px;font-size:${Math.round(s * 0.34)}px">${esc(initials(n))}</div>`;
const dur = (ms) => { ms = Math.abs(ms); const m = Math.round(ms / 60000); if (m < 60) return m + ' m'; const h = Math.round(ms / H); if (h < 48) return h + ' h'; return Math.floor(h / 24) + ' d ' + (h % 24) + ' h'; };
const ago = (t) => (t ? dur(now() - t) + ' ago' : '');
const when = (t) => (t ? new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '-');
const day = (t) => new Date(t).toLocaleDateString('en-IN', { weekday: 'short' });
const has = (p) => ME && (ME.perms.includes('admin.all') || ME.perms.includes(p));
const user = (id) => (S.users || []).find((u) => u.id === id);
const toast = (msg, bad) => { const t = document.createElement('div'); t.className = 'tst' + (bad ? ' bad' : ''); t.textContent = msg; document.getElementById('toast').append(t); setTimeout(() => t.remove(), 3500); };
let notificationAudio = null;
let notificationSoundBuffer = null;
let notificationSoundLoading = null;
const NOTIFICATION_SOUND_URL = '/assets/notification.mp3';
const NOTIFICATION_VOLUME = 0.25;

function loadNotificationSound() {
  if (!notificationAudio || notificationSoundBuffer || notificationSoundLoading) return notificationSoundLoading;
  notificationSoundLoading = fetch(NOTIFICATION_SOUND_URL)
    .then((res) => {
      if (!res.ok) throw new Error('Notification sound failed to load.');
      return res.arrayBuffer();
    })
    .then((data) => notificationAudio.decodeAudioData(data))
    .then((buffer) => { notificationSoundBuffer = buffer; })
    .catch(() => {})
    .finally(() => { notificationSoundLoading = null; });
  return notificationSoundLoading;
}

function unlockNotificationAudio() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!notificationAudio) notificationAudio = new AudioCtx();
    if (notificationAudio.state === 'suspended') notificationAudio.resume().catch(() => {});
    loadNotificationSound();
  } catch {}
}

async function playNotificationSound() {
  try {
    unlockNotificationAudio();
    if (!notificationAudio) return;
    if (notificationAudio.state === 'suspended') await notificationAudio.resume().catch(() => {});
    if (notificationAudio.state !== 'running') return;
    if (!notificationSoundBuffer) await loadNotificationSound();
    if (!notificationSoundBuffer || notificationAudio.state !== 'running') return;
    const source = notificationAudio.createBufferSource();
    const gain = notificationAudio.createGain();
    source.buffer = notificationSoundBuffer;
    gain.gain.value = NOTIFICATION_VOLUME;
    source.connect(gain); gain.connect(notificationAudio.destination);
    source.start();
  } catch {}
}
function notificationText(n) {
  const preview = String(n.preview || '');
  if (preview.startsWith('You were added to group ')) return preview;
  const actor = n.actor_name || 'Someone';
  const mention = ME && preview.toLowerCase().includes(`@${ME.name.toLowerCase()}`);
  const detail = preview ? `: ${preview.slice(0, 60)}` : '';
  return `${mention ? 'Mention' : 'New message'} from ${actor}${detail}`;
}
function renderNotificationBell() {
  const current = document.querySelector('.notif');
  if (current && ME) current.outerHTML = notifBell();
}
function updateNotifications(incoming = []) {
  const fresh = notificationsReady ? incoming.filter((n) => !knownNotificationIds.has(n.id)) : [];
  incoming.forEach((n) => knownNotificationIds.add(n.id));
  const sig = JSON.stringify(incoming);
  const changed = sig !== notificationsSig;
  notificationsSig = sig; NOTIFS = incoming;
  if (changed) renderNotificationBell();
  if (ME && fresh.length) { toast(notificationText(fresh[0])); playNotificationSound(); }
}
async function loadNotifications() {
  const data = await api('/api/notifications');
  updateNotifications(data.notifications || []);
}

// ============ ui atoms ============
const C = {
  unassigned: ['#eef1f7', '#3b4566', '#94a3b8', 'Unassigned'], sent: ['#e0f2fe', '#075985', '#0ea5e9', 'Sent'],
  accepted: ['#ede9fe', '#5b21b6', '#7c3aed', 'Deadline running'], done: ['#dcfce7', '#166534', '#16a34a', 'Done'],
  escalated: ['#fee2e2', '#991b1b', '#dc2626', 'Escalated'], needs_sr: ['#e0e7ff', '#1e2a9b', '#4f46e5', 'Needs SR'],
  with_sr: ['#dcfce7', '#166534', '#16a34a', 'With SR'], change: ['#fef3c7', '#92400e', '#f59e0b', 'Change requested'],
  active: ['#dcfce7', '#166534', '#16a34a', 'Active'], inactive: ['#eef1f7', '#3b4566', '#94a3b8', 'Inactive'],
  ok: ['#dcfce7', '#166534', '#16a34a', 'Success'], failed: ['#fee2e2', '#991b1b', '#dc2626', 'Failed'], online: ['#dcfce7', '#166534', '#16a34a', 'Online'],
};
const st = (k, txt) => { const [bg, fg, d, l] = C[k] || C.unassigned; return `<span class="chip" style="background:${bg};color:${fg}"><span class="dot" style="background:${d}"></span>${esc(txt || l)}</span>`; };
const tag = (t, bg = '#eef2ff', fg = '#2342ff') => `<span class="chip" style="background:${bg};color:${fg}">${esc(t)}</span>`;
const TONE = { g: ['#dcfce7', '#166534'], a: ['#fef3c7', '#92400e'], r: ['#fee2e2', '#991b1b'], n: ['#f1f4f9', '#56607e'] };
const toneTag = (t, k) => tag(t, ...TONE[k]);
const teamTag = (t) => (t === 'internal' ? tag('Internal', '#e0ecff', '#1e40af') : t === 'external' ? tag('External', '#f3e8ff', '#6b21a8') : '<span class="muted">-</span>');
// Team + the person the request is assigned to (Change 3)
const teamLabel = (r) => {
  if (!r || !r.team) return '<span class="muted">-</span>';
  const base = r.team === 'internal' ? 'Internal' : 'External';
  const who = r.assignee_name ? ` · ${r.assignee_name}` : ' · Not recorded';
  return tag(base + who, r.team === 'internal' ? '#e0ecff' : '#f3e8ff', r.team === 'internal' ? '#1e40af' : '#6b21a8');
};
const typeTag = (r) => (r && r.type === 'change' ? tag('Change', '#fef3c7', '#92400e') : tag('New lead'));
const nm = (n, sub, withAv) => `<div class="nm">${withAv ? av(n) : ''}<div><b>${esc(n)}</b><small>${esc(sub || '')}</small></div></div>`;
const btn = (t, act, data = {}, kind = 'bp') => `<button class="btn ${kind}" data-act="${act}" ${Object.entries(data).map(([k, v]) => `data-${k}="${esc(v)}"`).join(' ')}>${t}</button>`;
const canExportCandidates = () => has('admin.all') || has('profile.assign') || has('profile.assign_sr');
const exportButtons = (list) => {
  if (!canExportCandidates() || !list.length) return '';
  UI.exportCandidateIds = list.map((c) => c.id);
  return `<div class="acts">${btn('Export Excel', 'export-candidates', { format: 'xlsx' }, 'bs')}${btn('Export PDF', 'export-candidates', { format: 'pdf' }, 'bs')}</div>`;
};
const card = (title, sub, inner, extra = '', style = '') => `<section class="card" style="${style}"><div class="ch"><div><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ''}</div>${extra}</div>${inner}</section>`;
const empty = (t) => `<div class="empty">${t}</div>`;
const table = (heads, rows, minw = 760, rowAttrs) => rows.length
  ? `<div class="tw"><table style="min-width:${minw}px"><thead><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r, i) => `<tr ${rowAttrs ? rowAttrs(i) : ''}>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
  : empty('Nothing here yet.');
const row = (...cols) => `<div class="row">${cols.join('')}</div>`;
const col = (inner, w = '') => `<div class="col ${w}">${inner}</div>`;
const seg = (key, opts, labels) => { const cur = F[key] ?? opts[0]; return `<div class="seg">${opts.map((o, i) => `<button class="${o === cur ? 'on' : ''}" data-seg="${key}" data-val="${esc(o)}">${esc(labels ? labels[i] : o)}</button>`).join('')}</div>`; };
const sel = (key, label, opts) => { const cur = F[key] ?? opts[0][0]; return `<label class="fl"><span class="kl">${label}</span><select class="sel" data-filter="${key}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`; };
const fseg = (label, key, opts, labels) => `<div class="fl"><span class="kl">${label}</span>${seg(key, opts, labels)}</div>`;
const filters = (...items) => `<div class="card filters">${items.join('')}</div>`;
const WARN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M12 8v5M12 17h.01"/><path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>';
const escRow = (title, detail, level, action = '', tone = 'r') => `<div class="esc ${tone}"><div class="ei">${WARN}</div><div class="et"><b>${title}</b><div>${detail}</div></div>${level ? tag(level, '#fff', tone === 'r' ? '#dc2626' : '#d97706') : ''}${action}</div>`;

function ring(pct, color) {
  pct = Math.max(0, Math.min(100, Math.round(pct || 0))); const c = 138.2;
  return `<svg width="56" height="56" viewBox="0 0 56 56" role="img" aria-label="${pct}%"><circle cx="28" cy="28" r="22" fill="none" stroke="#eef1f8" stroke-width="6"/><circle cx="28" cy="28" r="22" fill="none" stroke="${color}" stroke-width="6" stroke-linecap="round" stroke-dasharray="${(c * pct) / 100} ${c}" transform="rotate(-90 28 28)"/><text x="28" y="32" text-anchor="middle" font-size="11" font-weight="700" fill="#0b1236">${pct}%</text></svg>`;
}
const kpi = (label, val, sub, pct, color = '#0ea5e9', red) => `<div class="card kpi"><div style="min-width:0"><div class="kl">${label}</div><div class="v" style="color:${red && val > 0 ? '#b91c1c' : '#0b1236'}">${val}</div><div class="s">${sub}</div></div>${pct === undefined || pct === null ? '' : ring(pct, color)}</div>`;
const pct = (a, b) => (b ? (a / b) * 100 : 0);

let gid = 0;
function area(a, b, labels, la, lb, h = 210) {
  const W = 640, P = 30; gid++; const mx = Math.max(1, ...a, ...b) * 1.2;
  const pts = (s) => s.map((v, k) => [P + (k * (W - 2 * P)) / Math.max(1, s.length - 1), h - 28 - (v / mx) * (h - 50)]);
  const pa = pts(a), pb = pts(b), L = (p) => p.map(([x, y]) => `${x.toFixed(0)},${y.toFixed(0)}`).join(' ');
  const fill = `M${pa[0][0]},${h - 28} L${L(pa).replace(/ /g, ' L')} L${pa[pa.length - 1][0]},${h - 28} Z`;
  const grid = [0, 1, 2, 3].map((g) => { const y = (h - 28 - (g * (h - 50)) / 3).toFixed(0); return `<line x1="${P}" x2="${W - P}" y1="${y}" y2="${y}" stroke="#eef1f7"/>`; }).join('');
  return `<div class="legend"><span><i style="width:10px;height:10px;border-radius:3px;background:#2342ff"></i>${la}</span><span><i style="width:12px;height:3px;background:#f59e0b"></i>${lb}</span></div>
  <svg viewBox="0 0 ${W} ${h}" style="width:100%;height:auto" role="img" aria-label="${la} and ${lb}"><defs><linearGradient id="ga${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2342ff" stop-opacity=".28"/><stop offset="1" stop-color="#2342ff" stop-opacity="0"/></linearGradient></defs>${grid}
  <path d="${fill}" fill="url(#ga${gid})"/><polyline points="${L(pa)}" fill="none" stroke="#2342ff" stroke-width="3" stroke-linejoin="round"/><polyline points="${L(pb)}" fill="none" stroke="#f59e0b" stroke-width="2.5" stroke-dasharray="6 5"/>
  ${pa.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="4" fill="#fff" stroke="#2342ff" stroke-width="2"><title>${labels[i]}: ${a[i]} ${la.toLowerCase()}, ${b[i]} ${lb.toLowerCase()}</title></circle>`).join('')}
  ${pa.map(([x], i) => `<text x="${x}" y="${h - 8}" text-anchor="middle" font-size="11" fill="#6b7591">${labels[i]}</text>`).join('')}</svg>`;
}
function cols(vals, labels) {
  const W = 560, h = 200, n = vals.length, bw = ((W - 40) / n) * 0.56, mx = Math.max(1, ...vals) * 1.15, hi = vals.indexOf(Math.max(...vals));
  return `<svg viewBox="0 0 ${W} ${h}" style="width:100%;height:auto" role="img" aria-label="Column chart">${vals.map((v, k) => {
    const x = 20 + ((W - 40) / n) * (k + 0.5) - bw / 2, bh = (v / mx) * (h - 46), y = h - 26 - bh;
    return `<rect x="${x}" y="${y}" width="${bw}" height="${Math.max(bh, 2)}" rx="8" fill="${k === hi && v ? '#2342ff' : '#b9c6ff'}"/><text x="${x + bw / 2}" y="${y - 6}" text-anchor="middle" font-size="11" font-weight="700" fill="#3b4566">${v}</text><text x="${x + bw / 2}" y="${h - 8}" text-anchor="middle" font-size="11" fill="#6b7591">${esc(labels[k])}</text>`;
  }).join('')}</svg>`;
}
const hbars = (items) => items.length ? `<div class="hb">${items.map(([l, v]) => { const mx = Math.max(1, ...items.map((x) => x[1])); return `<div><div class="l"><span>${esc(l)}</span><b>${v}</b></div><div class="t"><div class="f" style="width:${(v / mx) * 100}%"></div></div></div>`; }).join('')}</div>` : empty('No data yet.');
function donut(parts, center, sub) {
  const c = 2 * Math.PI * 52; const tot = parts.reduce((s, p) => s + p[1], 0); let off = 0;
  const segs = tot ? parts.map(([, v, col]) => { const d = (c * v) / tot; const s = `<circle cx="70" cy="70" r="52" fill="none" stroke="${col}" stroke-width="18" stroke-dasharray="${d} ${c}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)"/>`; off += d; return s; }).join('') : `<circle cx="70" cy="70" r="52" fill="none" stroke="#eef1f8" stroke-width="18"/>`;
  return `<div style="display:flex;gap:22px;align-items:center;flex-wrap:wrap"><svg width="140" height="140" viewBox="0 0 140 140" role="img" aria-label="${sub}">${segs}<text x="70" y="70" text-anchor="middle" font-size="26" font-weight="800" fill="#0b1236" font-family="Outfit,Inter,sans-serif">${center}</text><text x="70" y="90" text-anchor="middle" font-size="11" fill="#6b7591">${sub}</text></svg><div style="flex:1;min-width:150px;display:flex;flex-direction:column;gap:10px">${parts.map(([l, v, col]) => `<div style="display:flex;align-items:center;gap:8px;font-size:13px"><span style="width:10px;height:10px;border-radius:3px;background:${col}"></span>${esc(l)}<b style="margin-left:auto">${v}</b></div>`).join('')}</div></div>`;
}

// ============ data helpers ============
const cands = () => S.candidates;
const reqs = () => S.candidates.flatMap((c) => c.requests.map((r) => ({ ...r, cand: c })));
const openReq = (c) => c.open_request;
const matchQ = (c) => !Q || [c.name, c.technology, c.phone].some((v) => String(v || '').toLowerCase().includes(Q.toLowerCase()));
function dueTag(r) {
  if (!r) return '<span class="muted">-</span>';
  const t = now();
  if (r.state === 'escalated') return toneTag(dur(t - r.due_at) + ' late', 'r');
  if (r.state === 'accepted') { const left = r.due_at - t; const frac = left / (r.deadline_h * H); return toneTag(dur(left) + ' left', frac < 0.25 ? 'a' : 'g'); }
  if (r.state === 'sent') return toneTag('Not set', 'n');
  if (r.state === 'done' && r.accepted_at) return toneTag('Done in ' + dur(r.done_at - r.accepted_at), r.due_at && r.done_at > r.due_at ? 'a' : 'g');
  return '<span class="muted">-</span>';
}
const lastNDays = (n) => { const out = []; const d = new Date(now()); d.setHours(0, 0, 0, 0); for (let i = n - 1; i >= 0; i--) out.push(d.getTime() - i * DAY); return out; };
const perDay = (times, days) => days.map((d) => times.filter((t) => t >= d && t < d + DAY).length);
const lastNWeeks = (n) => { const out = []; const d = new Date(now()); d.setHours(0, 0, 0, 0); const start = d.getTime() - ((d.getDay() + 6) % 7) * DAY; for (let i = n - 1; i >= 0; i--) out.push(start - i * 7 * DAY); return out; };
const perWeek = (times, weeks) => weeks.map((w) => times.filter((t) => t >= w && t < w + 7 * DAY).length);
const weekLabel = (w) => new Date(w).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const onTime = (list) => { const d = list.filter((r) => r.status === 'done' && r.due_at); return d.length ? Math.round(pct(d.filter((r) => r.done_at <= r.due_at).length, d.length)) : null; };
const fileLink = (f) => `<a href="/api/files/${f.id}" target="_blank" rel="noopener" style="font-weight:600">${esc(f.kind === 'input' ? (f.version ? 'Resume sent for change' : 'Resume from sales') : f.label)}${f.kind === 'input' ? ' · ' + new Date(f.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : ''}</a>`;
const latestFinal = (c) => [...c.files].reverse().find((f) => f.kind === 'final');
// Change 4: every resume version of a candidate, newest request first
function resumeHistory(c) {
  const rows = [...c.requests].sort((a, b) => b.id - a.id).map((r) => {
    const f = c.files.find((x) => x.request_id === r.id && x.kind === 'final') || c.files.find((x) => x.request_id === r.id);
    const timing = r.status === 'done' && r.due_at
      ? (r.done_at <= r.due_at ? toneTag('On time', 'g') : toneTag('Late', 'a'))
      : '<span class="muted">-</span>';
    return [f && f.version ? tag('v' + f.version) : '<span class="muted">-</span>', r.done_at ? when(r.done_at) : '<span class="muted">Not done</span>',
      r.type === 'change' ? 'Change' : 'New lead',
      esc((r.team === 'external' ? 'External' : 'Internal') + (r.assignee_name ? ' · ' + r.assignee_name : r.team ? ' · Not recorded' : '')),
      esc(r.raised_by_name || '-'), r.deadline_h ? r.deadline_h + ' h' : '-', timing, esc(r.special || '-'), f ? fileLink(f) : '-'];
  });
  return `<div class="kl" style="margin:14px 0 6px">Resume history</div>` + table(['Version', 'Done', 'Request', 'Team / writer', 'Raised by', 'Deadline', 'Timing', 'Notes', 'File'], rows, 1100);
}
// Change 3.7: per-person workload for Manager and Admin dashboards
function workloadCard() {
  const rs = reqs(); const m = new Date(now()); m.setDate(1); m.setHours(0, 0, 0, 0);
  const people = new Map();
  for (const r of rs) {
    if (!r.assignee_id) continue;
    if (!people.has(r.assignee_id)) people.set(r.assignee_id, { name: r.assignee_name || 'Not recorded', open: 0, done: 0, ontime: 0 });
    const p = people.get(r.assignee_id);
    if (r.status === 'accepted') p.open++;
    if (r.status === 'done' && r.done_at >= m.getTime()) { p.done++; if (r.due_at && r.done_at <= r.due_at) p.ontime++; }
  }
  const rows = [...people.values()].sort((a, b) => b.open - a.open || b.done - a.done).map((p) =>
    [esc(p.name), p.open, p.done, p.done ? toneTag(Math.round((p.ontime / p.done) * 100) + '%', p.ontime / p.done >= 0.8 ? 'g' : 'a') : '<span class="muted">-</span>']);
  return card('Workload by person', 'Open requests and resumes done this month', rows.length ? table(['Person', 'Open', 'Done this month', 'On time'], rows, 520) : empty('No one has been assigned yet.'));
}
function inPeriod(key, timestamp) {
  const month = F[`${key}_month`] || '';
  const from = F[`${key}_from`] || '';
  const to = F[`${key}_to`] || '';
  if (!month && !from && !to) return true;
  if (!Number.isFinite(timestamp)) return false;
  const date = new Date(timestamp);
  if (month) {
    const [year, value] = month.split('-').map(Number);
    if (date.getFullYear() !== year || date.getMonth() !== value - 1) return false;
  }
  const localDay = (value) => {
    const [year, monthValue, dayValue] = value.split('-').map(Number);
    return new Date(year, monthValue - 1, dayValue);
  };
  if (from && date < localDay(from)) return false;
  if (to) {
    const end = localDay(to);
    end.setDate(end.getDate() + 1);
    if (date >= end) return false;
  }
  return true;
}
const periodFilters = (key) => `<div style="display:flex;gap:14px;align-items:flex-end;flex-wrap:wrap"><label class="fl"><span class="kl">Month</span><input class="sel" type="month" data-filter="${key}_month" value="${esc(F[`${key}_month`] || '')}"></label>
  <label class="fl"><span class="kl">From</span><input class="sel" type="date" data-filter="${key}_from" value="${esc(F[`${key}_from`] || '')}"></label>
  <label class="fl"><span class="kl">To</span><input class="sel" type="date" data-filter="${key}_to" value="${esc(F[`${key}_to`] || '')}"></label></div>`;
const myTeamIds = (id) => S.users.filter((u) => u.reports_to === id).map((u) => u.id);
const isTL = (u) => u.perms.includes('profile.assign_sr');
const roleKind = (perms) => (perms.includes('admin.all') ? 'other' : perms.includes('profile.own') ? 'sr' : perms.includes('profile.assign_sr') ? 'tl' : 'other');
const isSR = (u) => u.perms.includes('profile.own');

// ============ views ============
const VIEWS = {};
const GROUPS = [
  { perm: 'admin.all', label: 'Admin', tabs: [['admin', 'Dashboard'], ['admin-profiles', 'All profiles'], ['sales-add', 'Add candidate'], ['admin-desk', 'Resume desk'], ['admin-escalations', 'Escalations'], ['admin-users', 'Users &amp; roles'], ['admin-logins', 'Login activity'], ['admin-settings', 'Settings']] },
  { perm: 'desk.manage', label: 'Resume desk', tabs: [['desk', 'Dashboard'], ['desk-candidates', 'Candidates'], ['desk-external', 'External timeline'], ['desk-escalations', 'Escalations']] },
  { perm: 'candidate.create', label: 'Sales', tabs: [['sales', 'Dashboard'], ['sales-add', 'Add candidate'], ['sales-list', 'My candidates']] },
  { perm: 'resume.work', label: 'Resume team', tabs: [['rt', 'Dashboard'], ['rt-queue', 'My queue']] },
  { perm: 'profile.assign', label: 'Marketing', tabs: [['mm', 'Dashboard'], ['mm-profiles', 'Profiles'], ['mm-escalations', 'Escalations']] },
  { perm: 'profile.assign_sr', label: 'Team lead', tabs: [['tl', 'Dashboard'], ['tl-profiles', 'Profiles'], ['tl-escalations', 'Escalations']] },
  { perm: 'profile.own', label: 'My work', tabs: [['sr', 'My profiles'], ['sr-change', 'Change requests'], ['sr-escalations', 'Escalations']] },
  { label: '', tabs: [['chats', 'Chats']] },
];
function myGroups() { return ME ? GROUPS.filter((g) => !g.perm || (ME.perms.includes('admin.all') ? g.perm === 'admin.all' : has(g.perm))) : []; }
function badge(key) {
  const rs = reqs(); const c = cands();
  const n = {
    'desk-escalations': rs.filter((r) => r.state === 'escalated').length,
    'desk-candidates': rs.filter((r) => r.status === 'unassigned').length,
    'desk-external': rs.filter((r) => r.team === 'external' && r.status === 'accepted').length,
    'rt-queue': rs.filter((r) => r.team === 'internal' && r.status === 'accepted' && r.assignee_id === ME.id).length,
    'chats': NOTIFS.length,
    'mm-profiles': c.filter((x) => x.mm_id === ME.id && !x.sr_id).length,
    'tl-profiles': c.filter((x) => x.tl_id === ME.id && !x.sr_id).length,
    'admin-escalations': openEsc(c).length,
    'mm-escalations': openEsc(mmList()).length,
    'tl-escalations': openEsc(mine('tl_id')).length,
    'sr-escalations': openEsc(mine('sr_id'), true).length,
  }[key];
  const red = key.endsWith('escalations');
  return n ? `<span class="badge" style="${red ? 'background:#dc2626' : ''}">${n}</span>` : '';
}

const bellSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>`;
function notifBell() {
  return `<div class="notif"><button class="btn bs notif-btn" data-act="notif-read-all" title="Notifications">${bellSvg}${NOTIFS.length ? `<span class="notif-count">${NOTIFS.length}</span>` : ''}</button><div class="notif-pop">${NOTIFS.length ? NOTIFS.map((n) => `<a class="notif-item" href="#/chats" data-chat="${n.chat_id}"><b>${esc(n.actor_name)}</b><span>${esc((n.preview || '').slice(0, 70))}</span></a>`).join('') : '<div class="muted" style="padding:10px">No new notifications</div>'}</div></div>`;
}

function render() {
  if (!ME) return showLogin();
  const groups = myGroups();
  if (!groups.length) { root.innerHTML = `<div class="top"><div class="card" style="padding:30px"><h1 class="hd">No access yet</h1><p class="muted">Your role has no permissions. Ask your Admin to set them.</p><button class="btn bs" data-act="logout">Log out</button></div></div>`; return; }
  const all = groups.flatMap((g) => g.tabs.map(([k, l]) => ({ k, l, g: g.label })));
  let key = location.hash.replace(/^#\/?/, '');
  if (!all.find((t) => t.k === key)) key = all[0].k;
  const v = VIEWS[key]();
  const focus = document.activeElement && document.activeElement.id === 'q' ? document.activeElement.selectionStart : null;
  const chatFocusId = document.activeElement && ['chat-input', 'chat-search'].includes(document.activeElement.id) ? document.activeElement.id : null;
  const chatCaret = chatFocusId ? document.activeElement.selectionStart : null;
  const y = scrollY;
  // keep a half-filled form exactly as it is (values, chosen files, cursor) while the rest of the page updates
  const keep = dirtyForm ? root.querySelector('form[data-guard][id]') : null;
  const ae = keep && keep.contains(document.activeElement) ? document.activeElement : null;
  const caret = ae && 'selectionStart' in ae ? [ae.selectionStart, ae.selectionEnd] : null;
  const dock = groups.map((g) => (groups.length > 1 && g.label ? `<span class="grp">${g.label}</span>` : '') + g.tabs.map(([k, l]) => `<a href="#/${k}" class="${k === key ? 'on' : ''}">${l}${badge(k)}</a>`).join('')).join('');
  root.innerHTML = `
  <div class="top">
    <div class="bar">
      <div class="brand"><img class="mark" src="/assets/logo-color.png" alt="NetBounce Placement LLC"><span class="sep"></span><div><b>Resume Tracker</b><small>RESUME DESK</small></div></div>
      <div class="tools">
        <span class="live" title="Changes from other people appear instantly"><i></i>Live</span>
        ${notifBell()}
        <label class="search"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input id="q" aria-label="Search" placeholder="Search candidates, technology..." value="${esc(Q)}"></label>
        <div class="who">${av(ME.name, 34, ME.avatar_url)}<div><b>${esc(ME.name)}</b><small>${esc(ME.role || 'No role')}</small></div></div>
        <button class="btn bs" data-act="settings" title="Profile settings">Settings</button>
        <button class="btn bs" data-act="password">Password</button>
        <button class="btn bs" data-act="logout">Log out</button>
      </div>
    </div>
    <div class="bar"><div class="title"><h1>${v.title}</h1><p>${v.sub}</p></div>${v.action || ''}</div>
    ${v.kpis ? `<div class="kpis">${v.kpis.join('')}</div>` : ''}
  </div>
  <div class="dockwrap"><nav class="dock" aria-label="Tabs">${dock}</nav></div>
  <main>${v.body}</main>`;
  let kept = false;
  if (keep) { const fresh = root.querySelector('#' + keep.id); if (fresh) { fresh.replaceWith(keep); kept = true; if (ae) { ae.focus(); try { if (caret) ae.setSelectionRange(...caret); } catch {} } } }
  scrollTo(0, y);
  if (focus !== null) { const q = document.getElementById('q'); q.focus(); q.setSelectionRange(focus, focus); }
  if (chatFocusId) { const el = document.getElementById(chatFocusId); if (el) { el.focus(); try { el.setSelectionRange(chatCaret, chatCaret); } catch {} } }
  if (!kept) { dirtyForm = false; if (v.after) v.after(); }
}

// ---------- RESUME DESK (Manager) ----------
function deskKpis() {
  const rs = reqs(); const wk = now() - 7 * DAY;
  const waiting = cands().filter((c) => c.waiting_marketing);
  const n = (s) => rs.filter((r) => r.state === s).length;
  const done = rs.filter((r) => r.status === 'done' && r.done_at > wk).length;
  const running = n('accepted') + n('escalated');
  return [kpi('Unassigned', n('unassigned'), 'Waiting for you'), kpi('Assigned this week', rs.filter((r) => r.assigned_at >= wk).length, '48-hour deadline starts on assignment'), kpi('Deadline running', n('accepted'), 'Within 48 hours', pct(n('accepted'), running), '#7c3aed'),
    kpi('Done, waiting for marketing', waiting.length, 'Choose a Marketing Manager'), kpi('Done this week', done, 'Resume work complete', onTime(rs.filter((r) => r.done_at > wk)), '#16a34a'), kpi('Escalated', n('escalated'), 'Past deadline', pct(n('escalated'), running), '#dc2626', true)];
}
const candidateStatus = (c) => c.waiting_marketing ? toneTag('Done · choose marketing team', 'a') : st(c.status);
function escAction(r) {
  const parts = [];
  if (!r.extended_h) parts.push(btn('Extend once', 'extend', { r: r.id }, 'bs'));
  if (r.team === 'external') parts.push(`<a class="btn bs" href="#/desk-external" data-ext="${r.cand.id}">Update</a>`);
  return `<div class="acts">${parts.join('')}</div>`;
}
VIEWS.desk = () => {
  const rs = reqs(); const days = lastNDays(7);
  const open = rs.filter((r) => r.status === 'accepted');
  const todo = rs.filter((r) => r.status === 'unassigned' && matchQ(r.cand));
  const waiting = cands().filter((c) => c.waiting_marketing && matchQ(c));
  const escs = rs.filter((r) => r.state === 'escalated' && matchQ(r.cand));
  const ot = (t) => onTime(rs.filter((r) => r.team === t));
  return {
    title: `Hello, ${esc(ME.name.split(' ')[0])}`, sub: 'Every lead and change request passes through you. Here is where things stand.', kpis: deskKpis(),
    body: row(col(card('Resumes this week', 'Received vs done, last 7 days', area(perDay(rs.map((r) => r.created_at), days), perDay(rs.filter((r) => r.done_at).map((r) => r.done_at), days), days.map(day), 'Received', 'Done')), 'w2'),
      col(card('Internal vs External', 'Open resumes by team', donut([['Internal', open.filter((r) => r.team === 'internal').length, '#2342ff'], ['External', open.filter((r) => r.team === 'external').length, '#a78bfa']], open.length, 'open') +
        `<div class="stat2"><div><div class="kl">Internal on time</div><div class="v">${ot('internal') ?? '-'}${ot('internal') !== null ? '%' : ''}</div></div><div style="background:#faf5ff"><div class="kl">External on time</div><div class="v">${ot('external') ?? '-'}${ot('external') !== null ? '%' : ''}</div></div></div>`), 'w1'))
      + row(col(card('Needs your action', `${todo.length + waiting.length} items`, (todo.length || waiting.length) ? todo.map((r) => escRow(`${esc(r.cand.name)} · ${r.type === 'change' ? 'change request' : 'new lead'}`, `${esc(r.cand.technology)} · from ${esc(r.raised_by_name)} · ${ago(r.created_at)}`, r.type === 'change' ? 'Change' : 'New lead', btn('Assign', 'assign', { r: r.id }), 'a')).join('') + waiting.map((c) => escRow(`${esc(c.name)} · choose marketing team`, `${esc(c.technology)} · waiting ${dur(c.marketing_wait_ms)} since resume completed`, 'Done', btn('Send to marketing', 'send-marketing', { c: c.id }), 'a')).join('') : empty('All caught up. Nothing to assign.'), '<a class="btn bs" href="#/desk-candidates">View all</a>')),
        col(card('Escalations', `${escs.length} open`, escs.length ? escs.map((r) => escRow(`${esc(r.cand.name)} · ${teamLabel(r)}`, `${r.deadline_h} h deadline passed ${dur(now() - r.due_at)} ago${r.esc_level === 'admin' ? ' · also with Admin' : ''}`, 'Escalated', escAction(r))).join('') : empty('No escalations. Everything is on time.'), '<a class="btn bs" href="#/desk-escalations">Open</a>'))) + workloadCard(),
  };
};
VIEWS['admin-desk'] = () => {
  const view = VIEWS['desk-candidates']();
  view.title = 'Resume desk';
  view.sub = 'Assign resume teams, update External timelines, and send completed resumes to Marketing.';
  return view;
};
VIEWS['desk-candidates'] = () => {
  let list = cands().filter(matchQ);
  const f = (k) => F[k] ?? 'All';
  if (f('dc_st') !== 'All') list = list.filter((c) => c.status === f('dc_st').toLowerCase());
  if (f('dc_team') !== 'All') list = list.filter((c) => c.current && c.current.team === f('dc_team').toLowerCase());
  if (F.dc_type && F.dc_type !== 'all') list = list.filter((c) => c.current && c.current.type === F.dc_type);
  if (F.dc_by && F.dc_by !== 'all') list = list.filter((c) => c.current && String(c.current.raised_by) === F.dc_by);
  if (F.dc_mm && F.dc_mm !== 'all') list = list.filter((c) => String(c.mm_id || '') === F.dc_mm);
  if (F.dc_dl && F.dc_dl !== 'all') list = list.filter((c) => c.current && String(c.current.deadline_h) === F.dc_dl);
  list = list.filter((c) => inPeriod('dc', c.current ? c.current.created_at : c.created_at));
  const raisers = [...new Map(reqs().map((r) => [r.raised_by, r.raised_by_name])).entries()];
  const mms = S.users.filter((u) => u.perms.includes('profile.assign'));
  const rows = list.map((c) => {
    const r = c.current;
    const externalAction = r && r.team === 'external' && r.status !== 'done'
      ? (has('admin.all') ? btn('Update External', 'external-update', { r: r.id }, 'bs') : `<a class="btn bs" href="#/desk-external" data-ext="${c.id}">Update</a>`)
      : '';
    const act = `<div class="acts">${r && r.status === 'unassigned' ? btn('Assign', 'assign', { r: r.id }) : ''}${r && r.status === 'accepted' && has('desk.manage') ? btn('Reassign', 'assign', { r: r.id }, 'bs') : ''}${externalAction}${c.waiting_marketing ? btn('Send to marketing', 'send-marketing', { c: c.id }, 'bp') : ''}${has('desk.manage') && r && r.status === 'accepted' ? btn('Upload', 'done', { r: r.id }, 'bs') : ''}${r && r.status === 'accepted' && r.state === 'escalated' && !r.extended_h ? btn('Extend once', 'extend', { r: r.id }, 'bs') : ''}${btn('History', 'history', { c: c.id }, 'bs')}${btn('View', 'view', { c: c.id }, 'bs')}</div>`;
    return [nm(c.name, c.phone), esc(c.technology) + (r && r.tech_change ? ' ' + tag('Tech change', '#fff7ed', '#9a3412') : ''), typeTag(r), esc(r ? r.raised_by_name : c.created_by_name), teamLabel(r), candidateStatus(c), c.waiting_marketing ? toneTag('Waiting ' + dur(c.marketing_wait_ms), 'a') : dueTag(r), act];
  });
  return {
    title: 'All candidates', sub: 'One row per candidate, showing only its current status.', kpis: deskKpis(),
    body: filters(fseg('Status', 'dc_st', ['All', 'Unassigned', 'accepted', 'Done', 'Escalated'], ['All', 'Unassigned', 'Deadline running', 'Done', 'Escalated']), fseg('Resume team', 'dc_team', ['All', 'Internal', 'External']),
      sel('dc_type', 'Request', [['all', 'New lead + Change'], ['new', 'New lead'], ['change', 'Change']]), periodFilters('dc'),
      sel('dc_by', 'Raised by', [['all', 'Everyone'], ...raisers.map(([id, n]) => [String(id), n])]), sel('dc_mm', 'Marketing', [['all', 'All teams'], ...mms.map((u) => [String(u.id), u.name])]),
      sel('dc_dl', 'Deadline', [['all', 'Any'], ...[...new Set([...reqs().map((r) => r.deadline_h).filter(Boolean), RESUME_DEADLINE_H])].sort((a, b) => a - b).map((h) => [String(h), h + ' h'])]))
      + card('Candidates', `Showing ${list.length} of ${cands().length}`, table(['Candidate', 'Technology', 'Request', 'Raised by', 'Team', 'Status', 'Deadline / waiting', ''], rows, 1250), exportButtons(list)),
  };
};
VIEWS['desk-external'] = () => {
  const list = reqs().filter((r) => r.team === 'external' && r.status !== 'done' && matchQ(r.cand) && inPeriod('dx', r.created_at));
  const cur = list.find((r) => r.cand.id === UI.ext) || list[0];
  let panel = empty('No External resumes are open right now.');
  if (cur) {
    const c = cur.cand; const s = cur.status;
    panel = `<div class="li" style="background:#f6f8fc;border:0">${nm(c.name, `${c.technology} · from ${cur.raised_by_name}`, true)}<span style="margin-left:auto" class="acts">${typeTag(cur)}${st(cur.state)}</span></div>
      <div class="step done"><div class="n">✓</div><div class="t"><b>Sent</b><div>Assigned to ${cur.assignee_name ? esc(cur.assignee_name) + ' (External)' : 'External'}${cur.assignee_name ? '' : ' · Not recorded'} on ${when(cur.assigned_at)}</div></div></div>
      <div class="step done"><div class="n">✓</div><div class="t"><b>48-hour deadline started</b><div>Started on assignment · due ${when(cur.due_at)}</div></div>${dueTag(cur)}</div>
      <div class="step ${s === 'accepted' ? 'on' : ''}"><div class="n">3</div><div class="t"><b>Done</b><div>${cur.type === 'change' ? 'Upload the updated resume. It returns to the same marketing team.' : 'Upload the final resume. The Manager will choose a Marketing Manager next.'}</div></div>${s === 'accepted' ? btn('Upload resume', 'done', { r: cur.id }) : ''}</div>
      ${cur.state === 'escalated' && !cur.extended_h ? `<div style="display:flex;justify-content:flex-end">${btn('Extend deadline once', 'extend', { r: cur.id }, 'bs')}</div>` : ''}
      <div class="kv"><div><span>Technology change</span><b>${cur.tech_change ? 'Yes' : 'No'}</b></div>${cur.special ? `<div style="display:block"><span>Special requirements</span><div style="margin-top:4px">${esc(cur.special)}</div></div>` : ''}<div><span>Files</span><span class="acts">${c.files.filter((f) => f.request_id === cur.id || f.kind === 'doc').map(fileLink).join(' · ') || '-'}</span></div></div>`;
  }
  return {
    title: 'External timeline', sub: 'The External team has no login. You record each step for them here.',
    kpis: [kpi('External open', list.length, 'Across all stages'), kpi('Deadline running', list.filter((r) => r.state === 'accepted').length, '48 hours from assignment'), kpi('Escalated', list.filter((r) => r.state === 'escalated').length, 'Past deadline', null, '', true)],
    body: filters(periodFilters('dx')) + row(col(card('External candidates', `${list.length} open`, list.length ? `<div class="list">${list.map((r) => `<div class="li click ${cur && r.id === cur.id ? 'on' : ''}" data-act="pick-ext" data-c="${r.cand.id}">${nm(r.cand.name, r.cand.technology)}<span style="margin-left:auto">${st(r.state)}</span></div>`).join('')}</div>` : empty('Nothing open.')), 'w1'),
      col(card('Update timeline', cur ? 'Current status: ' + C[cur.state][3] : '', panel), 'w2')),
  };
};
VIEWS['desk-escalations'] = () => {
  const show = F.de_show || 'Open';
  let list = reqs().filter((r) => matchQ(r.cand) && (show === 'Open' ? r.state === 'escalated' : show === 'Closed' ? r.status === 'done' && r.due_at && r.done_at > r.due_at : r.state === 'escalated' || (r.status === 'done' && r.due_at && r.done_at > r.due_at)));
  if (F.de_team && F.de_team !== 'All') list = list.filter((r) => r.team === F.de_team.toLowerCase());
  list = list.filter((r) => inPeriod('de', r.due_at));
  const all = reqs();
  const rows = list.map((r) => [nm(r.cand.name, r.cand.technology), teamLabel(r), r.deadline_h + ' h', r.state === 'escalated' ? toneTag(dur(now() - r.due_at) + ' late', 'r') : toneTag('Closed · ' + dur(r.done_at - r.due_at) + ' late', 'n'),
    r.esc_level === 'admin' ? tag('Admin', '#fee2e2', '#991b1b') : r.state === 'escalated' ? tag('Manager') : '-', r.extended_h ? `+${r.extended_h} h · ${esc(r.extend_reason)}` : '<span class="muted">Not extended</span>', r.state === 'escalated' ? escAction(r) : btn('View', 'view', { c: r.cand.id }, 'bs')]);
  const month = new Date(now()); month.setDate(1); month.setHours(0, 0, 0, 0);
  return {
    title: 'Escalations', sub: `Resumes past their deadline. After ${S.settings.admin_after_h} h late they also go to Admin.`,
    kpis: [kpi('Open', all.filter((r) => r.state === 'escalated').length, 'Need action now', null, '', true), kpi('With Admin', all.filter((r) => r.esc_level === 'admin').length, `${S.settings.admin_after_h} h past deadline`), kpi('Closed this month', all.filter((r) => r.status === 'done' && r.due_at && r.done_at > r.due_at && r.done_at > month.getTime()).length, 'Done after the deadline'), kpi('Extensions used', all.filter((r) => r.extended_h).length, 'One per request')],
    body: filters(fseg('Show', 'de_show', ['Open', 'Closed', 'All']), fseg('Resume team', 'de_team', ['All', 'Internal', 'External']), periodFilters('de')) + card('Escalated resumes', '', table(['Candidate', 'Team', 'Deadline', 'Late by', 'Level', 'Extension', ''], rows, 960)),
  };
};

// ---------- SALES ----------
function salesEventText(e) {
  const actor = e.actor_name || 'A team member';
  const role = e.actor_role ? ` (${e.actor_role === 'Marketing TL' ? 'TL' : e.actor_role === 'Sales Team Lead' ? 'Sales lead' : e.actor_role})` : '';
  if (e.action === 'Added') return `Candidate added by ${actor}${role}`;
  if (e.action === 'Change requested') return `Change request raised by ${actor}${role}`;
  if (e.action === 'Sent') return `Sent to ${e.detail || 'the resume team'} by ${actor}${role}`;
  if (e.action === 'Reassigned') return `Reassigned to ${e.detail || ''} by ${actor}${role}`;
  if (e.action === 'Accepted') return `Accepted by ${actor}${role} · ${e.detail || ''}`;
  if (e.action === 'Done') return `${e.detail || 'Resume completed'} by ${actor}${role}`;
  if (e.action === 'Sent to marketing') return `Sent to ${e.detail}'s marketing team by ${actor}${role}`;
  if (e.action === 'Given to SR') return `Given to SR ${e.detail} by ${actor}${role}`;
  if (e.action === 'Given to TL') return `Given to TL ${e.detail} by ${actor}${role}`;
  return `${e.action}${e.detail ? ' · ' + e.detail : ''} by ${actor}${role}`;
}
function salesKpis() {
  const c = cands(); const m = new Date(now()); m.setDate(1); m.setHours(0, 0, 0, 0);
  const done = c.filter((x) => x.status === 'done').length;
  const changes = c.reduce((n, candidate) => n + candidate.requests.filter((r) => r.type === 'change' && r.status !== 'done').length, 0);
  return [kpi('Added this month', c.filter((x) => x.created_at >= m.getTime()).length, 'By your team'), kpi('With resume team', c.filter((x) => x.status === 'accepted').length, 'Assigned to a resume team'),
    kpi('Done', done, 'Resume work complete', pct(done, c.length), '#16a34a'), kpi('Change requests', changes, 'Open on your candidates'), kpi('Escalated', c.filter((x) => x.status === 'escalated').length, 'Your candidates only', null, '', true)];
}
VIEWS.sales = () => {
  const c = cands(); const weeks = lastNWeeks(6);
  const techs = Object.entries(c.reduce((a, x) => ((a[x.technology] = (a[x.technology] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const escs = c.filter((x) => x.status === 'escalated');
  const updates = c.flatMap((candidate) => candidate.events.map((event) => ({ ...event, candidate })))
    .sort((a, b) => b.at - a.at || b.id - a.id).slice(0, 10);
  return {
    title: `Hi ${esc(ME.name.split(' ')[0])}`, sub: 'How your closed candidates are moving through the resume desk.', kpis: salesKpis(), action: '<a class="btn bp bl" href="#/sales-add">+ Add candidate</a>',
    body: row(col(card('Added vs done', 'Per week', area(perWeek(c.map((x) => x.created_at), weeks), perWeek(c.flatMap((x) => x.requests.filter((r) => r.done_at).map((r) => r.done_at)), weeks), weeks.map(weekLabel), 'Added', 'Done')), 'w2'), col(card('By technology', 'Your candidates', hbars(techs)), 'w1'))
      + row(col(card('Escalations', 'Only your candidates', escs.length ? escs.map((x) => escRow(`${esc(x.name)} · ${esc(x.technology)}`, `Resume is ${dur(now() - x.current.due_at)} past its ${x.current.deadline_h} h deadline. The resume desk is on it.`, 'Escalated')).join('') : empty('None of your candidates are late.'))),
        col(card('Recent candidates', '', c.length ? `<div class="list">${c.slice(0, 5).map((x) => `<div class="li click" data-act="view" data-c="${x.id}">${nm(x.name, `${x.technology} · ${ago(x.created_at)}`, true)}<span style="margin-left:auto">${st(x.status)}</span></div>`).join('')}</div>` : empty('No candidates yet. Add your first one.'), '<a class="btn bs" href="#/sales-list">See all</a>')))
      + card('Latest updates', 'Live activity on candidates added by you and your team', updates.length ? `<div class="list">${updates.map((event) => `<div class="li"><div style="flex:1"><b>${esc(event.candidate.name)}</b><div class="muted" style="font-size:13px">${esc(salesEventText(event))}</div></div><small class="muted">${when(event.at)}</small></div>`).join('')}</div>` : empty('No updates yet.'), '<a class="btn bs" href="#/sales-list">See all</a>'),
  };
};
function templateFields(prefix, pre = {}, changeRequest = false) {
  const fields = `<div class="grid2">
    <label class="field"><span>1. Candidate name <span class="req">*</span></span><input class="inp" name="name" required value="${esc(pre.name || '')}" ${pre.lock ? 'readonly' : ''} placeholder="e.g. Rohit Verma"></label>
    <label class="field"><span>2. Contact number <span class="req">*</span></span><input class="inp" name="phone" required value="${esc(pre.phone || '')}" placeholder="+91"></label>
    <label class="field"><span>3. Technology <span class="req">*</span></span><input class="inp" name="technology" required value="${esc(pre.technology || '')}" placeholder="e.g. Java Full Stack"></label>
  </div>`;
  return fields + (changeRequest
    ? `<label class="field"><span>4. Technology Change - Y/N <span class="req">*</span></span><select class="sel" name="tech_change" required style="height:46px"><option value="">Choose Yes or No</option><option value="yes">Yes</option><option value="no">No</option></select></label>
      <label class="field"><span>5. Any Special Requirements</span><textarea class="inp" name="special" placeholder="Anything the resume team must know"></textarea></label>
      ${dropZone('resume', '6. Resume (Attach Latest Resume)', 'Drop the latest resume here, or browse')}`
    : '<label class="field">4. Any special requirements<textarea class="inp" name="special" placeholder="Anything the resume team must know"></textarea></label>');
}
const dropZone = (name, label, hint, req = true) => `<div class="field"><span>${label} ${req ? '<span class="req">*</span>' : ''}</span><label class="drop" data-drop><span class="ic"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 16V4m0 0-4 4m4-4 4 4M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg></span><span class="dn" style="flex:1;min-width:160px;color:#3b4566">${hint}</span><span class="btn bs">Browse</span><input type="file" name="${name}" ${req ? 'required' : ''} accept=".pdf,.doc,.docx,.rtf,.txt,.png,.jpg,.jpeg"></label></div>`;
VIEWS['sales-add'] = () => {
  const s = S.settings;
  const isAdmin = has('admin.all');
  const form = `<form id="addform" data-guard style="display:flex;flex-direction:column;gap:22px">
    ${card('Candidate Resume Alteration Template', 'Part A · New lead', templateFields('a'), tag('Step 1 of 2'))}
    ${card('Documents', 'Part B · attach each required document', `<div class="grid2">${s.documents.map((doc) => dropZone('doc_' + doc.key, esc(doc.label), (doc.required ? 'Required · ' : 'Optional · ') + esc(doc.label), doc.required)).join('')}</div>
      <div class="err" id="adderr"></div>
      <div style="display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap"><button type="reset" class="btn bs">Clear</button><button class="btn bp bl" id="addsubmit" type="submit" disabled>Submit to Manager</button></div>`, tag('Step 2 of 2'))}
  </form>`;
  return {
    title: 'Add candidate', sub: 'Fill the template once. The Manager picks it up from here.', kpis: isAdmin ? null : salesKpis(), body: form,
    after: () => {
      const f = document.getElementById('addform'); const b = document.getElementById('addsubmit');
      const check = () => { b.disabled = !f.checkValidity(); };
      f.addEventListener('input', check); f.addEventListener('change', check); f.addEventListener('reset', () => setTimeout(() => { f.querySelectorAll('[data-drop]').forEach(resetDrop); check(); }));
      f.addEventListener('submit', async (e) => {
        e.preventDefault(); b.disabled = true; b.textContent = 'Submitting...';
        try { await api('/api/candidates', { method: 'POST', form: new FormData(f) }); toast('Candidate sent to the Manager'); dirtyForm = false; location.hash = isAdmin ? '#/admin-profiles' : '#/sales-list'; await refresh(); }
        catch (ex) { document.getElementById('adderr').textContent = ex.message; b.disabled = false; b.textContent = 'Submit to Manager'; }
      });
    },
  };
};
VIEWS['sales-list'] = () => {
  let list = cands().filter(matchQ);
  if (F.sl_st && F.sl_st !== 'All') list = list.filter((c) => c.status === F.sl_st.toLowerCase());
  list = list.filter((c) => inPeriod('sl', c.created_at));
  return {
    title: 'My candidates', sub: 'Everything your team has added, with its current status.', kpis: salesKpis(), action: '<a class="btn bp bl" href="#/sales-add">+ Add candidate</a>',
    body: filters(fseg('Status', 'sl_st', ['All', 'Unassigned', 'accepted', 'Done', 'Escalated'], ['All', 'Unassigned', 'Deadline running', 'Done', 'Escalated']), periodFilters('sl'))
      + card('Candidates', `${list.length} shown`, table(['Candidate', 'Technology', 'Added by', 'Latest request', 'Status', 'Deadline', 'Latest resume', 'Marketing', ''], list.map((c) => {
        const latest = latestFinal(c);
        const request = c.current && c.current.type === 'change' ? tag('Change requested', '#fef3c7', '#92400e') : typeTag(c.current);
        const resume = latest ? `${tag('v' + latest.version)} ${fileLink(latest)}` : '<span class="muted">-</span>';
        return [nm(c.name, c.phone), esc(c.technology), esc(c.created_by_name), request, st(c.status), dueTag(c.current), resume, esc(c.mm_name || '-'), btn('View', 'view', { c: c.id }, 'bs')];
      }), 1120)),
  };
};

// ---------- RESUME TEAM ----------
// Resume team lists: own requests by default (Change 3), whole team on request
function rtList(all) { const rs = reqs().filter((r) => r.team === 'internal'); return all ? rs : rs.filter((r) => r.assignee_id === ME.id); }
function rtKpis() {
  const rs = rtList(); const wk = now() - 7 * DAY;
  return [kpi('Assigned today', rs.filter((r) => r.assigned_at >= new Date(now()).setHours(0, 0, 0, 0)).length, '48-hour deadline starts immediately'), kpi('Deadline running', rs.filter((r) => r.state === 'accepted').length, 'Within 48 hours'),
    kpi('Due in 6 h', rs.filter((r) => r.state === 'accepted' && r.due_at - now() < 6 * H).length, 'Finish these first', null), kpi('Done this week', rs.filter((r) => r.status === 'done' && r.done_at > wk).length, 'Sent to marketing', onTime(rs.filter((r) => r.done_at > wk)), '#16a34a'),
    kpi('Escalated', rs.filter((r) => r.state === 'escalated').length, 'Past deadline', null, '', true)];
}
VIEWS.rt = () => {
  const rs = rtList(); const days = lastNDays(7); const t = now();
  const acc = rs.filter((r) => r.state === 'accepted');
  const b = [['Under 6 h left', acc.filter((r) => r.due_at - t < 6 * H), '#fff7ed', '#c2410c'], ['6 to 24 h left', acc.filter((r) => r.due_at - t >= 6 * H && r.due_at - t < 24 * H), '#fefce8', '#a16207'], ['More than 24 h', acc.filter((r) => r.due_at - t >= 24 * H), '#f0fdf4', '#15803d']];
  const escs = rs.filter((r) => r.state === 'escalated');
  const deadlineHours = [...new Set([...rs.map((r) => r.deadline_h).filter(Boolean), RESUME_DEADLINE_H])].sort((a, b) => a - b);
  const mix = deadlineHours.map((h, i) => [h + ' h', rs.filter((r) => r.deadline_h === h).length, ['#f59e0b', '#2342ff', '#a78bfa', '#0ea5e9', '#16a34a'][i % 5]]);
  return {
    title: 'Resume team', sub: 'Your workload, deadlines and anything running late.', kpis: rtKpis(),
    body: row(col(card('Done per day', 'Last 7 days, against what arrived', area(perDay(rs.filter((r) => r.done_at).map((r) => r.done_at), days), perDay(rs.map((r) => r.assigned_at || r.created_at), days), days.map(day), 'Done', 'Arrived')), 'w2'),
      col(card('Time left', 'Assigned resumes', `<div class="list">${b.map(([l, list, bg, fg]) => `<div class="li" style="background:${bg};border:0"><div class="hd" style="font-size:28px;font-weight:800;color:${fg};width:40px">${list.length}</div><div style="flex:1"><b>${l}</b><div class="muted" style="font-size:12px">${list.map((r) => esc(r.cand.name)).join(', ') || 'None'}</div></div></div>`).join('')}</div>`), 'w1'))
      + row(col(card('Escalations', 'Your team', escs.length ? escs.map((r) => escRow(`${esc(r.cand.name)} · ${esc(r.cand.technology)}`, `${r.deadline_h} h deadline passed ${dur(t - r.due_at)} ago`, 'Escalated', btn('Upload now', 'done', { r: r.id }))).join('') : empty('Nothing late. Nice work.'))), col(card('Deadline mix', 'All assigned so far', donut(mix, mix.reduce((s, m) => s + m[1], 0), 'assigned')))),
  };
};
VIEWS['rt-queue'] = () => {
  const show = F.rq_show || 'Open';
  let list = rtList(F.rq_scope === 'team').filter((r) => matchQ(r.cand) && (show === 'Open' ? r.status !== 'done' : r.status === 'done'));
  if (F.rq_type && F.rq_type !== 'all') list = list.filter((r) => r.type === F.rq_type);
  list = list.filter((r) => inPeriod('rq', r.created_at));
  list.sort((a, b) => (a.due_at || 9e15) - (b.due_at || 9e15));
  return {
    title: 'My queue', sub: 'The 48-hour deadline starts as soon as a task is assigned. Upload the final resume when ready.', kpis: rtKpis(),
    body: filters(...(has('desk.manage') ? [fseg('Assign to', 'rq_scope', ['mine', 'team'], ['Mine', 'Whole team'])] : []), fseg('Show', 'rq_show', ['Open', 'Done']), sel('rq_type', 'Request', [['all', 'All'], ['new', 'New lead'], ['change', 'Change']]), periodFilters('rq'))
      + card('Assigned to us', 'Sorted by time left', table(['Candidate', 'Technology', 'Request', 'Status', 'Time left', ''], list.map((r) => [nm(r.cand.name, 'Internal request'), esc(r.cand.technology) + (r.tech_change ? ' ' + tag('Tech change', '#fff7ed', '#9a3412') : ''), typeTag(r), st(r.state), dueTag(r),
        r.status === 'accepted' && r.assignee_id === ME.id ? btn('Upload resume', 'done', { r: r.id }) : btn('View', 'view', { c: r.cand.id }, 'bs')]), 860)),
  };
};

// ---------- ESCALATIONS (shared) ----------
// One list of every escalation, open or resolved, worked out from the candidates the user can see.
function escItems(list, srOnly) {
  const out = []; const t = now(); const lim = S.settings.sr_assign_h * H;
  for (const c of list) {
    for (const r of c.requests) {
      if (!r.due_at) continue;
      const open = r.state === 'escalated', late = r.status === 'done' && r.done_at > r.due_at;
      if (!open && !late) continue;
      out.push({ c, r, kind: r.type === 'change' ? 'change' : 'desk', open, late: (open ? t : r.done_at) - r.due_at, at: r.due_at,
        title: r.type === 'change' ? 'Change request past its deadline' : 'Resume past its deadline',
        where: `Resume desk · ${r.team === 'external' ? 'External' : 'Internal'}${r.assignee_name ? ' · ' + r.assignee_name : ''} · ${r.deadline_h} h deadline${r.extended_h ? ` (+${r.extended_h} h extension)` : ''}`,
        level: open ? (r.esc_level === 'admin' ? 'Admin' : 'Manager') : 'Resolved' });
    }
    if (c.profile_at && !srOnly) {
      const waited = (c.sr_id ? c.sr_at : t) - c.profile_at;
      if (waited > lim) out.push({ c, kind: 'sr', open: !c.sr_id, late: waited - lim, at: c.profile_at + lim, title: 'Not given to an SR in time',
        where: `Marketing · ${c.mm_name || ''}'s team${c.tl_name ? ' · TL ' + c.tl_name : ''} · limit ${S.settings.sr_assign_h} h`, level: c.sr_id ? 'Resolved' : 'Marketing' });
    }
  }
  return out.sort((a, b) => b.open - a.open || b.late - a.late);
}
const lc = (t) => t.charAt(0).toLowerCase() + t.slice(1);
const openEsc = (list, srOnly) => escItems(list, srOnly).filter((e) => e.open);
const mmList = () => cands().filter((c) => c.mm_id === ME.id);
const LEVEL = { Admin: ['#fee2e2', '#991b1b'], Manager: ['#fee2e2', '#b91c1c'], Marketing: ['#fef3c7', '#92400e'], Resolved: ['#dcfce7', '#166534'] };
function escAct(e, assignTab) {
  const a = [];
  if (e.open && e.kind === 'sr' && assignTab) a.push(`<a class="btn bp" href="#/${assignTab}">Assign SR</a>`);
  if (e.open && e.kind !== 'sr' && has('desk.manage') && !e.r.extended_h) a.push(btn('Extend once', 'extend', { r: e.r.id }, 'bs'));
  a.push(btn('View', 'view', { c: e.c.id }, 'bs'));
  return `<div class="acts">${a.join('')}</div>`;
}
function escView(key, list, { title, sub, assignTab, srOnly, who }) {
  const all = escItems(list, srOnly).filter((e) => matchQ(e.c) && inPeriod(key, e.at));
  const show = F[key + '_show'] || 'Open'; const type = F[key + '_type'] || 'all';
  let rows = all.filter((e) => (show === 'Open' ? e.open : show === 'Resolved' ? !e.open : true));
  if (type !== 'all') rows = rows.filter((e) => e.kind === type);
  const open = all.filter((e) => e.open); const m = new Date(now()); m.setDate(1); m.setHours(0, 0, 0, 0);
  const types = [['all', 'All types'], ['desk', 'Resume past deadline'], ['change', 'Change request late'], ...(srOnly ? [] : [['sr', 'Not given to an SR']])];
  return {
    title, sub,
    kpis: [kpi('Open', open.length, 'Need action now', null, '', true), kpi('Longest open', open.length ? dur(Math.max(...open.map((e) => e.late))) : '-', 'Late by'),
      kpi('At Admin level', open.filter((e) => e.level === 'Admin').length, `${S.settings.admin_after_h} h past deadline`), kpi('Resolved this month', all.filter((e) => !e.open && e.at >= m.getTime()).length, 'Closed after being late')],
    body: filters(fseg('Show', key + '_show', ['Open', 'Resolved', 'All']), sel(key + '_type', 'Type', types), periodFilters(key))
      + (show !== 'Resolved' && open.length ? `<div class="list">${open.filter((e) => type === 'all' || e.kind === type).slice(0, 3).map((e) => escRow(`${esc(e.c.name)} · ${lc(e.title)}`, `${esc(e.where)} · late by ${dur(e.late)}${who ? ' · ' + who(e) : ''}`, e.level, escAct(e, assignTab), e.kind === 'sr' ? 'a' : 'r')).join('')}</div>` : '')
      + card(show === 'Open' ? 'Open escalations' : show === 'Resolved' ? 'Resolved escalations' : 'All escalations', `${rows.length} shown · updates live`,
        rows.length ? table(['Candidate', 'Issue', 'Since', 'Late by', 'Level', ''], rows.map((e) => [nm(e.c.name, e.c.technology), `<b style="font-size:13px">${e.title}</b><div class="muted" style="font-size:12px">${esc(e.where)}</div>`, when(e.at), toneTag(dur(e.late), e.open ? 'r' : 'n'), tag(e.level, ...LEVEL[e.level]), escAct(e, assignTab)]), 980)
          : empty(show === 'Open' ? 'No open escalations. Everything is on time.' : 'Nothing here yet.')),
  };
}
VIEWS['admin-escalations'] = () => escView('ae', cands(), { title: 'Escalations', sub: 'Every escalation in the company: resume desk and marketing.', who: (e) => (e.kind === 'sr' ? 'owner: ' + (e.c.tl_name || e.c.mm_name || '-') : 'owner: Manager') });
VIEWS['mm-escalations'] = () => escView('me', mmList(), { title: 'Escalations', sub: 'Late resumes headed to your team, and profiles not given to an SR in time.', assignTab: 'mm-profiles' });
VIEWS['tl-escalations'] = () => escView('te', mine('tl_id'), { title: 'Escalations', sub: 'Profiles in your team that are late. Escalated to you and your marketing manager.', assignTab: 'tl-profiles' });
VIEWS['sr-escalations'] = () => escView('se', mine('sr_id'), { title: 'Escalations', sub: 'Your profiles whose change requests are past their deadline at the resume desk.', srOnly: true });

// ---------- MARKETING MANAGER ----------
function mine(field) { return cands().filter((c) => c[field] === ME.id); }
function mmKpis(field) {
  const list = mine(field); const escList = field === 'mm_id' ? mmList() : list;
  return [kpi(field === 'mm_id' ? 'Needs SR' : 'To assign', list.filter((c) => !c.sr_id).length, field === 'mm_id' ? 'Assign an SR from View' : 'Give these to an SR'), kpi('With SRs', list.filter((c) => c.profile_status === 'with_sr').length, 'Active profiles'),
    kpi('Change requests', list.filter((c) => c.profile_status === 'change').length, 'Open'), kpi('Escalated', openEsc(escList).length, 'Need your action', null, '', true)];
}
function teamPeople() {
  if (has('profile.assign')) { const tls = S.users.filter((u) => u.reports_to === ME.id && isTL(u) && u.active); const srs = S.users.filter((u) => u.active && isSR(u) && (u.reports_to === ME.id || tls.some((t) => t.id === u.reports_to))); return { tls, srs }; }
  return { tls: [], srs: S.users.filter((u) => u.reports_to === ME.id && isSR(u) && u.active) };
}
function assignCell(c) {
  const { tls, srs } = teamPeople();
  const isMM = has('profile.assign') && c.mm_id === ME.id;
  let opts = isMM ? tls.map((u) => `<option value="${u.id}" ${c.tl_id === u.id && !c.sr_id ? 'selected' : ''}>${esc(u.name)} (TL)</option>`) : [];
  if (isMM) {
    const groups = new Map();
    for (const u of srs) { if (!groups.has(u.reports_to)) groups.set(u.reports_to, []); groups.get(u.reports_to).push(u); }
    opts = opts.concat([...groups.entries()].map(([tlId, list]) => `<optgroup label="${esc((user(Number(tlId)) || {}).name || 'Team')}'s team">${list.map((u) => `<option value="${u.id}" ${c.sr_id === u.id ? 'selected' : ''}>${esc(u.name)} (SR)</option>`).join('')}</optgroup>`));
  } else {
    opts = opts.concat(srs.map((u) => `<option value="${u.id}" ${c.sr_id === u.id ? 'selected' : ''}>${esc(u.name)}${has('profile.assign') ? ' (SR)' : ''}</option>`));
  }
  return `<div class="acts"><select class="sel" data-assign-sel="${c.id}" aria-label="Assign to"><option value="">Choose ${isMM ? 'TL or SR' : 'SR'}</option>${opts.join('')}</select>${btn(c.sr_id ? 'Reassign' : 'Assign', 'assign-profile', { c: c.id }, c.sr_id ? 'bs' : 'bp')}</div>`;
}
const profStatus = (c) => (c.mkt_escalated ? st('escalated', 'Needs SR · ' + dur(now() - c.profile_at)) : c.open_request && c.open_request.state === 'escalated' ? st('escalated', 'Change late') : st(c.profile_status));
function profileTable(list) {
  return table(['Candidate', 'Technology', 'Resume', 'Assigned to', 'Status', ''], list.map((c) => {
    const f = latestFinal(c);
    const assigned = has('profile.assign') && c.mm_id === ME.id
      ? assignCell(c)
      : c.sr_id ? esc([c.tl_name, c.sr_name].filter(Boolean).join(' · ')) : assignCell(c);
    return [nm(c.name, c.phone), esc(c.technology), f ? fileLink(f) : '-', assigned, profStatus(c),
      `<div class="acts">${!c.open_request ? btn('Raise change', 'change', { c: c.id }, 'bs') : ''}${btn('History', 'history', { c: c.id }, 'bs')}${btn('View', 'view', { c: c.id }, 'bs')}</div>`];
  }), 1000);
}
VIEWS.mm = () => {
  const list = mine('mm_id'); const weeks = lastNWeeks(6);
  const e = openEsc(mmList());
  const bySr = Object.entries(list.filter((c) => c.sr_id).reduce((a, c) => ((a[c.sr_name] = (a[c.sr_name] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1]);
  const techs = Object.entries(list.reduce((a, c) => ((a[c.technology] = (a[c.technology] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1]);
  const colsT = ['#2342ff', '#7c9bff', '#a78bfa', '#0ea5e9', '#cbd5e1'];
  const top = techs.slice(0, 4).map(([t, n], i) => [t, n, colsT[i]]); const rest = techs.slice(4).reduce((s, x) => s + x[1], 0); if (rest) top.push(['Other', rest, colsT[4]]);
  return {
    title: `${esc(ME.name)}'s team`, sub: 'Profiles arriving from the resume desk, and what needs your push.', kpis: mmKpis('mm_id'),
    body: row(col(card('Escalations', `${e.length} open · escalated to you and your TL`, e.length ? e.slice(0, 4).map((x) => escRow(`${esc(x.c.name)} · ${lc(x.title)}`, `${esc(x.where)} · late by ${dur(x.late)}`, x.level, escAct(x, 'mm-profiles'), x.kind === 'sr' ? 'a' : 'r')).join('') : empty('Nothing escalated.'), '<a class="btn bs" href="#/mm-escalations">Open</a>')),
      col(card('Profiles received', 'Per week', cols(perWeek(list.map((c) => c.profile_at), weeks), weeks.map(weekLabel)))))
      + row(col(card('Profiles per SR', 'Active', hbars(bySr))), col(card('By technology', 'All your profiles', donut(top, list.length, 'profiles')))),
  };
};
VIEWS['mm-profiles'] = () => {
  let list = mine('mm_id').filter(matchQ);
  const show = F.mp_show || 'All';
  if (show === 'Needs SR') list = list.filter((c) => !c.sr_id); if (show === 'With SR') list = list.filter((c) => c.profile_status === 'with_sr'); if (show === 'Change requested') list = list.filter((c) => c.profile_status === 'change'); if (show === 'Escalated') list = list.filter((c) => c.mkt_escalated || (c.open_request && c.open_request.state === 'escalated'));
  if (F.mp_tl && F.mp_tl !== 'all') list = list.filter((c) => String(c.tl_id) === F.mp_tl);
  if (F.mp_sr && F.mp_sr !== 'all') list = list.filter((c) => String(c.sr_id) === F.mp_sr);
  list = list.filter((c) => inPeriod('mp', c.profile_at));
  const { tls, srs } = teamPeople();
  return {
    title: 'Profiles', sub: 'One list for everything. Use the filters to narrow it down.', kpis: mmKpis('mm_id'),
    body: filters(fseg('Show', 'mp_show', ['All', 'Needs SR', 'With SR', 'Change requested', 'Escalated']), sel('mp_tl', 'Team lead', [['all', 'All TLs'], ...tls.map((u) => [String(u.id), u.name])]), sel('mp_sr', 'SR', [['all', 'All SRs'], ...srs.map((u) => [String(u.id), u.name])]), periodFilters('mp'))
      + card('Profiles', `${list.length} shown`, profileTable(list), exportButtons(list)),
  };
};

// ---------- MARKETING TL ----------
VIEWS.tl = () => {
  const list = mine('tl_id'); const weeks = lastNWeeks(6); const e = openEsc(list);
  const srs = teamPeople().srs; const load = srs.map((u) => [u.name, list.filter((c) => c.sr_id === u.id).length]).sort((a, b) => b[1] - a[1]);
  return {
    title: `${esc(ME.name)}'s desk`, sub: 'Your SRs, their load, and anything escalated to you.', kpis: mmKpis('tl_id'),
    body: row(col(card('Escalations', `${e.length} open · escalated to you and your marketing manager`, e.length ? e.slice(0, 4).map((x) => escRow(`${esc(x.c.name)} · ${lc(x.title)}`, `${esc(x.where)} · late by ${dur(x.late)}`, x.level, escAct(x, 'tl-profiles'), x.kind === 'sr' ? 'a' : 'r')).join('') : empty('Nothing escalated.'), '<a class="btn bs" href="#/tl-escalations">Open</a>')), col(card('SR workload', 'Active profiles', hbars(load))))
      + card('Given to SRs', 'Per week', cols(perWeek(list.filter((c) => c.sr_at).map((c) => c.sr_at), weeks), weeks.map(weekLabel))),
  };
};
VIEWS['tl-profiles'] = () => {
  const all = mine('tl_id'); const srs = teamPeople().srs;
  let list = all.filter(matchQ);
  const show = F.tp_show || 'All';
  if (show === 'Needs SR') list = list.filter((c) => !c.sr_id); if (show === 'With SR') list = list.filter((c) => c.profile_status === 'with_sr'); if (show === 'Change requested') list = list.filter((c) => c.profile_status === 'change');
  const srq = (F.tp_srq || '').toLowerCase();
  if (F.tp_sr) list = list.filter((c) => String(c.sr_id) === F.tp_sr);
  else if (srq) list = list.filter((c) => (c.sr_name || '').toLowerCase().includes(srq));
  list = list.filter((c) => inPeriod('tp', c.tl_at));
  const chips = [['', 'All SRs', all.length], ...srs.map((u) => [String(u.id), u.name, all.filter((c) => c.sr_id === u.id).length])].filter(([, n]) => !srq || n === 'All SRs' || n.toLowerCase().includes(srq));
  return {
    title: 'Profiles', sub: 'Give each profile to an SR. Filter by SR name to see their list.', kpis: mmKpis('tl_id'),
    body: `<div class="card filters" style="flex-direction:column;align-items:stretch"><div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><label class="search" style="width:280px"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input data-filter-text="tp_srq" aria-label="Filter by SR name" placeholder="Filter by SR name" value="${esc(F.tp_srq || '')}"></label>${seg('tp_show', ['All', 'Needs SR', 'With SR', 'Change requested'])}</div>
      <div class="acts">${chips.map(([id, n, k]) => `<button class="btn ${String(F.tp_sr || '') === id ? 'bp' : 'bs'}" style="border-radius:999px" data-seg="tp_sr" data-val="${id}">${esc(n)} <span style="opacity:.7">${k}</span></button>`).join('')}</div>${periodFilters('tp')}</div>`
      + card('Profiles', `${list.length} shown`, profileTable(list), exportButtons(list)),
  };
};

// ---------- SR ----------
function srKpis() { const l = mine('sr_id'); return [kpi('My profiles', l.length, 'Active'), kpi('New this week', l.filter((c) => c.sr_at > now() - 7 * DAY).length, 'Given to you'), kpi('Change requests', l.filter((c) => c.profile_status === 'change').length, 'Open'), kpi('Escalated', openEsc(l, true).length, 'Change requests past deadline', null, '', true)]; }
VIEWS.sr = () => {
  const list = mine('sr_id').filter((c) => matchQ(c) && inPeriod('sr', c.sr_at));
  return {
    title: 'My profiles', sub: 'Download the latest resume, or ask for changes.', kpis: srKpis(),
    body: filters(periodFilters('sr')) + card('Assigned to me', `${list.length} profiles`, table(['Candidate', 'Technology', 'Version', 'Latest resume', 'Status', ''], list.map((c) => { const f = latestFinal(c); return [nm(c.name, c.phone, true), esc(c.technology), tag('v' + c.version), f ? fileLink(f) : '-', st(c.profile_status), c.open_request ? dueTag(c.open_request) : `<a class="btn bs" href="#/sr-change" data-pre="${c.id}">Raise change</a>`]; }), 820)),
  };
};
VIEWS['sr-change'] = () => {
  const list = mine('sr_id'); const free = list.filter((c) => !c.open_request);
  const pre = free.find((c) => c.id === UI.changeFor) || free[0];
  const mineReq = cands().flatMap((c) => c.requests.filter((r) => r.type === 'change' && r.raised_by === ME.id).map((r) => ({ ...r, cand: c }))).reverse();
  const form = free.length ? `<form id="chform" data-guard style="display:flex;flex-direction:column;gap:16px">
    <label class="field"><span>Profile <span class="req">*</span></span><select class="sel" id="chpick" style="height:46px">${free.map((c) => `<option value="${c.id}" ${pre && c.id === pre.id ? 'selected' : ''}>${esc(c.name)} · ${esc(c.technology)}</option>`).join('')}</select></label>
    ${templateFields('r', { name: pre.name, phone: pre.phone, technology: pre.technology, lock: true }, true)}
    <div class="err" id="cherr"></div><div style="display:flex;justify-content:flex-end;gap:10px"><button class="btn bp bl" type="submit">Send to Manager</button></div></form>` : empty('All your profiles already have an open request, or you have no profiles yet.');
  return {
    title: 'Change requests', sub: 'Attach the latest resume and complete the Candidate Resume Alteration Template.', kpis: srKpis(),
    body: row(col(card('Raise change request', 'Candidate Resume Alteration Template · fields 1 to 3 come from the profile', form, '', 'border:2px solid #b9c6ff'), 'w2'),
      col(card('My requests', '', mineReq.length ? `<div class="list">${mineReq.map((r) => `<div class="li">${nm(r.cand.name, 'Raised ' + ago(r.created_at))}<span style="margin-left:auto" class="acts">${st(r.state)}${r.state === 'accepted' || r.state === 'escalated' ? dueTag(r) : ''}</span></div>`).join('')}</div>` : empty('No requests yet.')), 'w1')),
    after: () => {
      const f = document.getElementById('chform'); if (!f) return;
      document.getElementById('chpick').addEventListener('change', (e) => { UI.changeFor = Number(e.target.value); render(); });
      f.addEventListener('submit', async (e) => {
        e.preventDefault(); const fd = new FormData(f); const id = document.getElementById('chpick').value;
        try { await api(`/api/candidates/${id}/change`, { method: 'POST', form: fd }); toast('Change request sent to the Manager'); dirtyForm = false; UI.changeFor = null; await refresh(); }
        catch (ex) { document.getElementById('cherr').textContent = ex.message; }
      });
    },
  };
};

// ---------- ADMIN ----------
function adminKpis() {
  const c = cands(); const rs = reqs(); const m = new Date(now()); m.setDate(1); m.setHours(0, 0, 0, 0);
  const active = S.users.filter((u) => u.active).length;
  return [kpi('Candidates', c.length, 'All time'), kpi('In progress', rs.filter((r) => r.status === 'accepted').length, 'Assigned to a resume team'),
    kpi('Done this month', rs.filter((r) => r.done_at >= m.getTime()).length, 'Resume work complete', onTime(rs.filter((r) => r.done_at >= m.getTime())), '#16a34a'),
    kpi('Escalated', rs.filter((r) => r.state === 'escalated').length + c.filter((x) => x.mkt_escalated).length, 'Desk and marketing', null, '', true),
    kpi('Change requests', rs.filter((r) => r.type === 'change' && r.status !== 'done').length, 'Open'), kpi('Online now', S.online.length, `Of ${active} active users`, pct(S.online.length, active), '#0ea5e9')];
}
VIEWS.admin = () => {
  const c = cands(); const rs = reqs(); const weeks = lastNWeeks(7);
  const open = c.filter((x) => x.status !== 'done');
  const where = [['Unassigned', 'unassigned', '#94a3b8'], ['Assigned', 'accepted', '#7c3aed'], ['Escalated', 'escalated', '#dc2626']].map(([l, k, col]) => [l, open.filter((x) => x.status === k).length, col]);
  const escs = [...rs.filter((r) => r.state === 'escalated').map((r) => escRow(`${esc(r.cand.name)} · ${teamLabel(r)}`, `${dur(now() - r.due_at)} past ${r.deadline_h} h deadline · ${r.esc_level === 'admin' ? 'now with Admin' : 'with Manager'}`, r.esc_level === 'admin' ? 'Admin' : 'Manager', btn('View', 'view', { c: r.cand.id }, 'bs'))),
    ...c.filter((x) => x.mkt_escalated).map((x) => escRow(`${esc(x.name)} · ${esc(x.mm_name)}'s team`, `Not given to an SR in ${dur(now() - x.profile_at)}`, 'Marketing', btn('View', 'view', { c: x.id }, 'bs'), 'a'))];
  const avg = (l) => (l.length ? dur(l.reduce((s, x) => s + x, 0) / l.length) : '-');
  const teamRows = [['internal', 'Internal'], ['external', 'External']].map(([t, l]) => { const d = rs.filter((r) => r.team === t && r.status === 'done'); const o = onTime(d); return [l, d.length, o === null ? '-' : toneTag(o + '%', o >= 80 ? 'g' : 'a'), avg(d.filter((r) => r.accepted_at).map((r) => r.done_at - r.accepted_at))]; })
    .concat(S.users.filter((u) => u.perms.includes('profile.assign')).map((u) => { const l = c.filter((x) => x.mm_id === u.id); return [esc(u.name) + "'s team", l.length + ' profiles', '-', avg(l.filter((x) => x.sr_at).map((x) => x.sr_at - x.profile_at)) + ' to SR']; }));
  return {
    title: 'Admin overview', sub: 'Everything across sales, the resume desk and marketing.', kpis: adminKpis(),
    body: row(col(card('Flow', 'Candidates added vs resumes done, per week', area(perWeek(c.map((x) => x.created_at), weeks), perWeek(rs.filter((r) => r.done_at).map((r) => r.done_at), weeks), weeks.map(weekLabel), 'Added', 'Done')), 'w2'), col(card('Where they are now', 'All open candidates', donut(where, open.length, 'open')), 'w1'))
      + row(col(card('All escalations', `${escs.length} open, every level`, escs.length ? escs.join('') : empty('Nothing escalated anywhere.'), '<a class="btn bs" href="#/admin-escalations">Open</a>')), col(card('Team performance', 'All time', table(['Team', 'Done', 'On time', 'Avg time'], teamRows, 460)))) + workloadCard(),
  };
};
function timeline(c) {
  const col = { Added: '#94a3b8', Sent: '#0ea5e9', Reassigned: '#0ea5e9', Accepted: '#7c3aed', Done: '#16a34a', Extended: '#f59e0b', 'Change requested': '#f59e0b', 'Given to SR': '#16a34a', 'Given to TL': '#4f46e5' };
  const ev = c.events;
  return ev.length ? `<div class="tl">${ev.map((e, i) => `<div class="it"><div class="ln"><span style="background:${col[e.action] || '#94a3b8'};box-shadow:0 0 0 4px ${(col[e.action] || '#94a3b8')}22"></span>${i < ev.length - 1 ? '<i></i>' : ''}</div><div class="tx"><b>${esc(e.action)}</b><div>${when(e.at)} · ${esc(e.actor_name || '')}${e.detail ? ' · ' + esc(e.detail) : ''}</div></div></div>`).join('')}${c.status === 'escalated' ? `<div class="it"><div class="ln"><span style="background:#dc2626"></span></div><div class="tx"><b style="color:#b91c1c">Escalated</b><div>Deadline passed ${when(c.current.due_at)}</div></div></div>` : ''}</div>` : empty('No history yet.');
}
function adminProfileActions(c) {
  const r = c.current;
  const actions = [];
  if (r && r.status === 'unassigned') actions.push(btn('Assign', 'assign', { r: r.id }));
  if (r && r.team === 'external' && r.status !== 'done') actions.push(btn('Update External', 'external-update', { r: r.id }, 'bs'));
  if (r && r.status === 'accepted') actions.push(btn('Upload', 'done', { r: r.id }, 'bs'));
  if (r && r.status === 'accepted' && (has('desk.manage') || has('admin.all'))) actions.push(btn('Reassign', 'assign', { r: r.id }, 'bs'));
  if (r && r.status === 'accepted' && r.state === 'escalated' && !r.extended_h) actions.push(btn('Extend once', 'extend', { r: r.id }, 'bs'));
  if (c.waiting_marketing) actions.push(btn('Send to marketing', 'send-marketing', { c: c.id }, 'bp'));
  if (c.mm_id) actions.push(btn('Give to TL/SR', 'admin-profile-assign', { c: c.id }, 'bs'));
  if (c.mm_id && !c.open_request) actions.push(btn('Raise change', 'change', { c: c.id }, 'bs'));
  actions.push(btn('History', 'history', { c: c.id }, 'bs'));
  actions.push(btn('View', 'view', { c: c.id }, 'bs'));
  if (has('desk.manage') || has('admin.all')) actions.push(btn('Delete', 'delete-candidate', { c: c.id }, 'bd'));
  return `<div class="acts">${actions.join('')}</div>`;
}
VIEWS['admin-profiles'] = () => {
  let list = cands().filter(matchQ);
  const s = F.ap_st || 'All';
  if (s === 'With SR') list = list.filter((c) => c.profile_status === 'with_sr'); else if (s !== 'All') list = list.filter((c) => c.status === s.toLowerCase());
  if (F.ap_team && F.ap_team !== 'all') list = list.filter((c) => c.current && c.current.team === F.ap_team);
  if (F.ap_mm && F.ap_mm !== 'all') list = list.filter((c) => String(c.mm_id || '') === F.ap_mm);
  list = list.filter((c) => inPeriod('ap', c.created_at));
  const mms = S.users.filter((u) => u.perms.includes('profile.assign'));
  return {
    title: 'All profiles', sub: 'Every candidate and its current status. Use View to see profile details and history.', kpis: adminKpis(),
    body: filters(fseg('Status', 'ap_st', ['All', 'Unassigned', 'accepted', 'Done', 'Escalated', 'With SR'], ['All', 'Unassigned', 'Deadline running', 'Done', 'Escalated', 'With SR']), sel('ap_team', 'Resume team', [['all', 'All'], ['internal', 'Internal'], ['external', 'External']]), sel('ap_mm', 'Marketing', [['all', 'All teams'], ...mms.map((u) => [String(u.id), u.name])]), periodFilters('ap'))
      + card('Profiles', `${list.length} shown`, table(['Candidate', 'Added by', 'Resume team', 'Marketing', 'Status', 'Deadline / waiting', 'Actions'], list.map((c) => [nm(c.name, c.technology), esc(c.created_by_name), teamLabel(c.current), esc([c.mm_name, c.tl_name, c.sr_name].filter(Boolean).join(' · ') || '-'), c.profile_status === 'with_sr' ? st('with_sr') : candidateStatus(c), c.waiting_marketing ? toneTag('Waiting ' + dur(c.marketing_wait_ms), 'a') : dueTag(c.current), adminProfileActions(c)]), 1360), exportButtons(list)),
  };
};
VIEWS['admin-users'] = () => {
  const roles = S.roles; const P = ME.allPerms;
  let users = S.adminUsers.filter((u) => !Q || (u.name + u.email).toLowerCase().includes(Q.toLowerCase()));
  if (F.au_role && F.au_role !== 'all') users = users.filter((u) => String(u.role_id) === F.au_role);
  if (F.au_st && F.au_st !== 'all') users = users.filter((u) => (F.au_st === 'active' ? u.active : !u.active));
  const roleName = (id) => (roles.find((r) => r.id === id) || {}).name || 'No role';
  const nameOf = (id) => (S.adminUsers.find((u) => u.id === id) || {}).name || '-';
  const teamOf = (u) => { const b = S.users.find((x) => x.id === u.reports_to); if (!b) return '<span class="muted">-</span>'; if (b.perms.includes('profile.assign_sr')) return `<div><b>${esc(nameOf(b.reports_to))}</b><div class="muted" style="font-size:12px">TL: ${esc(b.name)}</div></div>`; if (b.perms.includes('profile.assign')) return `<b>${esc(b.name)}</b>`; return esc(b.name); };
  return {
    title: 'Users and roles', sub: 'Roles are not fixed. Add, rename or remove them, then give each user a role.', kpis: null,
    action: `<div class="acts">${btn('+ New role', 'role-edit', {}, 'bs')}${btn('+ Add user', 'user-edit')}</div>`,
    body: card('Roles', `${roles.length} roles · names and access are editable`, `<div class="roles">${roles.map((r) => `<div class="role"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><h3>${esc(r.name)}</h3>${tag(r.users + (r.users === 1 ? ' user' : ' users'))}</div><div class="acts">${r.permissions.map((p) => tag(p.split('.')[0] === 'admin' ? 'Admin' : P[p].split(':')[0], '#f6f8fc', '#3b4566')).join('') || '<span class="muted">No access</span>'}</div><div class="acts" style="margin-top:auto">${btn('Edit', 'role-edit', { id: r.id }, 'bs')}${btn('Remove', 'role-del', { id: r.id }, 'bd')}</div></div>`).join('')}<button class="addrole" data-act="role-edit">+ New role</button></div>
      <div class="note" style="display:block"><b>External resume team</b> uses the <b>resume.external</b> permission. Create a role with that access and add External members; they cannot sign in — the Manager records their work and assigns requests by name.</div>`)
      + card('Users', `${users.length} shown`, `<div class="acts">${sel('au_role', 'Role', [['all', 'All roles'], ...roles.map((r) => [String(r.id), r.name])])}${sel('au_st', 'Status', [['all', 'All'], ['active', 'Active'], ['inactive', 'Inactive']])}</div>`
        + table(['User', 'Role', 'Team', 'Status', 'Last login', ''], users.map((u) => { const l = S.logins.find((x) => x.user_id === u.id && x.success); return [nm(u.name, u.email, true), esc(roleName(u.role_id)), teamOf(u), S.online.includes(u.id) ? st('online') : st(u.active ? 'active' : 'inactive'), l ? ago(l.at) : '<span class="muted">Never</span>', `<div class="acts">${btn('Edit', 'user-edit', { id: u.id }, 'bs')}${btn('Remove', 'user-del', { id: u.id }, 'bd')}</div>`]; }), 900)),
  };
};
function device(ua = '') {
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Other';
  const o = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Other';
  return `${b} · ${o}`;
}
VIEWS['admin-logins'] = () => {
  const L = S.logins; const days = lastNDays(7); const t0 = lastNDays(1)[0];
  let list = L.filter((l) => !Q || ((l.name || '') + l.email).toLowerCase().includes(Q.toLowerCase()));
  if (F.al_user && F.al_user !== 'all') list = list.filter((l) => String(l.user_id) === F.al_user);
  if (F.al_res && F.al_res !== 'all') list = list.filter((l) => (F.al_res === 'ok' ? l.success : !l.success));
  list = list.filter((l) => inPeriod('al', l.at));
  UI.loginExportRows = list;
  const roleOf = (id) => { const u = user(id); return u ? u.role : ''; };
  const byRole = Object.entries(S.online.reduce((a, id) => { const r = roleOf(id) || 'No role'; a[r] = (a[r] || 0) + 1; return a; }, {})).sort((a, b) => b[1] - a[1]);
  const active = S.users.filter((u) => u.active);
  const never = active.filter((u) => !L.some((l) => l.user_id === u.id && l.success)).length;
  const openSess = new Set(S.online);
  return {
    title: 'Login activity', sub: 'Who signed in, when, from which device, and any failed attempts.',
    kpis: [kpi('Online now', S.online.length, `Of ${active.length} active users`, pct(S.online.length, active.length), '#0ea5e9'), kpi('Logins today', L.filter((l) => l.success && l.at >= t0).length, 'Successful'), kpi('Failed today', L.filter((l) => !l.success && l.at >= t0).length, 'Wrong ID or password', null, '', true), kpi('Never logged in', never, 'Active, not used yet')],
    body: row(col(card('Logins per day', 'Last 7 days', cols(perDay(L.filter((l) => l.success).map((l) => l.at), days), days.map(day))), 'w2'), col(card('Online by role', 'Right now', hbars(byRole)), 'w1'))
      + filters(sel('al_user', 'User', [['all', 'Everyone'], ...S.users.map((u) => [String(u.id), u.name])]), sel('al_res', 'Result', [['all', 'All'], ['ok', 'Success'], ['fail', 'Failed']]), periodFilters('al'))
      + card('Sessions', `${list.length} shown`, table(['User', 'Logged in', 'Logged out', 'Duration', 'Device', 'IP', 'Status'], list.slice(0, 200).map((l) => [nm(l.name || 'Unknown ID', l.name ? roleOf(l.user_id) : l.email, true), when(l.at), l.logout_at ? when(l.logout_at) : '-', l.success ? dur((l.logout_at || now()) - l.at) : '-', device(l.agent), esc(l.ip || '-'),
        !l.success ? st('failed', 'Failed · ' + (l.reason || '')) : !l.logout_at && openSess.has(l.user_id) && l === L.find((x) => x.user_id === l.user_id && x.success) ? st('online') : st('ok')]), 980), btn('Export CSV', 'csv', { v: 'logins' }, 'bs')),
  };
};
VIEWS['admin-settings'] = () => {
  const s = S.settings;
  return {
    title: 'Settings', sub: 'Deadlines, escalation rules and required documents.', kpis: null,
    body: `<form id="setform" data-guard class="row">${col(card('Deadlines and escalation', '', `<div class="field"><span>Resume deadline</span><div class="muted">Fixed at 48 hours from assignment for both Internal and External teams.</div></div>
      <label class="field">Escalate to Admin after the deadline by (hours)<input class="inp" type="number" min="1" name="admin_after_h" value="${s.admin_after_h}"></label>
      <label class="field">Profile must reach an SR within (hours)<input class="inp" type="number" min="1" name="sr_assign_h" value="${s.sr_assign_h}"></label>`))}
      ${col(card('Add candidate documents', 'Labels can be renamed; required and access settings are fixed.', s.documents.map((doc) => `<label class="field">${esc(doc.key)}<input class="inp" name="document_label__${esc(doc.key)}" value="${esc(doc.label)}"></label>`).join('') + `
      <div class="err" id="seterr"></div><div style="display:flex;justify-content:flex-end"><button class="btn bp bl" type="submit">Save settings</button></div>`))}</form>`,
    after: () => document.getElementById('setform').addEventListener('submit', async (e) => {
      e.preventDefault(); const fd = new FormData(e.target);
      try { await api('/api/settings', { method: 'PUT', body: { admin_after_h: Number(fd.get('admin_after_h')), sr_assign_h: Number(fd.get('sr_assign_h')), documents: s.documents.map((doc) => ({ key: doc.key, label: fd.get('document_label__' + doc.key) })) } }); toast('Settings saved'); dirtyForm = false; await refresh(); }
      catch (ex) { document.getElementById('seterr').textContent = ex.message; }
    }),
  };
};

// ============ modals ============
function modal(title, sub, body, { wide, onSubmit, submitLabel = 'Save', danger, locked } = {}) {
  modalRoot.innerHTML = `<div class="ov" ${locked ? '' : 'data-close'}><form class="md ${wide ? 'wide' : ''}" novalidate><header><div><h2>${title}</h2>${sub ? `<div class="muted" style="margin-top:2px">${sub}</div>` : ''}</div>${locked ? '' : '<button type="button" class="x" data-close aria-label="Close">×</button>'}</header>${body}<div class="err" id="merr"></div>${onSubmit ? `<footer>${locked ? '' : '<button type="button" class="btn bs" data-close>Cancel</button>'}<button class="btn ${danger ? 'bd' : 'bp'}" type="submit">${submitLabel}</button></footer>` : ''}</form></div>`;
  const f = modalRoot.querySelector('form');
  modalRoot.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', (e) => { if (e.target === el) closeModal(); }));
  if (onSubmit) f.addEventListener('submit', async (e) => {
    e.preventDefault(); const b = f.querySelector('[type=submit]'); b.disabled = true;
    try { await onSubmit(new FormData(f), f); closeModal(); await refresh(); } catch (ex) { f.querySelector('#merr').textContent = ex.message; b.disabled = false; }
  });
  setTimeout(() => f.querySelector('input:not([type=hidden]),select,textarea')?.focus(), 50);
  return f;
}
function closeModal() { modalRoot.innerHTML = ''; if (pending) { pending = false; render(); } }
const findReq = (id) => reqs().find((r) => r.id === Number(id));
const findCand = (id) => cands().find((c) => c.id === Number(id));
function candInfo(c, r) {
  return `<div class="kv"><div><span>Candidate</span><b>${esc(c.name)}</b></div><div><span>Contact</span><b>${esc(c.phone)}</b></div><div><span>Technology</span><b>${esc(c.technology)}</b></div>
    ${r ? `<div><span>Technology change</span><b>${r.tech_change ? 'Yes' : 'No'}</b></div>${r.team ? `<div><span>Resume team</span><b>${esc((r.team === 'external' ? 'External' : 'Internal') + (r.assignee_name ? ' · ' + r.assignee_name : ' · Not recorded'))}</b></div>` : ''}${r.special ? `<div style="display:block"><span>Notes</span><div style="margin-top:4px">${esc(r.special)}</div></div>` : ''}` : ''}
    <div style="display:block"><span>Documents</span><div class="acts" style="margin-top:6px">${c.files.filter((f) => f.kind === 'doc').map(fileLink).join(' · ') || '-'}</div></div>
    <div style="display:block"><span>Resumes</span><div class="acts" style="margin-top:6px">${c.files.filter((f) => f.kind !== 'doc' && (!r || f.request_id === r.id || f.kind === 'final')).map(fileLink).join(' · ') || '-'}</div></div></div>`;
}
// ============ NBChats ============
const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
function seenTicks(m) {
  const c = CHATS.find((x) => x.id === ACTIVE_CHAT); if (!c) return '';
  const others = c.members.filter((x) => x.id !== ME.id).map((x) => x.id);
  const readBy = m.read_by || [];
  const seen = others.length > 0 && others.every((id) => readBy.includes(id));
  return `<span class="ticks ${seen ? 'seen' : ''}" title="${seen ? 'Seen' : 'Sent'}">${seen ? '✓✓' : '✓'}</span>`;
}
function chatMsgHtml(m) {
  const mine = m.sender_id === ME.id;
  const sender = m.sender || S.users.find((x) => x.id === m.sender_id) || {};
  const body = String(m.body || '');
  const isLong = body.length > 2000;
  const expanded = expandedChatMessages.has(m.id);
  const visible = isLong && !expanded ? body.slice(0, 2000) : body;
  const grouped = {};
  (m.reactions || []).forEach((r) => {
    if (!grouped[r.emoji]) grouped[r.emoji] = { count: 0, mine: false };
    grouped[r.emoji].count++; if (r.user_id === ME.id) grouped[r.emoji].mine = true;
  });
  const chips = Object.entries(grouped).map(([emoji, g]) => `<button class="reaction ${g.mine ? 'mine' : ''}" data-act="reaction" data-id="${m.id}" data-emoji="${emoji}" title="Toggle reaction">${emoji} ${g.count}</button>`).join('');
  const expand = isLong ? `<button class="btn bs chat-expand" data-act="chat-expand" data-id="${m.id}">${expanded ? 'Show less' : 'Show more'}</button>` : '';
  return `<div class="chat-msg ${mine ? 'me' : ''}"><div class="meta">${mine ? 'You' : esc(sender.name || 'User')}</div><div class="chat-body">${esc(visible)}</div>${expand}${chips ? `<div class="reactions">${chips}</div>` : ''}<div class="time">${when(m.created_at)} ${mine ? seenTicks(m) : ''}</div><div class="react-tools">${REACTION_EMOJIS.map((e) => `<button data-act="reaction" data-id="${m.id}" data-emoji="${e}" title="React">${e}</button>`).join('')}</div></div>`;
}
function chatRow(c) {
  const p = c.is_group ? null : c.other;
  const avatar = c.is_group
    ? `<div class="av" style="width:38px;height:38px;background:#e0e7ff;color:#3730a3;display:flex;align-items:center;justify-content:center;font-weight:700">G</div>`
    : av(p ? p.name : '?', 38, p && p.avatar_url);
  const last = c.last_message ? c.last_message.body : 'No messages yet';
  return `<button class="chat-row ${ACTIVE_CHAT === c.id ? 'on' : ''}" data-act="chat-open" data-id="${c.id}">${avatar}<div class="cm"><b>${esc(c.name)}${c.unread ? ` <span class="chat-unread">${c.unread}</span>` : ''}</b><span>${esc(last.slice(0, 60))}</span></div></button>`;
}
function typingPeople(chatId) {
  if (!ME || !S) return [];
  const people = [];
  for (const p of TYPING.values()) {
    if (p.chat_id !== chatId || p.user_id === ME.id || p.expires <= Date.now()) continue;
    const u = S.users.find((x) => x.id === p.user_id);
    people.push({ ...p, name: (u && u.name) || p.name, avatar_url: (u && u.avatar_url) || p.avatar_url || null });
  }
  return people.sort((a, b) => a.name.localeCompare(b.name));
}
function typingIndicatorHtml() {
  const people = ACTIVE_CHAT ? typingPeople(ACTIVE_CHAT) : [];
  return people.map((p) => `<div class="typing-person">${av(p.name, 24, p.avatar_url)}<span>${esc(p.name)} is typing...</span></div>`).join('');
}
function updateTypingIndicator() {
  const el = document.getElementById('typing-indicator');
  if (el) el.innerHTML = typingIndicatorHtml();
}
function clearTypingUsers() {
  TYPING.forEach((p) => clearTimeout(p.timer));
  TYPING.clear();
}
function receiveTyping(p) {
  if (!p || !ME) return;
  const chatId = Number(p.chat_id), userId = Number(p.user_id);
  if (!Number.isFinite(chatId) || !Number.isFinite(userId) || userId === ME.id) return;
  const key = `${chatId}:${userId}`;
  const old = TYPING.get(key);
  if (old && old.timer) clearTimeout(old.timer);
  if (!p.typing) {
    TYPING.delete(key);
    if (chatId === ACTIVE_CHAT) updateTypingIndicator();
    return;
  }
  const person = { chat_id: chatId, user_id: userId, name: String(p.name || 'User'), avatar_url: p.avatar_url || null, expires: Date.now() + 5000, timer: null };
  person.timer = setTimeout(() => {
    TYPING.delete(key);
    if (chatId === ACTIVE_CHAT) updateTypingIndicator();
  }, 5000);
  TYPING.set(key, person);
  if (chatId === ACTIVE_CHAT) updateTypingIndicator();
}
function sendTyping(typing) {
  if (!chatChannel || !ME || !ACTIVE_CHAT) return false;
  try {
    chatChannel.send({
      type: 'broadcast', event: 'chat-typing',
      payload: { chat_id: ACTIVE_CHAT, user_id: ME.id, name: ME.name, avatar_url: ME.avatar_url || null, typing },
    }).catch(() => {});
    return true;
  } catch { return false; }
}
function stopTyping() {
  clearTimeout(typingTimer); typingTimer = null;
  if (typingActive) { sendTyping(false); typingActive = false; }
}
function noteTyping() {
  const input = document.getElementById('chat-input');
  const hasText = !!(input && input.value.trim());
  clearTimeout(typingTimer); typingTimer = null;
  if (!hasText) { stopTyping(); return; }
  if (!typingActive && sendTyping(true)) typingActive = true;
  typingTimer = setTimeout(() => {
    sendTyping(false); typingActive = false; typingTimer = null;
  }, 2000);
}
function mentionContext(input) {
  const caret = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1]))) return null;
  const term = before.slice(at + 1);
  if (/\s$/.test(term) || term.includes('@')) return null;
  return { start: at, end: caret, term };
}
function mentionSuggestions(term) {
  const c = CHATS.find((x) => x.id === ACTIVE_CHAT);
  if (!c) return [];
  const t = String(term || '').toLowerCase();
  return c.members
    .map((m) => S.users.find((u) => u.id === m.id) || m)
    .filter((u) => u.active !== false && u.id !== ME.id && (!t || (u.name + ' ' + u.email).toLowerCase().includes(t)))
    .sort((a, b) => a.name.localeCompare(b.name));
}
function filterMemberRows(form) {
  if (!form) return;
  const q = form.querySelector('#member-q'); const role = form.querySelector('#member-role');
  const t = (q && q.value || '').toLowerCase(); const r = role ? role.value : '';
  form.querySelectorAll('[data-member-row]').forEach((row) => {
    const okQ = !t || (row.dataset.name + ' ' + row.dataset.email).toLowerCase().includes(t);
    const okR = !r || row.dataset.role === r;
    row.style.display = okQ && okR ? '' : 'none';
  });
}
const memberFilterUI = (people) => {
  const roles = [...new Set(people.map((u) => u.role || 'No role'))].sort();
  return `<div style="display:flex;gap:8px;margin:8px 0"><input id="member-q" class="inp" placeholder="Search members..." autocomplete="off"><select id="member-role" class="sel"><option value="">All roles</option>${roles.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}</select></div>`;
};
function updateMentionDrop() {
  const compose = document.querySelector('.chat-compose'); if (!compose) return;
  const input = compose.querySelector('#chat-input');
  const drop = compose.querySelector('.mention-drop');
  const context = input ? mentionContext(input) : null;
  UI.mentionTerm = context ? context.term : '';
  const list = context ? mentionSuggestions(UI.mentionTerm) : [];
  if (!list.length) { if (drop) drop.remove(); return; }
  const el = drop || document.createElement('div');
  el.className = 'mention-drop';
  el.innerHTML = list.map((u) => `<button type="button" data-act="mention-pick" data-name="${esc(u.name)}">${esc(u.name)} · ${esc(u.email)}</button>`).join('');
  if (!drop) compose.appendChild(el);
}
function chatMessagesHtml() {
  const controls = `${chatHasOlder ? btn('Load earlier', 'chat-load-earlier', {}, 'bs') : ''}${chatHasNewer ? btn('New messages', 'chat-load-newer', {}, 'bs') : ''}`;
  return `${controls ? `<div class="acts chat-page-actions">${controls}</div>` : ''}${CHAT_MSGS.map(chatMsgHtml).join('') || empty('No messages yet. Say hello!')}`;
}
function renderChatMessages() {
  const box = document.getElementById('chat-msgs');
  if (!box) return;
  const scrollTop = box.scrollTop;
  const atBottom = box.scrollHeight - scrollTop - box.clientHeight < 80;
  box.innerHTML = chatMessagesHtml();
  box.scrollTop = atBottom ? box.scrollHeight : scrollTop;
}
function chatConversation() {
  const c = CHATS.find((x) => x.id === ACTIVE_CHAT);
  if (!c) return `<div class="chat-main">${empty('Select a chat, or search a name/email on the left to start one.')}</div>`;
  const groupAdmin = c.is_group && has('admin.all') ? `<span class="acts" style="margin-left:auto">${btn('Group settings', 'chat-group-settings', { id: c.id }, 'bs')}${btn('Delete', 'chat-group-delete', { id: c.id }, 'bd')}</span>` : '';
  const head = c.is_group
    ? `<div class="av" style="width:34px;height:34px;background:#e0e7ff;color:#3730a3;display:flex;align-items:center;justify-content:center;font-weight:700">G</div><div><b>${esc(c.name)}</b><div class="muted" style="font-size:12px">${c.members.length} members · ${c.message_permission === 'admins' ? 'Admin & Manager can post' : c.message_permission === 'custom' ? 'Selected members can post' : 'Everyone can post'}</div></div>${groupAdmin}`
    : `${av(c.other ? c.other.name : '?', 34, c.other && c.other.avatar_url)}<b>${esc(c.name)}</b>`;
  const meMember = c.members.find((x) => x.id === ME.id);
  const canPost = !c.is_group || c.message_permission === 'all'
    || (c.message_permission === 'admins' && (has('admin.all') || has('desk.manage')))
    || (c.message_permission === 'custom' && meMember && meMember.can_post !== false);
  const compose = canPost
    ? `<div class="chat-compose"><input id="chat-input" class="inp" placeholder="Write a message... use @name to mention" value="${esc(UI.chatDraft || '')}" autocomplete="off" maxlength="10000">${btn('Send', 'chat-send', {}, 'bp')}</div>`
    : `<div class="chat-compose"><span class="muted">You do not have permission to send messages in this group.</span></div>`;
  return `<div class="chat-main">
    <div class="chat-head">${head}</div>
    <div class="chat-msgs" id="chat-msgs">${chatMessagesHtml()}</div>
    <div class="typing-indicator" id="typing-indicator">${typingIndicatorHtml()}</div>
    ${compose}
  </div>`;
}
const CHAT_SIDEBAR_LIMIT = 50;
function chatSidebar() {
  const q = (UI.chatSearch || '').toLowerCase();
  const recentByUser = new Map();
  CHATS.forEach((c) => {
    if (c.is_group || !c.other) return;
    const at = c.last_message?.created_at || 0;
    recentByUser.set(c.other.id, Math.max(recentByUser.get(c.other.id) || 0, at));
  });
  const people = S.users.filter((u) => u.active && u.id !== ME.id)
    .filter((u) => !q || (u.name + ' ' + u.email).toLowerCase().includes(q))
    .sort((a, b) => (recentByUser.get(b.id) || 0) - (recentByUser.get(a.id) || 0) || a.name.localeCompare(b.name))
    .slice(0, CHAT_SIDEBAR_LIMIT);
  const groups = CHATS.filter((c) => c.is_group && (!q || String(c.name || '').toLowerCase().includes(q)))
    .sort((a, b) => (b.last_message?.created_at || 0) - (a.last_message?.created_at || 0))
    .slice(0, CHAT_SIDEBAR_LIMIT);
  const userRow = (u) => `<button class="chat-row" data-act="chat-direct" data-user="${u.id}">${av(u.name, 34, u.avatar_url)}<div class="cm"><b>${esc(u.name)}</b><span>${esc(u.email)}</span></div></button>`;
  return `<div class="chat-side">
    <input id="chat-search" class="inp" placeholder="Search groups, name or email..." value="${esc(UI.chatSearch || '')}" autocomplete="off">
    ${groups.length ? `<div class="kl" style="margin:4px 2px">Groups</div><div class="chat-list">${groups.map(chatRow).join('')}</div>` : ''}
    <div class="kl" style="margin:4px 2px">${q ? 'Matching users' : 'Recent & users'}</div>
    <div class="chat-list">${people.map(userRow).join('') || empty('No users found.')}</div>
  </div>`;
}
function renderChatSidebar() {
  const side = document.querySelector('.chat-side');
  if (!side) return;
  const searchFocused = document.activeElement && document.activeElement.id === 'chat-search';
  const caret = searchFocused ? document.activeElement.selectionStart : 0;
  side.outerHTML = chatSidebar();
  if (searchFocused) {
    const input = document.getElementById('chat-search');
    if (input) { input.focus(); try { input.setSelectionRange(caret, caret); } catch {} }
  }
}
VIEWS.chats = () => ({
  title: 'NBChats', sub: 'Direct messages and groups. Mention someone with @name.',
  kpis: null,
  action: has('admin.all') ? btn('+ New group', 'chat-group', {}, 'bs') : '',
  body: `<div class="chat-wrap">${chatSidebar()}${chatConversation()}</div>`,
  after: () => { const box = document.getElementById('chat-msgs'); if (box) box.scrollTop = box.scrollHeight; },
});
async function loadChats() {
  const d = await api('/api/chats');
  const sig = JSON.stringify(d.chats);
  const changed = sig !== chatsSig;
  chatsSig = sig; CHATS = d.chats;
  if (changed && location.hash.replace(/^#\/?/, '') === 'chats') renderChatSidebar();
}
async function openChat(id) {
  stopTyping(); clearTypingUsers();
  ACTIVE_CHAT = id; UI.chatDraft = ''; UI.mentionTerm = ''; CHAT_MSGS = []; msgReloadSig = null;
  chatMessagesLoaded = false; chatHasOlder = false; chatHasNewer = false; chatPageLoading = false;
  expandedChatMessages.clear();
  if (location.hash.replace(/^#\/?/, '') !== 'chats') location.hash = '#/chats'; else render();
  try {
    const [data] = await Promise.all([
      api(`/api/chats/${id}/messages?limit=100`),
      api(`/api/chats/${id}/read`, { method: 'POST' }).catch(() => {}),
    ]);
    if (ACTIVE_CHAT !== id) return;
    CHAT_MSGS = data.messages;
    chatHasOlder = Boolean(data.has_older); chatHasNewer = Boolean(data.has_newer);
    chatMessagesLoaded = true; msgReloadSig = JSON.stringify(CHAT_MSGS);
    NOTIFS = NOTIFS.filter((n) => n.chat_id !== id);
    notificationsSig = JSON.stringify(NOTIFS);
    render();
  } catch (e) { toast(e.message, true); }
}
let msgReloadTimer = null, msgReloadSig = null;
function reloadActiveMessages(full = false) {
  const chatId = ACTIVE_CHAT;
  if (!chatId || !chatMessagesLoaded || chatPageLoading || !location.hash.includes('chats')) return;
  if (!full && chatHasNewer) return;
  clearTimeout(msgReloadTimer);
  msgReloadTimer = setTimeout(async () => {
    try {
      const firstId = CHAT_MSGS[0] && CHAT_MSGS[0].id;
      const lastId = CHAT_MSGS[CHAT_MSGS.length - 1] && CHAT_MSGS[CHAT_MSGS.length - 1].id;
      let query = '?limit=100';
      if (full && firstId && lastId) query = `?from_id=${encodeURIComponent(firstId)}&to_id=${encodeURIComponent(lastId)}&limit=100`;
      else if (!full && lastId) query = `?after_id=${encodeURIComponent(lastId)}&limit=100`;
      const d = await api(`/api/chats/${chatId}/messages${query}`);
      if (ACTIVE_CHAT !== chatId || !chatMessagesLoaded || chatPageLoading || !location.hash.includes('chats')) return;
      if (!full && chatHasNewer) return;
      if (!full && lastId) {
        if (!d.messages.length) return;
        const known = new Set(CHAT_MSGS.map((m) => m.id));
        const incoming = d.messages.filter((m) => !known.has(m.id));
        if (!incoming.length) { if (d.has_newer) reloadActiveMessages(); return; }
        CHAT_MSGS = [...CHAT_MSGS, ...incoming].sort((a, b) => a.id - b.id);
        if (CHAT_MSGS.length > 100) { CHAT_MSGS = CHAT_MSGS.slice(-100); chatHasOlder = true; }
        chatHasNewer = false;
        msgReloadSig = JSON.stringify(CHAT_MSGS);
        renderChatMessages();
        if (d.has_newer) reloadActiveMessages();
        return;
      }
      const hadMessages = CHAT_MSGS.length > 0;
      const merged = new Map(CHAT_MSGS.map((m) => [m.id, m]));
      d.messages.forEach((m) => merged.set(m.id, m));
      const next = [...merged.values()].sort((a, b) => a.id - b.id);
      CHAT_MSGS = next.length > 100 ? next.slice(-100) : next;
      if (next.length > 100) chatHasOlder = true;
      if (!hadMessages) { chatHasOlder = Boolean(d.has_older); chatHasNewer = Boolean(d.has_newer); }
      const sig = JSON.stringify(CHAT_MSGS);
      const changed = sig !== msgReloadSig;
      msgReloadSig = sig;
      if (changed) renderChatMessages();
    } catch {}
  }, 300);
}
let chatsReloadTimer = null, notificationsReloadTimer = null;
function scheduleChatListRefresh() {
  clearTimeout(chatsReloadTimer);
  chatsReloadTimer = setTimeout(() => loadChats().catch(() => {}), 250);
}
function scheduleNotificationsRefresh() {
  clearTimeout(notificationsReloadTimer);
  notificationsReloadTimer = setTimeout(() => loadNotifications().catch(() => {}), 200);
}
function connectRealtime() {
  if (!window.supabase || !S.realtime || !S.realtime.url || !S.realtime.key) return;
  try {
    if (sbClient) sbClient.removeAllChannels();
    chatChannel = null;
    sbClient = window.supabase.createClient(S.realtime.url, S.realtime.key, { auth: { persistSession: false, autoRefreshToken: false } });
    chatChannel = sbClient.channel('nb-chats');
    chatChannel
      .on('broadcast', { event: 'state-changed' }, () => { if (ME && !location.hash.includes('chats')) refresh().catch(() => {}); })
      .on('broadcast', { event: 'chat-typing' }, (p) => receiveTyping(p.payload))
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (p) => {
        const m = p.new;
        if (ME && ACTIVE_CHAT === m.chat_id && location.hash.includes('chats') && chatMessagesLoaded && !chatHasNewer && !CHAT_MSGS.some((x) => x.id === m.id)) {
          CHAT_MSGS.push(m);
          if (CHAT_MSGS.length > 100) { CHAT_MSGS = CHAT_MSGS.slice(-100); chatHasOlder = true; }
          renderChatMessages();
        }
        scheduleChatListRefresh();
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications' }, () => {
        if (ME) scheduleNotificationsRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chats' }, scheduleChatListRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_members' }, scheduleChatListRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'message_reactions' }, () => reloadActiveMessages(true))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'message_reads' }, () => reloadActiveMessages(true))
      .subscribe();
  } catch (e) { console.warn('Realtime unavailable', e); }
}

const ACTIONS = {
  logout: async () => { await api('/api/logout', { method: 'POST' }).catch(() => {}); stopTyping(); clearTypingUsers(); ME = null; S = null; notificationsReady = false; knownNotificationIds = new Set(); notificationsSig = ''; chatsSig = null; if (poll) clearInterval(poll); location.hash = ''; showLogin(); },
  password: () => modal('Change password', '', `<label class="field">Current password<input class="inp" type="password" name="current" required autocomplete="current-password"></label><label class="field">New password<input class="inp" type="password" name="next" minlength="8" required autocomplete="new-password"></label>`, { onSubmit: async (fd) => { await api('/api/me/password', { method: 'POST', body: Object.fromEntries(fd) }); toast('Password changed'); } }),
  assign: (d) => {
    const r = findReq(d.r); const c = r.cand;
    const internal = S.users.filter((u) => u.active && u.perms.includes('resume.work'));
    const external = S.users.filter((u) => u.active && u.perms.includes('resume.external'));
    // Pre-select the current assignee, or for a change request the writer of the latest version (Change 4)
    const lastDone = [...c.requests].reverse().find((x) => x.status === 'done' && x.assignee_id);
    const initial = r.assignee_id || (r.type === 'change' && lastDone ? lastDone.assignee_id : '') || (internal[0] ? internal[0].id : '');
    const f = modal(`Assign: ${esc(c.name)}`, r.type === 'change' ? 'Change request · goes back to the same marketing team' : 'New lead',
      candInfo(c, r) + (r.type === 'change' ? resumeHistory(c) : '') + `
      <div class="field"><span>Resume team <span class="req">*</span></span><div class="radio2"><label><input type="radio" name="team" value="internal" ${r.team !== 'external' ? 'checked' : ''}> Internal</label><label><input type="radio" name="team" value="external" ${r.team === 'external' ? 'checked' : ''}> External</label></div></div>
      <label class="field"><span>Assign to <span class="req">*</span></span><select class="sel" name="assignee_id" id="asg-person" required style="height:46px"></select></label>`,
    { wide: r.type === 'change', submitLabel: r.status === 'accepted' ? 'Reassign' : 'Send',
      onSubmit: async (fd) => {
        await api(`/api/requests/${r.id}/assign`, { method: 'POST', body: Object.fromEntries(fd) });
        const person = user(Number(fd.get('assignee_id')));
        toast(`${r.status === 'accepted' ? 'Reassigned' : 'Sent to'} ${fd.get('team')} · ${person ? person.name : ''}`);
      } });
    const personSel = f.querySelector('#asg-person');
    const fill = (team, selected) => {
      const list = team === 'external' ? external : internal;
      personSel.innerHTML = '<option value="">Choose a person</option>' + list.map((u) =>
        `<option value="${u.id}" ${u.id === Number(selected) ? 'selected' : ''}>${esc(u.name)}${team === 'external' ? ' (External)' : ''}</option>`).join('');
    };
    f.querySelectorAll('input[name=team]').forEach((radio) => radio.addEventListener('change', () => fill(radio.value, '')));
    fill(f.querySelector('input[name=team]:checked').value, initial);
  },
  history: (d) => {
    const c = findCand(d.c);
    modal(`Resume history: ${esc(c.name)}`, 'Every version, who wrote it, and the full event timeline.', resumeHistory(c) + `<div class="kl" style="margin:14px 0 6px">Event timeline</div>${timeline(c)}`, { wide: true });
  },
  'external-update': (d) => {
    const r = findReq(d.r);
    const actions = r.status === 'accepted' ? btn('Upload final resume', 'done', { r: r.id }) : '';
    modal(`External timeline: ${esc(r.cand.name)}`, `${esc(r.cand.technology)} · ${typeTag(r)}`, candInfo(r.cand, r) +
      `<div class="acts">${st(r.state)}${dueTag(r)}${actions}${r.status === 'accepted' && !r.extended_h ? btn('Extend once', 'extend', { r: r.id }, 'bs') : ''}</div>`,
    { wide: true });
  },
  done: (d) => {
    const r = findReq(d.r);
    const change = r.type === 'change';
    modal(`Upload final resume: ${esc(r.cand.name)}`, `${change ? `It returns to ${esc(r.cand.mm_name || r.mm_name)}'s marketing team` : 'The Manager will choose a Marketing Manager next'} · version ${r.cand.version + 1}.`, dropZone('resume', 'Final resume', 'Drop the final resume here, or browse'),
      { onSubmit: async (fd) => { await api(`/api/requests/${r.id}/done`, { method: 'POST', form: fd }); toast(change ? 'Updated resume sent back to marketing' : 'Resume done; waiting for marketing assignment'); }, submitLabel: 'Mark done' });
  },
  extend: (d) => {
    const r = findReq(d.r);
    modal(`Extend deadline: ${esc(r.cand.name)}`, 'You can extend each request once. The reason is saved in its history.', `<label class="field"><span>Add hours <span class="req">*</span></span><input class="inp" type="number" name="hours" min="1" max="168" value="24" required></label><label class="field"><span>Reason <span class="req">*</span></span><textarea class="inp" name="reason" required placeholder="e.g. waiting for the candidate's project details"></textarea></label>`,
      { onSubmit: async (fd) => { await api(`/api/requests/${r.id}/extend`, { method: 'POST', body: Object.fromEntries(fd) }); toast('Deadline extended'); }, submitLabel: 'Extend' });
  },
  view: (d) => {
    const c = findCand(d.c);
    const hideSalesName = has('resume.work') && !has('desk.manage') && !has('admin.all');
    const assignSr = has('profile.assign') && c.mm_id === ME.id && teamPeople().srs.length
      ? `<div class="acts" style="margin:12px 0">${btn(c.sr_id ? 'Reassign to SR' : 'Assign to SR', 'assign-sr', { c: c.id }, 'bs')}</div>` : '';
    const del = has('desk.manage') ? `<div class="acts" style="margin:12px 0">${btn('Delete profile', 'delete-candidate', { c: c.id }, 'bs')}</div>` : '';
    modal(esc(c.name), hideSalesName ? esc(c.technology) : `${esc(c.technology)} · added by ${esc(c.created_by_name)} ${ago(c.created_at)}`, `<div class="acts">${c.waiting_marketing ? toneTag('Done · choose marketing team', 'a') : st(c.status)}${c.profile_status ? st(c.profile_status) : ''}${teamLabel(c.current)}${dueTag(c.current)}</div>` + assignSr + candInfo(c, c.current) + (has('admin.all') || has('desk.manage') ? `<div class="kl">History</div>${timeline(c)}` : '') + del, { wide: true });
  },
  'delete-candidate': (d) => {
    const c = findCand(d.c);
    modal(`Delete profile: ${esc(c.name)}`, 'This permanently deletes the candidate with all requests, resumes, documents and history.', '<p class="muted">This cannot be undone. Are you sure you want to delete this profile?</p>', { danger: true, submitLabel: 'Delete permanently', onSubmit: async () => { await api(`/api/candidates/${c.id}`, { method: 'DELETE' }); toast('Profile deleted'); } });
  },
  'chat-open': (d) => openChat(Number(d.id)),
  'chat-direct': async (d) => {
    const uid = Number(d.user);
    UI.chatSearch = '';
    const existing = CHATS.find((c) => !c.is_group && c.other && c.other.id === uid);
    if (existing) { openChat(existing.id); loadChats().catch(() => {}); return; }
    try {
      const r = await api('/api/chats/direct', { method: 'POST', body: { user_id: uid } });
      await loadChats();
      await openChat(r.chat_id);
    } catch (e) { toast(e.message, true); }
  },
  'chat-group': () => {
    const people = S.users.filter((u) => u.active && u.id !== ME.id);
    modal('New group', 'Only Admin can create groups. Pick at least one member.', `<label class="field"><span>Group name <span class="req">*</span></span><input class="inp" name="name" required></label><label class="field" style="margin-top:10px"><span>Who can send messages?</span><select class="sel" name="message_permission"><option value="all">Everyone in the group</option><option value="admins">Only Admin and Manager</option><option value="custom">Specific users (choose later in Group settings)</option></select></label>${memberFilterUI(people)}<div class="kl" style="margin:10px 0 6px">Members</div><div class="list">${people.map((u) => `<label class="perm" data-member-row data-name="${esc(u.name)}" data-email="${esc(u.email)}" data-role="${esc(u.role || 'No role')}"><input type="checkbox" name="member_ids" value="${u.id}"><div>${av(u.name, 30, u.avatar_url)} <b>${esc(u.name)}</b><small>${esc(u.email)}</small></div></label>`).join('')}</div>`, { onSubmit: async (fd) => { const r = await api('/api/chats/group', { method: 'POST', body: { name: fd.get('name'), message_permission: fd.get('message_permission'), member_ids: fd.getAll('member_ids').map(Number) } }); await loadChats(); await openChat(r.chat_id); toast('Group created'); } });
  },
  'chat-expand': (d) => {
    const id = Number(d.id);
    if (expandedChatMessages.has(id)) expandedChatMessages.delete(id); else expandedChatMessages.add(id);
    renderChatMessages();
  },
  reaction: async (d) => {
    try {
      const result = await api(`/api/messages/${Number(d.id)}/reactions`, { method: 'POST', body: { emoji: d.emoji } });
      const message = CHAT_MSGS.find((m) => m.id === Number(d.id));
      if (message) { message.reactions = result.reactions || []; renderChatMessages(); }
    } catch (e) { toast(e.message, true); }
  },
  'chat-group-settings': (d) => {
    const c = CHATS.find((x) => x.id === Number(d.id)); if (!c) return;
    const people = S.users.filter((u) => u.active);
    const permission = c.message_permission || 'all';
    modal(`Group settings: ${esc(c.name)}`, 'Only Admin can edit groups.', `<label class="field"><span>Group name</span><input class="inp" name="name" value="${esc(c.name)}" required></label><label class="field" style="margin-top:10px"><span>Who can send messages?</span><select class="sel" name="message_permission">${[['all', 'Everyone in the group'], ['admins', 'Only Admin and Manager'], ['custom', 'Specific users (tick can post below)']].map(([v, l]) => `<option value="${v}" ${permission === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>${memberFilterUI(people)}<div class="kl" style="margin:10px 0 6px">Members &amp; posting</div><div class="list">${people.map((u) => { const m = c.members.find((x) => x.id === u.id); return `<div class="perm" data-member-row data-name="${esc(u.name)}" data-email="${esc(u.email)}" data-role="${esc(u.role || 'No role')}"><label><input type="checkbox" name="member_ids" value="${u.id}" ${m ? 'checked' : ''}><div><b>${esc(u.name)}</b><small>${esc(u.email)}</small></div></label>${m ? `<label style="margin-left:26px;font-size:12px"><input type="checkbox" name="can_post_${u.id}" ${m.can_post !== false ? 'checked' : ''}> can post</label>` : ''}</div>`; }).join('')}</div>`, { onSubmit: async (fd) => { const memberIds = fd.getAll('member_ids').map(Number); const canPost = {}; memberIds.forEach((id) => { canPost[id] = fd.get(`can_post_${id}`) ? true : false; }); await api(`/api/chats/${c.id}`, { method: 'PUT', body: { name: fd.get('name'), message_permission: fd.get('message_permission'), member_ids: memberIds, can_post: canPost } }); toast('Group updated'); await loadChats(); if (ACTIVE_CHAT === c.id) openChat(c.id); } });
  },
  'chat-group-delete': (d) => {
    const c = CHATS.find((x) => x.id === Number(d.id)); if (!c) return;
    modal(`Delete group: ${esc(c.name)}`, 'This deletes the group with its messages, reactions and notifications.', '<p class="muted">This cannot be undone. Are you sure?</p>', { danger: true, submitLabel: 'Delete group', onSubmit: async () => { await api(`/api/chats/${c.id}`, { method: 'DELETE' }); if (ACTIVE_CHAT === c.id) { ACTIVE_CHAT = null; CHAT_MSGS = []; } await loadChats(); render(); toast('Group deleted'); } });
  },
  'chat-load-earlier': async () => {
    const chatId = ACTIVE_CHAT;
    if (!chatId || !chatHasOlder || chatPageLoading || !CHAT_MSGS.length) return;
    const beforeId = CHAT_MSGS[0].id;
    chatPageLoading = true;
    try {
      const data = await api(`/api/chats/${chatId}/messages?before_id=${encodeURIComponent(beforeId)}&limit=100`);
      if (ACTIVE_CHAT !== chatId) return;
      CHAT_MSGS = data.messages;
      chatHasOlder = Boolean(data.has_older); chatHasNewer = true;
      msgReloadSig = JSON.stringify(CHAT_MSGS);
      renderChatMessages();
      const box = document.getElementById('chat-msgs'); if (box) box.scrollTop = 0;
    } catch (e) { toast(e.message, true); }
    finally { chatPageLoading = false; }
  },
  'chat-load-newer': async () => {
    const chatId = ACTIVE_CHAT;
    if (!chatId || !chatHasNewer || chatPageLoading || !CHAT_MSGS.length) return;
    const afterId = CHAT_MSGS[CHAT_MSGS.length - 1].id;
    chatPageLoading = true;
    try {
      const data = await api(`/api/chats/${chatId}/messages?after_id=${encodeURIComponent(afterId)}&limit=100`);
      if (ACTIVE_CHAT !== chatId) return;
      if (!data.messages.length) { chatHasNewer = false; renderChatMessages(); return; }
      CHAT_MSGS = data.messages;
      chatHasOlder = true; chatHasNewer = Boolean(data.has_newer);
      msgReloadSig = JSON.stringify(CHAT_MSGS);
      renderChatMessages();
      const box = document.getElementById('chat-msgs'); if (box) box.scrollTop = box.scrollHeight;
    } catch (e) { toast(e.message, true); }
    finally { chatPageLoading = false; }
  },
  'chat-send': async () => {
    if (chatSending) return;
    const input = document.getElementById('chat-input');
    const body = (input ? input.value : UI.chatDraft || '').trim();
    const chatId = ACTIVE_CHAT;
    if (!body) return;
    if (!chatId) return toast('Select a chat first', true);
    chatSending = true;
    if (input) input.disabled = true;
    try {
      const result = await api(`/api/chats/${chatId}/messages`, { method: 'POST', body: { body } });
      if (ACTIVE_CHAT === chatId) {
        stopTyping();
        UI.chatDraft = ''; UI.mentionTerm = '';
        if (input) input.value = '';
        if (chatHasNewer) {
          await openChat(chatId);
        } else {
          if (result.message && !CHAT_MSGS.some((m) => m.id === result.message.id)) CHAT_MSGS.push(result.message);
          if (CHAT_MSGS.length > 100) { CHAT_MSGS = CHAT_MSGS.slice(-100); chatHasOlder = true; }
          updateMentionDrop();
          renderChatMessages();
        }
      }
      loadChats().catch(() => {});
      reloadActiveMessages();
    } catch (e) { toast(e.message, true); }
    finally {
      chatSending = false;
      const current = document.getElementById('chat-input');
      if (current) current.disabled = false;
    }
  },
  'mention-pick': (d) => {
    const input = document.getElementById('chat-input');
    if (!input) return;
    const cur = input.value;
    const context = mentionContext(input);
    const start = context ? context.start : cur.lastIndexOf('@');
    const end = context ? context.end : cur.length;
    const before = start >= 0 ? cur.slice(0, start) : cur;
    const after = context ? cur.slice(end) : '';
    const mention = '@' + d.name + ' ';
    const next = before + mention + after;
    const caret = before.length + mention.length;
    UI.chatDraft = next; UI.mentionTerm = '';
    input.value = next; input.focus(); input.setSelectionRange(caret, caret);
    const drop = document.querySelector('.mention-drop'); if (drop) drop.remove();
    noteTyping();
  },
  settings: () => {
    const me = S.users.find((x) => x.id === ME.id) || ME;
    modal('Settings', 'Your profile photo and account.', `<div class="acts" style="align-items:center;gap:12px">${av(me.name, 54, me.avatar_url)}<div><b>${esc(me.name)}</b><div class="muted">${esc(me.email)}</div></div></div><label class="field" style="margin-top:14px"><span>Profile photo (PFP) <span class="req">*</span></span><input class="inp" type="file" name="avatar" accept="image/*" required></label><div class="note" style="display:block">Need a new password? Use the <b>Password</b> button in the header.</div>`, { submitLabel: 'Upload photo', onSubmit: async (fd) => { const r = await api('/api/me/avatar', { method: 'POST', form: fd }); ME.avatar_url = r.avatar_url; const x = S.users.find((u) => u.id === ME.id); if (x) x.avatar_url = r.avatar_url; toast('Photo updated'); } });
  },
  'notif-read-all': async () => { await api('/api/notifications/read-all', { method: 'POST' }).catch(() => {}); NOTIFS = []; notificationsSig = '[]'; renderNotificationBell(); },
  'pick-ext': (d) => { UI.ext = Number(d.c); render(); },
  'assign-profile': async (d) => {
    const s = document.querySelector(`[data-assign-sel="${d.c}"]`);
    if (!s.value) return toast('Choose a person first', true);
    try { await api(`/api/candidates/${d.c}/assign`, { method: 'POST', body: { user_id: Number(s.value) } }); toast('Profile assigned'); await refresh(); } catch (ex) { toast(ex.message, true); }
  },
  'assign-sr': (d) => {
    const c = findCand(d.c); const srs = teamPeople().srs;
    if (!srs.length) return toast('There are no active SRs in your team.', true);
    modal(`Assign to SR: ${esc(c.name)}`, 'Choose an active SR from your Marketing team.', `<label class="field"><span>SR <span class="req">*</span></span><select class="sel" name="user_id" required style="height:46px"><option value="">Choose an SR</option>${srs.map((person) => `<option value="${person.id}" ${person.id === c.sr_id ? 'selected' : ''}>${esc(person.name)}${person.reports_to === ME.id ? '' : ` · TL: ${esc(user(person.reports_to)?.name || '')}`}</option>`).join('')}</select></label>`,
      { onSubmit: async (fd) => { await api(`/api/candidates/${c.id}/assign`, { method: 'POST', body: { user_id: Number(fd.get('user_id')) } }); toast('Profile assigned to SR'); } });
  },
  'admin-profile-assign': (d) => {
    const c = findCand(d.c);
    const people = S.users.filter((person) => person.active && (person.perms.includes('profile.assign_sr') || person.perms.includes('profile.own')));
    modal(`Give profile: ${esc(c.name)}`, 'Choose any Marketing TL or SR.', `<label class="field"><span>Marketing TL or SR <span class="req">*</span></span><select class="sel" name="user_id" required style="height:46px"><option value="">Choose</option>${people.map((person) => `<option value="${person.id}">${esc(person.name)} · ${person.perms.includes('profile.assign_sr') ? 'TL' : 'SR'}</option>`).join('')}</select></label>`,
      { onSubmit: async (fd) => { await api(`/api/candidates/${c.id}/assign`, { method: 'POST', body: { user_id: Number(fd.get('user_id')) } }); toast('Profile assigned'); } });
  },
  'send-marketing': (d) => {
    const c = findCand(d.c);
    const mms = S.users.filter((person) => person.active && person.perms.includes('profile.assign'));
    modal(`Send to marketing: ${esc(c.name)}`, 'Choose the Marketing Manager who will receive the completed profile.', `<label class="field"><span>Marketing Manager <span class="req">*</span></span><select class="sel" name="mm_id" required style="height:46px"><option value="">Choose</option>${mms.map((person) => `<option value="${person.id}">${esc(person.name)}</option>`).join('')}</select></label>`,
      { submitLabel: 'Send to marketing', onSubmit: async (fd) => { const result = await api(`/api/candidates/${c.id}/marketing`, { method: 'POST', body: { mm_id: Number(fd.get('mm_id')) } }); toast(result.assigned_tl ? `Sent to marketing and assigned to TL ${result.assigned_tl}` : 'Sent to marketing; assign an SR from View'); } });
  },
  change: (d) => {
    const c = findCand(d.c);
    modal(`Raise change request: ${esc(c.name)}`, 'Candidate Resume Alteration Template', templateFields('m', { name: c.name, phone: c.phone, technology: c.technology, lock: true }, true),
      { wide: true, onSubmit: async (fd) => { await api(`/api/candidates/${c.id}/change`, { method: 'POST', form: fd }); toast('Change request sent to the Manager'); }, submitLabel: 'Send to Manager' });
  },
  'role-edit': (d) => {
    const r = S.roles.find((x) => x.id === Number(d.id)) || { name: '', permissions: [] };
    modal(r.id ? 'Edit role' : 'New role', 'Pick what people with this role can do. Their tabs follow from this.', `<label class="field"><span>Role name <span class="req">*</span></span><input class="inp" name="name" required value="${esc(r.name)}" placeholder="e.g. Senior SR"></label>
      <div class="list">${Object.entries(ME.allPerms).map(([k, v]) => `<label class="perm"><input type="checkbox" name="permissions" value="${k}" ${r.permissions.includes(k) ? 'checked' : ''}><div><b>${esc(v.split(':')[0])}</b><small>${esc(v.split(':').slice(1).join(':'))}</small></div></label>`).join('')}</div>`,
    { onSubmit: async (fd) => { const body = { name: fd.get('name'), permissions: fd.getAll('permissions') }; await api(r.id ? `/api/roles/${r.id}` : '/api/roles', { method: r.id ? 'PUT' : 'POST', body }); toast('Role saved'); } });
  },
  'role-del': (d) => { const r = S.roles.find((x) => x.id === Number(d.id)); modal('Remove role', '', `<p>Remove the role <b>${esc(r.name)}</b>? This cannot be undone.</p>`, { danger: true, submitLabel: 'Remove', onSubmit: async () => { await api('/api/roles/' + r.id, { method: 'DELETE' }); toast('Role removed'); } }); },
  'user-edit': (d) => {
    const u = S.adminUsers.find((x) => x.id === Number(d.id)) || { name: '', email: '', role_id: '', reports_to: null, active: 1 };
    const people = (perm) => S.users.filter((x) => x.perms.includes(perm) && x.active && x.id !== u.id);
    const mms = people('profile.assign');
    // work out the user's current Marketing Manager and TL from "reports to"
    const boss = S.users.find((x) => x.id === u.reports_to);
    let curTl = '', curMm = '';
    if (boss && boss.perms.includes('profile.assign_sr')) { curTl = boss.id; curMm = boss.reports_to || ''; }
    else if (boss && boss.perms.includes('profile.assign')) curMm = boss.id;
    const roleOpts = S.roles.map((r) => `<option value="${r.id}" data-kind="${roleKind(r.permissions)}" ${r.id === u.role_id ? 'selected' : ''}>${esc(r.name)}</option>`).join('');
    const f = modal(u.id ? 'Edit user' : 'Add user', u.id ? esc(u.email) : 'They sign in with this email and password, then set their own password.', `
      <label class="field"><span>Role <span class="req">*</span></span><select class="sel" name="role_id" id="ue-role" required style="height:46px"><option value="">Choose a role</option>${roleOpts}</select></label>
      <div class="grid2">
        <label class="field"><span>Name <span class="req">*</span></span><input class="inp" name="name" required value="${esc(u.name)}"></label>
        <label class="field"><span>Email (login ID) <span class="req">*</span></span><input class="inp" type="email" name="email" required value="${esc(u.email)}"></label>
        <label class="field"><span>${u.id ? 'New password (leave empty to keep)' : 'Password <span class="req">*</span>'}</span><input class="inp" type="text" name="password" minlength="8" ${u.id ? '' : 'required'} autocomplete="new-password" placeholder="At least 8 characters"></label>
        <label class="field"><span>Status</span><select class="sel" name="active" style="height:46px"><option value="true" ${u.active ? 'selected' : ''}>Active</option><option value="false" ${u.active ? '' : 'selected'}>Inactive</option></select></label>
      </div>
      <div class="grid2" id="ue-team">
        <label class="field" id="ue-mm-f"><span>Marketing Manager <span class="req">*</span></span><select class="sel" name="mm_id" id="ue-mm" style="height:46px"><option value="">Choose</option>${mms.map((m) => `<option value="${m.id}" ${m.id === Number(curMm) ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
        <label class="field" id="ue-tl-f"><span>Marketing TL <span class="req">*</span></span><select class="sel" name="tl_id" id="ue-tl" style="height:46px"></select></label>
      </div>
      <div class="muted" id="ue-hint" style="font-size:13px"></div>`,
    { wide: true, submitLabel: u.id ? 'Save' : 'Create user', onSubmit: async (fd) => { const b = Object.fromEntries(fd); await api(u.id ? '/api/users/' + u.id : '/api/users', { method: u.id ? 'PUT' : 'POST', body: b }); toast(u.id ? 'User saved' : `User created. ${b.name} can now sign in.`); } });
    const roleSel = f.querySelector('#ue-role'), mmSel = f.querySelector('#ue-mm'), tlSel = f.querySelector('#ue-tl');
    const fillTl = () => {
      const tls = people('profile.assign_sr').filter((t) => t.reports_to === Number(mmSel.value));
      tlSel.innerHTML = `<option value="">${mmSel.value ? (tls.length ? 'Choose' : 'No TL under this manager yet') : 'Choose the Marketing Manager first'}</option>` + tls.map((t) => `<option value="${t.id}" ${t.id === Number(curTl) ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
    };
    const sync = () => {
      const kind = roleSel.selectedOptions[0]?.dataset.kind || 'other';
      f.querySelector('#ue-team').classList.toggle('hidden', kind === 'other');
      f.querySelector('#ue-tl-f').classList.toggle('hidden', kind !== 'sr');
      mmSel.required = kind !== 'other'; tlSel.required = kind === 'sr';
      f.querySelector('#ue-hint').textContent = kind === 'sr' ? 'An SR works under a Marketing TL, who works under a Marketing Manager.' : kind === 'tl' ? 'A Marketing TL works under a Marketing Manager.' : '';
      if (kind !== 'other' && !mms.length) f.querySelector('#ue-hint').textContent = 'Add a Marketing Manager first.';
    };
    mmSel.addEventListener('change', () => { curTl = ''; fillTl(); });
    roleSel.addEventListener('change', sync);
    fillTl(); sync();
  },
  'user-del': (d) => { const u = S.adminUsers.find((x) => x.id === Number(d.id)); modal('Remove user', '', `<p>Remove <b>${esc(u.name)}</b>? Users with history can only be made inactive.</p>`, { danger: true, submitLabel: 'Remove', onSubmit: async () => { await api('/api/users/' + u.id, { method: 'DELETE' }); toast('User removed'); } }); },
  'export-candidates': async (d) => {
    if (!canExportCandidates()) { toast('Your role cannot export candidate data.', true); return; }
    const ids = UI.exportCandidateIds || [];
    if (!ids.length) { toast('There is no filtered candidate data to export.', true); return; }
    try {
      const res = await fetch('/api/exports/candidates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ ids, format: d.format }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Could not export candidate data.');
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `resume-tracker-candidates-${new Date().toISOString().slice(0, 10)}.${d.format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (ex) { toast(ex.message, true); }
  },
  csv: (d) => {
    if (d.v !== 'logins' || !has('admin.all')) { toast('Your role cannot export this data.', true); return; }
    const rows = [['User', 'ID', 'Logged in', 'Logged out', 'Result', 'Reason', 'IP', 'Device'], ...(UI.loginExportRows || []).map((l) => [l.name || '', l.email, when(l.at), l.logout_at ? when(l.logout_at) : '', l.success ? 'Success' : 'Failed', l.reason || '', l.ip || '', device(l.agent)])];
    const csv = rows.map((r) => r.map((x) => `"${String(x ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' })); a.download = `resume-tracker-${d.v}-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
  },
};

// ============ events ============
function resetDrop(z) { if (!z.dataset.hint) z.dataset.hint = z.querySelector('.dn').textContent; z.classList.remove('ok'); z.querySelector('.dn').textContent = z.dataset.hint; }
const eventDropZone = (e) => e.target.closest && e.target.closest('[data-drop]');
document.addEventListener('change', (e) => {
  const z = eventDropZone(e); if (!z) return;
  const inp = z.querySelector('input[type=file]'); if (!inp) return;
  if (!z.dataset.hint) z.dataset.hint = z.querySelector('.dn').textContent;
  const f = inp.files[0];
  z.classList.toggle('ok', !!f);
  z.querySelector('.dn').textContent = f ? `${f.name} · ${Math.ceil(f.size / 1024)} KB` : z.dataset.hint;
});
document.addEventListener('dragover', (e) => {
  const z = eventDropZone(e); if (!z) return;
  e.preventDefault(); z.style.borderColor = '#2342ff';
});
document.addEventListener('dragleave', (e) => {
  const z = eventDropZone(e); if (z) z.style.borderColor = '';
});
document.addEventListener('drop', (e) => {
  const z = eventDropZone(e); if (!z) return;
  e.preventDefault(); z.style.borderColor = '';
  const inp = z.querySelector('input[type=file]');
  if (inp && e.dataTransfer.files.length) { inp.files = e.dataTransfer.files; inp.dispatchEvent(new Event('change', { bubbles: true })); }
});
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-act]');
  if (a && ACTIONS[a.dataset.act]) { e.preventDefault(); ACTIONS[a.dataset.act](a.dataset); return; }
  const s = e.target.closest('[data-seg]');
  if (s) { F[s.dataset.seg] = s.dataset.val; render(); return; }
  const ext = e.target.closest('[data-ext]'); if (ext) UI.ext = Number(ext.dataset.ext);
  const pre = e.target.closest('[data-pre]'); if (pre) UI.changeFor = Number(pre.dataset.pre);
});
document.addEventListener('focusout', (e) => { if (e.target.id === 'chat-input') stopTyping(); });
document.addEventListener('pointerdown', unlockNotificationAudio);
document.addEventListener('keydown', unlockNotificationAudio);
document.addEventListener('keydown', (e) => {
  if (e.target.id !== 'chat-input' || e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  ACTIONS['chat-send']();
});
window.addEventListener('pagehide', stopTyping);
document.addEventListener('change', (e) => { const f = e.target.closest('[data-filter]'); if (f) { F[f.dataset.filter] = f.value; render(); } });
let qTimer = null, filterTimer = null, chatSearchTimer = null;
document.addEventListener('input', (e) => {
  if (e.target.id === 'member-q') { filterMemberRows(e.target.closest('form')); return; }
  if (e.target.id === 'chat-input') {
    UI.chatDraft = e.target.value;
    updateMentionDrop();
    noteTyping();
    return;
  }
  if (e.target.id === 'chat-search') {
    UI.chatSearch = e.target.value;
    clearTimeout(chatSearchTimer);
    chatSearchTimer = setTimeout(() => { render(); const el = document.getElementById('chat-search'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 200);
    return;
  }
  if (e.target.id === 'q') { Q = e.target.value; clearTimeout(qTimer); qTimer = setTimeout(render, 200); return; }
  const t = e.target.closest('[data-filter-text]'); if (t) {
    F[t.dataset.filterText] = t.value; F.tp_sr = '';
    const key = t.dataset.filterText; const pos = t.selectionStart;
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => { render(); const n = document.querySelector(`[data-filter-text="${key}"]`); if (n) { n.focus(); n.setSelectionRange(pos, pos); } }, 200);
    return;
  }
  if (e.target.closest('[data-guard]')) dirtyForm = true;
});
document.addEventListener('change', (e) => { if (e.target.id === 'member-role') filterMemberRows(e.target.closest('form')); });
window.addEventListener('hashchange', () => {
  dirtyForm = false;
  if (location.hash.includes('chats')) {
    loadChats().catch(() => {});
    loadNotifications().catch(() => {});
    reloadActiveMessages();
  } else {
    refresh().catch(() => {});
  }
  render();
});
document.addEventListener('click', (e) => {
  const n = e.target.closest('[data-chat]');
  if (n) { e.preventDefault(); openChat(Number(n.dataset.chat)); }
});

// ============ boot & live updates ============
function canRenderNow() { return true; }
let inflight = null, again = false, lastSig = '', chatPollTick = 0;
// `now` ticks every poll; everything else only changes when the data really changes
const stateSig = (data) => JSON.stringify({ ...data, now: 0 });
async function refresh() {
  if (inflight) { again = true; return inflight; }
  inflight = (async () => {
    do { again = false; const data = await api('/api/state');
      const sig = stateSig(data); const changed = sig !== lastSig; lastSig = sig;
      const incoming = data.notifications || [];
      S = data; offset = data.now - Date.now();
      updateNotifications(incoming);
      if (ME && changed) render();
    } while (again);
  })().finally(() => { inflight = null; });
  return inflight;
}
let notified = false;
function notifyPending() {
  if (notified) return; notified = true;
  const t = document.createElement('div'); t.className = 'tst'; t.innerHTML = 'New updates arrived. They will show when you finish this form. <button type="button">Show now</button>';
  t.querySelector('button').onclick = () => { dirtyForm = false; pending = false; notified = false; t.remove(); render(); };
  document.getElementById('toast').append(t); setTimeout(() => { t.remove(); notified = false; }, 8000);
}
function connect() {
  if (poll) clearInterval(poll);
  chatPollTick = 0;
  // Realtime is primary; chat fallback polling runs every 15 seconds.
  poll = setInterval(() => {
    if (!ME) return;
    if (location.hash.includes('chats')) {
      chatPollTick++;
      if (chatPollTick % 3 !== 0) return;
      loadChats().catch(() => {});
      loadNotifications().catch(() => {});
      reloadActiveMessages();
    } else {
      chatPollTick = 0;
      refresh().catch(() => {});
    }
  }, 5000);
}
async function startSession() {
  // Check sign-in first: a logged-out visitor should not fire a doomed /api/state request.
  const me = await api('/api/me').catch(() => null);
  if (!me) { ME = null; notificationsReady = false; knownNotificationIds = new Set(); notificationsSig = ''; showLogin(); return; }
  const data = await api('/api/state');
  ME = me; S = data; offset = data.now - Date.now(); lastSig = stateSig(data); NOTIFS = data.notifications || [];
  notificationsSig = JSON.stringify(NOTIFS);
  knownNotificationIds = new Set(NOTIFS.map((n) => n.id)); notificationsReady = true; chatsSig = null;
  render(); connect(); connectRealtime(); loadChats().catch(() => {});
}
function showLogin() { modalRoot.innerHTML = ''; renderLogin(root, api, startSession); }
setInterval(() => { if (ME && S && !document.hidden && !location.hash.includes('chats')) render(); }, 30000);           // countdowns on non-chat screens only
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && ME) {
    if (location.hash.includes('chats')) {
      loadChats().catch(() => {});
      loadNotifications().catch(() => {});
      reloadActiveMessages();
    } else {
      refresh().catch(() => {});
    }
  }
});
(async () => {
  try { await startSession(); }
  catch { showLogin(); }
})();
