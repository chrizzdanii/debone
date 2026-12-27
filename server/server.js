'use strict';
/*
 * DEBONE server: website, shop, academy, live classes, chat, assignments and admin.
 * No npm dependencies. Runs on Node 18+.
 *
 * Make an admin:      node server/server.js --make-admin you@example.com
 * Or set ADMIN_EMAILS in server/.env (comma separated); those accounts become admins on login.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, HeadBucketCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PRIVATE_DIR = path.join(__dirname, 'private');
const { createStore, SUPABASE, DATA_DIR } = require('./store');
const seo = require('./seo');
const { SLOTS: PAGE_SLOTS, PAGES: PAGE_LIST, SLOT_MAP: PAGE_SLOT_MAP, LIMITS: PAGE_LIMITS } = require('./page-slots');
const SECRET_FILE = path.join(DATA_DIR, 'session.secret');
const ON_VERCEL = !!process.env.VERCEL;
const COURSES_FILE = path.join(__dirname, 'courses.json');
const SITE_TZ = process.env.SITE_TZ || 'Africa/Lagos';   // lessons open on the calendar day of their class, in this time zone
const QR_PERCENT = Number(process.env.QR_DISCOUNT_PERCENT) || 15;   // discount for people who register by scanning an advert's QR code
const QR_DAYS = Number(process.env.QR_DISCOUNT_DAYS) || 7;          // how long the discount stays available after they register
// "2026-11-19" for a moment in time, as a calendar day in the school's time zone
const dayKey = d => new Intl.DateTimeFormat('en-CA', { timeZone: SITE_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));

/* ---------- Config ---------- */
(function loadEnv() {
  const f = path.join(__dirname, '.env');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
})();

const R2_BUCKET = process.env.R2_BUCKET || '';
const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID || '';
const r2Ready = () => !!(R2_BUCKET && R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY);
let r2Client;
function r2() {
  if (!r2Ready()) throw httpError(503, 'Private recording storage is not configured. Contact the administrator.');
  if (!r2Client) r2Client = new S3Client({ region: 'auto', forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY } });
  return r2Client;
}
const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY || '';
const PAYSTACK_BASE = (process.env.PAYSTACK_BASE_URL || 'https://api.paystack.co').replace(/\/$/, '');
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true' || !!process.env.VERCEL || process.env.NODE_ENV === 'production' || /^https:\/\//.test(PUBLIC_URL);
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

// Session keys must be independent from database and payment credentials.
// Production deployments must supply a stable, random SESSION_SECRET.
const SESSION_SECRET = (() => {
  const configured = String(process.env.SESSION_SECRET || '').trim();
  if (configured) {
    if (configured.length < 32) throw new Error('SESSION_SECRET must contain at least 32 characters.');
    return configured;
  }
  if (process.env.VERCEL || process.env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET is required in production. Set a random 32+ character value in your hosting environment.');
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(SECRET_FILE)) return fs.readFileSync(SECRET_FILE, 'utf8').trim();
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(SECRET_FILE, secret, { mode: 0o600 });
  return secret;
})();

/* ---------- Database (JSON file, written atomically) ---------- */
const DB_DEFAULT = () => ({
  users: [], enrollments: [], progress: [], payments: [],
  courses: null, announcements: [], trash: [],
  sessions: [], chat: [], assignments: [], submissions: [], passwordResets: [], newsletter: [], feedback: [], applications: [], webinars: [], webinarRegistrations: [], reviews: [], certificates: [], digitalProducts: [], purchases: [], bundles: [], threads: [], replies: [], portfolios: [], challenges: [], challengeEntries: [], bookings: [], refunds: [], scheduleNotices: [], pageViews: {}, referralEvents: [], withdrawals: [], certRequests: [], attendance: [], notes: [], orders: [], plans: [], manualEnrolments: [], communityMsgs: [], waitlist: [], communityMigrated: false, qrStats: {}, pageSlots: []
});
const store = createStore(DB_DEFAULT);
let db = DB_DEFAULT();
// Every change is saved before the response is sent (see the request handler), so save() only needs to mark the data as changed
function save() { /* changes are written by store.flush() at the end of the request */ }

const seed = JSON.parse(fs.readFileSync(COURSES_FILE, 'utf8'));
const CURRENCY = seed.currency || 'NGN';
const productSeed = JSON.parse(fs.readFileSync(path.join(__dirname, 'products.json'), 'utf8'));
const worksSeed = JSON.parse(fs.readFileSync(path.join(__dirname, 'works.json'), 'utf8'));
const servicesSeed = JSON.parse(fs.readFileSync(path.join(__dirname, 'services.json'), 'utf8'));
const seedTime = new Date().toISOString();
const COURSE_CATEGORIES = [
  { id: 'ai', label: 'Artificial Intelligence & Automation', group: 'A' },
  { id: 'video', label: 'Video Editing & Film Production', group: 'B' },
  { id: 'web', label: 'Website Development', group: 'C' },
  { id: 'marketing', label: 'Social Media & Digital Marketing', group: 'D' },
  { id: 'design', label: 'Graphic Design', group: 'E' },
  { id: 'entrepreneur', label: 'Digital Entrepreneurship', group: 'F' },
  { id: 'advanced', label: 'Advanced Technology', group: 'G', comingSoon: true }
];
const COURSE_DETAIL_KEYS = ['category', 'instructor', 'startDate', 'duration', 'schedule', 'classesPerWeek', 'sessionsTotal', 'minStudents', 'originalPrice', 'offerEnds'];
const SETTINGS_DEFAULTS = {
  businessName: 'DEBONE Photos & Video Editing Studio', tagline: 'Since 1997, in Port Harcourt.',
  phone1: '0803 598 8889', phone2: '0813 976 3301', whatsapp: '2348035988889', email: '',
  address: '179 Old Refinery Road, Elelenwo, Port Harcourt, Rivers State, Nigeria',
  hours: 'Monday to Saturday, 7:00 am to 8:00 pm · Sunday, 2:00 pm to 7:00 pm', facebook: '', instagram: '', tiktok: '', youtube: '',
  announcement: '', announcementOn: false,
  // Business rules. These are defaults: change them in Site settings.
  replayDays: 14, downloadLimit: 3, downloadDays: 365, depositPercent: 50,
  referralDiscountPercent: 10, referrerRewardPercent: 10, withdrawMinReferrals: 5, noticeDays: 7, refundWindowDays: 7,
  certMinPercent: 50, allowResubmission: true,
  // Installment payments (courses and bundles only). See the installment engine below.
  installmentsOn: true, installmentMinPrice: 30000, installmentIntervalDays: 14, installmentGraceDays: 3, installmentDefaultDays: 14,
  bankOneBank: 'OPay', bankOneName: 'Godwin Chidi Ugwuala', bankOneNumber: '8035988889',
  bankTwoBank: 'First Bank', bankTwoName: 'Godwin Chidi Ugwuala', bankTwoNumber: '3196941733'
};
const cfg = k => { const v = Number((db.settings || {})[k] !== undefined ? db.settings[k] : SETTINGS_DEFAULTS[k]); return Number.isFinite(v) ? v : Number(SETTINGS_DEFAULTS[k]); };
function genReferralCode() { return 'DBR' + crypto.randomBytes(3).toString('hex').toUpperCase(); }
function makePdf(content) {
  const objs = [];
  const add = v => { objs.push(v); return objs.length; };
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>');
  add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('') +
    `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}
const pdfText = t => String(t || '').replace(/[^\x20-\x7E]/g, '').replace(/[\\()]/g, '\\$&');
const cfgBool = k => { const v = (db.settings || {})[k]; return v === undefined ? !!SETTINGS_DEFAULTS[k] : !!v; };

/* Fills in the starting content (courses, products, services, works, settings) the first time, and refreshes course details from courses.json. Runs once after the database is loaded. */
const DEBONE_SHOP_11_IDS = ["locor-wide-format-printer", "debone-wide-format-printer-showcase", "canon-pixma-colour-inkjet-printer", "canon-pixma-compact-printer", "konica-minolta-bizhub-c203", "zebra-zt411-label-printer", "hp-desktop-computer-complete-set", "dji-mini-4k-drone", "sony-4k-professional-camcorder", "a3-pouch-laminating-machine", "futong-single-head-embroidery-machine"];
function bootstrap() {
  if (!db.courses) {
    db.courses = JSON.parse(JSON.stringify(seed.courses));
    db.announcements = seed.announcements;
    save();
  }
  if (!db.products) db.products = productSeed.products.map(p => ({ id: p.id, name: p.name, cat: p.cat, summary: p.summary || '', description: p.description || '', price: p.price, imageUrl: p.image || null, imageData: null, createdAt: seedTime, updatedAt: seedTime }));

  // DEBONE supplied-photo shop migration: once only, keep only the 50 verified image-matched products.
  // Do not affect digitalProducts, courses, students, or orders.
  if (!db.debonePhotoCatalogue50Applied) {
    db.products = productSeed.products.map(p => ({ id: p.id, name: p.name, cat: p.cat, summary: p.summary || '', description: p.description || '', price: p.price, imageUrl: p.image || null, imageData: null, createdAt: seedTime, updatedAt: seedTime }));
    db.debonePhotoCatalogue50Applied = true;
    save();
  }

  // One-time additive import of 11 user-supplied DEBONE-branded product images.
  // Preserve all existing products and admin edits; do not reset the shop catalogue.
  if (!db.deboneShop11ImagesApplied) {
    const suppliedIds = new Set(DEBONE_SHOP_11_IDS);
    for (const sp of productSeed.products) {
      if (!suppliedIds.has(sp.id) || db.products.some(p => p.id === sp.id)) continue;
      db.products.push({ id: sp.id, name: sp.name, cat: sp.cat, summary: sp.summary || '', description: sp.description || '', price: sp.price, imageUrl: sp.image || null, imageData: null, createdAt: seedTime, updatedAt: seedTime });
    }
    db.deboneShop11ImagesApplied = true;
    save();
  }

  // One-time additive import of the four separately supplied DEBONE catalogue images.
  // Never reset the existing shop or override administrator changes.
  if (!db.deboneShopFourMissingApplied) {
    const fourIds = new Set(["white-photography-backdrop", "gopro-hero12-black-action-camera", "dual-channel-wireless-lapel-microphone-kit", "professional-shotgun-microphone"]);
    let added = 0;
    for (const sp of productSeed.products) {
      if (!fourIds.has(sp.id) || db.products.some(p => p.id === sp.id)) continue;
      db.products.push({ id: sp.id, name: sp.name, cat: sp.cat, summary: sp.summary || '', description: sp.description || '', price: sp.price, imageUrl: sp.image || null, imageData: null, createdAt: seedTime, updatedAt: seedTime });
      added++;
    }
    db.deboneShopFourMissingApplied = true;
    save();
  }

  // Replace the old placeholder wording with the real product descriptions. Anything the admin has written themselves is left alone.
  (function upgradeShopCopy() {
    let changed = false;
    productSeed.products.forEach(sp => {
      const p = db.products.find(x => x.id === sp.id);
      if (!p) return;
      if (/Please confirm the exact brand, model and specifications/.test(p.description || '')) { p.description = sp.description; changed = true; }
      if (/ for DEBONE customers\.?$/.test(p.summary || '')) { p.summary = sp.summary; changed = true; }
    });
    if (changed) save();
  })();

  if (!db.settings) db.settings = Object.assign({}, SETTINGS_DEFAULTS);
  if (!db.services) db.services = servicesSeed.services.map((sv, i) => Object.assign({ order: i + 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, sv));
  (function normaliseServiceOrder() {
    const sorted = db.services.map((sv, i) => ({ sv, i })).sort((a, b) => ((a.sv.order || 0) - (b.sv.order || 0)) || (a.i - b.i));
    let changed = false;
    sorted.forEach((x, n) => { if (x.sv.order !== n + 1) { x.sv.order = n + 1; changed = true; } });
    if (changed) save();
  })();
  (function upgradeServiceDescriptions() {
    let changed = false;
    servicesSeed.services.forEach(seedSv => {
      const sv = db.services.find(x => x.id === seedSv.id);
      if (sv && seedSv.description && seedSv.description !== seedSv.summary && (!sv.description || sv.description === sv.summary || sv.description === seedSv.summary)) { sv.description = seedSv.description; changed = true; }
    });
    if (changed) save();
  })();
  if (!Array.isArray(db.pageSlots)) db.pageSlots = [];
  if (!db.works) db.works = worksSeed.works.map(w => Object.assign({ createdAt: seedTime, updatedAt: seedTime }, w));
  seed.courses.forEach(sc => {
    const dc = db.courses.find(c => c.id === sc.id);
    // The admin controls "coming soon" from the course editor, so the seed value is only a starting point and never overrides a saved choice
    if (dc) ['comingSoon', 'liveStart', 'liveLabel'].forEach(k => { if (sc[k] !== undefined && (k !== 'comingSoon' || dc[k] === undefined)) dc[k] = sc[k]; });
    if (dc) COURSE_DETAIL_KEYS.forEach(k => { if (dc[k] === undefined && sc[k] !== undefined) dc[k] = sc[k]; });
  });
}

/* ---------- Helpers ---------- */
const uid = (n = 12) => crypto.randomBytes(n).toString('hex');
const now = () => new Date().toISOString();
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'item';
const httpError = (status, message) => Object.assign(new Error(message), { status });
// Live updates: every open page is told when something changes
const clients = new Set();
function sendEvent(userId, type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data || {})}\n\n`;
  for (const c of clients) if (userId === null || c.userId === userId) c.res.write(msg);
}
let revPending = null, revAt = 0;
function broadcastRefresh() { revAt = 0; sendEvent(null, 'refresh', {}); }
function notify(userId, title, body, link, extra) { sendEvent(userId, 'notice', Object.assign({ title, body, link: link || '', kind: 'update', at: new Date().toISOString() }, extra || {})); }
function gradeOf(marks, max) {
  const pct = max ? (marks / max) * 100 : 0;
  if (pct >= 75) return { key: 'distinction', label: 'Distinction' };
  if (pct >= 50) return { key: 'pass', label: 'Pass' };
  return { key: 'fail', label: 'Fail' };
}
function slugify(v) { return String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'item'; }
function validImage(data) {
  const m = String(data || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw httpError(400, 'Please upload a JPG, PNG or WebP image.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 220 * 1024) throw httpError(400, 'That image is too large. Please use an image under 200 KB.');
  const ok = (m[1] === 'image/jpeg' && buf[0] === 0xFF && buf[1] === 0xD8) || (m[1] === 'image/png' && buf.slice(1, 4).toString() === 'PNG') ||
    (m[1] === 'image/webp' && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP');
  if (!ok) throw httpError(400, 'That file is not a valid image.');
  return { mime: m[1], b64: m[2] };
}
function productView(p) {
  return { id: p.id, name: p.name, cat: p.cat, summary: p.summary, description: p.description, price: p.price,
    free: false, image: p.imageData ? `/api/products/${p.id}/image?v=${encodeURIComponent(p.updatedAt)}` : (p.imageUrl || null), hasImage: !!p.imageData };
}
function workView(w) {
  return { id: w.id, title: w.title, category: w.category, caption: w.caption || w.category, alt: w.alt || w.title,
    image: w.imageData ? `/api/works/${w.id}/image?v=${encodeURIComponent(w.updatedAt)}` : (w.imageUrl || null), hasImage: !!w.imageData };
}
function categoriesOf() { return productSeed.categories; }
function newCoupon() { return 'DBN' + crypto.randomBytes(3).toString('hex').toUpperCase(); }
function couponFor(u) {
  const r = (db.newsletter || []).find(n => n.email === u.email && n.coupon && !n.couponUsed);
  return r ? { code: r.coupon, discount: 30 } : null;
}
const htmlEsc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sha256 = v => crypto.createHash('sha256').update(String(v)).digest('hex');
async function sendEmail(to, subject, html, text) {
  if (!process.env.RESEND_API_KEY) {
    console.log(`[email not configured] To: ${to} | ${subject} | ${text}`);
    return;
  }
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.MAIL_FROM || 'DEBONE <onboarding@resend.dev>', to: [to], subject, html, text })
  });
  if (!r.ok) console.error('Email could not be sent. Provider status:', r.status);
}
const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [alg, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'hex');
  const actual = crypto.scryptSync(pw, salt, expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

function sign(value) { return crypto.createHmac('sha256', SESSION_SECRET).update(value).digest('base64url'); }
function sessionCookie(user, remember) {
  const days = remember ? 30 : 7;
  const exp = Date.now() + days * 24 * 3600 * 1000;
  const ver = String(user.tokenVersion || 0);
  const value = `${user.id}.${exp}.${ver}`;
  return `dsid=${value}.${sign(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86400}${COOKIE_SECURE ? '; Secure' : ''}`;
}
function redirect(res, location, headers = {}) {
  res.writeHead(302, { Location: location, ...headers });
  res.end();
}
function clearCookie() { return `dsid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${COOKIE_SECURE ? '; Secure' : ''}`; }
function readSession(req) {
  const raw = (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('dsid='));
  if (!raw) return null;
  const parts = raw.slice(5).split('.');
  if (parts.length !== 4) return null;
  const [userId, exp, ver, sig] = parts;
  const expected = sign(`${userId}.${exp}.${ver}`);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  if (Date.now() > Number(exp)) return null;
  const user = db.users.find(u => u.id === userId);
  if (!user || String(user.tokenVersion || 0) !== ver || user.suspended) return null;
  return user;
}

// Bounded in-process limiter. On serverless deployments, also enforce a
// distributed rate limit at the edge/WAF; memory does not persist across instances.
const hits = new Map();
function limited(key, max = 10, windowMs = 60000) {
  const t = Date.now();
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (v.expires <= t) hits.delete(k);
    while (hits.size > 5000) hits.delete(hits.keys().next().value);
  }
  const old = hits.get(key);
  const item = old && old.expires > t ? old : { count: 0, expires: t + windowMs };
  item.count++;
  hits.delete(key);
  hits.set(key, item);
  return item.count > max;
}

const PROFILE_SPEC = {
  dob: { type: 'date' },
  gender: { type: 'enum', values: ['Female', 'Male', 'Prefer not to say'] },
  state: { type: 'text', max: 60 },
  city: { type: 'text', max: 60 },
  address: { type: 'text', max: 200 },
  occupation: { type: 'enum', values: ['Student', 'Employed', 'Self-employed', 'Unemployed', 'Other'] },
  educationLevel: { type: 'enum', values: ['Primary', 'Secondary', 'OND / NCE', 'HND / Bachelor', 'Postgraduate', 'Other'] },
  institution: { type: 'text', max: 120 },
  howHeard: { type: 'enum', values: ['Friend or family', 'Social media', 'Google', 'WhatsApp', 'Walk-in', 'Other'] },
  goals: { type: 'text', max: 500 },
  nokName: { type: 'text', max: 80 },
  nokPhone: { type: 'phone' }
};
const COMPLETION_REQUIRED = ['name', 'phone', 'avatar', 'dob', 'gender', 'state', 'city', 'occupation', 'educationLevel', 'goals', 'nokName', 'nokPhone'];
function cleanProfile(input, existing) {
  const out = Object.assign({}, existing || {});
  for (const k of Object.keys(PROFILE_SPEC)) {
    if (input[k] === undefined) continue;
    const spec = PROFILE_SPEC[k];
    const v = clean(input[k], spec.max || 200);
    if (spec.type === 'enum' && v && !spec.values.includes(v)) throw httpError(400, 'Please choose a valid option.');
    if (spec.type === 'date' && v) {
      const age = (Date.now() - Date.parse(v)) / (365.25 * 864e5);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v)) || age < 5 || age > 100) throw httpError(400, 'Enter a valid date of birth.');
    }
    if (spec.type === 'phone' && v && !/^[+0-9 ()-]{7,20}$/.test(v)) throw httpError(400, 'Enter a valid emergency contact phone number.');
    out[k] = v;
  }
  return out;
}
function completion(u) {
  const p = u.profile || {};
  const has = { name: !!u.name, phone: !!u.phone, avatar: !!u.avatar };
  Object.keys(PROFILE_SPEC).forEach(k => { has[k] = !!p[k]; });
  const missing = COMPLETION_REQUIRED.filter(k => !has[k]);
  return { percent: Math.round(((COMPLETION_REQUIRED.length - missing.length) / COMPLETION_REQUIRED.length) * 100), missing };
}
// The advert-QR discount: 15% on the first purchase, for 7 days after registering with the QR code
function qrOffer(u) {
  if (!u || !u.qrSource || !u.qrUntil || Date.now() > new Date(u.qrUntil).getTime()) return null;
  if (db.payments.some(x => x.userId === u.id && x.status === 'success')) return null;
  return { percent: QR_PERCENT, until: u.qrUntil, source: u.qrSource };
}
function qrSourceOf(v) { return clean(v, 30).toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 30); }
function recordQrSignup(user, src) {
  if (!src) return;
  user.qrSource = src; user.qrUntil = new Date(Date.now() + QR_DAYS * 86400000).toISOString();
  const st = db.qrStats[src] = db.qrStats[src] || { scans: 0 }; st.lastSignupAt = now();
}
// WhatsApp number: stored as digits with the country code (for example 2348035988889) so a chat link can be opened straight from the admin.
const WHATSAPP_REQUIRED = true;   // set to false to make the WhatsApp number optional when creating an account
function normalizeWhatsapp(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) return '';
  const intl = text.startsWith('+') || text.startsWith('00');
  let d = text.replace(/\D/g, '');
  if (text.startsWith('00')) d = d.slice(2);
  if (!intl) {
    if (d.startsWith('0') && d.length === 11) d = '234' + d.slice(1);          // 0803 598 8889
    else if (d.length === 10 && /^[789]/.test(d)) d = '234' + d;               // 803 598 8889
  }
  if (!/^\d{10,15}$/.test(d)) return null;
  if (d.startsWith('234') && d.length !== 13) return null;
  return d;
}
function publicUser(u) {
  return { id: u.id, name: u.name, email: u.email, phone: u.phone || '', whatsapp: u.whatsapp || '', role: u.role || 'student', createdAt: u.createdAt,
    zoomName: u.zoomName || '', profile: u.profile || {}, hasAvatar: !!u.avatar, completion: completion(u), coupon: couponFor(u), qrOffer: qrOffer(u) };
}
const isAdmin = u => !!u && u.role === 'admin';
const isStaff = u => !!u && (u.role === 'admin' || u.role === 'instructor');

function enrollmentFor(userId, courseId) {
  return db.enrollments.find(e => e.userId === userId && e.courseId === courseId && e.status === 'active');
}
function courseAccess(user, course) {
  if (!user) return false;
  if (course.price === 0) return true;
  return !!enrollmentFor(user.id, course.id) && !planBlocks(user.id, course.id);
}
// Everyone who can open a course: all students for a free course, enrolled students for a paid one
function studentsWithAccess(course) {
  return db.users.filter(u => !isStaff(u) && courseAccess(u, course));
}
/* ============ Installment plans ============
   A student can pay for a course (or a course bundle) once, or in 2 or 3 instalments.
   - The first payment secures the seat and opens the course. Later payments are tied to the live classes: each one falls due the day before the
     class where the next part of the course begins (so 60/40 means the 2nd payment is due before the class at about 60% of the course).
     A student who joins late is scheduled over the classes still ahead (missed ones are watched as recordings). With no class timeline
     (no start date, duration or scheduled sessions) it falls back to a fixed gap in days from the day of payment.
   - Late payments follow a fixed ladder: reminder, due day, grace period, then access to new lessons / live classes / recordings
     is paused (progress is kept). Paying opens it again straight away. Certificates are only issued once the plan is fully paid.
   - Not offered for the shop, digital products, studio deposits or webinars: those are small, instant or already staged.
   The numbers (minimum price, spacing, grace period) can be changed in Admin > Business rules. */
const INSTALLMENT_SPLITS = { 2: [60, 40], 3: [50, 30, 20] };   // % of the total paid at each step
const INSTALLMENT_END_BUFFER_DAYS = 3;   // the last payment falls due at least this many days before the course ends
const INSTALLMENT_MIN_GAP_DAYS = 5;      // two payments are never squeezed closer than this
const DAY_MS = 86400000;
const OPEN_ORDER_STATES = ['awaiting_transfer', 'awaiting_proof', 'proof_uploaded', 'rejected'];
const addDays = (key, n) => new Date(Date.parse(key + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY_MS);   // days from a to b
const fmtDue = key => key ? new Date(key + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
const naira0 = n => '₦' + Math.round(Number(n) || 0).toLocaleString('en-US');
function parseDurationDays(text) {
  const m = /(\d+(?:\.\d+)?)\s*(day|week|wk|month)/i.exec(String(text || ''));
  if (!m) return 0;
  const n = parseFloat(m[1]), u = m[2].toLowerCase();
  return Math.round(n * (u.startsWith('d') ? 1 : u.startsWith('m') ? 30 : 7));
}
const courseStartKey = c => c.startDate || c.liveStart || null;   // 'YYYY-MM-DD'
// When a course finishes: its last scheduled live class, or its start date plus its duration (4 weeks if no duration is set)
function courseEndDate(course) {
  const times = db.sessions.filter(s => s.courseId === course.id && s.startsAt).map(s => new Date(s.startsAt).getTime());
  const start = courseStartKey(course);
  if (start) times.push(new Date(start + 'T00:00:00').getTime() + (parseDurationDays(course.duration) || 28) * DAY_MS);
  return times.length ? Math.max(...times) : null;
}
// Every class day of a course, as sorted 'YYYY-MM-DD' keys. Real scheduled live classes when they cover the course;
// otherwise one class a week from the start date for as many weeks as the course lasts. Fewer than 2 means "no timeline".
function courseClassDays(course) {
  const real = [...new Set(db.sessions.filter(s => s.courseId === course.id && s.startsAt).map(s => dayKey(s.startsAt)))].sort();
  const start = courseStartKey(course), planned = Number(course.sessionsTotal) || 0;
  if (real.length >= 2 && (!start || !planned || real.length >= planned)) return real;
  if (!start) return [];
  const weeks = Math.max(1, Math.ceil((parseDurationDays(course.duration) || 28) / 7));
  const days = Array.from({ length: weeks }, (_, i) => addDays(start, i * 7));
  return days.length >= 2 ? days : [];
}
const fmtClassDay = key => new Date(key + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
// dueDates (optional): one 'YYYY-MM-DD' per payment, the first being today. Without it payments are gapDays apart.
function buildSchedule(total, count, gapDays, dueDates, notes) {
  const pct = INSTALLMENT_SPLITS[count], today = dayKey(Date.now());
  let left = total;
  return pct.map((p, i) => {
    const amount = i === count - 1 ? left : Math.round(total * p / 10000) * 100;
    left -= amount;
    return { no: i + 1, amountNaira: amount, dueOn: dueDates ? dueDates[i] : addDays(today, i * gapDays), status: 'pending', paidAt: null, reference: null, reminded: {}, note: (notes && notes[i]) || '' };
  });
}
// Due dates that follow the class timeline. Payment k (k >= 2) falls due the day before the class where the part of the course
// not yet paid for begins: with a 60/40 split that is the class at 60% of the classes still ahead. Returns null when it cannot fit.
function classAlignedDates(count, ahead, allDays, single, today, deadlineKey) {
  const pct = INSTALLMENT_SPLITS[count], L = ahead.length;
  const dates = [today], notes = [''];
  let cum = 0, prevIdx = 0;
  for (let k = 1; k < count; k++) {
    cum += pct[k - 1] / 100;
    const idx = Math.max(prevIdx + 1, Math.floor(cum * L));
    if (idx > L - 1) return null;
    let due = addDays(ahead[idx], -1);
    if (deadlineKey && due > deadlineKey) due = deadlineKey;
    if (dayDiff(dates[k - 1], due) < INSTALLMENT_MIN_GAP_DAYS) return null;
    dates.push(due); prevIdx = idx;
    notes.push(single ? `Before live class ${allDays.indexOf(ahead[idx]) + 1} of ${allDays.length} · ${fmtClassDay(ahead[idx])}` : `Before your live class on ${fmtClassDay(ahead[idx])}`);
  }
  return { dates, notes };
}
// Same idea when there are too few classes ahead to land on: spread the payments in proportion over the days left before the deadline.
function proportionalDates(count, today, deadlineKey) {
  const pct = INSTALLMENT_SPLITS[count], span = dayDiff(today, deadlineKey);
  if (!(span > 0)) return null;
  const dates = [today];
  let cum = 0;
  for (let k = 1; k < count; k++) {
    cum += pct[k - 1] / 100;
    const due = addDays(today, Math.floor(span * cum));
    if (dayDiff(dates[k - 1], due) < INSTALLMENT_MIN_GAP_DAYS) return null;
    dates.push(due);
  }
  return { dates, notes: dates.map(() => '') };
}
// The instalment options a student can choose for these courses at this price, today. Empty when none are allowed.
// { staff: true } skips the checkout-only rules (on/off switch, minimum price, per-course choice) when the team sets up a plan by hand.
function installmentOffer(courses, totalNaira, opts) {
  const staff = !!(opts && opts.staff);
  if (!courses.length || !(totalNaira > 0) || (!staff && (!cfgBool('installmentsOn') || !(totalNaira >= cfg('installmentMinPrice'))))) return [];
  let allowed = [2, 3];
  if (!staff) courses.forEach(c => { if (Array.isArray(c.installmentPlans)) allowed = allowed.filter(n => c.installmentPlans.includes(n)); });
  const ends = courses.map(courseEndDate).filter(Boolean);
  const deadline = ends.length ? Math.min(...ends) - INSTALLMENT_END_BUFFER_DAYS * DAY_MS : null;
  const today = dayKey(Date.now());
  const deadlineKey = deadline !== null ? dayKey(deadline) : null;
  const allDays = [...new Set(courses.flatMap(courseClassDays))].sort();
  const ahead = allDays.filter(d => d > today);          // classes a student enrolling now still attends live (earlier ones are recordings)
  const out = [];
  for (const count of allowed) {
    let plan = null;
    if (deadlineKey !== null) {
      plan = classAlignedDates(count, ahead, allDays, courses.length === 1, today, deadlineKey) || proportionalDates(count, today, deadlineKey);
      if (!plan) continue;
    } else {
      const gap = Math.max(INSTALLMENT_MIN_GAP_DAYS, cfg('installmentIntervalDays'));   // no timeline at all: fixed gap from today
      plan = { dates: Array.from({ length: count }, (_, i) => addDays(today, i * gap)), notes: [] };
    }
    const gapDays = dayDiff(plan.dates[0], plan.dates[1]);
    const schedule = buildSchedule(Math.round(totalNaira), count, gapDays, plan.dates, plan.notes);
    if (schedule.some(s => s.amountNaira <= 0)) continue;
    out.push({ count, gapDays, schedule });
  }
  return out;
}
const offerView = o => ({ count: o.count, gapDays: o.gapDays, first: o.schedule[0].amountNaira,
  schedule: o.schedule.map(s => ({ no: s.no, amountNaira: s.amountNaira, dueOn: s.dueOn, dueLabel: fmtDue(s.dueOn), note: s.note || '' })) });

// Where a plan stands today. 'paused' and 'defaulted' are the two states that close the course.
function planState(plan) {
  if (plan.status === 'completed') return { health: 'completed', blocked: false };
  if (plan.status !== 'active') return { health: plan.status, blocked: false };
  const next = plan.schedule.find(s => s.status !== 'paid');
  if (!next) return { health: 'completed', blocked: false };
  if (plan.refundPending) return { health: 'refund_review', blocked: false, next, daysLate: 0 };
  const daysLate = dayDiff(next.dueOn, dayKey(Date.now()));
  const grace = cfg('installmentGraceDays'), limit = cfg('installmentDefaultDays');
  let health = 'on_track';
  if (daysLate > limit) health = 'defaulted';
  else if (daysLate > grace) health = 'paused';
  else if (daysLate > 0) health = 'overdue';
  else if (daysLate >= -3) health = 'due_soon';
  return { health, blocked: health === 'paused' || health === 'defaulted', next, daysLate };
}
function planBlocks(userId, courseId) {
  return db.plans.some(p => p.userId === userId && p.status === 'active' && p.courseIds.includes(courseId) && planState(p).blocked);
}
// A student who still owes money on a plan covering this course
function planOwing(userId, courseId) {
  return db.plans.some(p => p.userId === userId && p.status === 'active' && p.courseIds.includes(courseId) && p.schedule.some(s => s.status !== 'paid'));
}
const planPaidNaira = plan => plan.schedule.filter(s => s.status === 'paid').reduce((t, s) => t + s.amountNaira, 0);
function planMessage(plan, st) {
  const n = st.next, amt = n ? naira0(n.amountNaira) : '', due = n ? fmtDue(n.dueOn) : '', grace = cfg('installmentGraceDays');
  switch (st.health) {
    case 'completed': return 'Fully paid. Thank you.';
    case 'refund_review': return 'Your refund request is being reviewed. No payment is needed while it is open.';
    case 'on_track': return `Next payment: ${amt} on ${due}.`;
    case 'due_soon': return st.daysLate === 0 ? `Your payment of ${amt} is due today.` : `Your payment of ${amt} is due on ${due}.`;
    case 'overdue': return `Your payment of ${amt} was due on ${due}. Please pay by ${fmtDue(addDays(n.dueOn, grace))} to keep your access.`;
    case 'paused': return `Your access is paused because ${amt} was due on ${due}. Pay it and your course opens again straight away. Your progress is saved.`;
    case 'defaulted': return `Your payment of ${amt} is long overdue (due ${due}) and your access is paused. Please pay it or message us on WhatsApp so we can help.`;
    case 'cancelled': return 'This plan was cancelled.';
    default: return '';
  }
}
function planView(plan) {
  const st = planState(plan), today = dayKey(Date.now());
  const orders = db.orders.filter(o => o.planId === plan.id && OPEN_ORDER_STATES.includes(o.status));
  const paid = planPaidNaira(plan);
  return { id: plan.id, kind: plan.kind, courseId: plan.courseId || null, bundleId: plan.bundleId || null, title: plan.title, status: plan.status,
    totalNaira: plan.totalNaira, count: plan.count, paidNaira: paid, balanceNaira: plan.totalNaira - paid,
    health: st.health, blocked: st.blocked, daysLate: st.daysLate || 0, message: planMessage(plan, st), graceDays: cfg('installmentGraceDays'),
    next: st.next ? { no: st.next.no, amountNaira: st.next.amountNaira, dueOn: st.next.dueOn, dueLabel: fmtDue(st.next.dueOn) } : null,
    schedule: plan.schedule.map(s => {
      const order = orders.find(o => !o.settlePlan && o.installmentNo === s.no) || (s.status !== 'paid' ? orders.find(o => o.settlePlan) : null);
      const late = s.status !== 'paid' && dayDiff(s.dueOn, today) > 0;
      return { no: s.no, amountNaira: s.amountNaira, dueOn: s.dueOn, dueLabel: fmtDue(s.dueOn), note: s.note || '', paidAt: s.paidAt,
        status: s.status === 'paid' ? 'paid' : late ? 'overdue' : 'upcoming', order: order ? { id: order.id, status: order.status } : null };
    }), createdAt: plan.createdAt };
}
const planBrief = (userId, courseId) => {
  const plan = db.plans.find(p => p.userId === userId && p.courseIds.includes(courseId) && (p.status === 'active' || p.status === 'completed'));
  if (!plan) return null;
  const v = planView(plan);
  return { id: v.id, status: v.status, health: v.health, blocked: v.blocked, message: v.message, paidNaira: v.paidNaira, totalNaira: v.totalNaira, next: v.next, count: v.count };
};
function createPlan(user, o) {
  // An earlier attempt at the same item that never got its first payment is dropped, so the student never has two open plans.
  db.plans.filter(p => p.userId === user.id && p.status === 'pending' && p.kind === o.kind && (p.courseId || null) === (o.courseId || null) && (p.bundleId || null) === (o.bundleId || null))
    .forEach(p => { p.status = 'cancelled'; p.note = 'Replaced by a newer attempt'; p.updatedAt = now(); });
  const plan = { id: uid(8), userId: user.id, kind: o.kind, courseId: o.courseId || null, bundleId: o.bundleId || null, courseIds: o.courseIds, title: o.title,
    totalNaira: Math.round(o.totalNaira), count: o.offer.count, gapDays: o.offer.gapDays, status: 'pending', schedule: o.offer.schedule, note: '', createdAt: now(), updatedAt: now() };
  db.plans.push(plan);
  return plan;
}
// The bank-transfer order for the next instalment (or for the whole remaining balance). An open one is reused.
function planOrderFor(user, plan, settle) {
  if (plan.status !== 'active' && plan.status !== 'pending') throw httpError(400, 'This payment plan is not open for payment.');
  const unpaid = plan.schedule.filter(s => s.status !== 'paid');
  if (!unpaid.length) throw httpError(400, 'Nothing is left to pay on this plan.');
  const target = settle ? null : unpaid[0];
  const open = db.orders.find(o => o.planId === plan.id && OPEN_ORDER_STATES.includes(o.status) && (settle ? o.settlePlan : (!o.settlePlan && o.installmentNo === target.no)));
  if (open) return open;
  return createOrder(user, { kind: plan.kind, courseId: plan.courseId, bundleId: plan.bundleId, planId: plan.id,
    amountNaira: settle ? unpaid.reduce((t, s) => t + s.amountNaira, 0) : target.amountNaira, installmentNo: settle ? null : target.no, settlePlan: !!settle });
}
// A confirmed instalment payment (bank transfer approved, or recorded by the team): mark it paid and open the course on the first one
function applyPlanPayment(o, pay) {
  const plan = db.plans.find(p => p.id === o.planId);
  if (!plan || plan.status === 'cancelled') throw httpError(409, 'This payment plan was cancelled, so this transfer cannot be applied. Contact the student.');
  const nos = (o.settlePlan ? plan.schedule.filter(s => s.status !== 'paid').map(s => s.no) : [o.installmentNo]).filter(no => plan.schedule.some(s => s.no === no && s.status !== 'paid'));
  if (!nos.length) throw httpError(409, 'These instalments are already paid. Do not approve this receipt twice.');
  const firstPayment = plan.status === 'pending';
  pay.planId = plan.id; pay.installmentNo = o.settlePlan ? 'balance' : o.installmentNo;
  pay.status = 'success'; pay.paidAt = now();
  nos.forEach(no => { const s = plan.schedule.find(x => x.no === no); s.status = 'paid'; s.paidAt = pay.paidAt; s.reference = pay.reference; });
  plan.updatedAt = now();
  plan.status = plan.schedule.every(s => s.status === 'paid') ? 'completed' : 'active';
  if (firstPayment) { grantPaid(pay, pay.reference); return plan; }     // enrols the student and says the course is open
  recordReferralReward(pay);
  if (plan.status === 'completed') notify(plan.userId, 'Payment plan complete', `${plan.title} is now fully paid. Thank you.`, '#payments', { kind: 'payment' });
  else notify(plan.userId, 'Installment received', `Thank you. ${naira0(pay.amountKobo / 100)} received. ${planMessage(plan, planState(plan))}`, '#payments', { kind: 'payment' });
  sendEvent(plan.userId, 'unlock', { courseId: plan.courseId });
  save();
  return plan;
}
function cancelPlan(planId, why, revokeAccess) {
  const plan = db.plans.find(p => p.id === planId);
  if (!plan || plan.status === 'cancelled') return plan;
  plan.status = 'cancelled'; plan.note = why || ''; plan.updatedAt = now();
  db.orders.filter(o => o.planId === plan.id && OPEN_ORDER_STATES.includes(o.status) && o.status !== 'proof_uploaded').forEach(o => { o.status = 'cancelled'; o.updatedAt = now(); });
  if (revokeAccess) db.enrollments.filter(e => e.userId === plan.userId && e.status === 'active' && plan.courseIds.includes(e.courseId)).forEach(e => { e.status = 'plan_cancelled'; });
  return plan;
}
// What a refund covers. For a plan it is everything paid so far, and the 7-day window counts from the first payment.
function refundBasis(pay) {
  const plan = pay.planId ? db.plans.find(x => x.id === pay.planId) : null;
  if (!plan) return { amountKobo: pay.amountKobo, planId: null, at: pay.paidAt || pay.createdAt };
  const all = db.payments.filter(x => x.planId === plan.id && x.status === 'success').sort((a, b) => String(a.paidAt || a.createdAt).localeCompare(String(b.paidAt || b.createdAt)));
  return { amountKobo: all.reduce((t, x) => t + x.amountKobo, 0), planId: plan.id, at: (all[0] || pay).paidAt || pay.createdAt };
}

/* Reminders. The newest step reached is sent once per instalment: 3 days before, on the day, the day after, when access pauses, and a final notice.
   Students see the same information as a banner in their dashboard whenever they log in; emails go out when an email key is set. */
function planReminderSteps() {
  const grace = cfg('installmentGraceDays'), limit = cfg('installmentDefaultDays');
  return [{ key: 'before', at: -3 }, { key: 'due', at: 0 }, { key: 'late', at: 1 }, { key: 'paused', at: grace + 1 }, { key: 'final', at: limit + 1 }];
}
function planReminderText(key, plan, s, user) {
  const first = (user.name || 'there').split(' ')[0], amt = naira0(s.amountNaira), due = fmtDue(s.dueOn), grace = cfg('installmentGraceDays');
  const t = {
    before: ['Payment reminder: ' + amt + ' due on ' + due, `Hello ${first}, your next payment of ${amt} for ${plan.title} is due on ${due}.`],
    due: ['Your payment is due today', `Hello ${first}, your payment of ${amt} for ${plan.title} is due today.`],
    late: ['Your payment is overdue', `Hello ${first}, your payment of ${amt} for ${plan.title} was due on ${due}. Please pay by ${fmtDue(addDays(s.dueOn, grace))} to keep your access.`],
    paused: ['Your course access is paused', `Hello ${first}, ${amt} for ${plan.title} was due on ${due}, so your access is paused. Pay it and your course opens again straight away. Your progress is saved.`],
    final: ['Final notice: payment overdue', `Hello ${first}, ${amt} for ${plan.title} (due ${due}) is still unpaid and your access remains paused. Please pay it or message us on WhatsApp so we can help.`]
  }[key];
  return { title: t[0], body: t[1] };
}
function runInstallmentChecks() {
  const sends = [];
  db.plans.forEach(plan => {
    if (plan.status !== 'active' || plan.refundPending) return;
    const s = plan.schedule.find(x => x.status !== 'paid');
    if (!s) return;
    const late = dayDiff(s.dueOn, dayKey(Date.now()));
    const reached = planReminderSteps().filter(st => late >= st.at);
    if (!reached.length) return;
    s.reminded = s.reminded || {};
    const latest = reached[reached.length - 1];
    if (s.reminded[latest.key]) return;
    reached.forEach(st => { s.reminded[st.key] = now(); });
    const user = db.users.find(u => u.id === plan.userId);
    if (!user) return;
    const text = planReminderText(latest.key, plan, s, user);
    notify(user.id, text.title, text.body, '#payments', { kind: 'payment' });
    const link = PUBLIC_URL.replace(/\/$/, '') + '/dashboard.html#payments';
    sends.push(sendEmail(user.email, text.title + ' | DEBONE Academy', `<p>${htmlEsc(text.body)}</p><p><a href="${htmlEsc(link)}">Open your payments</a></p>`, text.body + '\n' + link).catch(() => {}));
  });
  if (sends.length) save();
  return Promise.all(sends);
}

// Resources are typed as one per line: "Title | https://link"
function parseResources(text) {
  return String(text || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const [t, ...rest] = l.split('|');
    const url = rest.join('|').trim();
    return { title: clean(t, 120) || 'Resource', url: /^https?:\/\//.test(url) ? url : '' };
  }).filter(r => r.url).slice(0, 20);
}
function findLesson(id) {
  for (const c of db.courses) {
    const l = c.lessons.find(x => x.id === id);
    if (l) return { course: c, lesson: l };
  }
  return null;
}
function enrolledCount(course) {
  return db.enrollments.filter(e => e.courseId === course.id && e.status === 'active').length;
}
function courseDetailInput(b, c) {
  const out = {};
  if (b.category !== undefined) {
    if (b.category && !COURSE_CATEGORIES.some(x => x.id === b.category)) throw httpError(400, 'Please choose a valid category.');
    out.category = b.category || null;
  }
  if (b.instructor !== undefined) out.instructor = clean(b.instructor, 120) || null;
  if (b.duration !== undefined) out.duration = clean(b.duration, 60) || null;
  if (b.schedule !== undefined) out.schedule = clean(b.schedule, 240) || null;
  if (b.startDate !== undefined) {
    if (b.startDate && !/^\d{4}-\d{2}-\d{2}$/.test(String(b.startDate))) throw httpError(400, 'Enter the start date as a date.');
    out.startDate = b.startDate || null;
  }
  const num = (v, max) => {
    if (v === '' || v == null) return null;
    const n = Math.round(Number(v));
    if (!Number.isFinite(n) || n < 1 || n > max) throw httpError(400, 'Numbers must be between 1 and ' + max + '.');
    return n;
  };
  if (b.classesPerWeek !== undefined) out.classesPerWeek = num(b.classesPerWeek, 7);
  if (b.sessionsTotal !== undefined) out.sessionsTotal = num(b.sessionsTotal, 60);
  if (b.minStudents !== undefined) out.minStudents = num(b.minStudents, 5000);
  // Which instalment plans this course allows: [2, 3] (default), [2], [3], or [] for one-time payment only
  if (b.installmentPlans !== undefined) {
    const list = (Array.isArray(b.installmentPlans) ? b.installmentPlans : []).map(Number).filter(n => n === 2 || n === 3);
    out.installmentPlans = [...new Set(list)].sort();
  }
  // Coming soon: the course is shown but cannot be bought. Students join a waiting list instead.
  if (b.comingSoon !== undefined) out.comingSoon = b.comingSoon === true || b.comingSoon === 'true';
  // Offer: the "normal" price shown crossed out, and an optional last day for the discount
  if (b.originalPrice !== undefined) out.originalPrice = Number(b.originalPrice) > 0 ? num(b.originalPrice, 100000000) : null;
  if (b.offerEnds !== undefined) {
    if (b.offerEnds && !/^\d{4}-\d{2}-\d{2}$/.test(String(b.offerEnds))) throw httpError(400, 'Enter the offer end date as a date.');
    out.offerEnds = b.offerEnds || null;
  }
  const price = b.price !== undefined ? Math.max(0, Math.round(Number(b.price) || 0)) : c.price;
  const orig = out.originalPrice !== undefined ? out.originalPrice : c.originalPrice;
  if (orig && !(price > 0 && orig > price)) throw httpError(400, 'The normal price must be higher than the selling price, and the course must not be free.');
  return out;
}
/* ---------- Lesson journey: a lesson opens only after the previous one is finished ----------
   Finishing a lesson means: its live class is done (joined live, or the recording watched) and its assignment is submitted.
   Staff are never held back. A lesson a student has already completed always stays open. */
const REQUIRE_NOTE = false;   // set to true to also require a written note before a lesson can be finished
function lessonSessions(course, lesson) {
  return db.sessions.filter(s => s.courseId === course.id && s.lessonId === lesson.id)
    .sort((a, b) => (a.startsAt || '').localeCompare(b.startsAt || ''));
}
function lessonRequirements(user, course, lesson) {
  const sessions = lessonSessions(course, lesson);
  const mine = sessions.map(s => db.attendance.find(a => a.sessionId === s.id && a.userId === user.id)).filter(Boolean);
  const classDone = sessions.length === 0 || mine.length > 0;
  // 'live' = joined the live class, 'recording' = missed it and watched the recorded video
  const classHow = mine.length ? (mine.some(a => a.how === 'live') ? 'live' : 'recording') : null;
  const assignments = db.assignments.filter(a => a.courseId === course.id && a.lessonId === lesson.id);
  const submitted = assignments.length > 0 && assignments.every(a => db.submissions.some(x => x.assignmentId === a.id && x.userId === user.id));
  const note = (db.notes.find(n => n.userId === user.id && n.lessonId === lesson.id) || {}).text || '';
  const noteDone = !REQUIRE_NOTE || note.trim().length > 0;
  const missing = [];
  if (!classDone) missing.push('Join the live class, or watch the recorded video if you missed it');
  if (!assignments.length) missing.push('Wait for your instructor to publish the assignment');
  else if (!submitted) missing.push('Submit every assignment for this lesson');
  if (!noteDone) missing.push('Write your lesson note');
  return { hasClass: sessions.length > 0, classDone, classHow, hasAssignment: assignments.length > 0, submitted, noteDone, ready: missing.length === 0, missing };
}
const fmtDay = k => new Date(k + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
// The calendar day a lesson opens: the day of its first live class. Lesson 1 and lessons without a class are not held back by date.
function lessonOpensOn(course, lesson, index) {
  if (index <= 0) return null;
  const first = lessonSessions(course, lesson).find(s => s.startsAt);
  return first ? dayKey(first.startsAt) : null;
}
// A saved progress record is not proof of completion when lesson requirements are unmet.
function validLessonCompletion(user, course, lesson) {
  if (!user || !db.progress.some(p => p.userId === user.id && p.lessonId === lesson.id)) return false;
  return isStaff(user) || lessonRequirements(user, course, lesson).ready;
}
// A limited-time offer: the crossed-out normal price, how much is saved, and when it ends. Null when there is no live offer.
function offerFor(course) {
  const orig = Number(course.originalPrice) || 0;
  if (!(course.price > 0 && orig > course.price)) return null;
  let endsAt = null;
  if (course.offerEnds) {
    endsAt = new Date(course.offerEnds + 'T23:59:59').toISOString();
    if (new Date(endsAt).getTime() < Date.now()) return null;   // the offer has finished
  }
  const save = orig - course.price;
  return { originalPrice: orig, save, percent: Math.round((save / orig) * 100), endsAt };
}
function courseView(course, user) {
  // Revoke stale completion records created before the assignment gate existed.
  // Without this, submitting an assignment later could resurrect an old completion.
  if (user && !isStaff(user)) {
    const lessonIds = new Set(course.lessons.map(l => l.id));
    const before = db.progress.length;
    db.progress = db.progress.filter(p => p.userId !== user.id || !lessonIds.has(p.lessonId) ||
      validLessonCompletion(user, course, course.lessons.find(l => l.id === p.lessonId)));
    if (db.progress.length !== before) save();
  }
  const enrolled = courseAccess(user, course);
  const done = new Set(user ? course.lessons.filter(l => validLessonCompletion(user, course, l)).map(l => l.id) : []);
  const held = !!user && !isStaff(user);
  const lessons = course.lessons.map((l, i) => {
    const prev = i > 0 ? course.lessons[i - 1] : null;
    const preview = !!l.free && course.price > 0;   // a free preview lesson inside a paid course stays open
    // A lesson opens only when ALL of these hold: the previous lesson is completed, the class day has arrived,
    // and staff have actually started the lesson's live class (a calendar date alone never opens it).
    const adminStarted = lessonSessions(course, l).some(s => !!s.liveStartedAt || s.status === 'live');
    const prevUndone = held && enrolled && !preview && !!prev && !done.has(prev.id) && !done.has(l.id);
    const opensOn = lessonOpensOn(course, l, i);
    const early = held && enrolled && !preview && !done.has(l.id) && !!opensOn && dayKey(Date.now()) < opensOn;
    const notStarted = held && enrolled && !preview && !done.has(l.id) && i > 0 && !adminStarted;
    const gated = prevUndone || early || notStarted;
    let lockReason = '';
    if (prevUndone) lockReason = 'Finish lesson ' + i + ' (its live class and assignment) to unlock this lesson.';
    else if (early) lockReason = 'This lesson opens on ' + fmtDay(opensOn) + ', the day of its class.';
    else if (notStarted) lockReason = 'This lesson opens when your instructor starts its live class.';
    return {
      id: l.id, number: i + 1, title: l.title, free: !!l.free,
      locked: !(enrolled || l.free) || gated, gated, completed: done.has(l.id),
      waiting: (early || notStarted) && !prevUndone, opensOn: opensOn, lockReason
    };
  });
  const completed = lessons.filter(l => l.completed).length;
  return {
    id: course.id, title: course.title, subtitle: course.subtitle, summary: course.summary, level: course.level,
    price: course.price, free: course.price === 0, enrolled, lessons, completed, total: lessons.length,
    paused: !!user && !enrolled && course.price > 0 && !!enrollmentFor(user.id, course.id), plan: user && course.price > 0 ? planBrief(user.id, course.id) : null,
    installments: course.price > 0 && !course.comingSoon ? installmentOffer([course], course.price).map(o => ({ count: o.count, first: o.schedule[0].amountNaira, gapDays: o.gapDays })) : [],
    installmentPlans: Array.isArray(course.installmentPlans) ? course.installmentPlans : [2, 3],
    comingSoon: !!course.comingSoon, liveStart: course.liveStart || null, liveLabel: course.liveLabel || null, hasImage: !!course.image,
    category: course.category || null, categoryLabel: (COURSE_CATEGORIES.find(c => c.id === course.category) || {}).label || null,
    instructor: course.instructor || null, startDate: course.startDate || null, duration: course.duration || null,
    schedule: course.schedule || null, classesPerWeek: course.classesPerWeek || null, sessionsTotal: course.sessionsTotal || null,
    offer: offerFor(course), originalPrice: course.originalPrice || 0, offerEnds: course.offerEnds || null, waitlistCount: (db.waitlist || []).filter(w => w.courseId === course.id).length,
    onWaitlist: !!user && (db.waitlist || []).some(w => w.courseId === course.id && w.userId === user.id),
    minStudents: course.minStudents || null, enrolledCount: enrolledCount(course),
    progress: lessons.length ? Math.round((completed / lessons.length) * 100) : 0,
    rating: ratingFor(course.id)
  };
}

function youtubeId(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  const m = s.match(/(?:youtu\.be\/|v=|embed\/|live\/|shorts\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}
// A class is over when the instructor ended it, or when its time (plus a short grace period) has passed and it was never left running
function sessionEnded(s) {
  if (s.status === 'ended') return true;
  if (s.status === 'live' || !s.startsAt) return false;
  return Date.now() > new Date(s.startsAt).getTime() + ((Number(s.durationMinutes) || 120) + 30) * 60000;
}
function safeYouTubeEmbed(value) {
  const id = youtubeId(value);
  return id ? `https://www.youtube-nocookie.com/embed/${id}?rel=0&controls=0&fs=1&playsinline=1` : null;
}
function sessionView(s, user) {
  const course = db.courses.find(c => c.id === s.courseId);
  const timing = sessionTiming(s, user);
  const liveAllowed = s.status === 'live' && timing.liveOpen;
  const replayAllowed = sessionEnded(s) && !!(s.r2RecordingKey || s.recordingUrl) && replayOpen(s);
  return {
    id: s.id, courseId: s.courseId, courseTitle: course ? course.title : '', title: s.title, lessonId: s.lessonId || null,
    startsAt: s.startsAt || null, status: s.status || 'scheduled', ended: sessionEnded(s),
    // Playback identifiers are only returned to an authenticated, enrolled student.
    // YouTube embeds are not DRM and can still be extracted by a determined viewer.
    embedUrl: liveAllowed ? safeYouTubeEmbed(s.youtubeUrl) : null,
    recordingAvailable: replayAllowed, recordingUrl: null,
    joinUrl: null, hasJoinLink: !!s.joinUrl,
    durationMinutes: Number(s.durationMinutes) || 120, ...timing,
    replayUntil: replayUntilFor(s), replayExpired: !!(s.r2RecordingKey || s.recordingUrl) && !replayOpen(s),
    chatOpen: s.chatOpen !== false
  };
}
// Join window: opens 15 minutes before the start and stays open for the length of the class
function sessionTiming(s, user) {
  const start = s.startsAt ? new Date(s.startsAt).getTime() : null;
  const dur = (Number(s.durationMinutes) || 120) * 60000;
  const nowMs = Date.now();
  const inWindow = start !== null && nowMs >= start - 15 * 60000 && nowMs <= start + dur;
  const joinOpen = !!s.joinUrl && (s.status === 'live' || inWindow);
  const attendanceRecord = user && db.attendance.find(a => a.sessionId === s.id && a.userId === user.id);
  const attended = !!attendanceRecord;
  return { joinOpen, attendanceType: attendanceRecord ? attendanceRecord.how : null, attendedHow: attendanceRecord ? (attendanceRecord.how === 'recording' ? 'recording' : 'live') : null, liveOpen: s.status === 'live' || inWindow, countdownTo: start && start > nowMs ? s.startsAt : null, attended,
    attendees: db.attendance.filter(a => a.sessionId === s.id).length };
}
// Reminders: enrolled students are told one hour before a class starts
function runSessionReminders() {
  let changed = false;
  const hour = 60 * 60000;
  db.sessions.forEach(s => {
    if (!s.startsAt || s.reminded) return;
    const left = new Date(s.startsAt).getTime() - Date.now();
    if (left <= 0 || left > hour) return;
    db.enrollments.filter(e => e.courseId === s.courseId && e.status === 'active').forEach(e => {
      notify(e.userId, 'Live class starts soon', `${s.title} starts in about ${Math.max(1, Math.round(left / 60000))} minutes. Open Live classes to join.`, '#live', { kind: 'live' });
    });
    s.reminded = true; changed = true;
  });
  if (changed) save();
}
// Replays stay available for a set number of days after the last class of the whole course
function courseEndFor(courseId) {
  const dates = db.sessions.filter(x => x.courseId === courseId && x.startsAt).map(x => new Date(x.startsAt).getTime());
  const course = db.courses.find(c => c.id === courseId);
  if (course && course.startDate) dates.push(new Date(course.startDate + 'T23:59:59').getTime());
  return dates.length ? Math.max(...dates) : null;
}
function replayUntilFor(s) {
  const end = courseEndFor(s.courseId);
  return end ? new Date(end + cfg('replayDays') * 86400000).toISOString() : null;
}
function replayOpen(s) {
  const until = replayUntilFor(s);
  return !until || Date.now() <= new Date(until).getTime();
}

/* ---------- Paystack ---------- */
async function paystack(method, pathname, body) {
  if (!PAYSTACK_SECRET) throw httpError(503, 'Online payments are not configured yet. Please contact us on WhatsApp.');
  const r = await fetch(PAYSTACK_BASE + pathname, {
    method, headers: { Authorization: `Bearer ${PAYSTACK_SECRET}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.status === false) throw httpError(502, j.message || 'Payment provider error. Please try again.');
  return j.data;
}
// Referral: every successful payment of a referred student earns the referrer a share of what was paid.
function recordReferralReward(pay) {
  if (!pay || pay.status !== 'success' || (pay.kind || 'course') === 'deposit') return;
  if (db.referralEvents.some(e => e.reference === pay.reference)) return;
  const payer = db.users.find(u => u.id === pay.userId);
  if (!payer || !payer.referredBy) return;
  const referrer = db.users.find(u => u.referralCode === payer.referredBy);
  if (!referrer || referrer.id === payer.id) return;
  const paid = pay.amountKobo / 100;
  const reward = Math.round(paid * cfg('referrerRewardPercent') / 100);
  db.referralEvents.push({ id: uid(8), referrerId: referrer.id, refereeId: payer.id, reference: pay.reference, paidNaira: paid, rewardNaira: reward, withdrawalId: null, createdAt: now() });
  notify(referrer.id, 'Referral reward added', `${payer.name.split(' ')[0]} paid ₦${paid.toLocaleString('en-US')}. ₦${reward.toLocaleString('en-US')} has been added to your balance.`, '#referrals', { kind: 'payment' });
}
function reconcileReferralRewards() {
  let changed = false;
  db.payments.filter(p => p.status === 'success').forEach(p => {
    const before = db.referralEvents.length; recordReferralReward(p);
    if (db.referralEvents.length !== before) changed = true;
  });
  if (changed) save();
}
function referralSummary(user) {
  const open = db.referralEvents.filter(e => e.referrerId === user.id && !e.withdrawalId);
  const friends = new Set(open.map(e => e.refereeId));
  const min = cfg('withdrawMinReferrals');
  const pending = db.withdrawals.find(w => w.userId === user.id && w.status === 'requested');
  const balance = open.reduce((t, e) => t + e.rewardNaira, 0);
  return { balance, paidFriends: friends.size, min, needed: Math.max(0, min - friends.size), pending: !!pending,
    eligible: friends.size >= min && balance > 0 && !pending };
}
function bankAccounts() {
  const s = Object.assign({}, SETTINGS_DEFAULTS, db.settings || {});
  return [1, 2].map(i => ({ bank: s['bank' + (i === 1 ? 'One' : 'Two') + 'Bank'] || '', name: s['bank' + (i === 1 ? 'One' : 'Two') + 'Name'] || '', number: s['bank' + (i === 1 ? 'One' : 'Two') + 'Number'] || '' }));
}
function createOrder(user, o) {
  const order = { id: uid(8), reference: 'DBO-' + uid(6).toUpperCase(), userId: user ? user.id : null,
    contactEmail: user ? user.email : '', contactName: user ? user.name : '', status: 'awaiting_transfer',
    createdAt: now(), updatedAt: now(), proof: null, rejectReason: '' };
  Object.assign(order, o, { amountNaira: Math.round(o.amountNaira) });
  if (o.contactEmail) order.contactEmail = o.contactEmail;
  if (o.contactName) order.contactName = o.contactName;
  db.orders.push(order); save();
  return order;
}
function orderItem(o) {
  if (o.kind === 'product') return (db.digitalProducts.find(x => x.id === o.productId) || {}).title || 'Digital product';
  if (o.kind === 'bundle') return (db.bundles.find(x => x.id === o.bundleId) || {}).title || 'Course bundle';
  if (o.kind === 'deposit') return 'Studio deposit';
  return (db.courses.find(x => x.id === o.courseId) || {}).title || 'Course';
}
// "Installment 2 of 3" or "Remaining balance" for orders that belong to a payment plan
function orderPlanLabel(o) {
  const plan = o.planId ? db.plans.find(x => x.id === o.planId) : null;
  if (!plan) return '';
  return o.settlePlan ? 'Remaining balance' : `Installment ${o.installmentNo} of ${plan.count}`;
}
function orderView(o) {
  const plan = o.planId ? db.plans.find(x => x.id === o.planId) : null;
  return { id: o.id, reference: o.reference, kind: o.kind || 'course', item: orderItem(o), amount: o.amountNaira, status: o.status,
    planLabel: orderPlanLabel(o), plan: plan ? planView(plan) : null,
    rejectReason: o.rejectReason || '', proofName: o.proof ? o.proof.name : '', createdAt: o.createdAt, updatedAt: o.updatedAt,
    student: o.contactName || '', email: o.contactEmail || '', bankAccounts: bankAccounts(), courseId: o.courseId || null, productId: o.productId || null, bundleId: o.bundleId || null };
}
// The admin approves a proof of transfer: the payment is recorded and access is granted, exactly like a confirmed payment
function approveOrder(o) {
  const pay = { id: uid(), reference: o.reference, userId: o.userId, kind: o.kind || 'course', courseId: o.courseId || null,
    productId: o.productId || null, bundleId: o.bundleId || null, bookingId: o.bookingId || null,
    amountKobo: Math.round(o.amountNaira * 100), status: 'pending', createdAt: o.createdAt, channel: 'bank transfer' };
  if (o.channel) pay.channel = o.channel;
  db.payments.push(pay);
  if (o.planId) {
    try { applyPlanPayment(o, pay); } catch (e) { db.payments.pop(); throw e; }   // a refused plan payment is not left in the books
  } else {
    pay.status = 'success'; pay.paidAt = now();
    grantPaid(pay, pay.reference);
  }
  o.status = 'approved'; o.updatedAt = now();
}
// Gives access once a payment is confirmed: enrolment, product download, bundle courses or studio deposit
function grantPaid(pay, reference) {
  const kind = pay.kind || 'course';
  if (kind === 'product') {
    const prod = db.digitalProducts.find(x => x.id === pay.productId);
    db.purchases.push({ id: uid(8), userId: pay.userId, productId: pay.productId, reference, createdAt: now(), downloads: 0,
      expiresAt: new Date(Date.now() + cfg('downloadDays') * 86400000).toISOString() });
    notify(pay.userId, 'Purchase complete', (prod ? prod.title : 'Your product') + ' is ready. Open Downloads to get it.', '#downloads', { kind: 'payment' });
  } else if (kind === 'bundle') {
    const bundle = db.bundles.find(x => x.id === pay.bundleId);
    (bundle ? bundle.courseIds : []).forEach(cid => {
      if (!db.courses.find(c => c.id === cid)) return;
      if (!enrollmentFor(pay.userId, cid)) db.enrollments.push({ id: uid(), userId: pay.userId, courseId: cid, status: 'active', enrolledAt: now(), via: 'bundle', reference, bundleId: pay.bundleId });
    });
    notify(pay.userId, 'Bundle unlocked', (bundle ? bundle.title : 'Your bundle') + ' is unlocked. Every course is in My courses.', '#courses', { kind: 'payment' });
  } else if (kind === 'deposit') {
    const bk = db.bookings.find(x => x.id === pay.bookingId);
    if (bk) { bk.status = 'deposit_paid'; bk.depositPaidAt = now(); }
  } else if (!enrollmentFor(pay.userId, pay.courseId)) {
    db.enrollments.push({ id: uid(), userId: pay.userId, courseId: pay.courseId, status: 'active', enrolledAt: now(), via: 'paystack', reference });
  }
  recordReferralReward(pay);
  save();
  if (pay.userId) {
    sendEvent(pay.userId, 'unlock', { courseId: pay.courseId });
    if (kind === 'course') notify(pay.userId, 'Payment confirmed', 'Your course is unlocked. Start learning now.', '#courses', { kind: 'payment' });
  }
}
async function fulfil(reference) {
  const pay = db.payments.find(p => p.reference === reference);
  if (!pay) throw httpError(404, 'Payment not found');
  if (pay.status === 'success') return pay;
  const data = await paystack('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
  if (pay.status === 'success') return pay;
  if (data.status !== 'success') {
    if (data.status === 'failed') { pay.status = 'failed'; save(); }
    return pay;
  }
  if (data.amount !== pay.amountKobo || (data.currency && data.currency !== CURRENCY)) {
    pay.status = 'mismatch'; save();
    throw httpError(409, 'Payment amount did not match the course price. Please contact us.');
  }
  pay.status = 'success';
  pay.paidAt = now();
  pay.channel = data.channel || null;
  if (pay.coupon) { const sub = (db.newsletter || []).find(n => n.coupon === pay.coupon); if (sub) sub.couponUsed = true; }
  grantPaid(pay, reference);
  return pay;
}

/* ---------- Routing ---------- */
const routes = [];
function route(method, pattern, handler) {
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, n) => `(?<${n}>[^/]+)`) + '$');
  routes.push({ method, re, handler });
}
function requireUser(ctx) { if (!ctx.user) throw httpError(401, 'Please log in to continue.'); return ctx.user; }
function requireStaff(ctx, admin = false) {
  const u = requireUser(ctx);
  if (admin ? !isAdmin(u) : !isStaff(u)) throw httpError(403, 'You do not have permission to do that.');
  return u;
}
function json(res, status, obj, extra = {}) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra };
  const text = JSON.stringify(obj);
  // Large replies (the shop list, dashboard data, admin lists) are gzipped when the browser accepts it
  const req = res.req;
  if (text.length > 1400 && req && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    const gz = require('zlib').gzipSync(text, { level: 5 });
    headers['Content-Encoding'] = 'gzip'; headers['Vary'] = 'Accept-Encoding'; headers['Content-Length'] = gz.length;
    res.writeHead(status, headers);
    return res.end(gz);
  }
  res.writeHead(status, headers);
  res.end(text);
}
function readBody(req, limit = 100 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(httpError(413, 'Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req, limit = 100 * 1024) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw httpError(400, 'Invalid request'); }
}
// Never trust an arbitrary X-Forwarded-For header supplied by a visitor.
// Vercel sets x-real-ip at its trusted edge; otherwise use the socket address.
const clientIp = req => {
  const raw = process.env.VERCEL ? req.headers['x-real-ip'] : null;
  const candidate = String(raw || req.socket?.remoteAddress || 'unknown').trim();
  return /^[0-9a-fA-F:.]+$/.test(candidate) ? candidate.slice(0, 64) : 'unknown';
};


/* ---------- Auth ---------- */
route('POST', '/api/auth/signup', async ctx => {
  if (limited('signup:' + clientIp(ctx.req), 8)) throw httpError(429, 'Too many attempts. Please wait a minute and try again.');
  const b = ctx.body;
  const name = clean(b.name, 80), email = clean(b.email, 120).toLowerCase(), phone = clean(b.phone, 20);
  const whatsapp = normalizeWhatsapp(b.whatsapp);
  const refCode = clean(b.referralCode, 20).toUpperCase();
  const password = String(b.password || '');
  if (name.length < 2) throw httpError(400, 'Please enter your full name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'Please enter a valid email address.');
  if (whatsapp === null || (WHATSAPP_REQUIRED && !whatsapp)) throw httpError(400, 'Please enter a valid WhatsApp number, for example 0803 123 4567.');
  if (password.length < 8) throw httpError(400, 'Password must be at least 8 characters.');
  if (db.users.some(u => u.email === email)) throw httpError(409, 'An account with this email already exists. Try logging in.');
  const referrer = refCode ? db.users.find(u => u.referralCode === refCode && u.email !== email) : null;
  const user = { id: uid(), name, email, phone, whatsapp, role: 'student', passHash: hashPassword(password), createdAt: now(), referralCode: genReferralCode(), referredBy: referrer ? referrer.referralCode : null };
  recordQrSignup(user, qrSourceOf(b.qr));
  db.users.push(user);
  save();
  json(ctx.res, 201, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(user) });
});

route('POST', '/api/auth/login', async ctx => {
  if (limited('login:' + clientIp(ctx.req), 10)) throw httpError(429, 'Too many attempts. Please wait a minute and try again.');
  const email = clean(ctx.body.email, 120).toLowerCase();
  const password = String(ctx.body.password || '');
  const user = db.users.find(u => u.email === email);
  if (!user || !verifyPassword(password, user.passHash)) throw httpError(401, 'Incorrect email or password.');
  if (isStaff(user)) throw httpError(403, 'Staff accounts log in at the staff login page.');
  if (user.suspended) throw httpError(403, 'This account has been suspended. Please contact us on WhatsApp.');
  json(ctx.res, 200, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(user, !!ctx.body.remember) });
});

route('POST', '/api/auth/logout', async ctx => json(ctx.res, 200, { ok: true }, { 'Set-Cookie': clearCookie() }));

route('GET', '/api/me', async ctx => json(ctx.res, 200, { user: publicUser(requireUser(ctx)) }));

/* Zoom Basic: compulsory registered display name before releasing meeting links. */
/* Staff-only Zoom waiting-room roster. No meeting URLs or passcodes exposed. */
route('GET', '/api/staff/zoom-verification', async ctx => {
  requireStaff(ctx);
  const rows = db.users.filter(u => (u.role || 'student') === 'student').map(u => {
    const enrollments = db.enrollments.filter(e => e.userId === u.id && e.status === 'active');
    const courses = enrollments.map(e => db.courses.find(c => c.id === e.courseId)).filter(Boolean).map(c => ({ id: c.id, title: c.title }));
    return { id: u.id, name: u.name || '', zoomName: u.zoomName || '', courses, eligible: courses.length > 0, zoomNameUpdatedAt: u.zoomNameUpdatedAt || null };
  });
  const counts = new Map();
  rows.forEach(r => { if (r.zoomName) { const k = r.zoomName.trim().toLocaleLowerCase(); counts.set(k, (counts.get(k) || 0) + 1); } });
  rows.forEach(r => { r.duplicate = !!r.zoomName && counts.get(r.zoomName.trim().toLocaleLowerCase()) > 1; });
  json(ctx.res, 200, { students: rows });
});

route('PUT', '/api/me/zoom-name', async ctx => {
  const user = requireUser(ctx);
  const name = clean(ctx.body.zoomName, 80).replace(/\s+/g, ' ').trim();
  if (name.length < 3 || !/[a-zA-Z\u00c0-\u024f]/.test(name)) throw httpError(400, 'Enter your actual Zoom display name (at least 3 characters).');
  if (/https?:|zoom\.us|[<>]/i.test(name)) throw httpError(400, 'Enter a display name, not a meeting link.');
  const duplicate = db.users.find(u => u.id !== user.id && String(u.zoomName || '').toLowerCase() === name.toLowerCase());
  if (duplicate) throw httpError(409, 'This Zoom display name is already registered. Use a distinct name in Zoom, then try again.');
  user.zoomName = name; user.zoomNameUpdatedAt = now(); save();
  json(ctx.res, 200, { ok: true, zoomName: name });
});


route('PATCH', '/api/me', async ctx => {
  const user = requireUser(ctx);
  const b = ctx.body;
  const name = b.name !== undefined ? clean(b.name, 80) : user.name;
  const phone = b.phone !== undefined ? clean(b.phone, 20) : user.phone;
  const whatsapp = b.whatsapp !== undefined ? normalizeWhatsapp(b.whatsapp) : (user.whatsapp || '');
  if (whatsapp === null || (b.whatsapp !== undefined && WHATSAPP_REQUIRED && !whatsapp)) throw httpError(400, 'Please enter a valid WhatsApp number, for example 0803 123 4567.');
  if (name.length < 2) throw httpError(400, 'Please enter your full name.');
  if (phone && !/^[+0-9 ()-]{7,20}$/.test(phone)) throw httpError(400, 'Please enter a valid phone number.');
  if (b.profile && typeof b.profile === 'object') user.profile = cleanProfile(b.profile, user.profile);
  user.name = name; user.phone = phone; user.whatsapp = whatsapp;
  save();
  json(ctx.res, 200, { user: publicUser(user) });
});

route('POST', '/api/me/avatar', async ctx => {
  const user = requireUser(ctx);
  const m = String(ctx.body.data || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw httpError(400, 'Please upload a JPG, PNG or WebP image.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 250 * 1024) throw httpError(400, 'That photo is too large. Please choose a smaller one.');
  const valid = (m[1] === 'image/jpeg' && buf[0] === 0xFF && buf[1] === 0xD8) ||
    (m[1] === 'image/png' && buf.slice(1, 4).toString() === 'PNG') ||
    (m[1] === 'image/webp' && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP');
  if (!valid) throw httpError(400, 'That file is not a valid image.');
  user.avatar = { mime: m[1], b64: m[2] };
  save();
  json(ctx.res, 200, { ok: true });
});

route('GET', '/api/me/avatar', async ctx => {
  const user = requireUser(ctx);
  if (!user.avatar) throw httpError(404, 'No profile photo yet.');
  ctx.res.writeHead(200, { 'Content-Type': user.avatar.mime, 'Cache-Control': 'private, no-cache' });
  ctx.res.end(Buffer.from(user.avatar.b64, 'base64'));
});

route('DELETE', '/api/me/avatar', async ctx => {
  const user = requireUser(ctx);
  delete user.avatar;
  save();
  json(ctx.res, 200, { ok: true });
});

route('POST', '/api/me/password', async ctx => {
  const user = requireUser(ctx);
  if (limited('pw:' + user.id, 5)) throw httpError(429, 'Too many attempts. Please wait a minute and try again.');
  if (!verifyPassword(String(ctx.body.current || ''), user.passHash)) throw httpError(400, 'Your current password is incorrect.');
  const next = String(ctx.body.next || '');
  if (next.length < 8) throw httpError(400, 'New password must be at least 8 characters.');
  user.passHash = hashPassword(next);
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  save();
  json(ctx.res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(user) });
});

route('POST', '/api/staff/login', async ctx => {
  if (limited('stafflogin:' + clientIp(ctx.req), 6, 15 * 60 * 1000)) throw httpError(429, 'Too many attempts. Please try again in 15 minutes.');
  const email = clean(ctx.body.email, 120).toLowerCase();
  const password = String(ctx.body.password || '');
  const user = db.users.find(u => u.email === email);
  const ok = !!user && verifyPassword(password, user.passHash);
  if (!ok || !isStaff(user)) throw httpError(401, 'Incorrect email or password, or this account does not have staff access.');
  json(ctx.res, 200, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(user) });
});

/* ---------- Notifications (both student and staff) ---------- */
route('GET', '/api/notifications', async ctx => {
  const user = requireUser(ctx);
  const staff = isStaff(user);
  const items = [];
  db.announcements.forEach((a, i) => items.push({ id: 'ann-' + i, kind: 'announcement', title: a.title, body: a.body || '', createdAt: a.createdAt || '', link: '#overview' }));
  if (staff) {
    db.submissions.filter(s => s.marks == null).forEach(s => {
      const a = db.assignments.find(x => x.id === s.assignmentId);
      const u = db.users.find(x => x.id === s.userId);
      items.push({ id: 'sub-' + s.id, kind: 'submission', title: 'New submission to mark', body: (u ? u.name : 'A student') + ' submitted ' + (a ? a.title : 'an assignment'), createdAt: s.submittedAt || '', link: '#assignments' });
    });
  } else {
    const ids = db.courses.filter(c => courseAccess(user, c)).map(c => c.id);
    db.sessions.filter(s => ids.includes(s.courseId) && s.status !== 'ended').forEach(s => {
      const c = db.courses.find(x => x.id === s.courseId);
      items.push({ id: 'ses-' + s.id, kind: 'live', title: (s.status === 'live' ? 'Live now: ' : 'Class scheduled: ') + s.title, body: c ? c.title : '', createdAt: (s.status === 'live' ? (s.liveStartedAt || s.startedAt || s.updatedAt || s.createdAt) : s.createdAt) || '', link: '#live/' + s.id });
    });
    db.assignments.filter(a => ids.includes(a.courseId)).forEach(a => {
      items.push({ id: 'asg-' + a.id, kind: 'assignment', title: 'New assignment: ' + a.title, body: 'Due ' + (a.dueAt || 'no date'), createdAt: a.createdAt || '', link: '#assignments' });
    });
    db.submissions.filter(s => s.userId === user.id && s.marks != null).forEach(s => {
      const a = db.assignments.find(x => x.id === s.assignmentId);
      items.push({ id: 'grd-' + s.id, kind: 'graded', title: 'Your work was marked: ' + (a ? a.title : 'assignment'), body: s.marks + ' / ' + (a ? a.maxMarks : '') + (s.feedback ? ' · ' + s.feedback : ''), createdAt: s.gradedAt || '', link: '#assignments' });
    });
  }
  items.sort((x, y) => (y.createdAt || '').localeCompare(x.createdAt || ''));
  const seenAt = user.notificationsSeenAt || '';
  const unread = items.filter(i => i.createdAt && i.createdAt > seenAt).length;
  json(ctx.res, 200, { items: items.slice(0, 40), unread, seenAt });
});

route('POST', '/api/notifications/read', async ctx => {
  const user = requireUser(ctx);
  user.notificationsSeenAt = now(); save();
  json(ctx.res, 200, { ok: true });
});

route('POST', '/api/auth/forgot', async ctx => {
  if (limited('forgot:' + clientIp(ctx.req), 5, 15 * 60 * 1000)) throw httpError(429, 'Too many requests. Please try again in 15 minutes.');
  const email = clean(ctx.body.email, 120).toLowerCase();
  const user = db.users.find(u => u.email === email);
  if (user) {
    const token = crypto.randomBytes(32).toString('hex');
    db.passwordResets = db.passwordResets.filter(r => r.userId !== user.id && r.expiresAt > now());
    db.passwordResets.push({ userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3600 * 1000).toISOString() });
    save();
    const link = `${PUBLIC_URL}/reset-password.html#${token}`;
    try {
      await sendEmail(user.email, 'Reset your DEBONE password',
        `<p>Hi ${htmlEsc(user.name)},</p><p>Use this link to choose a new password. It expires in one hour.</p><p><a href="${link}">Reset my password</a></p><p>If you did not ask for this, you can ignore this email.</p>`,
        `Reset your DEBONE password (valid for one hour): ${link}`);
    } catch (e) { console.error('Reset email failed:', e.message); }
  }
  json(ctx.res, 200, { ok: true, message: 'If that email is registered, a reset link is on its way. Check your inbox and spam folder.' });
});

route('POST', '/api/auth/reset', async ctx => {
  if (limited('reset:' + clientIp(ctx.req), 10, 15 * 60 * 1000)) throw httpError(429, 'Too many attempts. Please try again in 15 minutes.');
  const token = String(ctx.body.token || '');
  const password = String(ctx.body.password || '');
  if (password.length < 8) throw httpError(400, 'Password must be at least 8 characters.');
  const rec = db.passwordResets.find(r => r.tokenHash === sha256(token) && r.expiresAt > now());
  const user = rec && db.users.find(u => u.id === rec.userId);
  if (!user) throw httpError(400, 'This reset link is invalid or has expired. Please request a new one.');
  user.passHash = hashPassword(password);
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  db.passwordResets = db.passwordResets.filter(r => r.userId !== user.id);
  save();
  json(ctx.res, 200, { ok: true });
});

route('GET', '/api/me/performance', async ctx => {
  const user = requireUser(ctx);
  const subs = db.submissions.filter(x => x.userId === user.id && x.marks != null)
    .sort((a, b) => (b.gradedAt || '').localeCompare(a.gradedAt || ''));
  const rows = subs.map(x => {
    const a = db.assignments.find(y => y.id === x.assignmentId);
    const c = a && db.courses.find(y => y.id === a.courseId);
    const max = a ? a.maxMarks : 100;
    return { id: x.id, assignment: a ? a.title : 'Assignment', course: c ? c.title : '', marks: x.marks, max,
      pct: Math.round((x.marks / max) * 100), grade: gradeOf(x.marks, max), gradedAt: x.gradedAt || null, feedback: x.feedback || '' };
  });
  const avg = rows.length ? Math.round(rows.reduce((t, r) => t + r.pct, 0) / rows.length) : null;
  const counts = { distinction: rows.filter(r => r.grade.key === 'distinction').length, pass: rows.filter(r => r.grade.key === 'pass').length, fail: rows.filter(r => r.grade.key === 'fail').length };
  const byCourse = {};
  rows.forEach(r => { (byCourse[r.course] = byCourse[r.course] || []).push(r.pct); });
  const courses = Object.keys(byCourse).map(k => ({ course: k, avg: Math.round(byCourse[k].reduce((t, v) => t + v, 0) / byCourse[k].length), count: byCourse[k].length }));
  json(ctx.res, 200, {
    rows, avg, counts, courses,
    trend: rows.slice().reverse().map(r => ({ label: r.assignment, pct: r.pct, grade: r.grade.key })),
    pending: db.submissions.filter(x => x.userId === user.id && x.marks == null).length,
    best: rows.length ? Math.max(...rows.map(r => r.pct)) : null,
    latest: rows[0] || null
  });
});

route('POST', '/api/staff/courses/:id/image', async ctx => {
  requireStaff(ctx, true);
  const c = db.courses.find(x => x.id === ctx.params.id);
  if (!c) throw httpError(404, 'Course not found');
  const m = String(ctx.body.data || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw httpError(400, 'Please upload a JPG, PNG or WebP image.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 220 * 1024) throw httpError(400, 'That image is too large. Please use an image under 200 KB.');
  const valid = (m[1] === 'image/jpeg' && buf[0] === 0xFF && buf[1] === 0xD8) ||
    (m[1] === 'image/png' && buf.slice(1, 4).toString() === 'PNG') ||
    (m[1] === 'image/webp' && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP');
  if (!valid) throw httpError(400, 'That file is not a valid image.');
  c.image = { mime: m[1], b64: m[2] };
  save();
  json(ctx.res, 200, { ok: true });
});

route('DELETE', '/api/staff/courses/:id/image', async ctx => {
  requireStaff(ctx, true);
  const c = db.courses.find(x => x.id === ctx.params.id);
  if (!c) throw httpError(404, 'Course not found');
  delete c.image; save();
  json(ctx.res, 200, { ok: true });
});

route('GET', '/api/courses/:id/image', async ctx => {
  const c = db.courses.find(x => x.id === ctx.params.id);
  if (!c || !c.image) throw httpError(404, 'No image for this course.');
  ctx.res.writeHead(200, { 'Content-Type': c.image.mime, 'Cache-Control': 'no-cache' });
  ctx.res.end(Buffer.from(c.image.b64, 'base64'));
});

/* ---------- Site settings (edited by admins, shown on every page) ---------- */
route('GET', '/api/settings', async ctx => {
  json(ctx.res, 200, { settings: Object.assign({}, SETTINGS_DEFAULTS, db.settings, { announcementOn: false, announcement: '' }) });
});
route('PUT', '/api/staff/settings', async ctx => {
  requireStaff(ctx, true);
  const b = ctx.body, out = {};
  Object.keys(SETTINGS_DEFAULTS).forEach(k => {
    if (b[k] === undefined) return;
    if (typeof SETTINGS_DEFAULTS[k] === 'boolean') out[k] = !!b[k];
    else out[k] = clean(b[k], k === 'address' || k === 'hours' || k === 'announcement' ? 240 : 120);
  });
  const phoneOk = v => v === '' || /^[+0-9 ()-]{7,20}$/.test(v);
  if (!phoneOk(out.phone1 || '') || !phoneOk(out.phone2 || '')) throw httpError(400, 'Please enter valid phone numbers.');
  if (out.whatsapp !== undefined && out.whatsapp !== '' && !/^\d{10,15}$/.test(out.whatsapp)) throw httpError(400, 'WhatsApp number must be digits with the country code, for example 2348035988889.');
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw httpError(400, 'Please enter a valid email address.');
  db.settings = Object.assign({}, SETTINGS_DEFAULTS, db.settings || {}, out);
  save();
  json(ctx.res, 200, { settings: db.settings });
});

/* ---------- Health and set-up status (for the admin and the hosting provider) ---------- */
route('GET', '/api/health', async ctx => { json(ctx.res, 200, { ok: true, time: now() }); });
route('GET', '/api/staff/status', async ctx => {
  requireStaff(ctx, true);
  let lastBackup = null;
  try { const f = (await store.listFiles('backups'))[0]; if (f) lastBackup = f.at; } catch (e) { /* storage not reachable */ }
  const checks = [
    { key: 'paystack', label: 'Online payments (Paystack secret key)', ok: !!process.env.PAYSTACK_SECRET_KEY, fix: 'Add PAYSTACK_SECRET_KEY to server/.env, then set the Paystack webhook URL to PUBLIC_URL/api/paystack/webhook.' },
    { key: 'mail', label: 'Email for password resets and newsletter', ok: !!process.env.RESEND_API_KEY, fix: 'Create a Resend account, add RESEND_API_KEY and MAIL_FROM to server/.env.' },
    { key: 'google', label: 'Sign in with Google', ok: !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET), fix: 'Create a Google OAuth client and add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.' },
    { key: 'storage', label: 'Database and file storage (Supabase)', ok: SUPABASE, fix: 'Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the hosting settings.' },
    { key: 'https', label: 'Site address uses HTTPS', ok: /^https:\/\//.test(PUBLIC_URL), fix: 'Set PUBLIC_URL to your https:// address and COOKIE_SECURE=true.' },
    { key: 'admin', label: 'At least one admin account', ok: db.users.some(u => u.role === 'admin'), fix: 'Create an admin with: node server/server.js --create-admin email "password" "Name".' },
    { key: 'settings', label: 'Business details reviewed in Site settings', ok: !!(db.settings && db.settings.phone1 && db.settings.address), fix: 'Open Site settings and check phone numbers, WhatsApp and address.' },
    { key: 'backup', label: 'A recent backup exists', ok: !!lastBackup, fix: 'Use Create backup on this page, then download it regularly.' },
    { key: 'courses', label: 'Every open paid course has an instructor, start date and schedule',
      ok: db.courses.filter(c => c.price > 0 && !c.comingSoon).every(c => c.instructor && c.startDate && c.schedule),
      fix: 'Open each paid course in Courses & lessons and fill in the instructor, start date and class schedule.' }
  ];
  json(ctx.res, 200, { checks, ready: checks.every(c => c.ok), lastBackup, publicUrl: PUBLIC_URL,
    counts: { students: db.users.filter(u => u.role === 'student').length, courses: db.courses.length, products: db.products.length, works: db.works.length, subscribers: (db.newsletter || []).length } });
});
route('POST', '/api/staff/backup', async ctx => {
  requireStaff(ctx, true);
  const name = 'db-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
  await store.putFile('backups/' + name, Buffer.from(JSON.stringify(db)), 'application/json');
  try { const old = (await store.listFiles('backups')).slice(30); await store.deleteFiles(old.map(f => 'backups/' + f.name)); } catch (e) { /* keep going */ }
  json(ctx.res, 200, { ok: true, name });
});
route('GET', '/api/staff/backup/download', async ctx => {
  requireStaff(ctx, true);
  const body = Buffer.from(JSON.stringify(db, null, 2));
  ctx.res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="debone-backup-' + new Date().toISOString().slice(0, 10) + '.json"', 'Cache-Control': 'no-store' });
  ctx.res.end(body);
});

/* ---------- Services (what we do): create, edit, delete, images ---------- */
function serviceView(sv, index) {
  return { id: sv.id, number: index + 1, title: sv.title, summary: sv.summary || '', description: sv.description || '',
    image: sv.imageData ? `/api/services/${sv.id}/image?v=${encodeURIComponent(sv.updatedAt)}` : (sv.imageUrl || null), hasImage: !!sv.imageData };
}
function orderedServices() { return db.services.slice().sort((a, b) => (a.order || 0) - (b.order || 0)); }
route('GET', '/api/services', async ctx => {
  json(ctx.res, 200, { services: orderedServices().map((sv, i) => serviceView(sv, i)) });
});
route('GET', '/api/services/:id', async ctx => {
  const list = orderedServices();
  const i = list.findIndex(x => x.id === ctx.params.id);
  if (i < 0) throw httpError(404, 'Service not found');
  json(ctx.res, 200, { service: serviceView(list[i], i), related: list.filter(x => x.id !== list[i].id).slice(0, 3).map(x => serviceView(x, list.indexOf(x))) });
});
route('GET', '/api/services/:id/image', async ctx => {
  const sv = db.services.find(x => x.id === ctx.params.id);
  if (!sv || !sv.imageData) throw httpError(404, 'No image');
  ctx.res.writeHead(200, { 'Content-Type': sv.imageData.mime, 'Cache-Control': 'no-cache' });
  ctx.res.end(Buffer.from(sv.imageData.b64, 'base64'));
});
function serviceInput(b) {
  const title = clean(b.title, 120);
  if (title.length < 2) throw httpError(400, 'Please enter the service name.');
  return { title, summary: clean(b.summary, 220), description: clean(b.description, 3000) };
}
route('POST', '/api/staff/services', async ctx => {
  requireStaff(ctx, true);
  const input = serviceInput(ctx.body);
  let id = slugify(input.title), n = 2;
  while (db.services.some(x => x.id === id)) id = slugify(input.title) + '-' + n++;
  const order = db.services.reduce((m, x) => Math.max(m, x.order || 0), 0) + 1;
  const sv = Object.assign({ id, order, imageUrl: null, imageData: null, createdAt: now(), updatedAt: now() }, input);
  if (ctx.body.data) sv.imageData = validImage(ctx.body.data);
  db.services.push(sv); save();
  json(ctx.res, 201, { service: serviceView(sv, orderedServices().indexOf(sv)) });
});
route('PATCH', '/api/staff/services/:id', async ctx => {
  requireStaff(ctx, true);
  const sv = db.services.find(x => x.id === ctx.params.id);
  if (!sv) throw httpError(404, 'Service not found');
  Object.assign(sv, serviceInput(ctx.body), { updatedAt: now() });
  save();
  json(ctx.res, 200, { service: serviceView(sv, orderedServices().indexOf(sv)) });
});
route('POST', '/api/staff/services/:id/move', async ctx => {
  requireStaff(ctx, true);
  const list = orderedServices();
  const i = list.findIndex(x => x.id === ctx.params.id);
  const j = i + (ctx.body.direction === 'up' ? -1 : 1);
  if (i < 0) throw httpError(404, 'Service not found');
  if (j >= 0 && j < list.length) { const oa = list[i].order, ob = list[j].order; list[i].order = ob; list[j].order = oa; save(); }
  json(ctx.res, 200, { ok: true });
});
route('DELETE', '/api/staff/services/:id', async ctx => {
  requireStaff(ctx, true);
  db.services = db.services.filter(x => x.id !== ctx.params.id);
  save();
  json(ctx.res, 200, { ok: true });
});
route('POST', '/api/staff/services/:id/image', async ctx => {
  requireStaff(ctx, true);
  const sv = db.services.find(x => x.id === ctx.params.id);
  if (!sv) throw httpError(404, 'Service not found');
  sv.imageData = validImage(ctx.body.data); sv.imageUrl = null; sv.updatedAt = now(); save();
  json(ctx.res, 200, { ok: true });
});
route('DELETE', '/api/staff/services/:id/image', async ctx => {
  requireStaff(ctx, true);
  const sv = db.services.find(x => x.id === ctx.params.id);
  if (!sv) throw httpError(404, 'Service not found');
  sv.imageData = null; sv.imageUrl = null; sv.updatedAt = now(); save();
  json(ctx.res, 200, { ok: true });
});

/* ---------- Page content: editable photos and text on the Studio, About and Services pages ---------- */
function pageSlotRecord(key) { return db.pageSlots.find(x => x.id === key); }
function pageSlotView(slot) {
  const r = pageSlotRecord(slot.key);
  const out = { key: slot.key, page: slot.page, group: slot.group, label: slot.label, type: slot.type, hint: slot.hint || '', def: slot.def, changed: false };
  if (slot.type === 'image') {
    out.defAlt = slot.alt || '';
    out.alt = (r && r.alt) || slot.alt || '';
    out.image = r && r.imageData ? `/api/page-content/${slot.key}/image?v=${encodeURIComponent(r.updatedAt)}` : (r && r.imageUrl) || slot.def;
    out.changed = !!(r && (r.imageData || r.imageUrl));
    out.uploaded = !!(r && r.imageData);
  } else {
    out.value = r && r.text !== undefined && r.text !== null ? r.text : slot.def;
    out.changed = !!(r && r.text !== undefined && r.text !== null && r.text !== slot.def);
  }
  return out;
}
route('GET', '/api/page-content', async ctx => {
  // Only what the admin changed is sent. Everything else already sits in the page as its default.
  const content = {};
  db.pageSlots.forEach(r => {
    const slot = PAGE_SLOT_MAP.get(r.id);
    if (!slot) return;
    if (slot.type === 'image') {
      const entry = {};
      if (r.imageData) entry.image = `/api/page-content/${slot.key}/image?v=${encodeURIComponent(r.updatedAt)}`;
      else if (r.imageUrl) entry.image = r.imageUrl;
      if (r.alt) entry.alt = r.alt;
      if (entry.image || entry.alt) content[slot.key] = entry;
    } else if (r.text !== undefined && r.text !== null) content[slot.key] = { text: r.text };
  });
  json(ctx.res, 200, { content });
});
route('GET', '/api/page-content/:key/image', async ctx => {
  const r = pageSlotRecord(ctx.params.key);
  if (!r || !r.imageData) throw httpError(404, 'No image');
  ctx.res.writeHead(200, { 'Content-Type': r.imageData.mime, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
  ctx.res.end(Buffer.from(r.imageData.b64, 'base64'));
});
route('GET', '/api/staff/page-content', async ctx => {
  requireStaff(ctx, true);
  json(ctx.res, 200, { pages: PAGE_LIST, slots: PAGE_SLOTS.map(pageSlotView) });
});
function pageSlotFor(ctx) {
  const slot = PAGE_SLOT_MAP.get(ctx.params.key);
  if (!slot) throw httpError(404, 'That part of the page does not exist.');
  return slot;
}
function pageSlotEnsure(slot) {
  let r = pageSlotRecord(slot.key);
  if (!r) { r = { id: slot.key, text: null, alt: '', imageUrl: null, imageData: null, updatedAt: now() }; db.pageSlots.push(r); }
  return r;
}
function pageSlotTidy(r) { if (r.text == null && !r.alt && !r.imageUrl && !r.imageData) db.pageSlots = db.pageSlots.filter(x => x !== r); }
route('PUT', '/api/staff/page-content/:key', async ctx => {
  requireStaff(ctx, true);
  const slot = pageSlotFor(ctx), b = ctx.body || {};
  if (slot.type !== 'image') {
    const t0 = clean(b.text, 600);
    if (slot.key === 'stat-since' && !/^(19|20)\d{2}$/.test(t0)) throw httpError(400, 'Please type a year, for example 1997.');
  }
  const r = pageSlotEnsure(slot);
  if (slot.type === 'image') {
    if (b.alt !== undefined) r.alt = clean(b.alt, 160);
    if (b.url !== undefined) {
      const u = clean(b.url, 600);
      if (u) {
        if (!/^https:\/\/[^\s"'<>()]+$/i.test(u)) throw httpError(400, 'Please paste a full image address that starts with https://');
        r.imageUrl = u; r.imageData = null;
      } else if (!r.imageData) r.imageUrl = null;
    }
  } else {
    if (b.text === undefined) throw httpError(400, 'Nothing to save.');
    const t = clean(b.text, PAGE_LIMITS[slot.type] || 140).replace(/\s*\n\s*/g, ' ');
    if (!t) throw httpError(400, 'This line cannot be empty. Use Reset to go back to the original.');
    r.text = t;
  }
  r.updatedAt = now();
  pageSlotTidy(r);
  json(ctx.res, 200, { slot: pageSlotView(slot) });
});
route('POST', '/api/staff/page-content/:key/image', async ctx => {
  requireStaff(ctx, true);
  const slot = pageSlotFor(ctx);
  if (slot.type !== 'image') throw httpError(400, 'This part of the page is text, not a photo.');
  const img = validImage(ctx.body.data);
  const r = pageSlotEnsure(slot);
  r.imageData = img; r.imageUrl = null; r.updatedAt = now();
  json(ctx.res, 200, { slot: pageSlotView(slot) });
});
route('DELETE', '/api/staff/page-content/:key', async ctx => {
  requireStaff(ctx, true);
  const slot = pageSlotFor(ctx);
  db.pageSlots = db.pageSlots.filter(x => x.id !== slot.key);
  json(ctx.res, 200, { slot: pageSlotView(slot) });
});

/* ---------- Assistant: answers questions in the student dashboard ---------- */
const GUIDES = [
  { id: 'enrol', q: ['enrol', 'enroll', 'register for', 'sign up for a course', 'join a course', 'buy a course', 'pay for a course', 'how do i get a course', 'take a course', 'start a course', 'apply for a course', 'enrolling', 'enrolment', 'enrollment in'],
    a: 'To enrol: open Browse courses in the menu, choose a course and press Enrol. Free courses open straight away. For a paid course you choose to pay once or in 2 or 3 installments, then you get our bank details, send the transfer and upload your receipt. The course opens as soon as we confirm it.',
    next: ['Can I pay in installments?', 'How much do courses cost?', 'Do you have a coupon?'] },
  { id: 'installments', q: ['installment', 'instalment', 'installments', 'instalments', 'pay small small', 'pay in parts', 'part payment', 'pay later', 'two payments', 'three payments', 'payment plan', 'pay in 2', 'pay in 3', 'what if i do not pay', 'miss a payment', 'late payment', 'overdue'],
    a: 'Yes. Courses and bundles can be paid once or in 2 or 3 installments (shown when you press Enrol, with the exact amounts and dates). Your first payment opens the course. Each later payment is due on its date, always before the course ends. If one is late you get reminders, then a short grace period, then your access pauses (your progress is kept) until you pay. It opens again straight away once the payment is confirmed. Certificates are issued after the last installment. Open Payments in the menu to see your plan and pay the next one.',
    next: ['How do I enrol?', 'How do refunds work?'] },
  { id: 'payment', q: ['payment', 'paid', 'paystack', 'unlock', 'locked', 'not unlocked', 'money deducted', 'debited', 'payment failed', 'transaction', 'receipt', 'reference', 'charged'],
    a: 'Payments are confirmed on our server, so a course unlocks as soon as Paystack confirms it, even if you close the page. Open Payments in the menu to see the status of each one. If you were debited and the course is still locked after a few minutes, send us the payment reference on WhatsApp and we will fix it.',
    next: ['How do refunds work?', 'How do I contact the studio?'] },
  { id: 'coupon', q: ['coupon', 'discount', '30%', 'promo', 'promo code', 'voucher', 'cheaper', 'offer'],
    a: 'Your 30% coupon appears on the Overview page after you subscribe to the newsletter with your account email. On a course press Enrol, paste the code in the box (or press Use it) and the price drops at checkout. Each coupon works once.',
    next: ['How do I enrol?', 'Can I buy a bundle?'] },
  { id: 'bundle', q: ['bundle', 'all courses', 'package', 'all 5', 'set of courses', 'combo'],
    a: 'A course bundle gives you a set of courses for one payment, at a lower price than buying them one by one. Open Course bundles on the website (Academy menu) or Browse courses in your dashboard to see what is in each bundle and its price.',
    next: ['How do I enrol?', 'How much do courses cost?'] },
  { id: 'lessons', q: ['lesson', 'lessons', 'next lesson', 'finish button', 'finish lesson', 'complete lesson', 'mark complete', 'lesson locked', 'unlock next', 'notes'],
    a: 'Each lesson opens on the day its live class starts. In a lesson you read, take notes, join the live class (or watch the recording if you missed it) and submit the assignment. The Finish button only works once you have joined the live class or watched the recording, and submitted the assignment. Then the next lesson unlocks when its live class day comes.',
    next: ['How do I submit an assignment?', 'I missed the live class', 'Where are recordings?'] },
  { id: 'missed', q: ['missed', 'i missed', 'missed the live class', 'missed live class', 'missed class', 'miss the class', 'could not attend', 'was absent', 'watch recording', 'recording', 'recordings', 'replay', 'rewatch'],
    a: 'If you missed a live class, open that lesson and press Watch recording. Once you have watched it you will see “You have watched the recorded video”, and you can submit the assignment and finish the lesson like everyone else.',
    next: ['How do I submit an assignment?', 'How do live classes work?'] },
  { id: 'live', q: ['live', 'live class', 'class', 'classes', 'zoom', 'meet', 'youtube', 'video room', 'join class', 'join live', 'schedule', 'timetable', 'when is'],
    a: 'Open Live classes in the menu. Your instructor schedules each class there with the join link and time. When a class is ongoing you will see a Join live button, and after joining the lesson shows “Live class joined”. Use the class chat to ask questions during the session.',
    next: ['I missed the live class', 'How do I submit an assignment?'] },
  { id: 'assignment', q: ['assignment', 'submit', 'homework', 'upload my work', 'send my work', 'submission', 'task', 'project'],
    a: 'Open Assignments in the menu (or the lesson itself). Press Submit, write your answer or paste a link to your work (Google Drive or YouTube), then press Submit assignment. You can update your work until your instructor marks it.',
    next: ['What do the grade colours mean?', 'Can I resubmit?'] },
  { id: 'resubmit', q: ['resubmit', 'edit my submission', 'change my answer', 'submitted wrong', 'wrong file', 'update my work'],
    a: 'Yes. Until your instructor marks it you can open the assignment again, change your answer or link and submit again. After it has been marked, message your instructor if something needs correcting.',
    next: ['What do the grade colours mean?'] },
  { id: 'grades', q: ['grade', 'grades', 'marks', 'result', 'results', 'fail', 'pass', 'distinction', 'score', 'colour', 'color'],
    a: 'Results are shown in colour: red means Fail (below 50%), green means Pass (50% to 74%) and gold means Distinction (75% and above). Open View result on a marked assignment to see your marks and your instructor’s feedback.',
    next: ['How is my performance?', 'How do I get my certificate?'] },
  { id: 'performance', q: ['performance', 'progress', 'improve', 'how am i doing', 'track', 'average'],
    a: 'Open Performance in the menu. It shows your average score, your best score, a chart of each marked assignment, results by course and a tip for your next step.',
    next: ['What do the grade colours mean?'] },
  { id: 'certificate', q: ['certificate', 'certification', 'certified', 'graduate', 'verify certificate', 'my certificate', 'diploma'],
    a: 'Certificates are not automatic. When you finish a course and your work is approved, the DEBONE team sends your certificate. Anyone can check a certificate on the Verify a certificate page using the code printed on it. If you think you qualify and have not received it, message the studio with your name and course.',
    next: ['How do I verify a certificate?', 'What do the grade colours mean?'] },
  { id: 'verify', q: ['verify', 'verification', 'is my certificate real', 'check certificate', 'certificate code', 'genuine'],
    a: 'Open Verify a certificate (Academy menu), type the code printed on the certificate and press Verify. A real certificate shows the student’s name, the course and the date issued. Codes are not case sensitive.',
    next: ['How do I get my certificate?'] },
  { id: 'profile', q: ['profile', 'photo', 'picture', 'avatar', 'account details', 'personal details', 'complete my profile', 'change my name', 'update my details'],
    a: 'Open Profile in the menu. Add your photo and your details (date of birth, gender, state, city, education, learning goals and an emergency contact). The percentage shows how complete your profile is and the list shows what is still needed. Changes show on your dashboard straight away.',
    next: ['How do I reset my password?'] },
  { id: 'password', q: ['password', 'forgot', 'reset', 'can not log in', 'cannot log in', 'cant log in', 'login problem', 'log in', 'login', 'locked out', 'sign in'],
    a: 'If you forgot your password, use Forgot password on the login page. We email you a link that works for one hour. Check your spam folder if it does not arrive within a few minutes. When you are logged in you can also change your password from Profile.',
    next: ['How do I contact the studio?'] },
  { id: 'community', q: ['community', 'chat with students', 'group chat', 'delete message', 'upload image', 'send file', 'classmates'],
    a: 'Open Community in the menu to chat with other students. You can send images and files, and you can delete your own messages. Be respectful: staff can remove messages that break the rules.',
    next: ['How do live classes work?'] },
  { id: 'instructor_chat', q: ['ask instructor', 'talk to instructor', 'message instructor', 'instructor chat', 'teacher', 'question for my instructor'],
    a: 'You can chat with your instructor from the live class chat and from your course page. Keep questions specific (include the lesson name) so you get a quick, useful answer.',
    next: ['How do live classes work?', 'How do I submit an assignment?'] },
  { id: 'notifications', q: ['notification', 'notifications', 'notice', 'bell', 'alert', 'popup', 'pop up', 'announcement'],
    a: 'New announcements, live classes, assignments and marks appear as a pop-up in the top right corner and in the bell icon at the top. Click a pop-up to go straight to it.',
    next: ['Can you show me around?'] },
  { id: 'tour', q: ['tour', 'tutorial', 'how to use', 'how do i use', 'guide me', 'show me around', 'new here', 'getting started', 'get started'],
    a: 'Press Take a tour at the top of the dashboard. It walks you through every part in about a minute and you can start it again at any time.',
    next: ['How do I enrol?', 'How do I complete my profile?'] },
  { id: 'price', q: ['price', 'cost', 'how much', 'fee', 'fees', 'naira', '₦', 'tuition', 'afford', 'expensive'],
    a: 'Each course shows its price on the Browse courses page. Free courses show Free, and courses marked Coming soon are not open yet. Bundles are cheaper than buying courses separately, and newsletter subscribers get a 30% coupon.',
    next: ['Do you have a coupon?', 'Can I buy a bundle?'] },
  { id: 'refund', q: ['refund', 'money back', 'cancel', 'cancellation', 'reimburse'],
    a: 'Refunds follow our refund policy, linked in the footer of the website. If you pay in installments, a refund covers everything you have paid so far, counted from your first payment. To request one, open Requests and refunds in the menu, or message us on WhatsApp with your name, account email and payment reference.',
    next: ['How do I contact the studio?'] },
  { id: 'webinar', q: ['webinar', 'webinars', 'free class', 'free session', 'introduction session'],
    a: 'Free webinars are short live introductions. Open Free webinars (Academy menu), pick one and press Register free. You get a reminder before it starts and a join link when it is time.',
    next: ['How do I enrol?'] },
  { id: 'challenge', q: ['challenge', 'challenges', 'contest', 'competition', 'win', 'showcase'],
    a: 'Monthly challenges let you enter your work, get showcased and win. Open Monthly challenges (Academy menu) to see the current theme and how to enter.',
    next: ['How do I enrol?'] },
  { id: 'talent', q: ['talent', 'talent directory', 'hire', 'hire a creator', 'find a photographer', 'freelancer'],
    a: 'The Talent directory lists creators trained at DEBONE. Open it from the Studio menu to see their work, or message us on WhatsApp and we will connect you to the right person.',
    next: ['How do I book a shoot?'] },
  { id: 'instructor_apply', q: ['become an instructor', 'teach', 'teach with', 'apply to teach', 'instructor application', 'be an instructor', 'tutor'],
    a: 'If you are a qualified professional you can apply on Become an instructor (Academy menu). It is a short three-step form. We review every application before anything is published and agree payment and revenue terms in writing first.',
    next: ['How do I contact the studio?'] },
  { id: 'ai', q: ['ai video', 'ai course', 'artificial intelligence', 'automation', 'ai training', 'capcut', 'video editing course', 'learn editing'],
    a: 'DEBONE also trains people in AI and creator skills such as AI video creation, plus video and photo editing. Open Browse courses to see what is available now and what is coming soon, with dates and prices.',
    next: ['How do I enrol?', 'How much do courses cost?'] },
  { id: 'nin', q: ['nin', 'national identity', 'id card', 'plastic id', 'enrollment', 'nin slip', 'nin validation', 'nin modification', 'bulk id'],
    a: 'We offer NIN enrollment, validation, modification and search, plastic ID cards, and bulk ID for schools and companies. See the NIN & ID services page, then visit the studio or message us on WhatsApp with what you need.',
    next: ['Where is the studio?', 'What are your opening hours?'] },
  { id: 'shop', q: ['shop', 'buy', 'camera', 'laptop', 'printer', 'equipment', 'gear', 'accessories', 'order', 'delivery', 'in stock', 'available'],
    a: 'Open the Shop (Store menu, Gear & devices) to browse laptops, printers, cameras and creator gear, 20 products per page. Add what you want and we confirm the price, stock and pick-up or delivery with you on WhatsApp. Payment for shop orders is arranged on WhatsApp.',
    next: ['Where is the studio?', 'How do I contact the studio?'] },
  { id: 'studio', q: ['book a shoot', 'photographer', 'videographer', 'photography', 'videography', 'drone', 'music video', 'event coverage', 'wedding', 'shoot', 'quotation', 'quote', 'editing service'],
    a: 'We do photography, video coverage, music videos, drone and aerial shots, event coverage (including abroad) and photo and video editing. Use Book a shoot to request a quotation and we reply with availability and a price.',
    next: ['Where is the studio?', 'What are your opening hours?'] },
  { id: 'digital', q: ['website', 'web design', 'logo', 'graphic design', 'social media content', 'branding', 'digital services'],
    a: 'Our Digital services include websites and online stores, AI video, AI images, graphic design, social media content and business automation. Open Digital services and send a short description to request a quotation.',
    next: ['How do I contact the studio?'] },
  { id: 'cyber', q: ['cybercafe', 'cyber cafe', 'browsing', 'printing', 'photocopy', 'scanning', 'lamination', 'repair'],
    a: 'The studio offers printing and photocopying, cybercafe services and computer and printer repair. Visit us or message us on WhatsApp to confirm a service and price before you come.',
    next: ['Where is the studio?', 'What are your opening hours?'] },
  { id: 'location', q: ['where are you', 'address', 'location', 'directions', 'map', 'find you', 'where is the studio', 'studio location', 'visit', 'elelenwo', 'port harcourt', 'how do i get there'],
    a: 'The studio is at 179 Old Refinery Road, Elelenwo, Port Harcourt, Rivers State. Open Contact & support on the website for the map and a Get directions button.',
    next: ['What are your opening hours?', 'How do I contact the studio?'] },
  { id: 'hours', q: ['hours', 'opening', 'open', 'close', 'closing', 'what time', 'sunday', 'saturday', 'weekend'],
    a: null,
    next: ['Where is the studio?', 'How do I contact the studio?'] },
  { id: 'contact', q: ['contact', 'phone', 'whatsapp', 'call', 'speak to', 'human', 'support', 'agent', 'staff', 'person', 'email you', 'reach you'],
    a: 'You can reach the studio on WhatsApp or by phone, or visit us. Use the button below to message us on WhatsApp and include your account email so we can find your account quickly.',
    next: ['Where is the studio?', 'What are your opening hours?'] },
  { id: 'tech', q: ['not working', 'error', 'bug', 'problem', 'issue', 'broken', 'cannot open', 'cant open', 'video not playing', 'page not loading', 'slow', 'crash', 'stuck'],
    a: 'Sorry about that. Try refreshing the page, then log out and back in. If a video will not play, check your internet connection and try another browser. If it still fails, message us on WhatsApp with a screenshot and what you were doing, and we will fix it.',
    next: ['How do I contact the studio?'] },
  { id: 'about', q: ['about debone', 'who are you', 'what is debone', 'since when', 'how long', 'history', 'established', 'government approved', 'founded'],
    a: 'DEBONE Photos & Video Editing Studio was established in 1997 and is government approved. We have served over 50,000 clients and trained over 1,400 students in photography, video, editing, printing, computer services, NIN and ID services and academy courses.',
    next: ['What do you offer?', 'How do I enrol?'] },
  { id: 'offer', q: ['what do you offer', 'what do you do', 'services', 'what can you do', 'what do you sell'],
    a: 'DEBONE offers an online academy (live courses, bundles, webinars, challenges), photo and video services, printing and repair, NIN and ID services, digital services such as websites and AI video, and a shop for cameras, laptops, printers and creator gear.',
    next: ['How do I enrol?', 'How do I book a shoot?', 'What does the shop sell?'] }
];

const SMALLTALK = [
  { id: 'hello', re: /^(hello|hi|hey|hiya|yo|good (morning|afternoon|evening)|howdy|sup|what'?s up|wassup)\b/, a: n => `Hello${n ? ' ' + n : ''}! Good to see you. I can help with enrolling, payments, lessons and live classes, assignments, results, certificates, your profile, and also the shop, NIN services and the studio. What would you like to know?` },
  { id: 'howare', re: /how are you|how('?s| is) it going|how do you do|you good\b/, a: n => `I’m doing well, thanks for asking${n ? ', ' + n : ''}! What can I help you with today?` },
  { id: 'thanks', re: /\b(thanks|thank you|thank u|thx|appreciate|cheers|much obliged)\b/, a: () => 'You’re welcome! Is there anything else I can help you with?' },
  { id: 'bye', re: /\b(bye|goodbye|see you|see ya|good night|later|that'?s all|nothing else|i'?m done)\b/, a: n => `Take care${n ? ', ' + n : ''}, and good luck with your learning! I’m here whenever you need me.` },
  { id: 'whoami', re: /who are you|what are you|your name|are you (a )?(bot|robot|real|human|ai)\b/, a: () => 'I’m the DEBONE assistant, a chatbot for students and visitors. I can answer questions about courses, payments, classes and our services, and I can point you to the studio team on WhatsApp when you need a person.' },
  { id: 'cando', re: /what can you (do|help)|how can you help|help me\b|i need help|can you help/, a: () => 'I can help with: enrolling and payments, coupons and bundles, lessons and live classes, assignments and results, certificates, your profile and password, the shop, NIN and ID services, booking a shoot, and how to reach the studio. Just ask in your own words.' },
  { id: 'praise', re: /\b(great|awesome|amazing|nice|cool|perfect|brilliant|you'?re (good|great|helpful))\b/, a: () => 'Glad that helped! Anything else you would like to ask?' },
  { id: 'upset', re: /\b(angry|frustrated|annoyed|disappointed|upset|terrible|useless|stupid|worst|waste)\b/, a: n => `I’m sorry about that${n ? ', ' + n : ''}. Let’s get it sorted. Tell me what happened, or message the studio on WhatsApp so a person can look at it right away.` },
  { id: 'yes', re: /^(yes|yeah|yep|yup|sure|ok|okay|alright|please|go on|continue)\b[.! ]*$/, a: null },
  { id: 'no', re: /^(no|nope|nah|not really|no thanks|no thank you)\b[.! ]*$/, a: () => 'No problem. If anything else comes up, just ask.' }
];

function normText(s) { return String(s || '').toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9₦%'\s]/g, ' ').replace(/\s+/g, ' ').trim(); }
function guideAnswer(text, lastTopic) {
  const t = ' ' + normText(text) + ' ';
  let best = null, score = 0;
  GUIDES.forEach(g => {
    let s = 0;
    g.q.forEach(k => {
      const key = normText(k);
      if (!key) return;
      const hit = key.indexOf(' ') > -1 ? t.includes(' ' + key + ' ') || t.includes(key) : t.includes(' ' + key + ' ') || t.includes(' ' + key + 's ') || t.includes(' ' + key + 'ing ');
      if (hit) s += key.indexOf(' ') > -1 ? 3 : 1;
    });
    if (g.id === lastTopic && s > 0) s += 0.5;
    if (s > score) { score = s; best = g; }
  });
  return best;
}
function smartReply(text, ctx) {
  const raw = String(text || '').trim();
  const t = normText(raw);
  const first = ctx.firstName || '';
  const topicById = id => GUIDES.find(g => g.id === id);
  // 1. Real questions about the studio or the course list get a live answer from our data
  if (/\b(which|what|list|show).{0,20}\b(courses?|classes)\b|\bcourses? (do you|are|available)|available courses|what can i (learn|study)/.test(t) && ctx.courses.length) {
    const open = ctx.courses.filter(c => !c.comingSoon).slice(0, 8), soon = ctx.courses.filter(c => c.comingSoon).slice(0, 4);
    let r = 'Here are our courses right now:\n' + open.map(c => '• ' + c.title + ' (' + (c.free ? 'free' : '₦' + Number(c.price || 0).toLocaleString('en-NG')) + ')').join('\n');
    if (soon.length) r += '\nComing soon: ' + soon.map(c => c.title).join(', ') + '.';
    r += '\nOpen Browse courses to enrol.';
    return { reply: r, topic: 'courses', next: ['How do I enrol?', 'Can I buy a bundle?', 'Do you have a coupon?'] };
  }
  // 2. Hours come from settings
  const h = guideAnswer(raw, ctx.lastTopic);
  if (h && h.id === 'hours') return { reply: 'We are open ' + (ctx.hours || 'Monday to Saturday, 7:00 am to 8:00 pm · Sunday, 2:00 pm to 7:00 pm') + '. The studio is at ' + (ctx.address || '179 Old Refinery Road, Elelenwo, Port Harcourt') + '. Hours can change on public holidays, so message us on WhatsApp if you are travelling a long way.', topic: 'hours', next: h.next };
  // 3. Small talk (only when the message is mostly small talk)
  const words = t.split(' ').length;
  for (const s of SMALLTALK) {
    if (s.re.test(t) && (!h || words <= 3)) {
      if (s.id === 'yes') {
        const last = topicById(ctx.lastTopic);
        if (last && last.next && last.next.length) return { reply: 'Great. Here is something you may want to ask next: ' + last.next[0], topic: ctx.lastTopic, next: last.next };
        return { reply: 'Sure. What would you like to know?', topic: null, next: ctx.defaults };
      }
      return { reply: s.a(first), topic: null, next: ctx.defaults, small: true };
    }
  }
  // 4. Short follow ups such as "and the price?" or "how?"
  if (!h && ctx.lastTopic && /^(how|why|when|where|and|what about|more|tell me more|explain|really)\b/.test(t) && words <= 5) {
    const last = topicById(ctx.lastTopic);
    if (last && last.a) return { reply: last.a + ' If you want a person to confirm, message the studio on WhatsApp.', topic: last.id, next: last.next };
  }
  if (h) {
    const base = h.a;
    const lead = ctx.studentNote && ctx.studentNote[h.id] ? ctx.studentNote[h.id] + ' ' : '';
    return { reply: lead + base, topic: h.id, next: h.next };
  }
  return null;
}
function studentContext(user) {
  const enrolled = db.enrollments.filter(e => e.userId === user.id && e.status === 'active').map(e => {
    const c = db.courses.find(x => x.id === e.courseId); return c ? c.title : null;
  }).filter(Boolean);
  const payments = db.payments.filter(p => p.userId === user.id);
  const pending = db.submissions.filter(x => x.userId === user.id && x.marks == null).length;
  return { name: user.name, enrolled, paymentsSuccessful: payments.filter(p => p.status === 'success').length,
    paymentsPending: payments.filter(p => p.status === 'pending').length, profileComplete: completion(user).percent,
    profileMissing: completion(user).missing, awaitingMarks: pending, coupon: couponFor(user) ? true : false };
}
route('POST', '/api/chat', async ctx => {
  const user = requireUser(ctx);
  if (limited('chat:' + user.id, 40, 10 * 60 * 1000)) throw httpError(429, 'You are sending messages very quickly. Please wait a few minutes and try again.');
  const input = Array.isArray(ctx.body.messages) ? ctx.body.messages.slice(-10) : [];
  const messages = input.filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map(m => ({ role: m.role, content: String(m.content).slice(0, 1200) }));
  const last = messages.filter(m => m.role === 'user').pop();
  if (!last) throw httpError(400, 'Please type your question.');
  const settings = Object.assign({}, SETTINGS_DEFAULTS, db.settings);
  const whatsapp = 'https://wa.me/' + String(settings.whatsapp || '2348035988889').replace(/\D/g, '');
  const defaults = ['How do I enrol?', 'How do live classes work?', 'How do I get my certificate?', 'What does the shop sell?'];
  const sctx = studentContext(user);
  const studentNote = {};
  if (sctx.paymentsPending > 0) studentNote.payment = 'I can see ' + sctx.paymentsPending + ' payment' + (sctx.paymentsPending > 1 ? 's' : '') + ' still pending on your account.';
  if (sctx.awaitingMarks > 0) studentNote.grades = 'You have ' + sctx.awaitingMarks + ' submission' + (sctx.awaitingMarks > 1 ? 's' : '') + ' waiting to be marked.';
  if (sctx.profileComplete < 100) studentNote.profile = 'Your profile is ' + sctx.profileComplete + '% complete.';
  const lastBot = messages.filter(m => m.role === 'assistant').pop();
  let lastTopic = null;
  if (lastBot) { const lg = GUIDES.find(g => g.a && lastBot.content.startsWith(g.a.slice(0, 40))); if (lg) lastTopic = lg.id; }
  const first = String(user.name || '').split(' ')[0];
  const smart = smartReply(last.content, { firstName: first, lastTopic, courses: db.courses, hours: settings.hours, address: settings.address, defaults, studentNote });
  const sug = (smart && smart.next && smart.next.length ? smart.next : defaults).slice(0, 4);
  if (process.env.ANTHROPIC_API_KEY) {
    const courses = db.courses.map(c => `- ${c.title}: ${c.free ? 'free' : '₦' + c.price}${c.comingSoon ? ' (coming soon, not open yet)' : ''}${c.liveLabel ? ' · ' + c.liveLabel : ''}`).join('\n');
    const kbText = GUIDES.filter(g => g.a).map(g => '- ' + g.a).join('\n');
    const system = [
      `You are the friendly, conversational support assistant inside the student dashboard of ${settings.businessName}, a photography, video, printing and computer services studio in Port Harcourt, Nigeria, with an online academy. The studio was established in 1997 and is government approved.`,
      'Talk like a warm, helpful person: greet students by first name, answer small talk briefly and naturally, ask a short clarifying question when the request is vague, and remember what was said earlier in the chat. Use clear, short English and simple steps. Never invent prices, dates, names or policies that are not listed here.',
      'For payment problems, refunds, account-specific issues you cannot check, or anything needing a person, say so and suggest contacting the studio on WhatsApp.',
      'Never ask for or repeat passwords or card details. Never reveal other students’ information.',
      `Studio contact: phones ${settings.phone1}, ${settings.phone2}; WhatsApp ${settings.whatsapp}; ${settings.address}; hours: ${settings.hours}.`,
      'Courses:\n' + courses,
      'What you know about how things work:\n' + kbText,
      'This student: ' + JSON.stringify(sctx)
    ].join('\n');
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: process.env.CHAT_MODEL || 'claude-3-5-haiku-latest', max_tokens: 700, system, messages })
      });
      const data = await r.json();
      const reply = data.content && data.content.find(b => b.type === 'text');
      if (r.ok && reply) return json(ctx.res, 200, { reply: reply.text, source: 'ai', suggestions: sug, handoff: whatsapp });
      console.error('Assistant provider error:', r.status);
    } catch (e) { console.error('Assistant provider failed:', e.message); }
  }
  if (smart) return json(ctx.res, 200, { reply: smart.reply, source: smart.small ? 'guide' : 'guide', suggestions: sug, handoff: whatsapp });
  const fallback = (first ? first + ', I' : 'I') + ' am not sure I understood that one. I can help with enrolling, payments, lessons and live classes, assignments, results, certificates, your profile, the shop, NIN services and the studio. Could you rephrase, or pick one of the options below? For anything else, message the studio on WhatsApp and a person will reply.';
  json(ctx.res, 200, { reply: fallback, source: 'fallback', suggestions: defaults, handoff: whatsapp });
});

/* ============ Feedback and suggestions ============ */
route('POST', '/api/feedback', async ctx => {
  if (limited('feedback:' + clientIp(ctx.req), 5, 15 * 60 * 1000)) throw httpError(429, 'Too many messages. Please try again later.');
  const b = ctx.body;
  const message = clean(b.message, 2000);
  if (message.length < 10) throw httpError(400, 'Please write a little more so we understand your suggestion.');
  const email = clean(b.email, 120).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'Please enter a valid email address.');
  const cats = ['Feature idea', 'New course', 'Improvement', 'Problem with the website', 'Other'];
  const category = cats.includes(b.category) ? b.category : 'Other';
  const f = { id: uid(8), name: clean(b.name, 80) || 'Anonymous', email, category, message, status: 'new', note: '', createdAt: now() };
  db.feedback.push(f); save();
  json(ctx.res, 201, { ok: true, message: 'Thank you. Your suggestion has been sent to the DEBONE team.' });
});
route('GET', '/api/staff/feedback', async ctx => {
  requireStaff(ctx);
  json(ctx.res, 200, { feedback: db.feedback.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
});
route('PATCH', '/api/staff/feedback/:id', async ctx => {
  requireStaff(ctx);
  const f = db.feedback.find(x => x.id === ctx.params.id);
  if (!f) throw httpError(404, 'Feedback not found');
  const st = ['new', 'reviewing', 'planned', 'done', 'declined'];
  if (ctx.body.status !== undefined) { if (!st.includes(ctx.body.status)) throw httpError(400, 'Invalid status.'); f.status = ctx.body.status; }
  if (ctx.body.note !== undefined) f.note = clean(ctx.body.note, 500);
  save(); json(ctx.res, 200, { ok: true });
});

/* ============ Instructor applications ============ */
route('POST', '/api/instructor-applications', async ctx => {
  if (limited('apply:' + clientIp(ctx.req), 3, 60 * 60 * 1000)) throw httpError(429, 'You have sent several applications recently. Please try again later.');
  const b = ctx.body;
  const fullName = clean(b.fullName, 100);
  const email = clean(b.email, 120).toLowerCase();
  if (fullName.length < 3) throw httpError(400, 'Please enter your full name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'Please enter a valid email address.');
  const expertise = clean(b.expertise, 120);
  const proposedCourse = clean(b.proposedCourse, 160);
  if (!expertise || !proposedCourse) throw httpError(400, 'Please tell us your area of expertise and the course you would like to teach.');
  const portfolio = clean(b.portfolio, 300);
  if (portfolio && !/^https?:\/\//i.test(portfolio)) throw httpError(400, 'The portfolio link must start with http:// or https://');
  const a = { id: uid(8), fullName, email, phone: clean(b.phone, 20), expertise, experience: clean(b.experience, 1000),
    portfolio, proposedCourse, availability: clean(b.availability, 300), status: 'new', note: '', createdAt: now() };
  db.applications.push(a); save();
  json(ctx.res, 201, { ok: true, message: 'Thank you. We review every application and will reply by email.' });
});
route('GET', '/api/staff/applications', async ctx => {
  requireStaff(ctx, true);
  json(ctx.res, 200, { applications: db.applications.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
});
route('PATCH', '/api/staff/applications/:id', async ctx => {
  requireStaff(ctx, true);
  const a = db.applications.find(x => x.id === ctx.params.id);
  if (!a) throw httpError(404, 'Application not found');
  const st = ['new', 'under_review', 'approved', 'declined'];
  if (ctx.body.status !== undefined) { if (!st.includes(ctx.body.status)) throw httpError(400, 'Invalid status.'); a.status = ctx.body.status; }
  if (ctx.body.note !== undefined) a.note = clean(ctx.body.note, 800);
  save(); json(ctx.res, 200, { ok: true });
});

/* ============ Webinars ============ */
function webinarView(w, user) {
  const regs = db.webinarRegistrations.filter(r => r.webinarId === w.id);
  const mine = user ? regs.find(r => r.userId === user.id) : null;
  return { id: w.id, title: w.title, description: w.description, instructor: w.instructor || '', startsAt: w.startsAt,
    durationMinutes: w.durationMinutes || 60, capacity: w.capacity || null, registered: regs.length,
    seatsLeft: w.capacity ? Math.max(0, w.capacity - regs.length) : null,
    past: new Date(w.startsAt).getTime() < Date.now(), registered_by_me: !!mine,
    link: mine ? (w.link || '') : '' };
}
route('GET', '/api/webinars', async ctx => {
  json(ctx.res, 200, { webinars: db.webinars.slice().sort((a, b) => a.startsAt.localeCompare(b.startsAt)).map(w => webinarView(w, ctx.user)) });
});
route('POST', '/api/webinars/:id/register', async ctx => {
  const user = requireUser(ctx);
  const w = db.webinars.find(x => x.id === ctx.params.id);
  if (!w) throw httpError(404, 'Webinar not found');
  if (new Date(w.startsAt).getTime() < Date.now()) throw httpError(400, 'This webinar has already taken place.');
  if (db.webinarRegistrations.some(r => r.webinarId === w.id && r.userId === user.id)) return json(ctx.res, 200, { ok: true, already: true });
  const count = db.webinarRegistrations.filter(r => r.webinarId === w.id).length;
  if (w.capacity && count >= w.capacity) throw httpError(403, 'This webinar is full.');
  db.webinarRegistrations.push({ id: uid(8), webinarId: w.id, userId: user.id, name: user.name, email: user.email, createdAt: now() });
  save();
  notify(user.id, 'You are registered', w.title + '\nStarts ' + new Date(w.startsAt).toLocaleString('en-GB'), '#overview', { kind: 'live' });
  json(ctx.res, 201, { ok: true, link: w.link || '' });
});
route('GET', '/api/staff/webinars', async ctx => {
  requireStaff(ctx, true);
  json(ctx.res, 200, { webinars: db.webinars.slice().sort((a, b) => a.startsAt.localeCompare(b.startsAt)).map(w => Object.assign(webinarView(w, null), { link: w.link || '' })) });
});
function webinarInput(b) {
  const title = clean(b.title, 120);
  if (title.length < 3) throw httpError(400, 'Give the webinar a title.');
  const when = new Date(b.startsAt);
  if (!b.startsAt || isNaN(when)) throw httpError(400, 'Choose the date and time of the webinar.');
  const capacity = b.capacity === '' || b.capacity == null ? null : Math.round(Number(b.capacity));
  if (capacity !== null && (!Number.isFinite(capacity) || capacity < 1)) throw httpError(400, 'Capacity must be a number of 1 or more, or left empty.');
  const link = clean(b.link, 300);
  if (link && !/^https?:\/\//i.test(link)) throw httpError(400, 'The join link must start with http:// or https://');
  return { title, description: clean(b.description, 1500), instructor: clean(b.instructor, 120), startsAt: when.toISOString(),
    durationMinutes: Math.max(10, Math.min(480, Math.round(Number(b.durationMinutes) || 60))), capacity, link };
}
route('POST', '/api/staff/webinars', async ctx => {
  requireStaff(ctx, true);
  const w = Object.assign({ id: uid(8), createdAt: now() }, webinarInput(ctx.body));
  db.webinars.push(w); save();
  json(ctx.res, 201, { ok: true });
});
route('PATCH', '/api/staff/webinars/:id', async ctx => {
  requireStaff(ctx, true);
  const w = db.webinars.find(x => x.id === ctx.params.id);
  if (!w) throw httpError(404, 'Webinar not found');
  Object.assign(w, webinarInput(ctx.body));
  save(); json(ctx.res, 200, { ok: true });
});
route('DELETE', '/api/staff/webinars/:id', async ctx => {
  requireStaff(ctx, true);
  db.webinars = db.webinars.filter(x => x.id !== ctx.params.id);
  db.webinarRegistrations = db.webinarRegistrations.filter(r => r.webinarId !== ctx.params.id);
  save(); json(ctx.res, 200, { ok: true });
});
route('GET', '/api/staff/webinars/:id/registrants', async ctx => {
  requireStaff(ctx, true);
  json(ctx.res, 200, { registrants: db.webinarRegistrations.filter(r => r.webinarId === ctx.params.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt)) });
});

/* ============ Course reviews (students rate; the team approves) ============ */
function ratingFor(courseId) {
  const rs = db.reviews.filter(r => r.courseId === courseId && r.status === 'approved');
  return { avg: rs.length ? Math.round((rs.reduce((t, r) => t + r.rating, 0) / rs.length) * 10) / 10 : null, count: rs.length };
}
route('GET', '/api/courses/:id/reviews', async ctx => {
  const list = db.reviews.filter(r => r.courseId === ctx.params.id && r.status === 'approved')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(r => ({ id: r.id, rating: r.rating, text: r.text, name: r.name, createdAt: r.createdAt }));
  json(ctx.res, 200, Object.assign({ reviews: list }, ratingFor(ctx.params.id)));
});
route('GET', '/api/me/reviews', async ctx => {
  const user = requireUser(ctx);
  json(ctx.res, 200, { reviews: db.reviews.filter(r => r.userId === user.id).map(r => ({ id: r.id, courseId: r.courseId, rating: r.rating, text: r.text, status: r.status, createdAt: r.createdAt })) });
});
route('POST', '/api/courses/:id/reviews', async ctx => {
  const user = requireUser(ctx);
  const course = db.courses.find(c => c.id === ctx.params.id);
  if (!course) throw httpError(404, 'Course not found');
  if (!courseAccess(user, course)) throw httpError(403, 'You can review a course once you are enrolled in it.');
  const rating = Math.round(Number(ctx.body.rating));
  if (!(rating >= 1 && rating <= 5)) throw httpError(400, 'Choose a rating from 1 to 5 stars.');
  const text = clean(ctx.body.text, 600);
  if (text.length < 10) throw httpError(400, 'Please write a few words about the course.');
  if (db.reviews.some(r => r.courseId === course.id && r.userId === user.id)) throw httpError(400, 'You have already reviewed this course.');
  db.reviews.push({ id: uid(8), courseId: course.id, userId: user.id, name: user.name.split(' ')[0] + (user.name.split(' ')[1] ? ' ' + user.name.split(' ')[1][0] + '.' : ''), rating, text, status: 'pending', createdAt: now() });
  save();
  json(ctx.res, 201, { ok: true, message: 'Thank you. Your review will appear once our team has checked it.' });
});
route('GET', '/api/staff/reviews', async ctx => {
  requireStaff(ctx);
  json(ctx.res, 200, { reviews: db.reviews.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(r => ({ ...r, courseTitle: (db.courses.find(c => c.id === r.courseId) || {}).title || '' })) });
});
route('PATCH', '/api/staff/reviews/:id', async ctx => {
  requireStaff(ctx);
  const r = db.reviews.find(x => x.id === ctx.params.id);
  if (!r) throw httpError(404, 'Review not found');
  if (!['approved', 'rejected', 'pending'].includes(ctx.body.status)) throw httpError(400, 'Invalid status.');
  r.status = ctx.body.status; save(); json(ctx.res, 200, { ok: true });
});
route('DELETE', '/api/staff/reviews/:id', async ctx => {
  requireStaff(ctx);
  db.reviews = db.reviews.filter(x => x.id !== ctx.params.id); save(); json(ctx.res, 200, { ok: true });
});

/* ============ Certificates ============ */
function courseProgress(user, course) {
  const lessonIds = course.lessons.map(l => l.id);
  const done = new Set(course.lessons.filter(l => validLessonCompletion(user, course, l)).map(l => l.id));
  const lessonsDone = lessonIds.filter(id => done.has(id)).length;
  const graded = db.assignments.filter(a => a.courseId === course.id).map(a => {
    const s = db.submissions.find(x => x.assignmentId === a.id && x.userId === user.id);
    return { a, s, passed: !!s && s.marks != null && (s.marks / a.maxMarks) >= 0.5 };
  });
  const missing = [];
  if (lessonsDone < lessonIds.length) missing.push((lessonIds.length - lessonsDone) + ' lesson(s) still to finish');
  graded.forEach(g => {
    if (!g.s) missing.push('Submit "' + g.a.title + '"');
    else if (g.s.marks == null) missing.push('Waiting for marks: "' + g.a.title + '"');
    else if (!g.passed) missing.push('Reach 50% or more in "' + g.a.title + '"');
  });
  const complete = lessonIds.length > 0 && missing.length === 0;
  return { complete, lessonsDone, lessonsTotal: lessonIds.length, missing };
}
function ensureCertificates() { /* certificates are issued only after the team approves a request */ }
route('GET', '/api/me/certificates', async ctx => {
  const user = requireUser(ctx);
  const progress = db.courses.filter(c => courseAccess(user, c)).map(c => Object.assign({ courseId: c.id, courseTitle: c.title }, courseProgress(user, c)));
  const requests = db.certRequests.filter(r => r.userId === user.id).map(r => ({ id: r.id, courseId: r.courseId, status: r.status, reason: r.reason || '', createdAt: r.createdAt }));
  json(ctx.res, 200, { certificates: db.certificates.filter(c => c.userId === user.id).sort((a, b) => b.issuedAt.localeCompare(a.issuedAt)), progress, requests });
});
route('GET', '/api/certificates/verify', async ctx => {
  const code = clean(ctx.query.get('code'), 40).toUpperCase();
  const c = code && db.certificates.find(x => x.code === code);
  json(ctx.res, 200, c ? { valid: true, code: c.code, studentName: c.studentName, courseTitle: c.courseTitle, issuedAt: c.issuedAt } : { valid: false });
});
route('GET', '/api/staff/certificates', async ctx => {
  requireStaff(ctx);
  json(ctx.res, 200, { certificates: db.certificates.slice().sort((a, b) => b.issuedAt.localeCompare(a.issuedAt)) });
});

/* ============ Certificate as a PDF ============ */
/* Recordings library: late registrants can watch every recorded class of a course they are enrolled in, until the replay window closes */
/* ============ Live classes: check-in and reminders ============ */
route('POST', '/api/sessions/:id/attend', async ctx => {
  const user = requireUser(ctx);
  const s = db.sessions.find(x => x.id === ctx.params.id);
  if (!s) throw httpError(404, 'Class not found');
  const course = db.courses.find(c => c.id === s.courseId);
  if (!course || !courseAccess(user, course)) throw httpError(403, 'Enrol in this course to check in.');
  const t = sessionTiming(s, user);
  if (!(t.joinOpen || t.liveOpen)) throw httpError(400, 'Check-in opens 15 minutes before the class starts.');
  if (!db.attendance.some(a => a.sessionId === s.id && a.userId === user.id)) {
    db.attendance.push({ id: uid(8), sessionId: s.id, userId: user.id, at: now(), how: 'live' }); save();
  }
  json(ctx.res, 200, { ok: true, attended: true });
});
/* Release the Zoom link only after a fresh enrollment and join-window check.
   Zoom Basic still relies on Waiting Room/manual identity verification. */
route('GET', '/api/sessions/:id/join', async ctx => {
  const user = requireUser(ctx);
  const s = db.sessions.find(x => x.id === ctx.params.id);
  if (!s) throw httpError(404, 'Class not found');
  const course = db.courses.find(c => c.id === s.courseId);
  if (!course || !courseAccess(user, course)) throw httpError(403, 'Paid course enrollment is required.');
  if (!user.zoomName || !String(user.zoomName).trim()) throw httpError(403, 'Register your Zoom display name in My Courses before joining the live class.');
  if (!s.joinUrl || !/^https:\/\/(?:[a-z0-9-]+\.)?zoom\.us\//i.test(s.joinUrl)) throw httpError(400, 'A valid Zoom meeting link has not been configured.');
  if (s.status === 'ended' || !sessionTiming(s, user).joinOpen) throw httpError(403, 'The Zoom classroom is not open yet.');
  ctx.res.setHeader('Cache-Control', 'no-store');
  json(ctx.res, 200, { url: s.joinUrl });
});
/* A student who missed the live class opens the recording: that counts as doing the class */
route('POST', '/api/sessions/:id/watched', async ctx => {
  const user = requireUser(ctx);
  const s = db.sessions.find(x => x.id === ctx.params.id);
  if (!s) throw httpError(404, 'Class not found');
  const course = db.courses.find(c => c.id === s.courseId);
  if (!course || !courseAccess(user, course)) throw httpError(403, 'Enrol in this course to watch the recording.');
  if (!(s.r2RecordingKey || s.recordingUrl) || !replayOpen(s)) throw httpError(400, 'The recording is not available yet.');
  if (!sessionEnded(s)) throw httpError(400, 'The recording opens once the live class has ended.');
  if (!db.attendance.some(a => a.sessionId === s.id && a.userId === user.id)) {
    db.attendance.push({ id: uid(8), sessionId: s.id, userId: user.id, at: now(), how: 'recording' }); save();
  }
  json(ctx.res, 200, { ok: true, message: 'Recording access verified.' });
});
route('GET', '/api/staff/sessions/:id/attendance', async ctx => {
  requireStaff(ctx);
  json(ctx.res, 200, { count: db.attendance.filter(a => a.sessionId === ctx.params.id).length,
    students: db.attendance.filter(a => a.sessionId === ctx.params.id).map(a => (db.users.find(u => u.id === a.userId) || {}).name || '') });
});

/* ============ Lesson notes (private to each student) ============ */
route('PUT', '/api/lessons/:id/note', async ctx => {
  const user = requireUser(ctx);
  const entry = findLesson(ctx.params.id);
  if (!entry || !courseAccess(user, entry.course)) throw httpError(403, 'Enrol in this course to take notes.');
  const text = clean(ctx.body.text, 4000);
  let n = db.notes.find(x => x.userId === user.id && x.lessonId === entry.lesson.id);
  if (!n) { n = { id: uid(8), userId: user.id, lessonId: entry.lesson.id, text: '', updatedAt: now() }; db.notes.push(n); }
  n.text = text; n.updatedAt = now();
  save(); json(ctx.res, 200, { ok: true, savedAt: n.updatedAt });
});
/* Staff-only R2 diagnostic: checks connectivity and bucket authorization without exposing credentials. */
route('GET', '/api/staff/r2-diagnostics', async ctx => {
  requireStaff(ctx);
  if (!r2Ready()) return json(ctx.res, 200, { configured: false, serverReachable: false, issue: 'Missing one or more R2 environment variables in Vercel.' });
  try {
    await r2().send(new HeadBucketCommand({ Bucket: R2_BUCKET }));
    json(ctx.res, 200, { configured: true, serverReachable: true, issue: null });
  } catch (e) {
    const status = e?.$metadata?.httpStatusCode || null;
    const name = String(e?.name || 'UnknownError').slice(0, 60);
    const code = String(e?.code || e?.cause?.code || '').slice(0, 50);
    // Avoid leaking S3 signed URLs, keys, or credential values in diagnostics.
    const issue = status === 403 ? 'R2 rejected bucket access (403). Check token permissions and bucket scope.'
      : status === 404 ? 'R2 bucket not found (404). Check bucket name and account ID.'
      : code === 'ENOTFOUND' ? 'R2 hostname could not be resolved from Vercel (ENOTFOUND).'
      : code === 'ETIMEDOUT' || code === 'ECONNRESET' ? 'Vercel network connection to R2 failed (' + code + ').'
      : 'R2 request failed: ' + name + (code ? ' [' + code + ']' : '') + (status ? ' HTTP ' + status : '') + '.';
    json(ctx.res, 200, { configured: true, serverReachable: false, status, issue });
  }
});
/* R2 direct browser uploads: MP4 bytes go to private R2, never through the app's JSON request body. */
route('POST', '/api/staff/sessions/:id/r2-upload', async ctx => {
  requireStaff(ctx);
  const s = db.sessions.find(x => x.id === ctx.params.id);
  if (!s) throw httpError(404, 'Class not found.');
  const size = Number(ctx.body.size);
  if (!Number.isSafeInteger(size) || size < 1 || size > 2 * 1024 ** 3) throw httpError(400, 'MP4 must be smaller than 2 GB.');
  if (!/\.mp4$/i.test(String(ctx.body.filename || ''))) throw httpError(400, 'Choose an MP4 video.');
  const key = `recordings/${s.id}/${crypto.randomUUID()}.mp4`;
  const url = await getSignedUrl(r2(), new PutObjectCommand({ Bucket: R2_BUCKET, Key: key, ContentType: 'video/mp4' }), { expiresIn: 600 });
  json(ctx.res, 200, { url, key, contentType: 'video/mp4', maxBytes: 2 * 1024 ** 3 });
});
route('POST', '/api/staff/sessions/:id/r2-publish', async ctx => {
  requireStaff(ctx);
  const s = db.sessions.find(x => x.id === ctx.params.id);
  if (!s) throw httpError(404, 'Class not found.');
  const key = String(ctx.body.key || '');
  if (!key.startsWith(`recordings/${s.id}/`) || !/^recordings\/[^/]+\/[0-9a-f-]{36}\.mp4$/.test(key)) throw httpError(400, 'Invalid upload identifier.');
  const head = await r2().send(new HeadObjectCommand({ Bucket: R2_BUCKET, Key: key }));
  if (!head.ContentLength || head.ContentLength > 2 * 1024 ** 3 || head.ContentType !== 'video/mp4') throw httpError(400, 'Uploaded video could not be verified.');
  s.r2RecordingKey = key;
  s.recordingUrl = ''; // remove old YouTube recording URL; private R2 takes precedence
  s.recordingPublishedAt = now();
  save();
  json(ctx.res, 200, { ok: true, recordingAvailable: true });
});
route('GET', '/api/me/recordings', async ctx => {
  const user = requireUser(ctx);
  const sessions = db.sessions.filter(s => {
    const course = db.courses.find(c => c.id === s.courseId);
    return course && courseAccess(user, course);
  }).sort((a, b) => (b.startsAt || '').localeCompare(a.startsAt || ''));
  json(ctx.res, 200, { recordings: sessions.map(s => {
    const course = db.courses.find(c => c.id === s.courseId) || {};
    const open = replayOpen(s);
    const status = !(s.r2RecordingKey || s.recordingUrl) ? (s.startsAt && new Date(s.startsAt).getTime() > Date.now() ? 'upcoming' : 'processing')
      : (open && sessionEnded(s) ? 'available' : open ? 'processing' : 'expired');
    return { id: s.id, courseId: s.courseId, courseTitle: course.title || '', title: s.title || 'Live class', startsAt: s.startsAt || null,
      status, recordingAvailable: open && sessionEnded(s), replayUntil: replayUntilFor(s) };
  }) });
});
// Playback is issued only after a fresh authenticated enrollment and expiry check.
route('GET', '/api/sessions/:id/playback', async ctx => {
  const user = requireUser(ctx);
  const s = db.sessions.find(x => x.id === ctx.params.id);
  if (!s) throw httpError(404, 'Class not found');
  if (!canSeeCourse(user, s.courseId)) throw httpError(403, 'You must enrol in this course to watch.');
  const type = ctx.query.get('type') === 'recording' ? 'recording' : 'live';
  if (type === 'recording') {
    if (s.status !== 'ended' || !(s.r2RecordingKey || s.recordingUrl) || !replayOpen(s)) throw httpError(403, 'Recording is not available.');
  } else if (s.status !== 'live' || !sessionTiming(s, user).liveOpen) {
    throw httpError(403, 'Live playback is not available yet.');
  }
  if (type === 'recording' && s.r2RecordingKey) {
    const videoUrl = await getSignedUrl(r2(), new GetObjectCommand({ Bucket: R2_BUCKET, Key: s.r2RecordingKey }), { expiresIn: 120 });
    ctx.res.setHeader('Cache-Control', 'private, no-store');
    return json(ctx.res, 200, { videoUrl, title: s.title, type, format: 'mp4', expiresIn: 120 });
  }
  const embedUrl = safeYouTubeEmbed(type === 'recording' ? s.recordingUrl : s.youtubeUrl);
  if (!embedUrl) throw httpError(400, 'A valid YouTube video is not configured.');
  ctx.res.setHeader('Cache-Control', 'private, no-store');
  json(ctx.res, 200, { embedUrl, title: s.title, type });
});
route('GET', '/api/me/certificates/:code/pdf', async ctx => {
  const user = requireUser(ctx);
  const c = db.certificates.find(x => x.code === ctx.params.code);
  if (!c || (c.userId !== user.id && !isStaff(user))) throw httpError(404, 'Certificate not found');
  const W = 842, centre = (t, size, font, y) => `BT /${font} ${size} Tf ${Math.max(40, (W - pdfText(t).length * size * 0.5) / 2).toFixed(1)} ${y} Td (${pdfText(t)}) Tj ET`;
  const date = new Date(c.issuedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const content = [
    '0.88 0.66 0 RG 8 w 28 28 786 539 re S', '0.88 0.66 0 RG 1.5 w 40 40 762 515 re S',
    centre('DEBONE DIGITAL ACADEMY', 16, 'F2', 500), centre('CERTIFICATE OF COMPLETION', 12, 'F1', 468),
    centre('This certifies that', 13, 'F1', 400), centre(c.studentName, 34, 'F2', 350),
    centre('has successfully completed', 13, 'F1', 300), centre(c.courseTitle, 22, 'F2', 255),
    centre('Issued ' + date, 11, 'F1', 150), centre('Verification code: ' + c.code, 11, 'F1', 125),
    centre('Verify at ' + PUBLIC_URL + '/certificate.html', 10, 'F1', 100)
  ].join('\n');
  const pdf = makePdf(content);
  ctx.res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="DEBONE-certificate-' + c.code + '.pdf"', 'Cache-Control': 'no-store' });
  ctx.res.end(pdf);
});

/* ============ Bank transfer orders: pay, upload proof, admin approves ============ */
// A student uses their own order. A studio client (no account) may use the order of their booking, with the booking token.
function orderFor(ctx, id) {
  const user = ctx.user;
  const o = db.orders.find(x => x.id === id);
  if (!o) throw httpError(404, 'Order not found');
  if (user && o.userId === user.id) return o;
  if (o.kind === 'deposit') {
    const bk = db.bookings.find(b => b.id === o.bookingId);
    const token = clean(ctx.query.get('token') || (ctx.body && ctx.body.token), 40);
    if (bk && token && bk.token === token) return o;
  }
  throw httpError(user ? 404 : 401, user ? 'Order not found' : 'Please log in.');
}
route('GET', '/api/orders/:id', async ctx => {
  const o = orderFor(ctx, ctx.params.id);
  json(ctx.res, 200, { order: orderView(o) });
});
route('POST', '/api/orders/:id/transfer-made', async ctx => {
  const o = orderFor(ctx, ctx.params.id);
  if (!['awaiting_transfer', 'rejected'].includes(o.status)) throw httpError(400, 'This order is already waiting for review or approved.');
  o.status = 'awaiting_proof'; o.updatedAt = now(); save();
  json(ctx.res, 200, { order: orderView(o) });
});
route('POST', '/api/orders/:id/proof', async ctx => {
  const o = orderFor(ctx, ctx.params.id);
  if (!['awaiting_transfer', 'awaiting_proof', 'rejected'].includes(o.status)) throw httpError(400, 'Proof is not needed for this order.');
  const m = /^data:(image\/jpeg|image\/png|image\/webp|application\/pdf);base64,([A-Za-z0-9+\/=]+)$/.exec(String(ctx.body.dataUrl || ''));
  if (!m) throw httpError(400, 'Upload a photo (JPG, PNG or WebP) or a PDF of your receipt.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 3 * 1024 * 1024) throw httpError(413, 'The receipt is larger than 3 MB. Please upload a smaller photo or PDF.');
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }[m[1]];
  await store.putFile('proofs/' + o.id + '.' + ext, buf, m[1]);
  o.proof = { file: o.id + '.' + ext, mime: m[1], name: clean(ctx.body.name, 120) || ('receipt.' + ext), uploadedAt: now() };
  o.status = 'proof_uploaded'; o.updatedAt = now(); save();
  json(ctx.res, 200, { order: orderView(o), message: 'Thank you. Your receipt has been sent to our team. We will confirm it and open your course.' });
});
route('GET', '/api/me/orders', async ctx => {
  const user = requireUser(ctx);
  json(ctx.res, 200, { orders: db.orders.filter(o => o.userId === user.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(orderView) });
});
route('GET', '/api/me/orders/:id', async ctx => {
  const user = requireUser(ctx);
  const o = db.orders.find(x => x.id === ctx.params.id && x.userId === user.id);
  if (!o) throw httpError(404, 'Order not found');
  json(ctx.res, 200, { order: orderView(o) });
});
route('GET', '/api/staff/orders', async ctx => {
  requireStaff(ctx);
  const f = clean(ctx.query.get('status'), 30);
  const list = db.orders.filter(o => !f || o.status === f).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  json(ctx.res, 200, { orders: list.map(o => Object.assign(orderView(o), { hasProof: !!o.proof, proofName: o.proof ? o.proof.name : '', proofMime: o.proof ? o.proof.mime : '' })) });
});
route('GET', '/api/staff/orders/:id/proof', async ctx => {
  requireStaff(ctx);
  const o = db.orders.find(x => x.id === ctx.params.id);
  if (!o || !o.proof) throw httpError(404, 'No receipt uploaded');
  const fileData = await store.getFile('proofs/' + o.proof.file);
  if (!fileData) throw httpError(404, 'Receipt file missing');
  ctx.res.writeHead(200, { 'Content-Type': o.proof.mime, 'Cache-Control': 'no-store', 'Content-Disposition': 'inline; filename="' + o.proof.file + '"' });
  ctx.res.end(fileData);
});
route('PATCH', '/api/staff/orders/:id', async ctx => {
  requireStaff(ctx, true);
  const o = db.orders.find(x => x.id === ctx.params.id);
  if (!o) throw httpError(404, 'Order not found');
  if (o.status !== 'proof_uploaded') throw httpError(400, 'This order is not waiting for approval.');
  if (ctx.body.status === 'approved') {
    approveOrder(o); save();
    if (o.userId && !o.planId) notify(o.userId, 'Payment confirmed', o.kind === 'product' ? 'Your transfer has been confirmed. Your file is ready in Downloads.' : 'Your transfer has been confirmed. Your course, product or bundle is now open.', o.kind === 'product' ? '#downloads' : '#courses', { kind: 'payment' });
    return json(ctx.res, 200, { ok: true, status: 'approved' });
  }
  if (ctx.body.status === 'rejected') {
    const reason = clean(ctx.body.reason, 400);
    if (reason.length < 5) throw httpError(400, 'Tell the student briefly why the receipt was rejected.');
    o.status = 'rejected'; o.rejectReason = reason; o.updatedAt = now(); save();
    if (o.userId) notify(o.userId, 'Receipt needs attention', reason + ' Please upload a clear receipt again.', '#payments', { kind: 'update' });
    return json(ctx.res, 200, { ok: true, status: 'rejected' });
  }
  throw httpError(400, 'Choose approved or rejected.');
});

/* ============ Digital products store and downloads ============ */
/* The PDF of a digital product is uploaded by the admin and kept in DEBONE's own private storage (Supabase Storage or the
   server's disk). Students never receive a link to it: the server checks their purchase and streams the file itself. */
const PDF_MAX_BYTES = 25 * 1024 * 1024;        // largest PDF an admin can upload
const PDF_PART_MAX = 3.5 * 1024 * 1024;        // one upload piece (Vercel allows 4.5 MB per request)
const hasStoredFile = p => !!(p && p.file && p.file.key);
const hasDigitalFile = p => hasStoredFile(p) || !!(p && p.fileUrl);   // fileUrl = an older outside link, still served through the server
function productPublic(p) {
  return { id: p.id, title: p.title, author: p.author || '', description: p.description || '', category: p.category || '',
    price: p.price, pages: p.pages || null, formats: p.formats || '', toc: p.toc || [], previewUrl: p.previewUrl || '',
    image: p.imageData ? `/api/store/${p.id}/image?v=${encodeURIComponent(p.updatedAt)}` : null, hasImage: !!p.imageData };
}
function productStaffView(p) {
  return Object.assign(productPublic(p), {
    active: p.active, sales: db.purchases.filter(x => x.productId === p.id).length,
    hasFile: hasStoredFile(p), legacyLink: !hasStoredFile(p) && !!p.fileUrl,
    fileName: hasStoredFile(p) ? p.file.name : '', fileSize: hasStoredFile(p) ? p.file.size : 0, fileUploadedAt: hasStoredFile(p) ? p.file.uploadedAt : null });
}
function productInputDigital(b) {
  const title = clean(b.title, 120);
  if (title.length < 3) throw httpError(400, 'Give the product a title.');
  const price = Math.max(0, Math.round(Number(b.price) || 0));
  const previewUrl = clean(b.previewUrl, 500);
  if (previewUrl && !/^https?:\/\//i.test(previewUrl)) throw httpError(400, 'The preview link must start with http:// or https://');
  const toc = (Array.isArray(b.toc) ? b.toc : String(b.toc || '').split('\n')).map(x => clean(x, 160)).filter(Boolean).slice(0, 40);
  return { title, author: clean(b.author, 120), description: clean(b.description, 2000), category: clean(b.category, 60),
    price, pages: b.pages ? Math.max(1, Math.round(Number(b.pages))) : null, formats: clean(b.formats, 60), toc, previewUrl,
    active: b.active !== false && b.active !== 'false' };
}
route('GET', '/api/store', async ctx => {
  json(ctx.res, 200, { products: db.digitalProducts.filter(p => p.active).map(p => Object.assign(productPublic(p), { ready: hasDigitalFile(p) })) });
});
route('GET', '/api/store/:id', async ctx => {
  const p = db.digitalProducts.find(x => x.id === ctx.params.id && x.active);
  if (!p) throw httpError(404, 'Product not found');
  const owned = ctx.user ? db.purchases.some(x => x.userId === ctx.user.id && x.productId === p.id) : false;
  json(ctx.res, 200, { product: Object.assign(productPublic(p), { ready: hasDigitalFile(p) }), owned });
});
route('GET', '/api/store/:id/image', async ctx => {
  const p = db.digitalProducts.find(x => x.id === ctx.params.id);
  if (!p || !p.imageData) throw httpError(404, 'No image');
  ctx.res.writeHead(200, { 'Content-Type': p.imageData.mime, 'Cache-Control': 'no-cache' });
  ctx.res.end(Buffer.from(p.imageData.b64, 'base64'));
});
route('POST', '/api/store/:id/buy', async ctx => {
  const user = requireUser(ctx);
  const p = db.digitalProducts.find(x => x.id === ctx.params.id && x.active);
  if (!p) throw httpError(404, 'Product not found');
  if (!hasDigitalFile(p)) throw httpError(400, 'This product is not ready to buy yet.');
  if (db.purchases.some(x => x.userId === user.id && x.productId === p.id)) return json(ctx.res, 200, { alreadyOwned: true });
  if (p.price === 0) {
    db.purchases.push({ id: uid(8), userId: user.id, productId: p.id, reference: 'FREE-' + uid(4), createdAt: now(), downloads: 0, expiresAt: new Date(Date.now() + cfg('downloadDays') * 86400000).toISOString() });
    save(); return json(ctx.res, 200, { free: true });
  }
  return json(ctx.res, 200, { order: orderView(createOrder(user, { kind: 'product', productId: p.id, amountNaira: p.price })) });
});
route('GET', '/api/me/downloads', async ctx => {
  const user = requireUser(ctx);
  const limit = cfg('downloadLimit');
  json(ctx.res, 200, { limit, downloads: db.purchases.filter(x => x.userId === user.id).map(x => {
    const p = db.digitalProducts.find(y => y.id === x.productId) || {};
    const expired = new Date(x.expiresAt).getTime() < Date.now();
    return { id: x.id, title: p.title || 'Product', author: p.author || '', formats: p.formats || '', purchasedAt: x.createdAt,
      expiresAt: x.expiresAt, downloadsUsed: x.downloads || 0, downloadsLeft: Math.max(0, limit - (x.downloads || 0)),
      available: !expired && (x.downloads || 0) < limit && hasDigitalFile(p), reason: expired ? 'expired' : (x.downloads || 0) >= limit ? 'limit' : (!hasDigitalFile(p) ? 'not ready' : '') };
  }) });
});
/* An older product may still carry an outside (for example Google Drive) link. The server fetches it itself, so the student never sees the address. */
async function fetchLegacyFile(link) {
  let url = String(link);
  const g = url.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:[^#]*&)?id=)([\w-]{10,})/i) || url.match(/docs\.google\.com\/\w+\/d\/([\w-]{10,})/i);
  if (g) url = 'https://drive.google.com/uc?export=download&id=' + g[1];
  const unavailable = httpError(502, 'This file is being moved to our own secure storage. Please contact us and we will send it to you right away.');
  let r;
  try { r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20000) }); } catch (e) { throw unavailable; }
  const type = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!r.ok || !type || type === 'text/html') throw unavailable;
  if (Number(r.headers.get('content-length')) > PDF_MAX_BYTES) throw unavailable;
  const data = Buffer.from(await r.arrayBuffer());
  if (!data.length || data.length > PDF_MAX_BYTES) throw unavailable;
  if (data.subarray(0, 1024).indexOf('%PDF-') !== -1) return { data, mime: 'application/pdf', ext: 'pdf' };
  const ext = { 'application/zip': 'zip', 'application/epub+zip': 'epub', 'application/x-zip-compressed': 'zip' }[type] || 'bin';
  return { data, mime: type, ext };
}
route('GET', '/api/downloads/:id', async ctx => {
  const user = requireUser(ctx);
  if (limited('dl:' + user.id, 12)) throw httpError(429, 'Too many download attempts. Please wait a minute and try again.');
  const x = db.purchases.find(y => y.id === ctx.params.id && y.userId === user.id);
  if (!x) throw httpError(404, 'Download not found');
  const p = db.digitalProducts.find(y => y.id === x.productId);
  if (!p || !hasDigitalFile(p)) throw httpError(404, 'This file is not available yet. Please contact us.');
  if (new Date(x.expiresAt).getTime() < Date.now()) throw httpError(403, 'This download has expired. Please contact us to renew it.');
  if ((x.downloads || 0) >= cfg('downloadLimit')) throw httpError(403, 'You have used all your downloads for this product. Please contact us.');
  let data, mime = 'application/pdf', ext = 'pdf';
  if (hasStoredFile(p)) {
    data = await store.getFile(p.file.key);
    if (!data) throw httpError(404, 'We could not find this file on our server. Please contact us and we will fix it right away.');
  } else {
    ({ data, mime, ext } = await fetchLegacyFile(p.fileUrl));
  }
  // The download is counted only once the file is ready to be sent
  x.downloads = (x.downloads || 0) + 1; save();
  const nice = String(p.title || 'download').replace(/[^\w .()&-]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'download';
  const headers = {
    'Content-Type': mime,
    'Content-Disposition': `attachment; filename="${nice}.${ext}"; filename*=UTF-8''${encodeURIComponent(nice)}.${ext}`,
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex'
  };
  // Small files carry a length so the browser can show progress; bigger ones on Vercel stream without it
  if (data.length <= 4 * 1024 * 1024 || !ON_VERCEL) headers['Content-Length'] = data.length;
  await ctx.res.streamBuffer(200, headers, data);
});
route('GET', '/api/staff/products', async ctx => {
  requireStaff(ctx, true);
  json(ctx.res, 200, { products: db.digitalProducts.map(productStaffView), maxPdfMb: Math.round(PDF_MAX_BYTES / 1048576), partBytes: 3 * 1024 * 1024 });
});
route('POST', '/api/staff/products/digital', async ctx => {
  requireStaff(ctx, true);
  const p = Object.assign({ id: uid(8), createdAt: now(), updatedAt: now(), imageData: null, file: null, fileUrl: '' }, productInputDigital(ctx.body));
  if (ctx.body.data) p.imageData = validImage(ctx.body.data);
  db.digitalProducts.push(p); save();
  json(ctx.res, 201, { ok: true, id: p.id });
});
route('PATCH', '/api/staff/products/digital/:id', async ctx => {
  requireStaff(ctx, true);
  const p = db.digitalProducts.find(x => x.id === ctx.params.id);
  if (!p) throw httpError(404, 'Product not found');
  Object.assign(p, productInputDigital(ctx.body), { updatedAt: now() });
  if (ctx.body.data) p.imageData = validImage(ctx.body.data);
  save(); json(ctx.res, 200, { ok: true });
});
route('DELETE', '/api/staff/products/digital/:id', async ctx => {
  requireStaff(ctx, true);
  const p = db.digitalProducts.find(x => x.id === ctx.params.id);
  if (p && hasStoredFile(p)) store.deleteFiles([p.file.key]).catch(() => {});
  db.digitalProducts = db.digitalProducts.filter(x => x.id !== ctx.params.id); save(); json(ctx.res, 200, { ok: true });
});
/* PDF upload. The browser sends the file in pieces of about 3 MB (raw bytes). The last piece joins them and saves the PDF. */
async function savePdf(ctx, p, buf, name) {
  if (buf.length > PDF_MAX_BYTES) throw httpError(413, 'That PDF is larger than ' + Math.round(PDF_MAX_BYTES / 1048576) + ' MB. Please compress it and try again.');
  if (buf.subarray(0, 1024).indexOf('%PDF-') === -1) throw httpError(400, 'That file is not a PDF. Please choose a .pdf file.');
  const key = 'digital/' + p.id + '/' + uid(8) + '.pdf';
  await store.putFile(key, buf, 'application/pdf');
  const old = hasStoredFile(p) ? p.file.key : null;
  p.file = { key, name: clean(name, 160).replace(/[\\/]/g, '') || (slugify(p.title) + '.pdf'), size: buf.length, mime: 'application/pdf', uploadedAt: now() };
  p.fileUrl = '';   // the older outside link is replaced by the uploaded PDF
  p.updatedAt = now(); save();
  if (old && old !== key) store.deleteFiles([old]).catch(() => {});
  json(ctx.res, 200, { ok: true, product: productStaffView(p) });
}
route('POST', '/api/staff/digital-files/:id/chunk', async ctx => {
  requireStaff(ctx, true);
  const p = db.digitalProducts.find(x => x.id === ctx.params.id);
  if (!p) throw httpError(404, 'Product not found');
  const uploadId = String(ctx.query.get('upload') || ''), index = Number(ctx.query.get('index')), total = Number(ctx.query.get('total'));
  if (!/^[a-f0-9]{16,40}$/.test(uploadId) || !Number.isInteger(index) || !Number.isInteger(total) || total < 1 || total > 12 || index < 0 || index >= total) throw httpError(400, 'That upload request is not valid.');
  const buf = await readBody(ctx.req, PDF_PART_MAX);
  if (!buf.length) throw httpError(400, 'The upload was empty. Please choose the file again.');
  const name = ctx.query.get('name') || '';
  if (total === 1) return savePdf(ctx, p, buf, name);
  const part = i => 'digital-tmp/' + p.id + '/' + uploadId + '/' + i;
  await store.putFile(part(index), buf, 'application/octet-stream');
  if (index < total - 1) return json(ctx.res, 200, { ok: true, received: index + 1, total });
  const parts = [];
  for (let i = 0; i < total - 1; i++) {
    const got = await store.getFile(part(i));
    if (!got) throw httpError(400, 'Part of the upload went missing. Please upload the file again.');
    parts.push(got);
  }
  parts.push(buf);
  const whole = Buffer.concat(parts);
  store.deleteFiles(parts.map((_, i) => part(i))).catch(() => {});
  return savePdf(ctx, p, whole, name);
});
route('DELETE', '/api/staff/products/digital/:id/file', async ctx => {
  requireStaff(ctx, true);
  const p = db.digitalProducts.find(x => x.id === ctx.params.id);
  if (!p) throw httpError(404, 'Product not found');
  if (hasStoredFile(p)) store.deleteFiles([p.file.key]).catch(() => {});
  p.file = null; p.fileUrl = ''; p.updatedAt = now(); save();
  json(ctx.res, 200, { ok: true, product: productStaffView(p) });
});
route('GET', '/api/staff/purchases', async ctx => {
  requireStaff(ctx, true);
  json(ctx.res, 200, { purchases: db.purchases.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(x => ({
    id: x.id, productTitle: (db.digitalProducts.find(p => p.id === x.productId) || {}).title || '', buyer: (db.users.find(u => u.id === x.userId) || {}).email || '',
    downloads: x.downloads || 0, expiresAt: x.expiresAt, createdAt: x.createdAt })) });
});

/* ============ Course bundles ============ */
function bundleView(b) {
  const courses = (b.courseIds || []).map(id => db.courses.find(c => c.id === id)).filter(Boolean);
  const courseTotal = courses.reduce((t, c) => t + (c.price || 0), 0);
  // The crossed-out "normal price". If admin typed one it is used until the offer end date passes; otherwise the courses' own prices added together.
  const manual = Number(b.originalPrice) > b.price ? Number(b.originalPrice) : 0;
  let offerEndsAt = null, offerOver = false;
  if (b.offerEnds) { offerEndsAt = new Date(b.offerEnds + 'T23:59:59').toISOString(); offerOver = new Date(offerEndsAt).getTime() < Date.now(); }
  const value = manual ? (offerOver ? b.price : manual) : courseTotal;
  return { id: b.id, title: b.title, description: b.description || '', price: b.price, active: b.active !== false,
    comingSoon: !!b.comingSoon, originalPrice: manual || 0, offerEnds: b.offerEnds || null, offerEndsAt: manual && !offerOver ? offerEndsAt : null, courseTotal,
    waitlistCount: (db.waitlist || []).filter(w => w.bundleId === b.id).length,
    hasImage: !!b.image, imageV: b.image ? b.image.length % 100000 : 0, value, savings: Math.max(0, value - b.price), savingsPercent: value > b.price ? Math.round(((value - b.price) / value) * 100) : 0,
    students: db.enrollments.filter(e => e.status === 'active' && (b.courseIds || []).includes(e.courseId)).length,
    courses: courses.map(c => ({ id: c.id, title: c.title, comingSoon: !!c.comingSoon, price: c.price || 0, startDate: c.startDate || null, schedule: c.schedule || null, instructor: c.instructor || null, lessons: (c.lessons || []).length })) };
}
function bundleInput(b) {
  const title = clean(b.title, 120);
  if (title.length < 3) throw httpError(400, 'Give the bundle a title.');
  const ids = (Array.isArray(b.courseIds) ? b.courseIds : []).map(String);
  if (ids.length < 2) throw httpError(400, 'A bundle needs at least two courses.');
  const courses = ids.map(id => db.courses.find(c => c.id === id));
  if (courses.some(c => !c)) throw httpError(400, 'One of the chosen courses does not exist.');
  const comingSoon = b.comingSoon === true || b.comingSoon === 'true';
  if (!comingSoon && courses.some(c => c.comingSoon)) throw httpError(400, 'A course in this bundle is still coming soon. Set the bundle to "Coming soon" too, or choose open courses only.');
  for (let i = 0; i < courses.length; i++) for (let j = i + 1; j < courses.length; j++) {
    const a = courses[i], c2 = courses[j];
    if (a.startDate && a.startDate === c2.startDate && a.schedule && a.schedule === c2.schedule)
      throw httpError(400, `${a.title} and ${c2.title} are scheduled at the same time. Change one schedule so students can attend both.`);
  }
  const price = Math.max(0, Math.round(Number(b.price) || 0));
  if (!price) throw httpError(400, 'Set the bundle price in naira.');
  const originalPrice = Math.max(0, Math.round(Number(b.originalPrice) || 0));
  if (originalPrice && originalPrice <= price) throw httpError(400, 'The normal (crossed-out) price must be higher than the bundle price.');
  const offerEnds = b.offerEnds ? String(b.offerEnds) : '';
  if (offerEnds && !/^\d{4}-\d{2}-\d{2}$/.test(offerEnds)) throw httpError(400, 'Enter the offer end date as a date.');
  const image = String(b.image || '');
  if (image && !/^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(image)) throw httpError(400, 'Upload a PNG, JPEG or WebP image.');
  if (image.length > 700000) throw httpError(400, 'Bundle image is too large (maximum 500 KB).');
  return { title, image, description: clean(b.description, 1000), price, originalPrice: originalPrice || null, offerEnds: offerEnds || null, comingSoon, courseIds: ids, active: b.active !== false && b.active !== 'false' };
}
// Instalment options for a bundle: every course in it must be paid for before the earliest of them ends
function bundleOffer(b, price) {
  const courses = (b.courseIds || []).map(id => db.courses.find(c => c.id === id)).filter(Boolean);
  if (b.comingSoon || courses.length !== (b.courseIds || []).length) return [];
  return installmentOffer(courses, price);
}
// What this student pays for a bundle today (QR discount and credit for courses already paid)
function bundlePriceFor(user, b) {
  const credit = bundleCredit(user.id, b), qr = qrOffer(user);
  const discounted = qr ? Math.round(b.price * (100 - qr.percent) / 100) : b.price;
  return { credit, price: Math.max(0, discounted - credit.total) };
}
route('GET', '/api/bundles/:id/payment-options', async ctx => {
  const user = requireUser(ctx);
  const b = db.bundles.find(x => x.id === ctx.params.id && x.active !== false);
  if (!b) throw httpError(404, 'Bundle not found');
  const { price } = bundlePriceFor(user, b);
  json(ctx.res, 200, { totalNaira: price, installments: bundleOffer(b, price).map(offerView), rules: { graceDays: cfg('installmentGraceDays'), defaultDays: cfg('installmentDefaultDays') } });
});
// Credit only verified successful individual-course payments, not catalogue prices or pending transfers.
function bundleCredit(userId, b) {
  const owned = (b.courseIds || []).filter(cid => !!enrollmentFor(userId, cid));
  const credits = owned.map(cid => {
    const paid = db.payments.filter(p => p.userId === userId && p.kind === 'course' && p.courseId === cid && p.status === 'success' && !(db.refunds || []).some(r => r.paymentReference === p.reference && ['paid', 'approved', 'processing'].includes(r.status)));
    const amount = paid.reduce((m, p) => Math.max(m, Math.round((Number(p.amountKobo) || 0) / 100)), 0);
    return { courseId: cid, amount };
  });
  const total = credits.reduce((sum, x) => sum + x.amount, 0);
  return { credits, total: Math.min(b.price, total), remaining: Math.max(0, b.price - total) };
}
route('GET', '/api/bundles', async ctx => json(ctx.res, 200, { bundles: db.bundles.filter(b => b.active !== false).map(b => {
  const v = bundleView(b);
  // For a signed-in student: which courses of the bundle they already own
  v.installments = bundleOffer(b, b.price).map(o => ({ count: o.count, first: o.schedule[0].amountNaira, gapDays: o.gapDays }));
  if (ctx.user) { v.courses.forEach(c => { c.owned = !!enrollmentFor(ctx.user.id, c.id); }); v.ownedCount = v.courses.filter(c => c.owned).length; v.owned = v.ownedCount === v.courses.length; v.paymentCredit = bundleCredit(ctx.user.id, b); v.onWaitlist = (db.waitlist || []).some(w => w.bundleId === b.id && w.userId === ctx.user.id); }
  return v;
}) }));
route('POST', '/api/bundles/:id/buy', async ctx => {
  const user = requireUser(ctx);
  const b = db.bundles.find(x => x.id === ctx.params.id && x.active !== false);
  if (!b) throw httpError(404, 'Bundle not found');
  if (b.comingSoon) throw httpError(403, 'This bundle is coming soon. Join the waiting list and we will tell you the moment it opens.');
  if (b.courseIds.every(cid => enrollmentFor(user.id, cid))) return json(ctx.res, 200, { alreadyOwned: true });
  // Courses still being paid for in instalments cannot be swapped into a bundle: finish that plan first
  if (db.plans.some(pl => pl.userId === user.id && pl.status === 'active' && pl.courseIds.some(cid => b.courseIds.includes(cid)))) throw httpError(409, 'You are still paying for one of these courses in installments. Please finish that plan first, then you can buy the bundle.');
  const { credit, price } = bundlePriceFor(user, b);
  if (price === 0) {
    // A fully credited bundle is granted without creating a zero-naira bank transfer.
    const ref = 'DBC-' + uid(6).toUpperCase();
    for (const cid of b.courseIds) if (!enrollmentFor(user.id, cid)) db.enrollments.push({ id: uid(), userId: user.id, courseId: cid, status: 'active', enrolledAt: now(), via: 'bundle-credit', reference: ref, bundleId: b.id });
    db.orders.push({ id: uid(8), reference: ref, userId: user.id, contactEmail: user.email, contactName: user.name, kind: 'bundle', bundleId: b.id, amountNaira: 0, creditApplied: credit.total, status: 'approved', createdAt: now(), updatedAt: now() });
    save(); return json(ctx.res, 200, { alreadyOwned: true, credited: true });
  }
  const want = Number(ctx.body.plan) || 0;
  if (want) {
    const offer = bundleOffer(b, price).find(o => o.count === want);
    if (!offer) throw httpError(400, 'That installment plan is not available for this bundle right now. Please pay in full or choose another option.');
    const plan = createPlan(user, { kind: 'bundle', bundleId: b.id, courseIds: b.courseIds.slice(), title: b.title, totalNaira: price, offer });
    return json(ctx.res, 200, { order: orderView(createOrder(user, { kind: 'bundle', bundleId: b.id, amountNaira: plan.schedule[0].amountNaira, creditApplied: credit.total, planId: plan.id, installmentNo: 1 })) });
  }
  return json(ctx.res, 200, { order: orderView(createOrder(user, { kind: 'bundle', bundleId: b.id, amountNaira: price, creditApplied: credit.total })) });
});
route('GET', '/api/staff/bundles', async ctx => { requireStaff(ctx, true); json(ctx.res, 200, { bundles: db.bundles.map(b => Object.assign(bundleView(b), { courseIds: b.courseIds, sold: db.payments.filter(p => p.status === 'success' && p.bundleId === b.id).length })) }); });
route('GET', '/api/bundles/:id/image', async ctx => {
  const b = db.bundles.find(x => x.id === ctx.params.id);
  const m = b && b.image ? /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(b.image) : null;
  if (!m) throw httpError(404, 'No picture for this bundle.');
  ctx.res.writeHead(200, { 'Content-Type': m[1], 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' });
  ctx.res.end(Buffer.from(m[2], 'base64'));
});
route('POST', '/api/staff/bundles', async ctx => {
  requireStaff(ctx, true);
  const b = Object.assign({ id: uid(8), createdAt: now() }, bundleInput(ctx.body));
  db.bundles.push(b); save(); json(ctx.res, 201, { ok: true, id: b.id });
});
route('PATCH', '/api/staff/bundles/:id', async ctx => {
  requireStaff(ctx, true);
  const b = db.bundles.find(x => x.id === ctx.params.id);
  if (!b) throw httpError(404, 'Bundle not found');
  const input = bundleInput(ctx.body);
  // Keep the current picture unless a new one was sent or it was removed
  if (ctx.body.image === undefined && ctx.body.removeImage !== true) input.image = b.image || '';
  const wasSoon = !!b.comingSoon;
  Object.assign(b, input);
  if (wasSoon && !b.comingSoon) notifyBundleWaitlist(b);
  save(); json(ctx.res, 200, { ok: true });
});
function notifyBundleWaitlist(b) {
  let told = 0;
  (db.waitlist || []).filter(w => w.bundleId === b.id && !w.notifiedAt).forEach(w => {
    w.notifiedAt = now(); told++;
    notify(w.userId, b.title + ' is now open!', 'The bundle you were waiting for has launched. Get it before the offer ends.', '#bundle/' + b.id, { kind: 'update' });
  });
  return told;
}
route('POST', '/api/bundles/:id/waitlist', async ctx => {
  const user = requireUser(ctx);
  const b = db.bundles.find(x => x.id === ctx.params.id && x.active !== false);
  if (!b) throw httpError(404, 'Bundle not found');
  if (!b.comingSoon) throw httpError(400, 'This bundle is already open. You can buy it now.');
  db.waitlist = db.waitlist || [];
  if (!db.waitlist.some(w => w.bundleId === b.id && w.userId === user.id)) {
    db.waitlist.push({ id: uid(6), bundleId: b.id, userId: user.id, name: user.name, email: user.email, phone: user.phone || '', createdAt: now(), notifiedAt: null });
  }
  save(); json(ctx.res, 200, { ok: true, waitlistCount: db.waitlist.filter(w => w.bundleId === b.id).length });
});
route('DELETE', '/api/bundles/:id/waitlist', async ctx => {
  const user = requireUser(ctx);
  db.waitlist = (db.waitlist || []).filter(w => !(w.bundleId === ctx.params.id && w.userId === user.id));
  save(); json(ctx.res, 200, { ok: true });
});
route('POST', '/api/staff/bundles/:id/launch', async ctx => {
  requireStaff(ctx, true);
  const b = db.bundles.find(x => x.id === ctx.params.id);
  if (!b) throw httpError(404, 'Bundle not found');
  const wasSoon = !!b.comingSoon;
  if (b.courseIds.some(cid => (db.courses.find(c => c.id === cid) || {}).comingSoon)) throw httpError(400, 'A course inside this bundle is still marked Coming soon. Launch that course first.');
  b.comingSoon = false;
  const told = wasSoon ? notifyBundleWaitlist(b) : 0;
  save(); json(ctx.res, 200, { ok: true, notified: told });
});
route('DELETE', '/api/staff/bundles/:id', async ctx => {
  requireStaff(ctx, true);
  db.bundles = db.bundles.filter(x => x.id !== ctx.params.id); save(); json(ctx.res, 200, { ok: true });
});

/* ============ Studio bookings, quotes and deposits ============ */
const BOOKING_SERVICES = ['Photography', 'Video coverage', 'Music video production', 'Film and movie production', 'Cinematography', 'Drone coverage', 'Livestreaming', 'Video editing', 'Photo editing', 'Graphic design', 'Event media coverage', 'Website development', 'E-commerce website', 'AI video production', 'AI image creation', 'Social media content', 'Business automation', 'Branding and creative services', 'General enquiry'];
function bookingPublic(b) {
  return { id: b.id, service: b.service, eventDate: b.eventDate, location: b.location, status: b.status,
    quoteAmount: b.quoteAmount || null, depositAmount: b.depositAmount || null, depositPercent: b.depositPercent || null,
    depositPaid: !!b.depositPaidAt, description: b.description || '' };
}
route('POST', '/api/bookings', async ctx => {
  if (limited('book:' + clientIp(ctx.req), 5, 60 * 60 * 1000)) throw httpError(429, 'You have sent several requests recently. Please try again later.');
  const b = ctx.body;
  const name = clean(b.name, 100), email = clean(b.email, 120).toLowerCase(), phone = clean(b.phone, 20);
  if (name.length < 2) throw httpError(400, 'Please enter your name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'Please enter a valid email address.');
  const service = clean(b.service, 80);
  if (!BOOKING_SERVICES.includes(service)) throw httpError(400, 'Please choose a service.');
  const description = clean(b.description, 2000);
  if (description.length < 10) throw httpError(400, 'Describe the project in a few words.');
  const bk = { id: uid(8), token: uid(16), name, email, phone, service, eventDate: clean(b.eventDate, 20), location: clean(b.location, 200),
    description, status: 'requested', quoteAmount: null, depositPercent: null, depositAmount: null, createdAt: now() };
  db.bookings.push(bk); save();
  json(ctx.res, 201, { ok: true, token: bk.token, message: 'Thank you. We will reply with a quotation by email and WhatsApp.' });
});
route('GET', '/api/staff/bookings', async ctx => { requireStaff(ctx); json(ctx.res, 200, { bookings: db.bookings.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(b => Object.assign({ token: b.token }, bookingPublic(b), { name: b.name, email: b.email, phone: b.phone })) }); });
route('PATCH', '/api/staff/bookings/:id', async ctx => {
  requireStaff(ctx);
  const bk = db.bookings.find(x => x.id === ctx.params.id);
  if (!bk) throw httpError(404, 'Booking not found');
  const b = ctx.body;
  if (b.quoteAmount !== undefined && b.quoteAmount !== '') {
    const q = Math.round(Number(b.quoteAmount));
    if (!(q > 0)) throw httpError(400, 'Enter the quotation amount in naira.');
    bk.quoteAmount = q;
    bk.depositPercent = Math.min(100, Math.max(0, Math.round(Number(b.depositPercent !== undefined && b.depositPercent !== '' ? b.depositPercent : cfg('depositPercent')))));
    bk.depositAmount = Math.round(q * bk.depositPercent / 100);
    if (bk.status === 'requested') bk.status = 'quoted';
  }
  const st = ['requested', 'quoted', 'accepted', 'deposit_paid', 'completed', 'cancelled'];
  if (b.status !== undefined) { if (!st.includes(b.status)) throw httpError(400, 'Invalid status.'); bk.status = b.status; }
  if (b.note !== undefined) bk.note = clean(b.note, 800);
  save(); json(ctx.res, 200, { ok: true });
});
route('GET', '/api/bookings/by-token', async ctx => {
  const bk = db.bookings.find(x => x.token === clean(ctx.query.get('token'), 40));
  if (!bk) throw httpError(404, 'We could not find this quotation. Check the link in your message.');
  json(ctx.res, 200, { booking: bookingPublic(bk), studio: (db.settings || {}).businessName || 'DEBONE' });
});
route('POST', '/api/bookings/accept', async ctx => {
  const bk = db.bookings.find(x => x.token === clean(ctx.body.token, 40));
  if (!bk || bk.status !== 'quoted') throw httpError(400, 'This quotation cannot be accepted right now.');
  bk.status = 'accepted'; bk.acceptedAt = now(); save(); json(ctx.res, 200, { ok: true });
});
route('POST', '/api/bookings/deposit', async ctx => {
  const bk = db.bookings.find(x => x.token === clean(ctx.body.token, 40));
  if (!bk || !['quoted', 'accepted'].includes(bk.status) || !bk.depositAmount) throw httpError(400, 'The deposit cannot be paid right now.');
  return json(ctx.res, 200, { order: orderView(createOrder(null, { kind: 'deposit', bookingId: bk.id, amountNaira: bk.depositAmount, contactEmail: bk.email, contactName: bk.name })) });
});

/* ============ Minimum students: notice, choice, refund ============ */
function runScheduleChecks() {
  const day = 86400000, noticeDays = cfg('noticeDays');
  let changed = false;
  db.courses.forEach(c => {
    if (!c.minStudents || !c.startDate || c.comingSoon) return;
    const days = (new Date(c.startDate + 'T00:00:00').getTime() - Date.now()) / day;
    if (days < 0 || days > noticeDays) return;
    if (enrolledCount(c) >= c.minStudents) return;
    if (c.minNoticeSentFor === c.startDate) return;
    db.enrollments.filter(e => e.courseId === c.id && e.status === 'active').forEach(e => {
      db.scheduleNotices.push({ id: uid(8), courseId: c.id, userId: e.userId, startDate: c.startDate, status: 'open', choice: null, createdAt: now() });
      notify(e.userId, 'Your course may not run', `${c.title} needs ${c.minStudents} students to run and currently has fewer. Choose a new date or a refund.`, '#notices', { kind: 'update' });
    });
    c.minNoticeSentFor = c.startDate; changed = true;
  });
  if (changed) save();
}
route('GET', '/api/me/schedule-notices', async ctx => {
  const user = requireUser(ctx);
  json(ctx.res, 200, { notices: db.scheduleNotices.filter(n => n.userId === user.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(n => ({
    id: n.id, status: n.status, choice: n.choice, startDate: n.startDate, newStartDate: n.newStartDate || null,
    courseTitle: (db.courses.find(c => c.id === n.courseId) || {}).title || 'Course', createdAt: n.createdAt })) });
});
route('POST', '/api/me/schedule-notices/:id/choose', async ctx => {
  const user = requireUser(ctx);
  const n = db.scheduleNotices.find(x => x.id === ctx.params.id && x.userId === user.id);
  if (!n || n.status !== 'open') throw httpError(400, 'This choice has already been made.');
  const choice = ctx.body.choice;
  if (choice === 'new_date') { n.status = 'waiting'; n.choice = 'new_date'; notify(user.id, 'Thank you', 'We will confirm a new start date and tell you here.', '#notices', { kind: 'update' }); }
  else if (choice === 'refund') {
    const pay = db.payments.find(p => p.userId === user.id && p.courseId === n.courseId && p.status === 'success');
    if (!pay) throw httpError(400, 'We could not find your payment for this course. Please contact us.');
    const basis = refundBasis(pay);
    db.refunds.push({ id: uid(8), paymentReference: pay.reference, userId: user.id, courseId: n.courseId, kind: 'course', amountKobo: basis.amountKobo, planId: basis.planId, reason: 'Course did not reach its minimum number of students', status: 'requested', createdAt: now() });
    if (basis.planId) { const pl = db.plans.find(x => x.id === basis.planId); if (pl) pl.refundPending = true; }
    n.status = 'refund_requested'; n.choice = 'refund';
    notify(user.id, 'Refund requested', 'Your refund request is with our team.', '#notices', { kind: 'update' });
  } else throw httpError(400, 'Choose "new date" or "refund".');
  save(); json(ctx.res, 200, { ok: true });
});
route('GET', '/api/staff/schedule-notices', async ctx => {
  requireStaff(ctx);
  json(ctx.res, 200, { notices: db.scheduleNotices.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(n => ({
    id: n.id, status: n.status, choice: n.choice, startDate: n.startDate, newStartDate: n.newStartDate || null,
    courseTitle: (db.courses.find(c => c.id === n.courseId) || {}).title || '', student: (db.users.find(u => u.id === n.userId) || {}).name || '' })) });
});

/* ============ Refunds ============ */
route('POST', '/api/me/payments/:reference/refund', async ctx => {
  const user = requireUser(ctx);
  const pay = db.payments.find(p => p.reference === ctx.params.reference && p.userId === user.id && p.status === 'success');
  if (!pay) throw httpError(404, 'Payment not found');
  if (db.refunds.some(r => r.paymentReference === pay.reference && r.status !== 'declined')) throw httpError(400, 'A refund has already been requested for this payment.');
  const reason = clean(ctx.body.reason, 500);
  if (reason.length < 5) throw httpError(400, 'Tell us briefly why you want a refund.');
  const kind = pay.kind || 'course';
  const basis = refundBasis(pay);   // for an installment plan: everything paid so far, counted from the first payment
  if (basis.planId && db.refunds.some(r => r.planId === basis.planId && r.status !== 'declined')) throw httpError(400, 'A refund has already been requested for this payment plan.');
  const paidAt = new Date(basis.at).getTime();
  if (Date.now() - paidAt > cfg('refundWindowDays') * 86400000) throw httpError(400, `Refunds can be requested within ${cfg('refundWindowDays')} days of payment.`);
  if (kind === 'course') {
    const c = db.courses.find(x => x.id === pay.courseId);
    if (c && c.startDate && new Date(c.startDate + 'T00:00:00').getTime() <= Date.now()) throw httpError(400, 'This course has already started, so a refund is not available. Please contact us.');
  }
  if (kind === 'product' && db.purchases.some(x => x.reference === pay.reference && (x.downloads || 0) > 0)) throw httpError(400, 'This product has already been downloaded, so a refund is not available.');
  db.refunds.push({ id: uid(8), paymentReference: pay.reference, userId: user.id, courseId: pay.courseId || null, productId: pay.productId || null, bundleId: pay.bundleId || null, kind,
    amountKobo: basis.amountKobo, planId: basis.planId, reason, status: 'requested', createdAt: now() });
  if (basis.planId) { const pl = db.plans.find(x => x.id === basis.planId); if (pl) pl.refundPending = true; }   // no reminders or pausing while the request is open
  save(); json(ctx.res, 201, { ok: true, message: basis.planId ? 'Your refund request has been received. It covers everything you have paid so far on this plan. We will reply within a few working days.' : 'Your refund request has been received. We will reply within a few working days.' });
});
route('GET', '/api/me/refunds', async ctx => {
  const user = requireUser(ctx);
  json(ctx.res, 200, { refunds: db.refunds.filter(r => r.userId === user.id).map(r => ({ id: r.id, reference: r.paymentReference, amount: r.amountKobo / 100, status: r.status, reason: r.reason, createdAt: r.createdAt })) });
});
route('GET', '/api/staff/refunds', async ctx => {
  requireStaff(ctx, true);
  json(ctx.res, 200, { refunds: db.refunds.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(r => ({
    id: r.id, reference: r.paymentReference, amount: r.amountKobo / 100, status: r.status, reason: r.reason, kind: r.kind, createdAt: r.createdAt,
    student: (db.users.find(u => u.id === r.userId) || {}).name || '', email: (db.users.find(u => u.id === r.userId) || {}).email || '',
    item: (db.courses.find(c => c.id === r.courseId) || db.digitalProducts.find(p => p.id === r.productId) || db.bundles.find(b => b.id === r.bundleId) || {}).title || '' })) });
});
route('PATCH', '/api/staff/refunds/:id', async ctx => {
  requireStaff(ctx, true);
  const r = db.refunds.find(x => x.id === ctx.params.id);
  if (!r) throw httpError(404, 'Refund not found');
  const decision = ctx.body.status;
  if (!['approved', 'declined'].includes(decision)) throw httpError(400, 'Choose approved or declined.');
  if (r.status !== 'requested') throw httpError(400, 'This refund has already been decided.');
  if (decision === 'declined') {
    r.status = 'declined'; r.decidedAt = now();
    const pl = r.planId ? db.plans.find(x => x.id === r.planId) : null; if (pl) pl.refundPending = false;
    save(); return json(ctx.res, 200, { ok: true, status: 'declined' });
  }
  let status = 'approved', note = 'Approved. Process the refund in your Paystack dashboard, then mark it paid here.';
  if (PAYSTACK_SECRET) {
    try { await paystack('POST', '/refund', { transaction: r.paymentReference, amount: r.amountKobo }); status = 'paid'; note = 'Refunded through Paystack.'; }
    catch (e) { note = 'Paystack refund failed: ' + e.message; }
  }
  r.status = status; r.decidedAt = now(); r.note = note;
  if (status === 'paid') {
    if (r.kind === 'course' && r.courseId) db.enrollments.filter(e => e.userId === r.userId && e.courseId === r.courseId).forEach(e => { e.status = 'refunded'; });
    if (r.kind === 'product' && r.productId) db.purchases = db.purchases.filter(x => !(x.userId === r.userId && x.productId === r.productId && x.reference === r.paymentReference));
    if (r.planId) cancelPlan(r.planId, 'Refunded', true);
  }
  notify(r.userId, 'Refund ' + (status === 'paid' ? 'paid' : 'approved'), 'Your refund of ₦' + (r.amountKobo / 100).toLocaleString('en-US') + ' is being processed.', '#payments', { kind: 'payment' });
  save(); json(ctx.res, 200, { ok: true, status, note });
});
route('PATCH', '/api/staff/refunds/:id/mark-paid', async ctx => {
  requireStaff(ctx, true);
  const r = db.refunds.find(x => x.id === ctx.params.id);
  if (!r || r.status !== 'approved') throw httpError(400, 'Only approved refunds can be marked paid.');
  r.status = 'paid'; r.decidedAt = now(); r.note = 'Marked paid by the team.';
  if (r.kind === 'course' && r.courseId) db.enrollments.filter(e => e.userId === r.userId && e.courseId === r.courseId).forEach(e => { e.status = 'refunded'; });
  if (r.planId) cancelPlan(r.planId, 'Refunded', true);
  save(); json(ctx.res, 200, { ok: true });
});

/* ============ Reports and analytics ============ */
route('GET', '/api/staff/reports/revenue', async ctx => {
  requireStaff(ctx, true);
  const ok = db.payments.filter(p => p.status === 'success');
  const label = p => p.kind === 'product' ? ((db.digitalProducts.find(x => x.id === p.productId) || {}).title || 'Product')
    : p.kind === 'bundle' ? ((db.bundles.find(x => x.id === p.bundleId) || {}).title || 'Bundle')
    : p.kind === 'deposit' ? 'Studio deposit'
    : ((db.courses.find(c => c.id === p.courseId) || {}).title || 'Course');
  const byItem = {}, byMonth = {}, byKind = {};
  ok.forEach(p => {
    const k = p.kind || 'course', l = label(p), m = (p.paidAt || p.createdAt).slice(0, 7);
    byItem[l] = byItem[l] || { item: l, kind: k, count: 0, amount: 0 }; byItem[l].count++; byItem[l].amount += p.amountKobo / 100;
    byMonth[m] = (byMonth[m] || 0) + p.amountKobo / 100;
    byKind[k] = (byKind[k] || 0) + p.amountKobo / 100;
  });
  const refunded = db.refunds.filter(r => r.status === 'paid').reduce((t, r) => t + r.amountKobo / 100, 0);
  const gross = ok.reduce((t, p) => t + p.amountKobo / 100, 0);
  const report = { gross, refunded, net: gross - refunded, orders: ok.length,
    byItem: Object.values(byItem).sort((a, b) => b.amount - a.amount), byMonth: Object.keys(byMonth).sort().map(m => ({ month: m, amount: byMonth[m] })), byKind };
  if (ctx.query.get('format') === 'csv') {
    const rows = [['item', 'type', 'orders', 'amount_naira']].concat(report.byItem.map(i => [i.item, i.kind, i.count, i.amount]));
    rows.push([], ['gross', '', '', gross], ['refunded', '', '', refunded], ['net', '', '', gross - refunded]);
    ctx.res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="debone-revenue.csv"' });
    return ctx.res.end(rows.map(r => r.map(v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`).join(',')).join('\n'));
  }
  json(ctx.res, 200, report);
});
route('GET', '/api/staff/analytics', async ctx => {
  requireStaff(ctx, true);
  const days = []; for (let i = 29; i >= 0; i--) days.push(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10));
  const pages = Object.keys(db.pageViews || {}).map(pg => ({ page: pg, views: days.reduce((t, d) => t + ((db.pageViews[pg] || {})[d] || 0), 0) })).sort((a, b) => b.views - a.views);
  const signups = days.map(d => ({ day: d, count: db.users.filter(u => u.role === 'student' && (u.createdAt || '').slice(0, 10) === d).length }));
  const topCourses = db.courses.map(c => ({ title: c.title, students: enrolledCount(c) })).sort((a, b) => b.students - a.students);
  const topProducts = db.digitalProducts.map(p => ({ title: p.title, sales: db.purchases.filter(x => x.productId === p.id).length })).sort((a, b) => b.sales - a.sales);
  json(ctx.res, 200, { pages: pages.slice(0, 20), totalViews: pages.reduce((t, p) => t + p.views, 0), signups, topCourses, topProducts,
    students: db.users.filter(u => u.role === 'student').length, subscribers: (db.newsletter || []).length });
});

/* ============ Live reports: one call the admin dashboard repeats every few seconds ============ */
const presence = new Map();   // visitor key -> { at, userId, name, page }
function touchPresence(req, user, pathname) {
  const key = user ? 'u:' + user.id : 'ip:' + clientIp(req);
  const prev = presence.get(key);
  const page = /\.html$/.test(pathname) || pathname === '/' ? pathname : (prev && prev.page) || '';
  presence.set(key, { at: Date.now(), userId: user ? user.id : null, name: user ? user.name : '', role: user ? user.role : '', page });
  if (presence.size > 5000) for (const [k, v] of presence) if (Date.now() - v.at > 600000) presence.delete(k);
}
route('POST', '/api/qr/scan', async ctx => {
  const src = qrSourceOf(ctx.body.src);
  if (!src || limited('qrscan:' + clientIp(ctx.req), 30)) return json(ctx.res, 200, { ok: true });
  const st = db.qrStats[src] = db.qrStats[src] || { scans: 0 };
  st.scans++; st.lastScanAt = now(); save();
  json(ctx.res, 200, { ok: true, percent: QR_PERCENT, days: QR_DAYS });
});
function qrReport() {
  const names = new Set([...Object.keys(db.qrStats || {}), ...db.users.map(u => u.qrSource).filter(Boolean)]);
  return [...names].map(src => {
    const users = db.users.filter(u => u.qrSource === src);
    const buyers = users.filter(u => db.payments.some(p => p.userId === u.id && p.status === 'success')).length;
    const st = (db.qrStats || {})[src] || {};
    return { src, scans: st.scans || 0, signups: users.length, buyers, lastScanAt: st.lastScanAt || null };
  }).sort((a, b) => b.scans - a.scans);
}
route('GET', '/api/staff/live-stats', async ctx => {
  requireStaff(ctx, true);
  const nowMs = Date.now(), DAY = 86400000;
  const days = []; for (let i = 29; i >= 0; i--) days.push(dayKey(nowMs - i * DAY));
  const today = days[days.length - 1];
  const kobo = p => (p.amountKobo || 0) / 100;
  const paid = db.payments.filter(p => p.status === 'success');
  const paidDay = p => dayKey(p.paidAt || p.createdAt);
  const sumBy = fn => { const m = {}; paid.forEach(p => { const k = fn(p); m[k] = (m[k] || 0) + kobo(p); }); return m; };
  const revByDay = sumBy(paidDay);
  const countByDay = (list, get) => { const m = {}; list.forEach(x => { const t = get(x); if (t) { const k = dayKey(t); m[k] = (m[k] || 0) + 1; } }); return m; };
  const students = db.users.filter(u => (u.role || 'student') === 'student');
  const signupByDay = countByDay(students, u => u.createdAt);
  const enrolByDay = countByDay(db.enrollments.filter(e => e.status === 'active'), e => e.enrolledAt);
  const doneByDay = countByDay(db.progress, p => p.completedAt);
  const viewsByDay = {};
  Object.values(db.pageViews || {}).forEach(pv => Object.keys(pv).forEach(d => { viewsByDay[d] = (viewsByDay[d] || 0) + pv[d]; }));
  const series = key => days.map(d => key[d] || 0);
  const sum = (arr, n) => arr.slice(-n).reduce((t, v) => t + v, 0);
  const revenue = series(revByDay);
  const refunded = db.refunds.filter(r => r.status === 'paid').reduce((t, r) => t + (r.amountKobo || 0) / 100, 0);
  // Courses: learners, finished lessons, completion rate
  const courses = db.courses.filter(c => !c.comingSoon).map(c => {
    const learners = db.enrollments.filter(e => e.courseId === c.id && e.status === 'active');
    const lessonIds = new Set((c.lessons || []).map(l => l.id));
    const done = db.progress.filter(p => lessonIds.has(p.lessonId) && learners.some(e => e.userId === p.userId)).length;
    const possible = learners.length * lessonIds.size;
    const earned = paid.filter(p => (p.kind || 'course') === 'course' && p.courseId === c.id).reduce((t, p) => t + kobo(p), 0);
    return { id: c.id, title: c.title, students: learners.length, completion: possible ? Math.round((done / possible) * 100) : 0, revenue: earned };
  }).sort((a, b) => b.students - a.students);
  const byKind = {};
  paid.forEach(p => { const k = p.kind || 'course'; byKind[k] = (byKind[k] || 0) + kobo(p); });
  // Right now
  const online = [...presence.values()].filter(v => nowMs - v.at < 5 * 60000);
  const liveSessions = db.sessions.filter(s => s.status === 'live' || (s.startsAt && sessionTiming(s, null).liveOpen && !sessionEnded(s))).map(s => ({
    id: s.id, title: s.title, course: (db.courses.find(c => c.id === s.courseId) || {}).title || '', attendees: db.attendance.filter(a => a.sessionId === s.id).length }));
  // Attendance quality: live vs recording
  const att = db.attendance.length, attLive = db.attendance.filter(a => a.how !== 'recording').length;
  // Activity feed (newest first)
  const nameOf = id => ((db.users.find(u => u.id === id) || {}).name || 'Someone').split(' ')[0];
  const feed = [];
  paid.slice(-12).forEach(p => feed.push({ t: p.paidAt || p.createdAt, kind: 'sale', text: nameOf(p.userId) + ' paid ' + '₦' + Math.round(kobo(p)).toLocaleString('en-US') }));
  students.slice(-12).forEach(u => feed.push({ t: u.createdAt, kind: 'signup', text: u.name.split(' ')[0] + ' created an account' }));
  db.enrollments.filter(e => e.status === 'active').slice(-12).forEach(e => feed.push({ t: e.enrolledAt, kind: 'enrol', text: nameOf(e.userId) + ' enrolled in ' + ((db.courses.find(c => c.id === e.courseId) || {}).title || 'a course') }));
  db.submissions.slice(-12).forEach(x => feed.push({ t: x.submittedAt, kind: 'work', text: nameOf(x.userId) + ' submitted an assignment' }));
  db.attendance.slice(-12).forEach(a => feed.push({ t: a.at, kind: 'class', text: nameOf(a.userId) + (a.how === 'recording' ? ' watched a class recording' : ' joined a live class') }));
  db.progress.slice(-12).forEach(p => feed.push({ t: p.completedAt, kind: 'lesson', text: nameOf(p.userId) + ' completed a lesson' }));
  feed.sort((a, b) => String(b.t).localeCompare(String(a.t)));
  const pages = Object.keys(db.pageViews || {}).map(pg => ({ page: pg, views: days.reduce((t, d) => t + ((db.pageViews[pg] || {})[d] || 0), 0), today: (db.pageViews[pg] || {})[today] || 0 })).sort((a, b) => b.views - a.views).slice(0, 8);
  json(ctx.res, 200, {
    at: now(), days,
    kpi: {
      revenueToday: revenue[29], revenue7: sum(revenue, 7), revenue30: sum(revenue, 30), revenueAll: paid.reduce((t, p) => t + kobo(p), 0), refunded,
      orders: paid.length, students: students.length, enrollments: db.enrollments.filter(e => e.status === 'active').length,
      signupsToday: signupByDay[today] || 0, lessonsToday: doneByDay[today] || 0, viewsToday: viewsByDay[today] || 0,
      online: online.length, onlineStudents: online.filter(v => v.userId).length, liveNow: liveSessions.length,
      pendingGrading: db.submissions.filter(s => s.marks == null).length,
      pendingOrders: db.orders.filter(o => ['proof_uploaded', 'awaiting_proof'].includes(o.status)).length,
      pendingRefunds: db.refunds.filter(r => r.status === 'requested' || r.status === 'pending').length,
      plansLate: db.plans.filter(x => x.status === 'active' && ['overdue', 'paused', 'defaulted'].includes(planState(x).health)).length,
      pendingCerts: (db.certRequests || []).filter(r => r.status === 'pending').length,
      liveShare: att ? Math.round((attLive / att) * 100) : 0, messagesToday: db.communityMsgs.filter(m => m.createdAt && dayKey(m.createdAt) === today && !m.deletedAt).length
    },
    series: { revenue, signups: series(signupByDay), enrolments: series(enrolByDay), lessons: series(doneByDay), views: series(viewsByDay) },
    courses, byKind, liveSessions, pages, qr: qrReport(), qrPercent: QR_PERCENT, qrDays: QR_DAYS,
    activeNow: online.filter(v => v.userId).slice(0, 8).map(v => ({ name: v.name.split(' ')[0], page: v.page })),
    feed: feed.slice(0, 14)
  });
});

/* ============ Community: a WhatsApp-style group chat for each course ============
   Students send text, pictures and files, reply to a message, and delete their own messages.
   Staff can hide or delete any message. Files live in storage; the message only keeps a small record of them. */
const COMMUNITY_FILE_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain', csv: 'text/csv', zip: 'application/zip'
};
const COMMUNITY_FILE_MAX = 2.4 * 1024 * 1024;
function migrateCommunity() {
  if (db.communityMigrated) return;
  (db.threads || []).forEach(t => db.communityMsgs.push({ id: t.id, courseId: t.courseId, userId: t.userId, authorName: t.authorName, role: 'student', text: t.title && t.body.indexOf(t.title) !== 0 ? t.title + '\n' + t.body : t.body, replyTo: null, file: null, createdAt: t.createdAt, hidden: !!t.hidden }));
  (db.replies || []).forEach(r => { const t = (db.threads || []).find(x => x.id === r.threadId); if (t) db.communityMsgs.push({ id: r.id, courseId: t.courseId, userId: r.userId, authorName: r.authorName, role: 'student', text: r.body, replyTo: t.id, file: null, createdAt: r.createdAt, hidden: !!r.hidden }); });
  db.communityMigrated = true; save();
}
function communityMsgView(m, user, byId) {
  const gone = !!m.deletedAt;
  const parent = m.replyTo ? byId.get(m.replyTo) : null;
  return {
    id: m.id, name: m.authorName, role: m.role || 'student', mine: m.userId === user.id, createdAt: m.createdAt,
    deleted: gone, text: gone ? '' : m.text || '',
    file: !gone && m.file ? { id: m.file.id, name: m.file.name, size: m.file.size, kind: m.file.kind, mime: m.file.mime } : null,
    replyTo: parent ? { id: parent.id, name: parent.authorName, text: parent.deletedAt ? 'This message was deleted' : (parent.text || (parent.file ? (parent.file.kind === 'image' ? 'Photo' : parent.file.name) : '')).slice(0, 90) } : null
  };
}
route('GET', '/api/courses/:id/community/chat', async ctx => {
  const user = requireUser(ctx);
  if (!canSeeCourse(user, ctx.params.id)) throw httpError(403, 'Join this course to see its community.');
  migrateCommunity();
  const all = db.communityMsgs.filter(m => m.courseId === ctx.params.id && !m.hidden).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const byId = new Map(all.map(m => [m.id, m]));
  const msgs = all.slice(-300).map(m => communityMsgView(m, user, byId));
  const course = db.courses.find(c => c.id === ctx.params.id);
  json(ctx.res, 200, { messages: msgs, members: course ? enrolledCount(course) : 0, serverTime: now() });
});
route('POST', '/api/courses/:id/community/chat', async ctx => {
  const user = requireUser(ctx);
  if (!canSeeCourse(user, ctx.params.id)) throw httpError(403, 'Join this course to post.');
  migrateCommunity();
  if (limited('cmsg:' + user.id, 40, 60 * 1000)) throw httpError(429, 'You are sending messages too fast. Please slow down.');
  const text = clean(ctx.body.text, 2000);
  let file = null;
  const up = ctx.body.file;
  if (up && up.dataUrl) {
    const m = /^data:[^;,]*;base64,([A-Za-z0-9+\/=]+)$/.exec(String(up.dataUrl));
    if (!m) throw httpError(400, 'That file could not be read. Please try again.');
    const name = clean(up.name, 120).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_') || 'file';
    const ext = (name.split('.').pop() || '').toLowerCase();
    const mime = COMMUNITY_FILE_TYPES[ext];
    if (!mime) throw httpError(400, 'That file type is not allowed. You can share pictures, PDF, Word, Excel, PowerPoint, text and zip files.');
    const buf = Buffer.from(m[1], 'base64');
    if (!buf.length) throw httpError(400, 'That file is empty.');
    if (buf.length > COMMUNITY_FILE_MAX) throw httpError(413, 'That file is larger than 2.4 MB. Please send a smaller one.');
    const isImg = mime.startsWith('image/');
    if (isImg) {
      const ok = (mime === 'image/jpeg' && buf[0] === 0xFF && buf[1] === 0xD8) || (mime === 'image/png' && buf.slice(1, 4).toString() === 'PNG') ||
        (mime === 'image/webp' && buf.slice(0, 4).toString() === 'RIFF') || (mime === 'image/gif' && buf.slice(0, 3).toString() === 'GIF');
      if (!ok) throw httpError(400, 'That picture is not a valid image.');
    }
    const id = uid(10);
    await store.putFile('community/' + id, buf, mime);
    file = { id, name, mime, size: buf.length, kind: isImg ? 'image' : 'file' };
  }
  if (!text && !file) throw httpError(400, 'Type a message or attach a file first.');
  let replyTo = null;
  if (ctx.body.replyTo) {
    const p = db.communityMsgs.find(x => x.id === String(ctx.body.replyTo) && x.courseId === ctx.params.id);
    if (p) replyTo = p.id;
  }
  const msg = { id: uid(10), courseId: ctx.params.id, userId: user.id, authorName: isStaff(user) ? user.name : user.name.split(' ')[0], role: isStaff(user) ? 'staff' : 'student', text, replyTo, file, createdAt: now(), hidden: false };
  db.communityMsgs.push(msg);
  if (db.communityMsgs.length > 20000) db.communityMsgs = db.communityMsgs.slice(-20000);
  save();
  sendEvent(null, 'community', { courseId: ctx.params.id });
  const byId = new Map([[msg.id, msg]]);
  if (replyTo) byId.set(replyTo, db.communityMsgs.find(x => x.id === replyTo));
  json(ctx.res, 201, { message: communityMsgView(msg, user, byId) });
});
route('DELETE', '/api/community/chat/:id', async ctx => {
  const user = requireUser(ctx);
  const m = db.communityMsgs.find(x => x.id === ctx.params.id);
  if (!m) throw httpError(404, 'That message is already gone.');
  if (m.userId !== user.id && !isStaff(user)) throw httpError(403, 'You can only delete your own messages.');
  if (m.file) { store.deleteFiles(['community/' + m.file.id]).catch(() => {}); }
  // Keep a small "this message was deleted" mark so replies to it still make sense, like WhatsApp
  m.deletedAt = now(); m.text = ''; m.file = null; m.deletedBy = user.id;
  save();
  sendEvent(null, 'community', { courseId: m.courseId });
  json(ctx.res, 200, { ok: true });
});
route('GET', '/api/community/files/:id', async ctx => {
  const user = requireUser(ctx);
  const m = db.communityMsgs.find(x => x.file && x.file.id === ctx.params.id);
  if (!m || !canSeeCourse(user, m.courseId)) throw httpError(404, 'File not found');
  const data = await store.getFile('community/' + m.file.id);
  if (!data) throw httpError(404, 'File not found');
  const inline = m.file.kind === 'image' && ctx.query.get('download') !== '1';
  ctx.res.writeHead(200, { 'Content-Type': m.file.mime, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': (inline ? 'inline' : 'attachment') + '; filename="' + m.file.name.replace(/"/g, '') + '"', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
  ctx.res.end(data);
});
// Admin moderation: top-level messages show as posts, replies underneath
route('GET', '/api/staff/community', async ctx => {
  requireStaff(ctx);
  migrateCommunity();
  const all = db.communityMsgs.filter(m => !m.deletedAt);
  const label = m => m.text || (m.file ? '[' + (m.file.kind === 'image' ? 'Photo' : 'File') + ': ' + m.file.name + ']' : '');
  const tops = all.filter(m => !m.replyTo || !all.some(x => x.id === m.replyTo)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 300);
  json(ctx.res, 200, { threads: tops.map(t => ({ id: t.id, title: label(t).slice(0, 60), body: label(t), authorName: t.authorName, hidden: !!t.hidden, createdAt: t.createdAt,
    course: (db.courses.find(c => c.id === t.courseId) || {}).title || '', replies: all.filter(r => r.replyTo === t.id).map(r => ({ id: r.id, body: label(r), authorName: r.authorName, hidden: !!r.hidden })) })) });
});
route('PATCH', '/api/staff/community/:kind/:id', async ctx => {
  requireStaff(ctx);
  if (!['threads', 'replies'].includes(ctx.params.kind)) throw httpError(404, 'Not found');
  const it = db.communityMsgs.find(x => x.id === ctx.params.id);
  if (!it) throw httpError(404, 'Not found');
  it.hidden = !!ctx.body.hidden; save();
  sendEvent(null, 'community', { courseId: it.courseId });
  json(ctx.res, 200, { ok: true });
});
route('DELETE', '/api/staff/community/:kind/:id', async ctx => {
  requireStaff(ctx);
  if (!['threads', 'replies'].includes(ctx.params.kind)) throw httpError(404, 'Not found');
  const it = db.communityMsgs.find(x => x.id === ctx.params.id);
  if (!it) throw httpError(404, 'Not found');
  const gone = new Set([it.id]);
  if (ctx.params.kind === 'threads') db.communityMsgs.forEach(r => { if (r.replyTo === it.id) gone.add(r.id); });
  const files = db.communityMsgs.filter(m => gone.has(m.id) && m.file).map(m => 'community/' + m.file.id);
  if (files.length) store.deleteFiles(files).catch(() => {});
  db.communityMsgs = db.communityMsgs.filter(m => !gone.has(m.id));
  save(); sendEvent(null, 'community', { courseId: it.courseId });
  json(ctx.res, 200, { ok: true });
});
route('POST', '/api/staff/users/:id/suspend', async ctx => {
  requireStaff(ctx, true);
  const u = db.users.find(x => x.id === ctx.params.id);
  if (!u || u.role !== 'student') throw httpError(404, 'Student not found');
  u.suspended = !!ctx.body.suspended; save(); json(ctx.res, 200, { ok: true, suspended: u.suspended });
});

/* ============ Talent: student portfolios (approved by the team) ============ */
route('GET', '/api/me/portfolio', async ctx => {
  const user = requireUser(ctx);
  const p = db.portfolios.find(x => x.userId === user.id) || null;
  json(ctx.res, 200, { portfolio: p, hasCertificate: db.certificates.some(c => c.userId === user.id) });
});
route('POST', '/api/me/portfolio', async ctx => {
  const user = requireUser(ctx);
  if (!db.certificates.some(c => c.userId === user.id)) throw httpError(403, 'Portfolios are for students who have earned a certificate.');
  const b = ctx.body;
  const headline = clean(b.headline, 120), bio = clean(b.bio, 800), workUrl = clean(b.workUrl, 300);
  const skills = (Array.isArray(b.skills) ? b.skills : String(b.skills || '').split(',')).map(x => clean(x, 40)).filter(Boolean).slice(0, 12);
  if (headline.length < 5) throw httpError(400, 'Add a short headline, for example "Video editor for brands".');
  if (workUrl && !/^https?:\/\//i.test(workUrl)) throw httpError(400, 'The work link must start with http:// or https://');
  const existing = db.portfolios.find(x => x.userId === user.id);
  const data = { headline, bio, skills, workUrl, status: 'pending', updatedAt: now() };
  if (existing) Object.assign(existing, data); else db.portfolios.push(Object.assign({ id: uid(8), userId: user.id, name: user.name, createdAt: now() }, data));
  save(); json(ctx.res, 200, { ok: true, message: 'Thank you. Your profile is waiting for approval.' });
});
route('GET', '/api/talent', async ctx => {
  json(ctx.res, 200, { talent: db.portfolios.filter(p => p.status === 'approved').map(p => ({ id: p.id, name: p.name.split(' ')[0] + (p.name.split(' ')[1] ? ' ' + p.name.split(' ')[1][0] + '.' : ''), headline: p.headline, bio: p.bio, skills: p.skills, workUrl: p.workUrl,
    verified: db.certificates.some(c => c.userId === p.userId) })) });
});
route('GET', '/api/staff/portfolios', async ctx => {
  requireStaff(ctx);
  json(ctx.res, 200, { portfolios: db.portfolios.slice().sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')).map(p => Object.assign({}, p, { email: (db.users.find(u => u.id === p.userId) || {}).email || '' })) });
});
route('PATCH', '/api/staff/portfolios/:id', async ctx => {
  requireStaff(ctx);
  const p = db.portfolios.find(x => x.id === ctx.params.id);
  if (!p) throw httpError(404, 'Profile not found');
  if (!['pending', 'approved', 'rejected'].includes(ctx.body.status)) throw httpError(400, 'Invalid status.');
  p.status = ctx.body.status; save();
  if (p.status === 'approved') notify(p.userId, 'Your profile is live', 'Your talent profile is now visible to customers.', '#portfolio', { kind: 'update' });
  json(ctx.res, 200, { ok: true });
});

/* ============ Challenges: monthly student competitions ============ */
route('GET', '/api/challenges', async ctx => {
  const user = ctx.user;
  json(ctx.res, 200, { challenges: db.challenges.slice().sort((a, b) => (b.deadline || '').localeCompare(a.deadline || '')).map(c => {
    const winners = db.challengeEntries.filter(e => e.challengeId === c.id && e.winner);
    return { id: c.id, title: c.title, description: c.description, rules: c.rules, category: c.category, deadline: c.deadline,
      open: new Date(c.deadline + 'T23:59:59').getTime() > Date.now(), entries: db.challengeEntries.filter(e => e.challengeId === c.id).length,
      winners: winners.map(w => ({ name: w.name, link: w.link, note: w.note })),
      showcase: db.challengeEntries.filter(e => e.challengeId === c.id && e.showcased).map(w => ({ name: w.name, link: w.link, note: w.note })),
      entered: user ? db.challengeEntries.some(e => e.challengeId === c.id && e.userId === user.id) : false };
  }) });
});
route('POST', '/api/challenges/:id/enter', async ctx => {
  const user = requireUser(ctx);
  const c = db.challenges.find(x => x.id === ctx.params.id);
  if (!c) throw httpError(404, 'Challenge not found');
  if (new Date(c.deadline + 'T23:59:59').getTime() < Date.now()) throw httpError(400, 'This challenge has closed.');
  if (db.challengeEntries.some(e => e.challengeId === c.id && e.userId === user.id)) throw httpError(400, 'You have already entered this challenge.');
  const link = clean(ctx.body.link, 300), note = clean(ctx.body.note, 400);
  if (!/^https?:\/\//i.test(link)) throw httpError(400, 'Paste a link to your work (Google Drive or YouTube).');
  db.challengeEntries.push({ id: uid(8), challengeId: c.id, userId: user.id, name: user.name.split(' ')[0], link, note, status: 'entered', winner: false, showcased: false, createdAt: now() });
  save(); json(ctx.res, 201, { ok: true, message: 'Your entry is in. Good luck!' });
});
route('GET', '/api/staff/challenges', async ctx => {
  requireStaff(ctx, true);
  json(ctx.res, 200, { challenges: db.challenges.map(c => Object.assign({}, c, { entries: db.challengeEntries.filter(e => e.challengeId === c.id).length })) });
});
route('POST', '/api/staff/challenges', async ctx => {
  requireStaff(ctx, true);
  const b = ctx.body, title = clean(b.title, 120);
  if (title.length < 3) throw httpError(400, 'Give the challenge a title.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.deadline || ''))) throw httpError(400, 'Choose the closing date.');
  db.challenges.push({ id: uid(8), title, description: clean(b.description, 1000), rules: clean(b.rules, 1000), category: clean(b.category, 60), deadline: b.deadline, createdAt: now() });
  save(); json(ctx.res, 201, { ok: true });
});
route('PATCH', '/api/staff/challenges/:id', async ctx => {
  requireStaff(ctx, true);
  const c = db.challenges.find(x => x.id === ctx.params.id);
  if (!c) throw httpError(404, 'Challenge not found');
  const b = ctx.body;
  if (b.title !== undefined) c.title = clean(b.title, 120);
  if (b.description !== undefined) c.description = clean(b.description, 1000);
  if (b.rules !== undefined) c.rules = clean(b.rules, 1000);
  if (b.category !== undefined) c.category = clean(b.category, 60);
  if (b.deadline !== undefined) { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.deadline))) throw httpError(400, 'Choose a valid closing date.'); c.deadline = b.deadline; }
  save(); json(ctx.res, 200, { ok: true });
});
route('DELETE', '/api/staff/challenges/:id', async ctx => {
  requireStaff(ctx, true);
  db.challenges = db.challenges.filter(x => x.id !== ctx.params.id); db.challengeEntries = db.challengeEntries.filter(e => e.challengeId !== ctx.params.id);
  save(); json(ctx.res, 200, { ok: true });
});
route('GET', '/api/staff/challenges/:id/entries', async ctx => {
  requireStaff(ctx, true);
  json(ctx.res, 200, { entries: db.challengeEntries.filter(e => e.challengeId === ctx.params.id).map(e => Object.assign({}, e, { email: (db.users.find(u => u.id === e.userId) || {}).email || '' })) });
});
route('PATCH', '/api/staff/challenge-entries/:id', async ctx => {
  requireStaff(ctx, true);
  const e = db.challengeEntries.find(x => x.id === ctx.params.id);
  if (!e) throw httpError(404, 'Entry not found');
  if (ctx.body.winner === true) {
    db.challengeEntries.filter(x => x.challengeId === e.challengeId && x.winner).forEach(x => { x.winner = false; });
    e.winner = true; e.showcased = true;
    notify(e.userId, 'You won!', 'Your entry was picked as the winner. Congratulations from DEBONE.', '#overview', { kind: 'update' });
  }
  if (ctx.body.winner === false) e.winner = false;
  if (ctx.body.showcased !== undefined) e.showcased = !!ctx.body.showcased;
  save(); json(ctx.res, 200, { ok: true });
});

/* ============ Referrals ============ */
route('GET', '/api/staff/referrals', async ctx => {
  requireStaff(ctx, true);
  json(ctx.res, 200, { referrers: db.users.filter(u => u.referralCode && db.users.some(x => x.referredBy === u.referralCode)).map(u => ({
    name: u.name, email: u.email, code: u.referralCode, referred: db.users.filter(x => x.referredBy === u.referralCode).length,
    paidFriends: new Set(db.referralEvents.filter(e => e.referrerId === u.id).map(e => e.refereeId)).size,
    earned: db.referralEvents.filter(e => e.referrerId === u.id).reduce((t, e) => t + e.rewardNaira, 0),
    balance: db.referralEvents.filter(e => e.referrerId === u.id && !e.withdrawalId).reduce((t, e) => t + e.rewardNaira, 0) })) });
});
route('POST', '/api/me/certificates/request', async ctx => {
  const user = requireUser(ctx);
  const course = db.courses.find(c => c.id === clean(ctx.body.courseId, 80));
  if (!course || !courseAccess(user, course)) throw httpError(404, 'Course not found');
  if (db.certificates.some(c => c.userId === user.id && c.courseId === course.id)) throw httpError(400, 'You already have this certificate.');
  if (db.certRequests.some(r => r.userId === user.id && r.courseId === course.id && r.status === 'requested')) throw httpError(400, 'Your request is already waiting for approval.');
  if (!courseProgress(user, course).complete) throw httpError(400, 'Finish every lesson and pass every assignment (50% or more) before you request a certificate.');
  if (planOwing(user.id, course.id)) throw httpError(400, 'Finish paying your installments to request your certificate. Open Payments to see what is left.');
  // The profile is only checked here, once the course is finished, so students are told at the moment it matters.
  const prof = completion(user);
  if (prof.missing.length) throw Object.assign(httpError(400, 'Please complete your profile before you request your certificate.'), { extra: { code: 'profile_incomplete', missing: prof.missing } });
  db.certRequests.push({ id: uid(8), userId: user.id, courseId: course.id, status: 'requested', createdAt: now() });
  save(); json(ctx.res, 201, { ok: true, message: 'Request sent. Our team will review it and issue your certificate.' });
});
route('GET', '/api/staff/cert-requests', async ctx => {
  requireStaff(ctx);
  json(ctx.res, 200, { requests: db.certRequests.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(r => {
    const u = db.users.find(x => x.id === r.userId) || {}, c = db.courses.find(x => x.id === r.courseId) || {};
    return { id: r.id, status: r.status, reason: r.reason || '', createdAt: r.createdAt, student: u.name || '', email: u.email || '', course: c.title || '' };
  }) });
});
route('POST', '/api/staff/cert-requests/:id/approve', async ctx => {
  requireStaff(ctx, true);
  const r = db.certRequests.find(x => x.id === ctx.params.id);
  if (!r || r.status !== 'requested') throw httpError(400, 'This request has already been decided.');
  const u = db.users.find(x => x.id === r.userId), c = db.courses.find(x => x.id === r.courseId);
  if (!u || !c) throw httpError(404, 'Student or course not found');
  if (planOwing(u.id, c.id)) throw httpError(400, 'This student still has unpaid installments for this course. Issue the certificate after the plan is fully paid.');
  if (!db.certificates.some(x => x.userId === u.id && x.courseId === c.id)) {
    db.certificates.push({ id: uid(8), code: 'DBNC-' + uid(3).toUpperCase(), userId: u.id, courseId: c.id, courseTitle: c.title, studentName: u.name, issuedAt: now() });
  }
  r.status = 'approved'; r.decidedAt = now();
  notify(u.id, 'Certificate issued', 'Your certificate for ' + c.title + ' is ready. Open Certificates to download it.', '#certificates', { kind: 'update' });
  save(); json(ctx.res, 200, { ok: true });
});
route('POST', '/api/staff/cert-requests/:id/decline', async ctx => {
  requireStaff(ctx, true);
  const r = db.certRequests.find(x => x.id === ctx.params.id);
  if (!r || r.status !== 'requested') throw httpError(400, 'This request has already been decided.');
  const reason = clean(ctx.body.reason, 400);
  if (reason.length < 5) throw httpError(400, 'Tell the student briefly why it was declined.');
  r.status = 'declined'; r.reason = reason; r.decidedAt = now();
  const c = db.courses.find(x => x.id === r.courseId) || {};
  notify(r.userId, 'Certificate request declined', (c.title || 'Your course') + ': ' + reason, '#certificates', { kind: 'update' });
  save(); json(ctx.res, 200, { ok: true });
});

/* ============ Referral rewards and withdrawals ============ */
route('GET', '/api/me/referral', async ctx => {
  const user = requireUser(ctx);
  if (!user.referralCode) { user.referralCode = genReferralCode(); save(); }
  const sum = referralSummary(user);
  const referred = db.users.filter(u => u.referredBy === user.referralCode).map(u => {
    const ev = db.referralEvents.filter(e => e.referrerId === user.id && e.refereeId === u.id);
    return { name: u.name.split(' ')[0], paid: ev.length > 0, paidTotal: ev.reduce((t, e) => t + e.paidNaira, 0), earned: ev.reduce((t, e) => t + e.rewardNaira, 0) };
  });
  json(ctx.res, 200, { code: user.referralCode, link: `${PUBLIC_URL}/signup.html?ref=${user.referralCode}`, discountPercent: cfg('referralDiscountPercent'),
    rewardPercent: cfg('referrerRewardPercent'), min: sum.min, paidFriends: sum.paidFriends, needed: sum.needed, balance: sum.balance, eligible: sum.eligible, pending: sum.pending,
    totalEarned: db.referralEvents.filter(e => e.referrerId === user.id).reduce((t, e) => t + e.rewardNaira, 0),
    withdrawn: db.withdrawals.filter(w => w.userId === user.id && w.status === 'approved').reduce((t, w) => t + w.amountNaira, 0),
    withdrawals: db.withdrawals.filter(w => w.userId === user.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(w => ({ id: w.id, amount: w.amountNaira, status: w.status, createdAt: w.createdAt, bankName: w.bankName })),
    referred });
});
route('POST', '/api/me/withdrawals', async ctx => {
  const user = requireUser(ctx);
  const sum = referralSummary(user);
  if (sum.pending) throw httpError(400, 'You already have a withdrawal waiting for approval.');
  if (sum.paidFriends < sum.min) throw httpError(400, `You need ${sum.min} referred friends who have paid before you can withdraw. You have ${sum.paidFriends} so far.`);
  if (sum.balance <= 0) throw httpError(400, 'Your balance is empty.');
  const b = ctx.body;
  const bankName = clean(b.bankName, 80), accountName = clean(b.accountName, 120), accountNumber = clean(b.accountNumber, 20).replace(/\s/g, '');
  if (bankName.length < 3) throw httpError(400, 'Enter your bank name.');
  if (accountName.length < 3) throw httpError(400, 'Enter the account name.');
  if (!/^\d{10}$/.test(accountNumber)) throw httpError(400, 'Enter a 10-digit account number.');
  const open = db.referralEvents.filter(e => e.referrerId === user.id && !e.withdrawalId);
  const w = { id: uid(8), userId: user.id, amountNaira: sum.balance, eventIds: open.map(e => e.id), bankName, accountName, accountNumber, status: 'requested', createdAt: now() };
  open.forEach(e => { e.withdrawalId = w.id; });
  db.withdrawals.push(w); save();
  json(ctx.res, 201, { ok: true, message: `Withdrawal of ₦${w.amountNaira.toLocaleString('en-US')} requested. We will send it to your account once it is approved.` });
});
route('GET', '/api/staff/withdrawals', async ctx => {
  requireStaff(ctx, true);
  json(ctx.res, 200, { withdrawals: db.withdrawals.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(w => {
    const u = db.users.find(x => x.id === w.userId) || {};
    return { id: w.id, status: w.status, amount: w.amountNaira, createdAt: w.createdAt, student: u.name || '', email: u.email || '', bankName: w.bankName, accountName: w.accountName, accountNumber: w.accountNumber, friends: new Set(db.referralEvents.filter(e => w.eventIds.includes(e.id)).map(e => e.refereeId)).size };
  }) });
});
route('PATCH', '/api/staff/withdrawals/:id', async ctx => {
  requireStaff(ctx, true);
  const w = db.withdrawals.find(x => x.id === ctx.params.id);
  if (!w || w.status !== 'requested') throw httpError(400, 'This withdrawal has already been decided.');
  if (ctx.body.status === 'approved') {
    w.status = 'approved'; w.decidedAt = now();
    notify(w.userId, 'Withdrawal approved', '₦' + w.amountNaira.toLocaleString('en-US') + ' is being sent to your bank account. Start referring again to earn your next withdrawal.', '#referrals', { kind: 'payment' });
  } else if (ctx.body.status === 'declined') {
    w.status = 'declined'; w.decidedAt = now();
    db.referralEvents.filter(e => e.withdrawalId === w.id).forEach(e => { e.withdrawalId = null; });
    notify(w.userId, 'Withdrawal not approved', 'Your rewards are back in your balance. Contact us on WhatsApp if you have questions.', '#referrals', { kind: 'update' });
  } else throw httpError(400, 'Choose approved or declined.');
  save(); json(ctx.res, 200, { ok: true });
});

/* ---------- Bin (Restore): deleted products and announcements are kept for 90 days so they can be restored ---------- */
const TRASH_DAYS = 90;
function trashPurge() {
  if (!Array.isArray(db.trash)) db.trash = [];
  const cutoff = Date.now() - TRASH_DAYS * 86400000;
  const kept = db.trash.filter(t => Date.parse(t.deletedAt) > cutoff);
  if (kept.length !== db.trash.length) db.trash = kept;
}
function trashAdd(kind, data, batch) {
  if (!Array.isArray(db.trash)) db.trash = [];
  trashPurge();
  db.trash.push({ id: uid(8), kind, batch: batch || null, deletedAt: now(), data: JSON.parse(JSON.stringify(data)) });
}
function trashView(t) {
  const d = t.data || {};
  return kindView[t.kind] ? kindView[t.kind](t, d) : { id: t.id, kind: t.kind, title: d.title || d.name || 'Item', deletedAt: t.deletedAt };
}
const kindView = {
  product: (t, d) => ({ id: t.id, kind: 'product', title: d.name || 'Product', sub: [categoriesOf().find(c => c.id === d.cat)?.label || '', d.price ? '₦' + Number(d.price).toLocaleString('en-US') : 'Price on request'].filter(Boolean).join(' · '), deletedAt: t.deletedAt }),
  announcement: (t, d) => ({ id: t.id, kind: 'announcement', title: d.title || 'Announcement', sub: (d.body || '').slice(0, 90), deletedAt: t.deletedAt })
};

/* The shop order lives in its own record (db.shopOrder). Products are stored one row each, so the position of a row in a list is NOT
   saved by the database; keeping the order as an id list makes it survive restarts and reach every server instance. */
function orderedProducts() {
  const ids = db.shopOrder && Array.isArray(db.shopOrder.ids) ? db.shopOrder.ids : null;
  if (!ids || !ids.length) return db.products.slice();
  const rank = new Map(ids.map((id, i) => [id, i]));
  const listed = [], rest = [];
  db.products.forEach(p => (rank.has(p.id) ? listed : rest).push(p));
  listed.sort((a, b) => rank.get(a.id) - rank.get(b.id));
  return listed.concat(rest);   // products added after the last re-order go to the end
}

/* ---------- Shop products (create, edit, delete, images) ---------- */
route('GET', '/api/products', async ctx => {
  json(ctx.res, 200, { categories: categoriesOf(), products: orderedProducts().map(productView) });
});
route('GET', '/api/products/:id', async ctx => {
  const p = db.products.find(x => x.id === ctx.params.id);
  if (!p) throw httpError(404, 'Product not found');
  json(ctx.res, 200, { product: productView(p), categories: categoriesOf() });
});
route('GET', '/api/products/:id/image', async ctx => {
  const p = db.products.find(x => x.id === ctx.params.id);
  if (!p || !p.imageData) throw httpError(404, 'No image');
  ctx.res.writeHead(200, { 'Content-Type': p.imageData.mime, 'Cache-Control': 'no-cache' });
  ctx.res.end(Buffer.from(p.imageData.b64, 'base64'));
});
function productInput(b, existing) {
  const name = clean(b.name, 120);
  if (name.length < 2) throw httpError(400, 'Please enter the product name.');
  const cat = clean(b.cat, 40);
  if (!categoriesOf().some(c => c.id === cat)) throw httpError(400, 'Please choose a category.');
  const priceRaw = String(b.price == null ? '' : b.price).trim();
  let price = null;
  if (priceRaw !== '') {
    price = Number(priceRaw);
    if (!Number.isFinite(price) || price < 0 || price > 100000000) throw httpError(400, 'Enter a valid price, or leave it blank for "Price on request".');
  }
  return { name, cat, summary: clean(b.summary, 200), description: clean(b.description, 2000), price };
}
route('POST', '/api/staff/products', async ctx => {
  requireStaff(ctx, true);
  const input = productInput(ctx.body);
  let id = slugify(input.name), n = 2;
  while (db.products.some(p => p.id === id)) id = slugify(input.name) + '-' + n++;
  const p = Object.assign({ id, imageUrl: null, imageData: null, createdAt: now(), updatedAt: now() }, input);
  db.products.push(p);
  if (db.shopOrder && Array.isArray(db.shopOrder.ids)) db.shopOrder = { ids: db.shopOrder.ids.concat(p.id), updatedAt: now() };
  save();
  json(ctx.res, 201, { product: productView(p) });
});
route('PATCH', '/api/staff/products/:id', async ctx => {
  requireStaff(ctx, true);
  const p = db.products.find(x => x.id === ctx.params.id);
  if (!p) throw httpError(404, 'Product not found');
  Object.assign(p, productInput(ctx.body, p), { updatedAt: now() });
  save();
  json(ctx.res, 200, { product: productView(p) });
});
/* The admin drags rows (or types a position) and sends the new id order here. The shop and the admin list both read it through orderedProducts(). */
route('PUT', '/api/staff/products/order', async ctx => {
  requireStaff(ctx, true);
  const ids = Array.isArray(ctx.body.ids) ? ctx.body.ids.map(String) : null;
  if (!ids || !ids.length) throw httpError(400, 'Send the product ids in the order you want.');
  const byId = new Map(db.products.map(x => [x.id, x]));
  const seen = new Set(), first = [];
  ids.forEach(id => { if (byId.has(id) && !seen.has(id)) { seen.add(id); first.push(byId.get(id)); } });
  // products that were not in the list (for example added meanwhile) keep their relative order after the listed ones
  const rest = orderedProducts().filter(x => !seen.has(x.id));
  const all = first.concat(rest);
  db.products = all;
  // ids of products that are in the bin stay in the list, so a restored product goes back to its old place
  const binned = (db.shopOrder && Array.isArray(db.shopOrder.ids) ? db.shopOrder.ids : []).filter(id => !byId.has(id));
  db.shopOrder = { ids: all.map(x => x.id).concat(binned), updatedAt: now() };
  save();
  json(ctx.res, 200, { ok: true, count: db.products.length });
});
route('DELETE', '/api/staff/products/:id', async ctx => {
  requireStaff(ctx, true);
  const gone = db.products.find(x => x.id === ctx.params.id);
  if (gone) trashAdd('product', gone);
  db.products = db.products.filter(x => x.id !== ctx.params.id);
  save();
  json(ctx.res, 200, { ok: true, binned: !!gone });
});
route('DELETE', '/api/staff/products', async ctx => {
  // Delete all shop products. The admin page asks the admin to confirm first, and the server asks again so a stray request cannot wipe the shop.
  requireStaff(ctx, true);
  if (ctx.query.get('confirm') !== 'DELETE-ALL') throw httpError(400, 'Please confirm that you want to delete every shop product.');
  const deleted = db.products.length, batch = uid(6);
  orderedProducts().forEach(p => trashAdd('product', p, batch));   // kept in the bin so Restore can bring them back
  db.products = []; save();
  json(ctx.res, 200, { ok: true, deleted, restorable: true });
});
route('POST', '/api/staff/products/restore-defaults', async ctx => {
  // Puts back any of the original catalogue products that are missing. Products the admin has added or edited are not touched.
  requireStaff(ctx, true);
  let added = 0;
  productSeed.products.forEach(sp => {
    if (db.products.some(x => x.id === sp.id)) return;
    db.products.push({ id: sp.id, name: sp.name, cat: sp.cat, summary: sp.summary || '', description: sp.description || '', price: sp.price, imageUrl: sp.image || null, imageData: null, createdAt: now(), updatedAt: now() });
    added++;
  });
  save();
  json(ctx.res, 200, { ok: true, added });
});
route('POST', '/api/staff/products/:id/image', async ctx => {
  requireStaff(ctx, true);
  const p = db.products.find(x => x.id === ctx.params.id);
  if (!p) throw httpError(404, 'Product not found');
  p.imageData = validImage(ctx.body.data); p.imageUrl = null; p.updatedAt = now(); save();
  json(ctx.res, 200, { product: productView(p) });
});
route('DELETE', '/api/staff/products/:id/image', async ctx => {
  requireStaff(ctx, true);
  const p = db.products.find(x => x.id === ctx.params.id);
  if (!p) throw httpError(404, 'Product not found');
  p.imageData = null; p.imageUrl = null; p.updatedAt = now(); save();
  json(ctx.res, 200, { product: productView(p) });
});


/* ---------- Bin: list, restore and empty ---------- */
const TRASH_KINDS = ['product', 'announcement'];
route('GET', '/api/staff/trash', async ctx => {
  requireStaff(ctx, true);
  const kind = ctx.query.get('kind') || '';
  if (!TRASH_KINDS.includes(kind)) throw httpError(400, 'Unknown kind of item.');
  trashPurge();
  const items = db.trash.filter(t => t.kind === kind).sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt))).map(trashView);
  json(ctx.res, 200, { items, keepDays: TRASH_DAYS });
});
route('POST', '/api/staff/trash/restore', async ctx => {
  requireStaff(ctx, true);
  const kind = String(ctx.body.kind || '');
  if (!TRASH_KINDS.includes(kind)) throw httpError(400, 'Unknown kind of item.');
  trashPurge();
  const want = ctx.body.all ? null : new Set((Array.isArray(ctx.body.ids) ? ctx.body.ids : []).map(String));
  if (want && !want.size) throw httpError(400, 'Choose what to restore.');
  const picked = db.trash.filter(t => t.kind === kind && (!want || want.has(t.id)));
  let restored = 0, skipped = 0;
  if (kind === 'product') {
    picked.forEach(t => {
      if (db.products.some(x => x.id === t.data.id)) { skipped++; return; }   // a product with this id is already in the shop
      db.products.push(Object.assign({}, t.data, { updatedAt: now() }));
      restored++;
    });
    // put restored products back in the place they had in the shop order
    db.products = orderedProducts();
    if (db.shopOrder && Array.isArray(db.shopOrder.ids)) {
      const have = new Set(db.shopOrder.ids);
      const add = db.products.map(x => x.id).filter(id => !have.has(id));
      if (add.length) db.shopOrder = { ids: db.shopOrder.ids.concat(add), updatedAt: now() };
    }
  } else if (kind === 'announcement') {
    announcementsWithIds();
    picked.forEach(t => {
      if (db.announcements.some(a => a.id === t.data.id)) { skipped++; return; }
      db.announcements.push(t.data); restored++;
    });
    db.announcements.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }
  const done = new Set(picked.map(t => t.id));
  db.trash = db.trash.filter(t => !done.has(t.id));
  save();
  json(ctx.res, 200, { ok: true, restored, skipped });
});
route('DELETE', '/api/staff/trash', async ctx => {
  requireStaff(ctx, true);
  const kind = ctx.query.get('kind') || '';
  if (!TRASH_KINDS.includes(kind)) throw httpError(400, 'Unknown kind of item.');
  if (ctx.query.get('confirm') !== 'EMPTY-BIN') throw httpError(400, 'Please confirm that you want to remove these items for good.');
  const before = db.trash.length;
  db.trash = db.trash.filter(t => t.kind !== kind);
  save();
  json(ctx.res, 200, { ok: true, removed: before - db.trash.length });
});

/* ---------- Selected work (homepage "Recent frames") ---------- */
route('GET', '/api/works', async ctx => {
  json(ctx.res, 200, { works: db.works.slice().reverse().map(workView) });
});
route('GET', '/api/works/:id/image', async ctx => {
  const w = db.works.find(x => x.id === ctx.params.id);
  if (!w || !w.imageData) throw httpError(404, 'No image');
  ctx.res.writeHead(200, { 'Content-Type': w.imageData.mime, 'Cache-Control': 'no-cache' });
  ctx.res.end(Buffer.from(w.imageData.b64, 'base64'));
});
function workInput(b) {
  const title = clean(b.title, 120);
  if (title.length < 2) throw httpError(400, 'Please enter a title for this work.');
  const category = slugify(b.category || 'studio');
  return { title, category, caption: clean(b.caption, 40) || category, alt: clean(b.alt, 160) || title };
}
route('POST', '/api/staff/works', async ctx => {
  requireStaff(ctx, true);
  const input = workInput(ctx.body);
  const w = Object.assign({ id: 'work-' + uid(6), imageUrl: null, imageData: null, createdAt: now(), updatedAt: now() }, input);
  if (ctx.body.data) w.imageData = validImage(ctx.body.data); else throw httpError(400, 'Please add an image for this work.');
  db.works.push(w); save();
  json(ctx.res, 201, { work: workView(w) });
});
route('PATCH', '/api/staff/works/:id', async ctx => {
  requireStaff(ctx, true);
  const w = db.works.find(x => x.id === ctx.params.id);
  if (!w) throw httpError(404, 'Work not found');
  Object.assign(w, workInput(ctx.body), { updatedAt: now() });
  save();
  json(ctx.res, 200, { work: workView(w) });
});
route('DELETE', '/api/staff/works/:id', async ctx => {
  requireStaff(ctx, true);
  db.works = db.works.filter(x => x.id !== ctx.params.id);
  save();
  json(ctx.res, 200, { ok: true });
});
route('POST', '/api/staff/works/:id/image', async ctx => {
  requireStaff(ctx, true);
  const w = db.works.find(x => x.id === ctx.params.id);
  if (!w) throw httpError(404, 'Work not found');
  w.imageData = validImage(ctx.body.data); w.imageUrl = null; w.updatedAt = now(); save();
  json(ctx.res, 200, { work: workView(w) });
});

/* ---------- Newsletter (footer sign-up) ---------- */
route('POST', '/api/newsletter', async ctx => {
  if (limited('nl:' + clientIp(ctx.req), 6, 15 * 60 * 1000)) throw httpError(429, 'Too many attempts. Please try again later.');
  const email = clean(ctx.body.email, 120).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'Please enter a valid email address.');
  if (!db.newsletter) db.newsletter = [];
  const existing = db.newsletter.find(n => n.email === email);
  if (existing) {
    if (!existing.coupon) { existing.coupon = newCoupon(); save(); }
    return json(ctx.res, 200, { ok: true, message: "You are already subscribed. Here is your coupon.", coupon: existing.couponUsed ? null : existing.coupon, discount: 30 });
  }
  const rec = { email, createdAt: now(), coupon: newCoupon(), couponUsed: false };
  db.newsletter.push(rec);
  save();
  json(ctx.res, 201, { ok: true, message: 'Thank you. Your 30% coupon is ready.', coupon: rec.coupon, discount: 30 });
});

route('GET', '/api/staff/newsletter', async ctx => {
  requireStaff(ctx, true);
  json(ctx.res, 200, { subscribers: (db.newsletter || []).slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
});

route('DELETE', '/api/staff/newsletter', async ctx => {
  requireStaff(ctx, true);
  const email = clean(ctx.query.get('email'), 120).toLowerCase();
  db.newsletter = (db.newsletter || []).filter(n => n.email !== email);
  save();
  json(ctx.res, 200, { ok: true });
});

route('GET', '/api/auth/google', async ctx => {
  if (!process.env.GOOGLE_CLIENT_ID) return redirect(ctx.res, '/login.html?error=google');
  const state = crypto.randomBytes(16).toString('hex');
  const remember = ctx.query.get('remember') === '1' ? '1' : '0';
  const ref = clean(ctx.query.get('ref'), 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const qr = qrSourceOf(ctx.query.get('qr'));
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: `${PUBLIC_URL}/api/auth/google/callback`,
    response_type: 'code', scope: 'openid email profile', state, prompt: 'select_account'
  });
  redirect(ctx.res, 'https://accounts.google.com/o/oauth2/v2/auth?' + params.toString(),
    { 'Set-Cookie': [`gstate=${state}.${remember}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${COOKIE_SECURE ? '; Secure' : ''}`,
      `gref=${ref}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${COOKIE_SECURE ? '; Secure' : ''}`,
      `gqr=${qr}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${COOKIE_SECURE ? '; Secure' : ''}`] });
});

route('GET', '/api/auth/google/callback', async ctx => {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) return redirect(ctx.res, '/login.html?error=google');
  const raw = (ctx.req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('gstate='));
  const [savedState, remember] = raw ? raw.slice(7).split('.') : [];
  const code = ctx.query.get('code');
  if (!savedState || !code || savedState !== ctx.query.get('state')) return redirect(ctx.res, '/login.html?error=google');
  try {
    const tr = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: `${PUBLIC_URL}/api/auth/google/callback`, grant_type: 'authorization_code' })
    });
    const tok = await tr.json();
    if (!tok.access_token) throw new Error('no token');
    const info = await (await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: 'Bearer ' + tok.access_token } })).json();
    if (!info.email || info.email_verified === false) throw new Error('email not verified');
    const email = String(info.email).toLowerCase();
    let user = db.users.find(u => u.email === email);
    if (!user) {
      const gr = (ctx.req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('gref='));
      const refCode = gr ? gr.slice(5).toUpperCase() : '';
      const referrer = refCode ? db.users.find(u => u.referralCode === refCode && u.email !== email) : null;
      user = { id: uid(), name: clean(info.name || email.split('@')[0], 80), email, phone: '', role: 'student',
        passHash: hashPassword(crypto.randomBytes(24).toString('hex')), createdAt: now(), profile: {},
        referralCode: genReferralCode(), referredBy: referrer ? referrer.referralCode : null };
      const gq = (ctx.req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('gqr='));
      recordQrSignup(user, gq ? qrSourceOf(gq.slice(4)) : '');
      db.users.push(user); save();
    }
    if (isStaff(user)) return redirect(ctx.res, '/staff-login.html');
    return redirect(ctx.res, '/dashboard.html', { 'Set-Cookie': sessionCookie(user, remember === '1') });
  } catch (e) {
    console.error('Google sign-in failed:', e.message);
    return redirect(ctx.res, '/login.html?error=google');
  }
});

/* ---------- Student dashboard ---------- */
route('GET', '/api/dashboard', async ctx => {
  const user = requireUser(ctx);
  const courses = db.courses.map(c => courseView(c, user));
  const enrolled = courses.filter(c => c.enrolled);
  let next = null;
  for (const c of enrolled) {
    const l = c.lessons.find(x => !x.completed && !x.locked);
    if (l) { next = { courseId: c.id, courseTitle: c.title, lessonId: l.id, lessonTitle: l.title }; break; }
  }
  const payments = db.payments.filter(p => p.userId === user.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5)
    .map(p => ({ reference: p.reference, courseTitle: (db.courses.find(c => c.id === p.courseId) || {}).title || 'Course', amount: p.amountKobo / 100, status: p.status, createdAt: p.createdAt }));
  const liveNow = db.sessions.filter(s => s.status === 'live' && enrolled.some(c => c.id === s.courseId))
    .map(s => sessionView(s, user));
  json(ctx.res, 200, {
    user: publicUser(user),
    stats: {
      enrolled: enrolled.length,
      completedLessons: enrolled.reduce((s, c) => s + c.completed, 0),
      totalLessons: enrolled.reduce((s, c) => s + c.total, 0),
      avgProgress: enrolled.length ? Math.round(enrolled.reduce((s, c) => s + c.progress, 0) / enrolled.length) : 0
    },
    next, courses, liveNow, announcements: db.announcements, payments,
    plans: db.plans.filter(p => p.userId === user.id && p.status === 'active').map(planView)
  });
});

/* ---------- Courses and lessons ---------- */
route('GET', '/api/course-categories', async ctx => json(ctx.res, 200, { categories: COURSE_CATEGORIES }));
route('GET', '/api/courses', async ctx => json(ctx.res, 200, { currency: CURRENCY, courses: db.courses.map(c => courseView(c, ctx.user)) }));

route('GET', '/api/courses/:id', async ctx => {
  const course = db.courses.find(c => c.id === ctx.params.id);
  if (!course) throw httpError(404, 'Course not found');
  json(ctx.res, 200, { course: courseView(course, ctx.user) });
});

// The price a student pays for a course today: one discount only (coupon, referral or QR), whichever applies
function enrolPrice(user, course, code) {
  let amountKobo = course.price * 100, couponCode = '';
  if (code) {
    const sub = (db.newsletter || []).find(n => n.coupon === code);
    if (!sub || sub.email !== user.email || sub.couponUsed) throw httpError(400, 'That coupon code is not valid for your account.');
    amountKobo = Math.round(course.price * 100 * 0.7);
    couponCode = code;
  } else {
    const first = !db.payments.some(x => x.userId === user.id && x.status === 'success');
    const refPct = user.referredBy && first ? cfg('referralDiscountPercent') : 0, qr = qrOffer(user), qrPct = qr ? qr.percent : 0;
    const pct = Math.max(refPct, qrPct);   // one discount only: whichever is bigger
    if (pct > 0) { amountKobo = Math.round(course.price * 100 * (100 - pct) / 100); couponCode = qrPct >= refPct ? 'QR' + qr.source.toUpperCase().slice(0, 12) : 'REFERRAL'; }
  }
  return { amountKobo, couponCode };
}
function enrollableCourse(user, id) {
  const course = db.courses.find(c => c.id === id);
  if (!course) throw httpError(404, 'Course not found');
  if (course.comingSoon) throw httpError(403, 'This course is coming soon. Enrolment will open later.');
  return course;
}
// What a student can pick at checkout for this course: pay once, or the instalment options with their dates
route('GET', '/api/courses/:id/payment-options', async ctx => {
  const user = requireUser(ctx);
  const course = enrollableCourse(user, ctx.params.id);
  if (course.price === 0) return json(ctx.res, 200, { free: true });
  const { amountKobo } = enrolPrice(user, course, clean(ctx.query.get('coupon'), 20).toUpperCase());
  const total = Math.round(amountKobo / 100);
  json(ctx.res, 200, { totalNaira: total, installments: installmentOffer([course], total).map(offerView),
    rules: { graceDays: cfg('installmentGraceDays'), defaultDays: cfg('installmentDefaultDays') } });
});

route('POST', '/api/courses/:id/enroll', async ctx => {
  const user = requireUser(ctx);
  const course = enrollableCourse(user, ctx.params.id);
  if (course.price === 0) return json(ctx.res, 200, { free: true, courseId: course.id });
  if (enrollmentFor(user.id, course.id)) return json(ctx.res, 200, { alreadyEnrolled: true, courseId: course.id });
  const { amountKobo } = enrolPrice(user, course, clean(ctx.body.coupon, 20).toUpperCase());
  const want = Number(ctx.body.plan) || 0;     // 0 = pay once, 2 or 3 = instalments
  if (want) {
    const offer = installmentOffer([course], Math.round(amountKobo / 100)).find(o => o.count === want);
    if (!offer) throw httpError(400, 'That installment plan is not available for this course right now. Please pay in full or choose another option.');
    const plan = createPlan(user, { kind: 'course', courseId: course.id, courseIds: [course.id], title: course.title, totalNaira: amountKobo / 100, offer });
    const order = createOrder(user, { kind: 'course', courseId: course.id, amountNaira: plan.schedule[0].amountNaira, planId: plan.id, installmentNo: 1 });
    return json(ctx.res, 200, { order: orderView(order) });
  }
  return json(ctx.res, 200, { order: orderView(createOrder(user, { kind: 'course', courseId: course.id, amountNaira: amountKobo / 100 })) });
});

/* ---------- Installment plans: the student's side ---------- */
route('GET', '/api/me/plans', async ctx => {
  const user = requireUser(ctx);
  json(ctx.res, 200, { plans: db.plans.filter(p => p.userId === user.id && p.status !== 'pending').sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(planView) });
});
// Opens the bank-transfer page for the next instalment, or for the whole remaining balance
route('POST', '/api/me/plans/:id/pay', async ctx => {
  const user = requireUser(ctx);
  const plan = db.plans.find(p => p.id === ctx.params.id && p.userId === user.id);
  if (!plan) throw httpError(404, 'Payment plan not found');
  const order = planOrderFor(user, plan, ctx.body && ctx.body.settle === true);
  save(); json(ctx.res, 200, { order: orderView(order) });
});

route('GET', '/api/payments', async ctx => {
  const user = requireUser(ctx);
  const list = db.payments.filter(p => p.userId === user.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(p => ({ reference: p.reference, courseId: p.courseId, courseTitle: (db.courses.find(c => c.id === p.courseId) || db.bundles.find(b => b.id === p.bundleId) || {}).title || 'Course', amount: p.amountKobo / 100, status: p.status, createdAt: p.createdAt, paidAt: p.paidAt || null,
      installment: p.planId ? (p.installmentNo === 'balance' ? 'Remaining balance' : `Installment ${p.installmentNo} of ${(db.plans.find(x => x.id === p.planId) || {}).count || ''}`) : '' }));
  json(ctx.res, 200, { payments: list });
});

route('GET', '/api/payments/verify', async ctx => {
  const user = requireUser(ctx);
  const reference = ctx.query.get('reference') || '';
  if (!db.payments.find(p => p.reference === reference && p.userId === user.id)) throw httpError(404, 'Payment not found');
  const result = await fulfil(reference);
  json(ctx.res, 200, { status: result.status, courseId: result.courseId });
});

route('GET', '/api/lessons/:id', async ctx => {
  const user = requireUser(ctx);
  const entry = findLesson(ctx.params.id);
  if (!entry) throw httpError(404, 'Lesson not found');
  const { course, lesson } = entry;
  if (!(lesson.free || courseAccess(user, course))) {
    return json(ctx.res, 403, { error: 'locked', message: 'This lesson unlocks when you enrol in the course.', course: { id: course.id, title: course.title, price: course.price, comingSoon: !!course.comingSoon, paused: !!enrollmentFor(user.id, course.id), plan: planBrief(user.id, course.id) } });
  }
  const idx = course.lessons.findIndex(l => l.id === lesson.id);
  const done = validLessonCompletion(user, course, lesson);
  const cv = courseView(course, user).lessons[idx];
  if (cv && cv.gated) {
    const prevL = course.lessons[idx - 1];
    return json(ctx.res, 403, { error: 'This lesson is still locked.', gated: true, waiting: !!cv.waiting, opensOn: cv.opensOn || null, opensOnLabel: cv.opensOn ? fmtDay(cv.opensOn) : null, message: cv.lockReason, previous: { id: prevL.id, title: prevL.title, number: idx } });
  }
  const nextLesson = course.lessons[idx + 1];
  const nextCv = nextLesson ? courseView(course, user).lessons[idx + 1] : null;
  const journey = {
    requirements: lessonRequirements(user, course, lesson),
    sessions: lessonSessions(course, lesson).map(s => sessionView(s, user)),
    assignments: db.assignments.filter(a => a.courseId === course.id && a.lessonId === lesson.id).map(a => {
      const mine = db.submissions.find(x => x.assignmentId === a.id && x.userId === user.id);
      return { id: a.id, title: a.title, instructions: a.instructions, dueAt: a.dueAt || null, maxMarks: a.maxMarks,
        submission: mine ? { text: mine.text, link: mine.link, submittedAt: mine.submittedAt, marks: mine.marks ?? null, feedback: mine.feedback || '', graded: mine.marks != null } : null };
    }),
    nextTitle: course.lessons[idx + 1] ? course.lessons[idx + 1].title : null,
    nextLocked: !!(nextCv && nextCv.gated), nextLockReason: nextCv ? nextCv.lockReason : '',
    nextOpensOn: nextCv ? (nextCv.opensOn || null) : null,
    nextOpensLabel: nextCv && nextCv.opensOn ? fmtDay(nextCv.opensOn) : null,
    nextOpenNow: !nextCv || !nextCv.gated
  };
  json(ctx.res, 200, {
    journey,
    lesson: { id: lesson.id, title: lesson.title, body: lesson.body },
    course: { id: course.id, title: course.title },
    prev: course.lessons[idx - 1]?.id || null, next: course.lessons[idx + 1]?.id || null, completed: done,
    nextLocked: !!(nextCv && nextCv.gated), nextWaiting: !!(nextCv && nextCv.waiting),
    position: idx + 1, total: course.lessons.length,
    resources: (lesson.resources || []).filter(r => r && /^https?:\/\//.test(r.url)).map(r => ({ title: clean(r.title, 120) || 'Resource', url: r.url })),
    note: (db.notes.find(n => n.userId === user.id && n.lessonId === lesson.id) || {}).text || '',
    minutes: lesson.minutes || null
  });
});

route('POST', '/api/lessons/:id/complete', async ctx => {
  const user = requireUser(ctx);
  const entry = findLesson(ctx.params.id);
  if (!entry) throw httpError(404, 'Lesson not found');
  if (!(entry.lesson.free || courseAccess(user, entry.course))) throw httpError(403, 'This lesson is locked.');
  if (!isStaff(user)) {
    const li = entry.course.lessons.findIndex(l => l.id === entry.lesson.id);
    const cv = courseView(entry.course, user).lessons[li];
    if (cv && cv.gated) throw httpError(403, cv.lockReason);
    const req = lessonRequirements(user, entry.course, entry.lesson);
    if (!req.ready) throw httpError(400, 'Not finished yet: ' + req.missing.join('; ') + '.');
  }
  if (!db.progress.find(p => p.userId === user.id && p.lessonId === entry.lesson.id)) {
    db.progress.push({ userId: user.id, lessonId: entry.lesson.id, completedAt: now() }); save();
  }
  json(ctx.res, 200, { ok: true });
});

/* ---------- Live classes (YouTube Live or Google Meet / Zoom links) ---------- */
function canSeeCourse(user, courseId) {
  const c = db.courses.find(x => x.id === courseId);
  return !!c && (isStaff(user) || courseAccess(user, c));
}

/* Consolidated student class data: one authenticated request instead of N course requests. */
route('GET', '/api/me/sessions', async ctx => {
  const user = requireUser(ctx);
  const allowed = new Set(db.courses.filter(c => canSeeCourse(user, c.id)).map(c => c.id));
  const sessions = db.sessions.filter(s => allowed.has(s.courseId))
    .sort((a, b) => (a.startsAt || '').localeCompare(b.startsAt || ''))
    .map(s => sessionView(s, user));
  json(ctx.res, 200, { sessions });
});

route('GET', '/api/me/assignments', async ctx => {
  const user = requireUser(ctx);
  const allowed = new Set(db.courses.filter(c => canSeeCourse(user, c.id)).map(c => c.id));
  const mine = new Map(db.submissions.filter(s => s.userId === user.id).map(s => [s.assignmentId, s]));
  const grouped = new Map();
  db.assignments.filter(a => allowed.has(a.courseId)).forEach(a => {
    const sub = mine.get(a.id);
    const item = {
      id: a.id, lessonId: a.lessonId || null, title: a.title, instructions: a.instructions,
      dueAt: a.dueAt || null, maxMarks: a.maxMarks,
      submission: sub ? { id: sub.id, text: sub.text, link: sub.link, submittedAt: sub.submittedAt,
        marks: sub.marks ?? null, feedback: sub.feedback || '', gradedAt: sub.gradedAt || null,
        grade: sub.marks == null ? null : gradeOf(sub.marks, a.maxMarks) } : null
    };
    if (!grouped.has(a.courseId)) grouped.set(a.courseId, []);
    grouped.get(a.courseId).push(item);
  });
  for (const items of grouped.values()) items.sort((a,b) => (a.dueAt || '').localeCompare(b.dueAt || ''));
  json(ctx.res, 200, { courses: [...grouped].map(([courseId, assignments]) => ({ courseId, assignments })) });
});

route('GET', '/api/courses/:id/sessions', async ctx => {
  const user = requireUser(ctx);
  if (!canSeeCourse(user, ctx.params.id)) throw httpError(403, 'Enrol in this course to join its live classes.');
  const list = db.sessions.filter(s => s.courseId === ctx.params.id)
    .sort((a, b) => (a.startsAt || '').localeCompare(b.startsAt || '')).map(s => sessionView(s, user));
  json(ctx.res, 200, { sessions: list });
});

route('GET', '/api/sessions/:id/chat', async ctx => {
  const user = requireUser(ctx);
  const s = db.sessions.find(x => x.id === ctx.params.id);
  if (!s) throw httpError(404, 'Session not found');
  if (!canSeeCourse(user, s.courseId)) throw httpError(403, 'Enrol in this course to join the chat.');
  const after = ctx.query.get('after') || '';
  const msgs = db.chat.filter(m => m.sessionId === s.id && (!after || m.createdAt > after)).slice(-200)
    .map(m => ({ id: m.id, name: m.name, role: m.role, text: m.text, createdAt: m.createdAt, mine: m.userId === user.id }));
  json(ctx.res, 200, { messages: msgs, serverTime: now() });
});

route('POST', '/api/sessions/:id/chat', async ctx => {
  const user = requireUser(ctx);
  const s = db.sessions.find(x => x.id === ctx.params.id);
  if (!s) throw httpError(404, 'Session not found');
  if (!canSeeCourse(user, s.courseId)) throw httpError(403, 'Enrol in this course to join the chat.');
  if (s.chatOpen === false && !isStaff(user)) throw httpError(403, 'Chat is closed for this class.');
  if (limited('chat:' + user.id, 25)) throw httpError(429, 'You are sending messages too fast. Please slow down.');
  const text = clean(ctx.body.text, 500);
  if (!text) throw httpError(400, 'Type a message first.');
  const msg = { id: uid(), sessionId: s.id, userId: user.id, name: user.name, role: user.role, text, createdAt: now() };
  db.chat.push(msg);
  if (db.chat.length > 5000) db.chat = db.chat.slice(-5000);
  save();
  json(ctx.res, 201, { message: { id: msg.id, name: msg.name, role: msg.role, text: msg.text, createdAt: msg.createdAt, mine: true } });
});

/* ---------- Assignments ---------- */
route('GET', '/api/courses/:id/assignments', async ctx => {
  const user = requireUser(ctx);
  if (!canSeeCourse(user, ctx.params.id)) throw httpError(403, 'Enrol in this course to see its assignments.');
  const list = db.assignments.filter(a => a.courseId === ctx.params.id).sort((a, b) => (a.dueAt || '').localeCompare(b.dueAt || '')).map(a => {
    const mine = db.submissions.find(s => s.assignmentId === a.id && s.userId === user.id);
    return {
      id: a.id, lessonId: a.lessonId || null, title: a.title, instructions: a.instructions, dueAt: a.dueAt || null, maxMarks: a.maxMarks,
      submission: mine ? { id: mine.id, text: mine.text, link: mine.link, submittedAt: mine.submittedAt, marks: mine.marks ?? null, feedback: mine.feedback || '', gradedAt: mine.gradedAt || null, grade: mine.marks == null ? null : gradeOf(mine.marks, a.maxMarks) } : null
    };
  });
  json(ctx.res, 200, { assignments: list });
});

route('POST', '/api/assignments/:id/submit', async ctx => {
  const user = requireUser(ctx);
  const a = db.assignments.find(x => x.id === ctx.params.id);
  if (!a) throw httpError(404, 'Assignment not found');
  if (!canSeeCourse(user, a.courseId)) throw httpError(403, 'Enrol in this course to submit.');
  const text = clean(ctx.body.text, 5000);
  const link = clean(ctx.body.link, 500);
  if (!text && !link) throw httpError(400, 'Write your answer or paste a link to your work.');
  if (link && !/^https?:\/\//i.test(link)) throw httpError(400, 'The link must start with http:// or https://');
  let sub = db.submissions.find(s => s.assignmentId === a.id && s.userId === user.id);
  if (sub && sub.marks != null && !(sub.resubmitRequested && cfgBool('allowResubmission'))) throw httpError(409, 'This assignment has been graded and can no longer be changed.');
  if (sub && sub.marks != null) { sub.marks = null; sub.gradedAt = null; sub.resubmitRequested = false; }
  if (sub) { sub.text = text; sub.link = link; sub.submittedAt = now(); }
  else { sub = { id: uid(), assignmentId: a.id, userId: user.id, text, link, submittedAt: now(), marks: null, feedback: '' }; db.submissions.push(sub); }
  save();
  json(ctx.res, 201, { ok: true, submittedAt: sub.submittedAt });
});

/* ---------- Staff: live classes, chat, assignments ---------- */
const SESSION_STATUS = ['scheduled', 'live', 'ended'];

route('POST', '/api/staff/sessions', async ctx => {
  requireStaff(ctx);
  const b = ctx.body;
  const course = db.courses.find(c => c.id === b.courseId);
  if (!course) throw httpError(400, 'Choose a course.');
  const title = clean(b.title, 120);
  if (title.length < 3) throw httpError(400, 'Give the live class a title.');
  const status = SESSION_STATUS.includes(b.status) ? b.status : 'scheduled';
  const lessonId = b.lessonId && course.lessons.some(l => l.id === b.lessonId) ? b.lessonId : null;
  const s = { id: uid(), courseId: course.id, lessonId, title, startsAt: clean(b.startsAt, 40) || null, status, durationMinutes: Math.min(600, Math.max(15, Math.round(Number(b.durationMinutes) || 120))), youtubeUrl: clean(b.youtubeUrl, 300), joinUrl: clean(b.joinUrl, 300), recordingUrl: clean(b.recordingUrl, 300), chatOpen: true, createdAt: now() };
  if (b.youtubeUrl && !youtubeId(b.youtubeUrl)) throw httpError(400, 'That YouTube link is not valid.');
  db.sessions.push(s); save();
  studentsWithAccess(course).forEach(u => notify(u.id, 'Live class scheduled', s.title + (s.startsAt ? '\nStarts ' + s.startsAt : ''), '#live', { kind: 'live', course: course.title }));
  json(ctx.res, 201, { session: sessionView(s, null) });
});

route('PATCH', '/api/staff/sessions/:id', async ctx => {
  requireStaff(ctx);
  const s = db.sessions.find(x => x.id === ctx.params.id);
  if (!s) throw httpError(404, 'Session not found');
  const b = ctx.body;
  if (b.title !== undefined) s.title = clean(b.title, 120);
  if (b.startsAt !== undefined) s.startsAt = clean(b.startsAt, 40) || null;
  if (b.durationMinutes !== undefined) s.durationMinutes = Math.min(600, Math.max(15, Math.round(Number(b.durationMinutes) || 120)));
  if (b.youtubeUrl !== undefined) {
    if (b.youtubeUrl && !youtubeId(b.youtubeUrl)) throw httpError(400, 'That YouTube link is not valid.');
    s.youtubeUrl = clean(b.youtubeUrl, 300);
  }
  if (b.joinUrl !== undefined) s.joinUrl = clean(b.joinUrl, 300);
  if (b.recordingUrl !== undefined) s.recordingUrl = clean(b.recordingUrl, 300);
  if (b.status !== undefined && SESSION_STATUS.includes(b.status)) {
    const wasLive = s.status === 'live';
    s.status = b.status;
    if (s.status === 'live' && !wasLive) {
      s.liveStartedAt = s.liveStartedAt || now();
      const c = db.courses.find(x => x.id === s.courseId);
      if (c) studentsWithAccess(c).forEach(u => notify(u.id, 'Class is live now', s.title + '\nJoin from your lesson or the Live classes page.', '#live', { kind: 'live', course: c.title }));
    }
  }
  if (b.chatOpen !== undefined) s.chatOpen = !!b.chatOpen;
  if (b.lessonId !== undefined) {
    const c = db.courses.find(x => x.id === s.courseId);
    s.lessonId = b.lessonId && c && c.lessons.some(l => l.id === b.lessonId) ? b.lessonId : null;
  }
  save();
  json(ctx.res, 200, { session: sessionView(s, null) });
});

route('DELETE', '/api/staff/sessions/:id', async ctx => {
  requireStaff(ctx, true);
  db.sessions = db.sessions.filter(s => s.id !== ctx.params.id);
  db.chat = db.chat.filter(m => m.sessionId !== ctx.params.id);
  save(); json(ctx.res, 200, { ok: true });
});

route('GET', '/api/staff/sessions/:id/chat', async ctx => {
  requireStaff(ctx);
  json(ctx.res, 200, { messages: db.chat.filter(m => m.sessionId === ctx.params.id).slice(-300).map(m => ({ id: m.id, name: m.name, role: m.role, text: m.text, createdAt: m.createdAt })) });
});

route('DELETE', '/api/staff/chat/:id', async ctx => {
  requireStaff(ctx);
  db.chat = db.chat.filter(m => m.id !== ctx.params.id); save();
  json(ctx.res, 200, { ok: true });
});

route('POST', '/api/staff/assignments', async ctx => {
  requireStaff(ctx);
  const b = ctx.body;
  const course = db.courses.find(c => c.id === b.courseId);
  if (!course) throw httpError(400, 'Choose a course.');
  const title = clean(b.title, 120);
  if (title.length < 3) throw httpError(400, 'Give the assignment a title.');
  const maxMarks = Math.max(1, Math.min(1000, Number(b.maxMarks) || 100));
  const lessonId = b.lessonId && course.lessons.some(l => l.id === b.lessonId) ? b.lessonId : null;
  const a = { id: uid(), courseId: course.id, lessonId, title, instructions: clean(b.instructions, 5000), dueAt: clean(b.dueAt, 40) || null, maxMarks, createdAt: now() };
  db.assignments.push(a); save();
  studentsWithAccess(course).forEach(u => notify(u.id, 'New assignment: ' + a.title,
    [a.instructions ? a.instructions.slice(0, 220) : '', a.dueAt ? 'Due ' + a.dueAt : ''].filter(Boolean).join('\n') || 'Open your assignments to see the details.',
    '#assignments', { kind: 'assignment', course: course.title, marks: a.maxMarks }));
  json(ctx.res, 201, { assignment: a });
});

route('PATCH', '/api/staff/assignments/:id', async ctx => {
  requireStaff(ctx);
  const a = db.assignments.find(x => x.id === ctx.params.id);
  if (!a) throw httpError(404, 'Assignment not found');
  const b = ctx.body;
  if (b.title !== undefined) a.title = clean(b.title, 120);
  if (b.instructions !== undefined) a.instructions = clean(b.instructions, 5000);
  if (b.dueAt !== undefined) a.dueAt = clean(b.dueAt, 40) || null;
  if (b.maxMarks !== undefined) a.maxMarks = Math.max(1, Math.min(1000, Number(b.maxMarks) || a.maxMarks));
  if (b.lessonId !== undefined) {
    const c = db.courses.find(x => x.id === a.courseId);
    a.lessonId = b.lessonId && c && c.lessons.some(l => l.id === b.lessonId) ? b.lessonId : null;
  }
  save(); json(ctx.res, 200, { assignment: a });
});

route('DELETE', '/api/staff/assignments/:id', async ctx => {
  requireStaff(ctx, true);
  db.assignments = db.assignments.filter(a => a.id !== ctx.params.id);
  db.submissions = db.submissions.filter(s => s.assignmentId !== ctx.params.id);
  save(); json(ctx.res, 200, { ok: true });
});

route('GET', '/api/staff/assignments/:id/submissions', async ctx => {
  requireStaff(ctx);
  const a = db.assignments.find(x => x.id === ctx.params.id);
  if (!a) throw httpError(404, 'Assignment not found');
  const rows = db.submissions.filter(s => s.assignmentId === a.id).map(s => {
    const u = db.users.find(x => x.id === s.userId);
    return { id: s.id, studentName: u ? u.name : 'Student', studentEmail: u ? u.email : '', text: s.text, link: s.link, submittedAt: s.submittedAt, marks: s.marks ?? null, feedback: s.feedback || '', grade: s.marks == null ? null : gradeOf(s.marks, a.maxMarks) };
  });
  json(ctx.res, 200, { assignment: { id: a.id, title: a.title, maxMarks: a.maxMarks }, submissions: rows });
});

route('POST', '/api/staff/submissions/:id/grade', async ctx => {
  requireStaff(ctx);
  const s = db.submissions.find(x => x.id === ctx.params.id);
  if (!s) throw httpError(404, 'Submission not found');
  const a = db.assignments.find(x => x.id === s.assignmentId);
  const marks = Number(ctx.body.marks);
  if (!Number.isFinite(marks) || marks < 0 || marks > a.maxMarks) throw httpError(400, `Marks must be between 0 and ${a.maxMarks}.`);
  s.marks = marks; s.feedback = clean(ctx.body.feedback, 2000); s.gradedAt = now(); s.resubmitRequested = !!ctx.body.requestResubmit; save();
  notify(s.userId, 'Your work was marked', `${a.title}: ${marks} / ${a.maxMarks} (${gradeOf(marks, a.maxMarks).label})` + (s.feedback ? '\n' + s.feedback.slice(0, 200) : ''), '#assignments', { kind: 'graded' });
  json(ctx.res, 200, { ok: true });
});

/* ---------- Admin: overview, users, courses, payments ---------- */
route('GET', '/api/staff/overview', async ctx => {
  requireStaff(ctx);
  const paid = db.payments.filter(p => p.status === 'success');
  json(ctx.res, 200, {
    users: db.users.length,
    students: db.users.filter(u => (u.role || 'student') === 'student').length,
    instructors: db.users.filter(u => u.role === 'instructor').length,
    admins: db.users.filter(u => u.role === 'admin').length,
    courses: db.courses.length,
    enrollments: db.enrollments.filter(e => e.status === 'active').length,
    revenue: paid.reduce((s, p) => s + p.amountKobo / 100, 0),
    payments: db.payments.length,
    liveNow: db.sessions.filter(s => s.status === 'live').length,
    pendingGrading: db.submissions.filter(s => s.marks == null).length,
    plansLate: db.plans.filter(p => p.status === 'active' && ['overdue', 'paused', 'defaulted'].includes(planState(p).health)).length,
    currency: CURRENCY
  });
});

route('GET', '/api/staff/users', async ctx => {
  requireStaff(ctx, true);
  json(ctx.res, 200, { users: db.users.map(u => ({ ...publicUser(u), enrolled: db.enrollments.filter(e => e.userId === u.id && e.status === 'active').length,
    paid: db.payments.some(x => x.userId === u.id && x.status === 'success'), plansLate: db.plans.some(x => x.userId === u.id && x.status === 'active' && ['overdue', 'paused', 'defaulted'].includes(planState(x).health)) })) });
});

route('PATCH', '/api/staff/users/:id', async ctx => {
  const admin = requireStaff(ctx, true);
  const u = db.users.find(x => x.id === ctx.params.id);
  if (!u) throw httpError(404, 'User not found');
  const role = ctx.body.role;
  if (!['student', 'instructor', 'admin'].includes(role)) throw httpError(400, 'Choose a valid role.');
  if (u.id === admin.id && role !== 'admin') throw httpError(400, 'You cannot remove your own admin access.');
  u.role = role; save();
  json(ctx.res, 200, { user: publicUser(u) });
});

route('POST', '/api/staff/courses', async ctx => {
  requireStaff(ctx, true);
  const b = ctx.body;
  const title = clean(b.title, 120);
  if (title.length < 3) throw httpError(400, 'Give the course a title.');
  const price = Math.max(0, Math.round(Number(b.price) || 0));
  let id = slug(title);
  while (db.courses.some(c => c.id === id)) id = slug(title) + '-' + uid(2);
  const c = Object.assign({ id, title, subtitle: clean(b.subtitle, 80), summary: clean(b.summary, 500), level: clean(b.level, 30) || 'Beginner', price, lessons: [] }, courseDetailInput(b, {}));
  db.courses.push(c); save();
  json(ctx.res, 201, { course: courseView(c, null) });
});

route('PATCH', '/api/staff/courses/:id', async ctx => {
  requireStaff(ctx, true);
  const c = db.courses.find(x => x.id === ctx.params.id);
  if (!c) throw httpError(404, 'Course not found');
  const b = ctx.body;
  const detail = courseDetailInput(b, c);   // validates first, so a bad value changes nothing
  const wasSoon = !!c.comingSoon;
  if (b.title !== undefined) c.title = clean(b.title, 120);
  if (b.subtitle !== undefined) c.subtitle = clean(b.subtitle, 80);
  if (b.summary !== undefined) c.summary = clean(b.summary, 500);
  if (b.level !== undefined) c.level = clean(b.level, 30);
  if (b.price !== undefined) c.price = Math.max(0, Math.round(Number(b.price) || 0));
  const oldStart = c.startDate;
  Object.assign(c, detail);
  if (wasSoon && !c.comingSoon) {
    // The class has been launched: tell everyone who asked to be told
    (db.waitlist || []).filter(w => w.courseId === c.id && !w.notifiedAt).forEach(w => {
      w.notifiedAt = now();
      notify(w.userId, c.title + ' is now open!', 'The course you were waiting for has launched. Enrol now before the offer ends.', '#course/' + c.id, { kind: 'update' });
    });
  }
  if (c.startDate && c.startDate !== oldStart) {
    db.scheduleNotices.filter(n => n.courseId === c.id && n.status === 'waiting').forEach(n => {
      n.status = 'rescheduled'; n.newStartDate = c.startDate;
      notify(n.userId, 'New start date: ' + c.title, 'Your course now starts on ' + c.startDate + '. Your place is kept.', '#courses', { kind: 'live' });
    });
  }
  save(); json(ctx.res, 200, { course: courseView(c, null) });
});

/* ---------- Course waiting list (coming-soon courses) ---------- */
route('POST', '/api/courses/:id/waitlist', async ctx => {
  const user = requireUser(ctx);
  const c = db.courses.find(x => x.id === ctx.params.id);
  if (!c) throw httpError(404, 'Course not found');
  if (!c.comingSoon) throw httpError(400, 'This course is already open for enrolment.');
  db.waitlist = db.waitlist || [];
  if (!db.waitlist.some(w => w.courseId === c.id && w.userId === user.id)) {
    db.waitlist.push({ id: uid(6), courseId: c.id, userId: user.id, name: user.name, email: user.email, phone: user.phone || '', createdAt: now(), notifiedAt: null });
  }
  save(); json(ctx.res, 200, { ok: true, course: courseView(c, user) });
});
route('DELETE', '/api/courses/:id/waitlist', async ctx => {
  const user = requireUser(ctx);
  const c = db.courses.find(x => x.id === ctx.params.id);
  if (!c) throw httpError(404, 'Course not found');
  db.waitlist = (db.waitlist || []).filter(w => !(w.courseId === c.id && w.userId === user.id));
  save(); json(ctx.res, 200, { ok: true, course: courseView(c, user) });
});
// Admin: who is waiting for which course, so the class can be launched when demand is high enough
route('GET', '/api/staff/waitlist', async ctx => {
  requireStaff(ctx, true);
  const list = db.waitlist || [];
  const courses = db.courses.map(c => {
    const people = list.filter(w => w.courseId === c.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return { id: c.id, title: c.title, comingSoon: !!c.comingSoon, price: c.price, minStudents: c.minStudents || null, count: people.length,
      people: people.map(w => { const u = db.users.find(x => x.id === w.userId) || {}; return { id: w.id, name: u.name || w.name, email: u.email || w.email, phone: u.phone || w.phone || '', createdAt: w.createdAt, notified: !!w.notifiedAt }; }) };
  }).filter(c => c.count > 0 || c.comingSoon);
  const bundles = db.bundles.map(b => {
    const people = list.filter(w => w.bundleId === b.id).sort((a, c) => a.createdAt.localeCompare(c.createdAt));
    return { kind: 'bundle', id: b.id, title: b.title, comingSoon: !!b.comingSoon, price: b.price, minStudents: null, count: people.length,
      people: people.map(w => { const u = db.users.find(x => x.id === w.userId) || {}; return { id: w.id, name: u.name || w.name, email: u.email || w.email, phone: u.phone || w.phone || '', createdAt: w.createdAt, notified: !!w.notifiedAt }; }) };
  }).filter(c => c.count > 0 || c.comingSoon);
  json(ctx.res, 200, { courses: courses.concat(bundles).sort((a, b) => b.count - a.count), total: list.length });
});
route('POST', '/api/staff/courses/:id/launch', async ctx => {
  requireStaff(ctx, true);
  const c = db.courses.find(x => x.id === ctx.params.id);
  if (!c) throw httpError(404, 'Course not found');
  const wasSoon = !!c.comingSoon;
  c.comingSoon = false;
  let told = 0;
  if (wasSoon) (db.waitlist || []).filter(w => w.courseId === c.id && !w.notifiedAt).forEach(w => {
    w.notifiedAt = now(); told++;
    notify(w.userId, c.title + ' is now open!', 'The course you were waiting for has launched. Enrol now before the offer ends.', '#course/' + c.id, { kind: 'update' });
  });
  save(); json(ctx.res, 200, { ok: true, notified: told, course: courseView(c, null) });
});

route('DELETE', '/api/staff/courses/:id', async ctx => {
  requireStaff(ctx, true);
  const c = db.courses.find(x => x.id === ctx.params.id);
  if (!c) throw httpError(404, 'Course not found');
  if (db.enrollments.some(e => e.courseId === c.id && e.status === 'active')) throw httpError(409, 'Students are enrolled in this course, so it cannot be deleted.');
  db.courses = db.courses.filter(x => x.id !== c.id);
  save(); json(ctx.res, 200, { ok: true });
});

route('POST', '/api/staff/courses/:id/lessons', async ctx => {
  requireStaff(ctx, true);
  const c = db.courses.find(x => x.id === ctx.params.id);
  if (!c) throw httpError(404, 'Course not found');
  const title = clean(ctx.body.title, 120);
  if (title.length < 3) throw httpError(400, 'Give the lesson a title.');
  const body = clean(ctx.body.body, 20000).split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  const lesson = { id: slug(c.id + '-' + title) + '-' + uid(2), title, free: !!ctx.body.free, body: body.length ? body : ['Lesson content coming soon.'], resources: parseResources(ctx.body.resources), minutes: Math.max(0, Math.round(Number(ctx.body.minutes) || 0)) || null };
  c.lessons.push(lesson); save();
  json(ctx.res, 201, { lesson });
});

route('PATCH', '/api/staff/lessons/:id', async ctx => {
  requireStaff(ctx, true);
  const f = findLesson(ctx.params.id);
  if (!f) throw httpError(404, 'Lesson not found');
  const b = ctx.body;
  if (b.title !== undefined) f.lesson.title = clean(b.title, 120);
  if (b.free !== undefined) f.lesson.free = !!b.free;
  if (b.resources !== undefined) f.lesson.resources = parseResources(b.resources);
  if (b.minutes !== undefined) f.lesson.minutes = Math.max(0, Math.round(Number(b.minutes) || 0)) || null;
  if (b.body !== undefined) {
    const body = clean(b.body, 20000).split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
    f.lesson.body = body.length ? body : ['Lesson content coming soon.'];
  }
  save(); json(ctx.res, 200, { lesson: f.lesson });
});

route('DELETE', '/api/staff/lessons/:id', async ctx => {
  requireStaff(ctx, true);
  const f = findLesson(ctx.params.id);
  if (!f) throw httpError(404, 'Lesson not found');
  f.course.lessons = f.course.lessons.filter(l => l.id !== f.lesson.id); save();
  json(ctx.res, 200, { ok: true });
});

route('POST', '/api/staff/announcements', async ctx => {
  requireStaff(ctx, true);
  const title = clean(ctx.body.title, 120), body = clean(ctx.body.body, 500);
  if (!title) throw httpError(400, 'Give the announcement a title.');
  db.announcements.unshift({ id: uid(6), title, body, createdAt: now() });
  db.announcements = db.announcements.slice(0, 20); save();
  db.users.filter(u => !isStaff(u)).forEach(u => notify(u.id, title, body || 'Open your dashboard to read the full announcement.', '#overview', { kind: 'announcement' }));
  json(ctx.res, 201, { ok: true });
});

/* Older announcements were saved without an id, so they are given one the first time the list is opened. */
function announcementsWithIds() { db.announcements.forEach(a => { if (!a.id) a.id = uid(6); }); return db.announcements; }
route('GET', '/api/staff/announcements', async ctx => {
  requireStaff(ctx, true);
  const list = announcementsWithIds(); save();
  json(ctx.res, 200, { announcements: list.map(a => ({ id: a.id, title: a.title, body: a.body || '', createdAt: a.createdAt || '' })) });
});
route('DELETE', '/api/staff/announcements', async ctx => {
  requireStaff(ctx, true);
  if (ctx.query.get('confirm') !== 'DELETE-ALL') throw httpError(400, 'Please confirm that you want to delete every announcement.');
  const deleted = db.announcements.length, batch = uid(6);
  announcementsWithIds().slice().reverse().forEach(a => trashAdd('announcement', a, batch));
  db.announcements = []; save();
  json(ctx.res, 200, { ok: true, deleted, restorable: true });
});
route('DELETE', '/api/staff/announcements/:id', async ctx => {
  requireStaff(ctx, true);
  announcementsWithIds();
  const before = db.announcements.length;
  const gone = db.announcements.find(a => a.id === ctx.params.id);
  db.announcements = db.announcements.filter(a => a.id !== ctx.params.id);
  if (db.announcements.length === before) throw httpError(404, 'That announcement was not found. It may already be deleted.');
  if (gone) trashAdd('announcement', gone);
  save();
  json(ctx.res, 200, { ok: true });
});

/* ---------- Installment plans: the admin's side ---------- */
function staffPlanRow(plan) {
  const u = db.users.find(x => x.id === plan.userId) || {};
  return Object.assign(planView(plan), { student: { id: u.id, name: u.name || '', email: u.email || '', phone: u.phone || '', whatsapp: u.whatsapp || '' },
    paidCount: plan.schedule.filter(s => s.status === 'paid').length, receiptWaiting: db.orders.some(o => o.planId === plan.id && o.status === 'proof_uploaded'), note: plan.note || '', refundPending: !!plan.refundPending });
}
route('GET', '/api/staff/plans', async ctx => {
  requireStaff(ctx, true);
  const f = clean(ctx.query.get('status'), 20) || 'attention';
  const rows = db.plans.filter(p => p.status !== 'pending').map(staffPlanRow).filter(r => f === 'all' ? true
    : f === 'attention' ? ['overdue', 'paused', 'defaulted'].includes(r.health) : f === 'active' ? r.status === 'active' : r.status === f)
    .sort((a, b) => (b.daysLate - a.daysLate) || b.createdAt.localeCompare(a.createdAt));
  const active = db.plans.filter(p => p.status === 'active').map(planView);
  json(ctx.res, 200, { plans: rows, summary: {
    active: active.length, attention: active.filter(v => ['overdue', 'paused', 'defaulted'].includes(v.health)).length,
    paused: active.filter(v => v.blocked).length, outstandingNaira: active.reduce((t, v) => t + v.balanceNaira, 0),
    overdueNaira: active.filter(v => v.daysLate > 0).reduce((t, v) => t + (v.next ? v.next.amountNaira : 0), 0) } });
});
route('PATCH', '/api/staff/plans/:id', async ctx => {
  const admin = requireStaff(ctx, true);
  const plan = db.plans.find(x => x.id === ctx.params.id);
  if (!plan) throw httpError(404, 'Payment plan not found');
  const b = ctx.body, student = db.users.find(u => u.id === plan.userId);
  const next = plan.schedule.find(s => s.status !== 'paid');
  if (b.action === 'extend') {
    if (plan.status !== 'active' || !next) throw httpError(400, 'Only an open plan can be given more time.');
    const days = Math.round(Number(b.days));
    if (!(days >= 1 && days <= 30)) throw httpError(400, 'Choose between 1 and 30 days.');
    const today = dayKey(Date.now());
    next.dueOn = addDays(dayDiff(today, next.dueOn) < 0 ? today : next.dueOn, days);   // an overdue payment is counted from today
    next.reminded = {}; next.note = '';
    plan.schedule.filter(s => s.status !== 'paid' && s.no > next.no).forEach(s => { if (dayDiff(next.dueOn, s.dueOn) < INSTALLMENT_MIN_GAP_DAYS) { s.dueOn = addDays(next.dueOn, INSTALLMENT_MIN_GAP_DAYS * (s.no - next.no)); s.note = ''; } });
    plan.note = `Extended by ${days} day(s) by ${admin.name}`; plan.updatedAt = now();
    notify(plan.userId, 'More time to pay', `We have moved your payment date. ${planMessage(plan, planState(plan))}`, '#payments', { kind: 'payment' });
    save(); return json(ctx.res, 200, { plan: staffPlanRow(plan) });
  }
  if (b.action === 'record') {
    if (!student) throw httpError(404, 'Student not found');
    // A payment received outside the website (cash at the studio, a transfer confirmed by phone): same effect as an approved receipt
    if (b.amountNaira !== undefined && b.amountNaira !== '' && b.settle !== true) splitNextPayment(plan, b.amountNaira);
    const o = planOrderFor(student, plan, b.settle === true);
    o.status = 'proof_uploaded'; o.channel = clean(b.channel, 40) || 'recorded by admin'; o.recordedBy = admin.id;
    approveOrder(o); save();
    return json(ctx.res, 200, { plan: staffPlanRow(plan) });
  }
  if (b.action === 'cancel') {
    const reason = clean(b.reason, 300);
    if (reason.length < 5) throw httpError(400, 'Write a short reason (it is kept on the plan).');
    if (plan.status === 'cancelled' || plan.status === 'completed') throw httpError(400, 'This plan is already closed.');
    cancelPlan(plan.id, reason, true);
    notify(plan.userId, 'Payment plan closed', 'Your payment plan was closed. Please contact us on WhatsApp if you would like to continue.', '#payments', { kind: 'update' });
    save(); return json(ctx.res, 200, { plan: staffPlanRow(plan) });
  }
  throw httpError(400, 'Choose extend, record or cancel.');
});

/* ============ Manual enrolment (admin) ============
   For a student who already has an account and paid privately (cash, bank transfer, POS). The admin picks the course and how it
   was paid: in full, on the 2 or 3 installment plan, or a part payment with the balance due on a chosen date. It goes through the
   same order -> payment -> plan steps as a checkout, so receipts, reminders, access pausing, certificates and reports all behave
   the same. Every entry is logged and can be reversed if it was made by mistake. */
const MANUAL_METHODS = { cash: 'Cash', transfer: 'Bank transfer', pos: 'POS', other: 'Other' };
const isDateKey = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) && addDays(v, 0) === v;

// A part payment on an existing plan: the next payment becomes two, the amount received now and the rest (same due date).
function splitNextPayment(plan, raw) {
  const next = plan.schedule.find(s => s.status !== 'paid');
  if (plan.status !== 'active' || !next) throw httpError(400, 'Only an open plan can take a payment.');
  const amount = Number(raw);
  if (!Number.isInteger(amount) || amount < 1) throw httpError(400, 'Enter the amount received in whole naira.');
  if (amount === next.amountNaira) return;
  if (amount > next.amountNaira) throw httpError(400, `The next payment is ${naira0(next.amountNaira)}. Record that amount or less, then record the rest separately.`);
  if (db.orders.some(o => o.planId === plan.id && o.status === 'proof_uploaded')) throw httpError(409, 'A receipt for this plan is waiting in Payments. Approve or reject it first.');
  db.orders.filter(o => o.planId === plan.id && OPEN_ORDER_STATES.includes(o.status)).forEach(o => { o.status = 'cancelled'; o.updatedAt = now(); });   // their amounts are now out of date
  const at = plan.schedule.indexOf(next), part = { no: next.no, amountNaira: amount, dueOn: next.dueOn, status: 'pending', paidAt: null, reference: null, reminded: {}, note: 'Part payment' };
  plan.schedule.slice(at).forEach(s => { s.no += 1; });
  next.amountNaira -= amount;
  plan.schedule.splice(at, 0, part);
  plan.count = plan.schedule.length; plan.updatedAt = now();
}
// Why this student cannot be enrolled by hand on this course right now ('' when they can)
function manualEnrolBlocker(user, course) {
  if ((user.role || 'student') !== 'student') return 'Only student accounts can be enrolled.';
  if (user.suspended) return 'This account is suspended. Restore it before enrolling.';
  if (course.comingSoon) return 'This course is marked coming soon. Launch it before enrolling students.';
  if (!(course.price > 0)) return 'This course is free, so every student can already open it.';
  if (db.plans.some(p => p.userId === user.id && p.status === 'active' && p.courseIds.includes(course.id))) return 'This student already has a payment plan for this course. Record their payments under Installments.';
  if (enrollmentFor(user.id, course.id)) return 'This student is already enrolled on this course.';
  if (db.orders.some(o => o.userId === user.id && o.status === 'proof_uploaded' && orderCovers(o, course.id))) return 'This student has uploaded a receipt for this course. Approve or reject it under Payments first, so the money is not counted twice.';
  return '';
}
function orderCovers(o, courseId) {
  if (o.kind === 'course') return o.courseId === courseId;
  return o.kind === 'bundle' && ((db.bundles.find(b => b.id === o.bundleId) || {}).courseIds || []).includes(courseId);
}
function findStudentAndCourse(userId, courseId) {
  const user = db.users.find(u => u.id === userId), course = db.courses.find(c => c.id === courseId);
  if (!user) throw httpError(404, 'Choose a student with an account.');
  if (!course) throw httpError(404, 'Choose a course.');
  return { user, course };
}
function manualEnrolView(m) {
  const u = db.users.find(x => x.id === m.userId) || {}, plan = m.planId ? db.plans.find(p => p.id === m.planId) : null;
  const paid = m.status === 'reversed' ? 0 : plan ? planPaidNaira(plan) : m.paidNaira;
  return { id: m.id, status: m.status, mode: m.mode, student: { id: m.userId, name: u.name || '', email: u.email || '' }, courseTitle: m.courseTitle,
    totalNaira: m.totalNaira, listPriceNaira: m.listPriceNaira, paidNaira: paid, balanceNaira: m.status === 'reversed' ? 0 : m.totalNaira - paid,
    method: MANUAL_METHODS[m.method] || m.method, bankRef: m.bankRef, receivedOn: m.receivedOn, note: m.note, priceReason: m.priceReason,
    byName: m.byName, createdAt: m.createdAt, reverseReason: m.reverseReason || '', reversedByName: m.reversedByName || '' };
}

route('GET', '/api/staff/enrolments', async ctx => {
  requireStaff(ctx, true);
  json(ctx.res, 200, { enrolments: db.manualEnrolments.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 200).map(manualEnrolView) });
});
// What the form needs once a student and course are chosen: price, any reason to stop, and suggested payment dates
route('GET', '/api/staff/enrolments/options', async ctx => {
  requireStaff(ctx, true);
  const { user, course } = findStudentAndCourse(clean(ctx.query.get('userId'), 80), clean(ctx.query.get('courseId'), 80));
  const price = course.price > 0 ? Math.round(enrolPrice(user, course, '').amountKobo / 100) : 0;
  const asked = Math.round(Number(ctx.query.get('total')) || 0), total = asked > 0 ? asked : price;
  const today = dayKey(Date.now()), gap = Math.max(INSTALLMENT_MIN_GAP_DAYS, cfg('installmentIntervalDays'));
  const offers = installmentOffer([course], total, { staff: true }), schedules = {};
  [2, 3].forEach(n => {
    const offer = offers.find(o => o.count === n);   // follows the class timeline; otherwise a fixed gap
    const list = offer ? offer.schedule : buildSchedule(total, n, gap);
    schedules[n] = list.map(s => ({ amountNaira: s.amountNaira, dueOn: s.dueOn, note: s.note || '' }));
  });
  const end = courseEndDate(course);
  const openOrders = db.orders.filter(o => o.userId === user.id && OPEN_ORDER_STATES.includes(o.status) && orderCovers(o, course.id));
  json(ctx.res, 200, { priceNaira: price, totalNaira: total, blocker: manualEnrolBlocker(user, course), schedules, today,
    courseEndsOn: end ? dayKey(end) : null, openOrders: openOrders.length });
});
route('POST', '/api/staff/enrolments', async ctx => {
  const admin = requireStaff(ctx, true), b = ctx.body;
  const { user, course } = findStudentAndCourse(clean(b.userId, 80), clean(b.courseId, 80));
  const blocker = manualEnrolBlocker(user, course);
  if (blocker) throw httpError(409, blocker);
  if (b.confirmed !== true) throw httpError(400, 'Tick the box to confirm the money has been received.');

  const mode = clean(b.mode, 20);
  if (!['full', 'installment', 'part'].includes(mode)) throw httpError(400, 'Choose full payment, installments or part payment.');
  const listPrice = Math.round(enrolPrice(user, course, '').amountKobo / 100);
  const total = Number(b.totalNaira);
  if (!Number.isInteger(total) || total < 1 || total > 100000000) throw httpError(400, 'Enter the agreed fee in whole naira.');
  const priceReason = clean(b.priceReason, 200);
  if (total !== listPrice && priceReason.length < 3) throw httpError(400, `The agreed fee differs from the price (${naira0(listPrice)}). Write a short reason.`);
  const method = clean(b.method, 20);
  if (!MANUAL_METHODS[method]) throw httpError(400, 'Choose how the money was paid.');
  const today = dayKey(Date.now()), receivedOn = clean(b.receivedOn, 10) || today;
  if (!isDateKey(receivedOn) || receivedOn > today || dayDiff(receivedOn, today) > 365) throw httpError(400, 'The date received must be a real date within the last 12 months, not in the future.');
  const bankRef = clean(b.bankRef, 60), note = clean(b.note, 300);
  if (bankRef && db.payments.some(p => p.status === 'success' && String(p.bankRef || '').toLowerCase() === bankRef.toLowerCase())) throw httpError(409, 'A payment with this receipt or transfer reference is already recorded.');

  // Build and check the schedule before anything is written
  let schedule = null, paidCount = 0;
  if (mode !== 'full') {
    const rows = Array.isArray(b.schedule) ? b.schedule : [];
    if (mode === 'part' ? rows.length !== 2 : ![2, 3].includes(rows.length)) throw httpError(400, mode === 'part' ? 'A part payment needs the amount paid and the balance.' : 'Choose 2 or 3 installments.');
    paidCount = mode === 'part' ? 1 : Number(b.paidCount);
    if (!Number.isInteger(paidCount) || paidCount < 1 || paidCount >= rows.length) throw httpError(400, 'Say how many installments are already paid. If all are paid, choose Paid in full.');
    let prev = '';
    schedule = rows.map((r, i) => {
      const amount = Number(r && r.amountNaira), paid = i < paidCount, dueOn = paid ? receivedOn : String((r && r.dueOn) || '');
      if (!Number.isInteger(amount) || amount < 1) throw httpError(400, 'Every payment must be a whole amount above zero.');
      if (!paid) {
        if (!isDateKey(dueOn) || dueOn < today || dayDiff(today, dueOn) > 365) throw httpError(400, 'Each unpaid amount needs a due date from today up to 12 months ahead.');
        if (dueOn <= prev) throw httpError(400, 'Due dates must be in order, each later than the one before.');
        prev = dueOn;
      }
      return { no: i + 1, amountNaira: amount, dueOn, status: 'pending', paidAt: null, reference: null, reminded: {}, note: '' };
    });
    if (schedule.reduce((t, s) => t + s.amountNaira, 0) !== total) throw httpError(400, 'The payments must add up to the agreed fee.');
  }

  // Drop the student's own unfinished checkout for this course, so they are not asked to pay again
  db.orders.filter(o => o.userId === user.id && o.kind === 'course' && o.courseId === course.id && OPEN_ORDER_STATES.includes(o.status)).forEach(o => { o.status = 'cancelled'; o.updatedAt = now(); });
  db.plans.filter(p => p.userId === user.id && p.status === 'pending' && p.courseId === course.id).forEach(p => { p.status = 'cancelled'; p.note = 'Replaced by manual enrolment'; p.updatedAt = now(); });

  const record = { id: uid(8), userId: user.id, courseId: course.id, courseTitle: course.title, mode, totalNaira: total, listPriceNaira: listPrice, priceReason: total !== listPrice ? priceReason : '',
    method, bankRef, note, receivedOn, planId: null, paymentIds: [], enrollmentId: null, paidNaira: 0, status: 'active', by: admin.id, byName: admin.name, createdAt: now() };
  let plan = null;
  if (schedule) {
    plan = createPlan(user, { kind: 'course', courseId: course.id, courseIds: [course.id], title: course.title, totalNaira: total, offer: { count: schedule.length, gapDays: cfg('installmentIntervalDays'), schedule } });
    record.planId = plan.id;
  }
  const paidAt = receivedOn === today ? now() : receivedOn + 'T12:00:00.000Z';
  const amounts = schedule ? schedule.slice(0, paidCount).map(s => s.amountNaira) : [total];
  amounts.forEach((amount, i) => {
    const o = createOrder(user, Object.assign({ kind: 'course', courseId: course.id, amountNaira: amount, channel: MANUAL_METHODS[method] + ' (recorded by admin)', recordedBy: admin.id },
      plan ? { planId: plan.id, installmentNo: i + 1 } : {}));
    approveOrder(o);
    const pay = db.payments.find(p => p.reference === o.reference);
    Object.assign(pay, { paidAt, manualEnrolmentId: record.id, bankRef: i === 0 ? bankRef : '' });
    if (plan) plan.schedule[i].paidAt = paidAt;
    record.paymentIds.push(pay.id); record.paidNaira += amount;
  });
  const enrolment = enrollmentFor(user.id, course.id);
  enrolment.via = 'admin'; record.enrollmentId = enrolment.id;
  db.manualEnrolments.push(record); save();

  const nextLine = plan ? planMessage(plan, planState(plan)) : 'Fully paid. Thank you.';
  if (plan) notify(user.id, 'You are enrolled', `${course.title} is open. ${nextLine}`, '#payments', { kind: 'payment' });
  const link = PUBLIC_URL + '/dashboard.html#courses';
  const text = `Hello ${String(user.name || 'there').split(' ')[0]}, you have been enrolled on ${course.title}. We received ${naira0(record.paidNaira)}. ${nextLine}`;
  await sendEmail(user.email, 'You are enrolled on ' + course.title + ' | DEBONE Academy', `<p>${htmlEsc(text)}</p><p><a href="${htmlEsc(link)}">Open your courses</a></p>`, text + '\n' + link).catch(() => {});
  json(ctx.res, 201, { enrolment: manualEnrolView(record) });
});
// Undo a manual enrolment made by mistake: the course closes, and the recorded money is taken out of the books (kept as "voided")
route('POST', '/api/staff/enrolments/:id/reverse', async ctx => {
  const admin = requireStaff(ctx, true);
  const m = db.manualEnrolments.find(x => x.id === ctx.params.id);
  if (!m) throw httpError(404, 'Enrolment not found');
  if (m.status !== 'active') throw httpError(400, 'This enrolment has already been reversed.');
  const reason = clean(ctx.body.reason, 300);
  if (reason.length < 5) throw httpError(400, 'Write a short reason (it is kept in the history).');
  const mine = db.payments.filter(p => m.paymentIds.includes(p.id));
  if (db.certificates.some(c => c.userId === m.userId && c.courseId === m.courseId)) throw httpError(409, 'A certificate has been issued for this course, so it cannot be reversed here.');
  if (db.refunds.some(r => r.status !== 'declined' && (mine.some(p => p.reference === r.paymentReference) || (m.planId && r.planId === m.planId)))) throw httpError(409, 'A refund exists for this payment. Handle it under Refunds.');
  if (m.planId && (db.payments.some(p => p.planId === m.planId && p.status === 'success' && !m.paymentIds.includes(p.id)) || db.orders.some(o => o.planId === m.planId && o.status === 'proof_uploaded')))
    throw httpError(409, 'More money has been paid or sent for approval on this plan since. Use Installments or Refunds instead.');
  const refs = mine.map(p => p.reference);
  mine.forEach(p => { p.status = 'voided'; p.voidedAt = now(); });
  db.orders.filter(o => refs.includes(o.reference) || (m.planId && o.planId === m.planId && OPEN_ORDER_STATES.includes(o.status))).forEach(o => { o.status = 'cancelled'; o.updatedAt = now(); });
  db.referralEvents = db.referralEvents.filter(e => !refs.includes(e.reference) || e.withdrawalId);
  if (m.planId) cancelPlan(m.planId, 'Manual enrolment reversed: ' + reason, false);
  db.enrollments.filter(e => e.id === m.enrollmentId && e.status === 'active').forEach(e => { e.status = 'removed'; });
  Object.assign(m, { status: 'reversed', reverseReason: reason, reversedAt: now(), reversedByName: admin.name });
  notify(m.userId, 'Enrolment removed', `Your enrolment on ${m.courseTitle} was removed. Please contact us on WhatsApp if you have a question.`, '#payments', { kind: 'update' });
  save(); json(ctx.res, 200, { enrolment: manualEnrolView(m) });
});

route('GET', '/api/staff/payments', async ctx => {
  requireStaff(ctx, true);
  const rows = db.payments.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(p => {
    const u = db.users.find(x => x.id === p.userId);
    return { reference: p.reference, studentName: u ? u.name : '', studentEmail: u ? u.email : '', courseTitle: (db.courses.find(c => c.id === p.courseId) || db.bundles.find(b => b.id === p.bundleId) || {}).title || '', amount: p.amountKobo / 100, status: p.status, createdAt: p.createdAt, paidAt: p.paidAt || null,
      installment: p.planId ? (p.installmentNo === 'balance' ? 'Remaining balance' : `Installment ${p.installmentNo} of ${(db.plans.find(x => x.id === p.planId) || {}).count || ''}`) : '', channel: p.channel || '' };
  });
  json(ctx.res, 200, { payments: rows });
});

/* Compact teaching overview: avoid downloading every lesson body and resource
   just to show live classes or assignments in the admin dashboard. */
route('GET', '/api/staff/teaching-overview', async ctx => {
  requireStaff(ctx);
  const courses = db.courses.map(c => ({ id: c.id, title: c.title }));
  const titleById = new Map(courses.map(c => [c.id, c.title]));
  const lessonsByCourse = {};
  const lessonPositions = new Map();
  for (const c of db.courses) {
    lessonsByCourse[c.id] = (c.lessons || []).map(l => ({ id: l.id, title: l.title }));
    lessonPositions.set(c.id, new Map((c.lessons || []).map((l, i) => [l.id, i + 1])));
  }
  const sessions = db.sessions.map(s => ({
    ...sessionView(s, null),
    recordingRaw: s.recordingUrl || '',
    r2Uploaded: !!s.r2RecordingKey,
    courseTitle: titleById.get(s.courseId) || ''
  }));
  const assignments = db.assignments.map(a => ({
    ...a,
    courseTitle: titleById.get(a.courseId) || '',
    lessonLabel: lessonPositions.get(a.courseId)?.get(a.lessonId)
      ? ' · Lesson ' + lessonPositions.get(a.courseId).get(a.lessonId) : ''
  }));
  json(ctx.res, 200, { courses, lessonsByCourse, sessions, assignments });
});

/* Staff reads a course's full lesson list (including drafts) */
route('GET', '/api/staff/courses/:id', async ctx => {
  requireStaff(ctx);
  const c = db.courses.find(x => x.id === ctx.params.id);
  if (!c) throw httpError(404, 'Course not found');
  json(ctx.res, 200, { course: { ...courseView(c, null), lessons: c.lessons.map(l => ({ id: l.id, title: l.title, free: !!l.free, body: l.body.join('\n\n'), minutes: l.minutes || '', resources: (l.resources || []).map(r => r.title + ' | ' + r.url).join('\n') })), sessions: db.sessions.filter(s => s.courseId === c.id).map(s => Object.assign(sessionView(s, null), { recordingRaw: s.recordingUrl || '', r2Uploaded: !!s.r2RecordingKey })), assignments: db.assignments.filter(a => a.courseId === c.id) } });
});

route('GET', '/api/staff/me', async ctx => {
  const u = requireStaff(ctx);
  json(ctx.res, 200, { user: publicUser(u) });
});

/* Paystack webhook (server to server) */
route('POST', '/api/paystack/webhook', async ctx => {
  const raw = await readBody(ctx.req, 256 * 1024);
  const sig = String(ctx.req.headers['x-paystack-signature'] || '');
  const expected = PAYSTACK_SECRET ? crypto.createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex') : '';
  if (!expected || sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    return json(ctx.res, 401, { error: 'Invalid signature' });
  }
  let event = {};
  try { event = JSON.parse(raw.toString('utf8')); } catch { /* ignore */ }
  if (event.event === 'charge.success' && event.data && event.data.reference) {
    await fulfil(event.data.reference).catch(err => console.error('Webhook fulfil failed:', err.message));
  }
  json(ctx.res, 200, { received: true });
});

/* ---------- Static files ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8'
};
let pageViewsDirty = false;
function countView(p) {
  if (!/\.html$/.test(p)) return;
  const day = new Date().toISOString().slice(0, 10);
  db.pageViews = db.pageViews || {};
  db.pageViews[p] = db.pageViews[p] || {};
  db.pageViews[p][day] = (db.pageViews[p][day] || 0) + 1;
  pageViewsDirty = true;
}
/* ---------- Branded error pages (public/404.html, 403.html, 500.html, 503.html) ---------- */
function sendErrorPage(res, status) {
  const page = path.join(PUBLIC_DIR, status + '.html');
  fs.readFile(page, (err, data) => {
    const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
    if (status === 503) headers['Retry-After'] = '300';
    if (res.headersSent) return;
    if (err) { res.writeHead(status, headers); return res.end('<h1 style="font-family:sans-serif">' + (status === 404 ? 'Page not found' : 'Something went wrong') + '</h1><p><a href="/">Back to home</a></p>'); }
    res.writeHead(status, headers);
    res.end(data);
  });
}
// Set MAINTENANCE_MODE=1 in the environment to show the maintenance page to visitors. Staff pages and /api stay reachable.
const MAINTENANCE_OPEN = /^\/(api\/|staff-login|admin|error-pages\.|favicon|503|sw\.js|sw-register\.js|offline)/;

function serveStatic(req, res, pathname, user) {
  let p = decodeURIComponent(pathname);
  if (p === '/') p = '/index.html';
  if (p === '/dashboard' || p === '/admin') p += '.html';   // Vercel serves clean URLs without .html
  if (process.env.MAINTENANCE_MODE === '1' && !isStaff(user) && !MAINTENANCE_OPEN.test(p) && (/\.html$/.test(p) || !path.extname(p))) return sendErrorPage(res, 503);
  countView(p);
  if (p === '/dashboard.html' && !user) { res.writeHead(302, { Location: '/login.html?next=dashboard' }); return res.end(); }
  if (p === '/admin.html' && !isStaff(user)) { res.writeHead(302, { Location: '/staff-login.html' }); return res.end(); }
  // The dashboard and admin pages sit outside public/ so that only signed-in people can load them (Vercel serves public/ to everyone)
  const baseDir = (p === '/dashboard.html' || p === '/admin.html') ? PRIVATE_DIR : PUBLIC_DIR;
  let file = path.join(baseDir, path.normalize(p));
  if (!file.startsWith(baseDir + path.sep) && file !== baseDir) return sendErrorPage(res, 403);
  if (!path.extname(file) && fs.existsSync(file + '.html')) file += '.html';
  const ext = path.extname(file);
  const isPrivatePage = baseDir === PRIVATE_DIR;
  loadStatic(file, (err, ent) => {
    if (err) return sendErrorPage(res, 404);
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Permissions-Policy': 'camera=(), geolocation=(), payment=()',
      'ETag': ent.etag, 'Vary': 'Accept-Encoding',
      'Cache-Control': isPrivatePage ? 'private, no-cache' : cacheControlFor(ext)
    };
    // The browser already has this exact file: answer with an empty 304 instead of sending it again
    if (req.headers['if-none-match'] === ent.etag) { res.writeHead(304, headers); return res.end(); }
    let body = ent.raw;
    const accept = String(req.headers['accept-encoding'] || '');
    if (ent.br && /\bbr\b/.test(accept)) { body = ent.br; headers['Content-Encoding'] = 'br'; }
    else if (ent.gz && /\bgzip\b/.test(accept)) { body = ent.gz; headers['Content-Encoding'] = 'gzip'; }
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  });
}

/* Static files are read once, compressed once (Brotli and gzip) and kept in memory until the file changes on disk.
   This makes pages and scripts several times smaller on the wire, and the ETag lets browsers skip re-downloading unchanged files. */
const zlib = require('zlib');
const staticCache = new Map();
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.svg', '.txt', '.xml']);
function cacheControlFor(ext) {
  if (ext === '.html' || ext === '') return 'no-cache';
  if (ext === '.css' || ext === '.js') return 'public, max-age=3600, stale-while-revalidate=86400';
  if (ext === '.json') return 'public, max-age=300, stale-while-revalidate=3600';
  return 'public, max-age=604800, stale-while-revalidate=86400';   // images, icons, fonts, video
}
function loadStatic(file, cb) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return cb(err || new Error('not a file'));
    const hit = staticCache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return cb(null, hit);
    fs.readFile(file, (err2, raw) => {
      if (err2) return cb(err2);
      const ext = path.extname(file);
      const ent = { mtimeMs: st.mtimeMs, size: st.size, raw, gz: null, br: null,
        etag: '"' + crypto.createHash('sha1').update(raw).digest('base64url').slice(0, 22) + '"' };
      if (COMPRESSIBLE.has(ext) && raw.length > 1024) {
        try {
          ent.br = zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
          ent.gz = zlib.gzipSync(raw, { level: 8 });
        } catch (e) { /* send uncompressed */ }
      }
      if (staticCache.size > 400) staticCache.clear();
      staticCache.set(file, ent);
      cb(null, ent);
    });
  });
}

/* ---------- Server ---------- */
/* ---------- Loading and saving the database ---------- */
let readyPromise = null;
function ensureReady() {
  if (!readyPromise) readyPromise = (async () => {
    db = await store.load();
    bootstrap();
    reconcileReferralRewards();
    await store.flush(db);
  })().catch(err => { readyPromise = null; throw err; });
  return readyPromise;
}
let lastPageViewSave = 0, lastReminderRun = 0, lastScheduleRun = 0, lastPlanRun = 0;
function persist() {
  // Page-view counters change on almost every visit, so they are saved at most once a minute
  const skip = (pageViewsDirty && Date.now() - lastPageViewSave < 60000) ? ['pageViews'] : [];
  if (!skip.length && pageViewsDirty) { pageViewsDirty = false; lastPageViewSave = Date.now(); }
  return store.flush(db, { skipColls: skip });
}
// On a serverless host the process can stop the moment a response is sent, so every response waits until its changes are saved
function saveBeforeReply(res) {
  const realWriteHead = res.writeHead.bind(res), realEnd = res.end.bind(res);
  let head = null, finished = false;
  // Sends a file in small pieces. Changes are saved first, then the file is streamed. Streaming also keeps big files
  // under the 4.5 MB response limit that Vercel applies to non-streamed replies.
  res.streamBuffer = async function (status, headers, buf) {
    if (finished) return res;
    finished = true;
    try { await persist(); } catch (err) {
      console.error('Saving to the database failed:', err.message);
      realWriteHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      realEnd(JSON.stringify({ error: 'Something went wrong while saving. Please try again.' }));
      return res;
    }
    realWriteHead(status, headers);
    const STEP = 64 * 1024;
    for (let i = 0; i < buf.length; i += STEP) {
      if (res.destroyed || res.writableEnded) return res;
      if (!res.write(buf.subarray(i, i + STEP))) await new Promise(resolve => { res.once('drain', resolve); res.once('close', resolve); });
    }
    realEnd();
    return res;
  };
  res.writeHead = function (...a) { head = a; return res; };
  res.end = function (...a) {
    if (finished) return res;
    finished = true;
    persist().then(() => {
      if (head) realWriteHead(...head);
      realEnd(...a);
    }, err => {
      console.error('Saving to the database failed:', err.message);
      realWriteHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      realEnd(JSON.stringify({ error: 'Something went wrong while saving. Please try again.' }));
    });
    return res;
  };
}
// Things the old server did on timers. They now run when the site is visited (and once a day from the Vercel cron job).
function runDueTasks(force) {
  const t = Date.now();
  if (force || t - lastReminderRun > 60 * 1000) { lastReminderRun = t; runSessionReminders(); }
  if (force || t - lastScheduleRun > 60 * 60 * 1000) { lastScheduleRun = t; runScheduleChecks(); }
  if (force || t - lastPlanRun > 60 * 60 * 1000) { lastPlanRun = t; try { return runInstallmentChecks(); } catch (e) { console.error('Installment check failed:', e.message); } }
}

async function handler(req, res) {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    if (pathname === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
      return res.end(seo.robotsTxt(PUBLIC_URL));
    }
    if (pathname === '/sitemap.xml') {
      // Built from the live data, so services and products added in the admin appear here by themselves.
      await ensureReady();
      db = await store.refresh(db);
      const xml = seo.sitemapXml(PUBLIC_URL, orderedServices().map(sv => serviceView(sv, 0)).map((v, i) => Object.assign(v, { updatedAt: orderedServices()[i].updatedAt })),
        orderedProducts().map(p => Object.assign(productView(p), { updatedAt: p.updatedAt })));
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
      return res.end(xml);
    }
    // Real, crawlable pages for every service and product: /services/<id> and /shop/<id>
    {
      const m = pathname.match(/^\/(services|shop)\/([A-Za-z0-9_-]+)\/?$/);
      if (m && (req.method === 'GET' || req.method === 'HEAD')) {
        await ensureReady();
        db = await store.refresh(db);
        const isService = m[1] === 'services';
        const list = isService ? orderedServices() : orderedProducts();
        const item = list.find(x => x.id === m[2]);
        if (!item) return sendErrorPage(res, 404);
        const tpl = fs.readFileSync(path.join(PUBLIC_DIR, isService ? 'service.html' : 'product.html'), 'utf8');
        const html = isService
          ? seo.renderService(tpl, serviceView(item, list.indexOf(item)), list, PUBLIC_URL)
          : seo.renderProduct(tpl, productView(item), categoriesOf().find(c => c.id === item.cat), PUBLIC_URL);
        const buf = Buffer.from(html, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400', 'Content-Length': buf.length });
        return res.end(req.method === 'HEAD' ? undefined : buf);
      }
    }
    if (pathname === '/api/events' && ON_VERCEL) {
      // Serverless functions cannot hold a connection open. 204 tells the browser to stop; the page then checks for updates every few seconds instead.
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (pathname === '/api/events') {
      await ensureReady();
      const user = readSession(req);
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 4000\n\n');
      const client = { res, userId: user ? user.id : null };
      clients.add(client);
      const ping = setInterval(() => res.write(': ping\n\n'), 25000);
      req.on('close', () => { clearInterval(ping); clients.delete(client); });
      return;
    }
    await ensureReady();
    if (pathname === '/api/live/rev') {
      // Tiny "has anything changed?" check that pages ask about every second. It skips the heavy save work below.
      if (!revPending || Date.now() - revAt > 300) {
        revAt = Date.now();
        revPending = store.refresh(db).then(d => { db = d; return store.rev(); }).catch(() => store.rev());
      }
      const rev = await revPending;
      return json(res, 200, { rev });
    }
    saveBeforeReply(res);
    db = await store.refresh(db);
    if (ADMIN_EMAILS.length) db.users.forEach(u => { if (ADMIN_EMAILS.includes(String(u.email).toLowerCase()) && u.role !== 'admin') u.role = 'admin'; });
    runDueTasks(false);
    if (pathname === '/api/cron') {
      // Called once a day by Vercel Cron. Vercel sends the CRON_SECRET as a bearer token.
      if (!process.env.CRON_SECRET || req.headers.authorization !== 'Bearer ' + process.env.CRON_SECRET) return json(res, 401, { error: 'Not allowed' });
      await runDueTasks(true);   // waits for the installment reminder emails so they are sent before the function stops
      return json(res, 200, { ok: true, ran: ['reminders', 'schedule checks', 'installment reminders'] });
    }
    if (pathname.startsWith('/api/')) {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        // Webhook callbacks authenticate separately using their provider signature.
        // For cookie-authenticated browser mutations, enforce same-origin requests.
        if (!pathname.endsWith('/webhook') && req.headers.cookie?.includes('dsid=')) {
          const expected = new URL(PUBLIC_URL).origin;
          const origin = req.headers.origin;
          const fetchSite = req.headers['sec-fetch-site'];
          let source = origin;
          if (!source && req.headers.referer) {
            try { source = new URL(req.headers.referer).origin; } catch { source = ''; }
          }
          // Missing both Origin and Referer is rejected for authenticated writes.
          if (!source || source !== expected || (fetchSite && !['same-origin', 'none'].includes(fetchSite))) {
            return json(res, 403, { error: 'This request was blocked for security reasons.' });
          }
        } else if (req.headers.origin && !pathname.endsWith('/webhook')) {
          // Public endpoints also reject cross-site browser submissions.
          if (req.headers.origin !== new URL(PUBLIC_URL).origin) {
            return json(res, 403, { error: 'This request was blocked for security reasons.' });
          }
        }
      }
      const found = routes.map(r => ({ r, m: r.method === req.method ? r.re.exec(pathname) : null })).find(x => x.m);
      if (!found) {
        const exists = routes.some(r => r.re.test(pathname));
        return json(res, exists ? 405 : 404, { error: exists ? 'Method not allowed' : 'Not found' });
      }
      const ctx = { req, res, params: found.m.groups || {}, query: url.searchParams, user: readSession(req), body: null };
      if (!/^\/api\/(events|live|staff\/live-stats)/.test(pathname)) touchPresence(req, ctx.user, pathname);
      // Digital product PDFs arrive as raw bytes in small pieces; the route reads them itself
      if (/^\/api\/staff\/digital-files\//.test(pathname)) ctx.body = {};
      else if (['POST', 'PATCH', 'PUT'].includes(req.method) && !pathname.endsWith('/webhook')) ctx.body = await readJson(req, pathname.endsWith('/proof') ? 4.2 * 1024 * 1024 : pathname.endsWith('/community/chat') ? 3.6 * 1024 * 1024 : (pathname.endsWith('/avatar') || pathname.endsWith('/image') || pathname.startsWith('/api/staff/works') || pathname.startsWith('/api/staff/bundles') || pathname.startsWith('/api/staff/products') || pathname.startsWith('/api/staff/services')) ? 400 * 1024 : 100 * 1024);
      const out = await found.r.handler(ctx);
      if (req.method !== 'GET' && !/\/(chat|notifications|events|qr\/scan)/.test(pathname)) broadcastRefresh();
      return out;
    }
    { const u = readSession(req); if (/\.html$|^\/$/.test(pathname)) touchPresence(req, u, pathname); return serveStatic(req, res, pathname, u); }
  } catch (err) {
    if (err.status) return json(res, err.status, Object.assign({ error: err.message }, err.extra || {}));
    console.error(err);
    if (!pathname.startsWith('/api/') && String(req.headers.accept || '').includes('text/html')) return sendErrorPage(res, 500);
    return json(res, 500, { error: 'Something went wrong. Please try again.' });
  }
}
const server = http.createServer(handler);

/* Command line tools and the local server. Not used on Vercel, which loads this file as a function (see api/index.js). */
async function main() {
  await ensureReady();
  const caIdx = process.argv.indexOf('--create-admin');
  if (caIdx > -1) {
    const email = String(process.argv[caIdx + 1] || '').toLowerCase().trim();
    const password = String(process.argv[caIdx + 2] || '');
    const name = String(process.argv[caIdx + 3] || 'Administrator').slice(0, 80);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8) {
      console.log('Usage: node server/server.js --create-admin you@example.com "your password (8+ characters)" "Your Name"');
      process.exit(1);
    }
    const existing = db.users.find(u => u.email === email);
    if (existing) { existing.role = 'admin'; existing.passHash = hashPassword(password); }
    else db.users.push({ id: uid(), name, email, phone: '', role: 'admin', passHash: hashPassword(password), createdAt: now() });
    await store.flush(db);
    console.log(`Admin account ready: ${email}. Log in at ${PUBLIC_URL}/staff-login.html`);
    process.exit(0);
  }

  const mkIdx = process.argv.indexOf('--make-admin');
  if (mkIdx > -1) {
    const email = String(process.argv[mkIdx + 1] || '').toLowerCase();
    const u = db.users.find(x => x.email === email);
    if (!u) { console.log('No account with that email. Sign up on the website first, then run this again.'); process.exit(1); }
    u.role = 'admin';
    await store.flush(db);
    console.log(`${email} is now an admin.`);
    process.exit(0);
  }

  function shutdown(signal) {
    console.log(`${signal} received. Closing the server.`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  server.listen(PORT, () => {
    console.log(`DEBONE running at http://localhost:${PORT} (data: ${store.mode})`);
    if (!PAYSTACK_SECRET) console.log('Note: PAYSTACK_SECRET_KEY is not set. Paid enrolment is disabled until it is.');
  });
}

module.exports = handler;
if (require.main === module) main().catch(err => { console.error(err); process.exit(1); });
