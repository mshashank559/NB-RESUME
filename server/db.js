// Supabase data layer (PostgreSQL via PostgREST + Storage).
// All app data lives in Supabase; no local database files.
const path = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { createClient } = require('@supabase/supabase-js');
const ws = require('ws');
const { seedDemo } = require('./seed');

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) {
  throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY must be set in .env');
}

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  realtime: { transport: ws }, // realtime not used; ws keeps Node 20 client init working
});

const PERMS = {
  'admin.all': 'Admin: see everything, manage users, roles, settings and login activity',
  'desk.manage': 'Resume desk: assign to resume teams, update the External timeline',
  'candidate.create': 'Sales: add candidates and follow their own team\'s candidates',
  'resume.work': 'Internal resume team: work on assigned requests and upload finished resumes',
  'resume.external': 'External resume team member: assigned by the Manager; cannot sign in',
  'profile.assign': 'Marketing manager: receive finished profiles and give them to a TL or SR',
  'profile.assign_sr': 'Marketing team lead: give profiles to SRs',
  'profile.own': 'SR: work on own profiles and raise change requests',
};

const DEFAULT_SETTINGS = {
  documents: [
    { key: 'resume_checklist', label: 'Resume Checklist', required: true, restricted: false },
    { key: 'us_id', label: 'US ID Proof', required: true, restricted: true },
    { key: 'indian_id', label: 'Indian ID Proof', required: true, restricted: true },
    { key: 'ead', label: 'EAD Proof', required: true, restricted: true },
    { key: 'other', label: 'Other Document', required: false, restricted: true },
  ],
};

let settingsCache = { ...DEFAULT_SETTINGS };

async function init() {
  const { data, error } = await supabase.from('settings').select('*');
  if (error) throw error;
  const s = { ...DEFAULT_SETTINGS };
  for (const r of data || []) {
    if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, r.key)) s[r.key] = r.value;
  }
  settingsCache = s;
  const seeded = await seedDemo({ supabase, hashPassword, env: process.env });
  if (seeded.seeded) console.log(`Demo data seeded: ${seeded.users} users and ${seeded.candidates} candidates.`);
  else if (seeded.skipped === 'not-empty') console.log('Demo seed skipped: the Supabase database is not empty.');
}

function settings() { return settingsCache; }

async function setSetting(key, value) {
  const { error } = await supabase.from('settings').upsert({ key, value });
  if (error) throw error;
  settingsCache = { ...settingsCache, [key]: value };
}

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

// ---------- file storage (Supabase Storage, private bucket "uploads") ----------
const BUCKET = 'uploads';

async function createSignedUpload(originalname) {
  const filename = crypto.randomBytes(12).toString('hex') + path.extname(originalname || '').slice(0, 10);
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUploadUrl(filename);
  if (error) throw error;
  return { stored: filename, signedUrl: data.signedUrl, token: data.token };
}

async function uploadFile(buffer, originalname, contentType) {
  const filename = crypto.randomBytes(12).toString('hex') + path.extname(originalname).slice(0, 10);
  const { error } = await supabase.storage.from(BUCKET).upload(filename, buffer, {
    contentType: contentType || 'application/octet-stream',
    upsert: false,
  });
  if (error) throw error;
  return filename;
}

async function downloadFile(stored) {
  const { data, error } = await supabase.storage.from(BUCKET).download(stored);
  if (error) throw error;
  return Buffer.from(await data.arrayBuffer());
}

async function deleteFiles(storedNames) {
  if (!storedNames.length) return;
  const { error } = await supabase.storage.from(BUCKET).remove(storedNames);
  if (error) throw error;
}

async function seed() { return seedDemo({ supabase, hashPassword, env: process.env }); }

module.exports = { supabase, init, seed, settings, setSetting, hashPassword, verifyPassword, PERMS, createSignedUpload, uploadFile, downloadFile, deleteFiles, SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY };
