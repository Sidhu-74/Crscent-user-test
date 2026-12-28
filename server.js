'use strict';
/* Local research server. No dependencies. Start with: npm start */
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { report, sessionMetrics, sortEvents, VARIANTS } = require('./lib/metrics');

const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'sessions.json');
const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST || '127.0.0.1';
const PASSCODE = process.env.RESEARCHER_PASSCODE || 'crescent-research';

/* ---------- study definition: one dataset, one task list ---------- */
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const programmeData = readJson(path.join(ROOT, 'data', 'programmes.json'));
const taskData = readJson(path.join(ROOT, 'data', 'tasks.json'));
const study = {
  tasks: taskData.tasks,
  analysis: taskData.analysis,
  byId: new Map(programmeData.programmes.map((p) => [p.programme_id, p])),
  subjectLabel: new Map(programmeData.subjects.map((s) => [s.id, s.label])),
  levelLabel: new Map(programmeData.levels.map((s) => [s.id, s.label]))
};
for (const t of study.tasks) {
  const ids = [...(t.target.programme_ids || []), ...(t.start_programme ? [t.start_programme] : [])];
  for (const id of ids) if (!study.byId.has(id)) throw new Error(`data/tasks.json: ${t.id} refers to unknown programme "${id}"`);
}

/* ---------- storage ---------- */
const emptyDb = () => ({ schema_version: 1, sessions: [], notes: { observations: '', conclusions: '', updated_at: null } });
let db = load();
let revision = Date.now();
let writing = Promise.resolve();

function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) return emptyDb();
  try {
    const d = readJson(DB_FILE);
    if (!Array.isArray(d.sessions)) throw new Error('"sessions" is not a list');
    return { ...emptyDb(), ...d };
  } catch (err) {
    // Never overwrite a file we could not read.
    const kept = path.join(DATA_DIR, `sessions.unreadable-${Date.now()}.json`);
    fs.renameSync(DB_FILE, kept);
    console.error(`\n  WARNING: sessions.json could not be read (${err.message}).\n  It was kept as ${kept}. Starting with an empty study.\n`);
    return emptyDb();
  }
}

/** Atomic write (temp file, then rename). Resolves once the data is on disk. */
function save() {
  revision++;
  const text = JSON.stringify(db, null, 2);
  const task = writing.then(async () => {
    const tmp = `${DB_FILE}.tmp`;
    await fsp.writeFile(tmp, text);
    await fsp.rename(tmp, DB_FILE);
  });
  writing = task.catch(() => {});
  return task;
}
const find = (id) => db.sessions.find((s) => s.session_id === id);

/* ---------- validation ---------- */
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const EVENT_TYPES = new Set(['variant_started', 'task_started', 'task_restarted', 'task_finished', 'task_outcome', 'confidence_rated',
  'variant_completed', 'session_resumed', 'session_left', 'category_selected', 'filter_changed', 'programme_selected', 'results_viewed',
  'section_opened', 'cta_clicked', 'back_navigation', 'unavailable_link', 'click', 'hover', 'pointer_grid', 'pointer_path', 'page_hidden', 'page_visible']);
const OUTCOMES = ['success', 'difficulty', 'fail'];
const INDEPENDENT = ['yes', 'no'];

const stripBrand = (s) => (typeof s === 'string' ? s.replace(/Crescent\s+/gi, '') : s);
const cleanProg = ({ detail_url, school_basis, ...x }) => ({
  ...x,
  official_name: stripBrand(x.official_name),
  short_name: stripBrand(x.short_name),
  official_school: stripBrand(x.official_school)
});

function newVariant() {
  return { status: 'not_started', started_at: null, completed_at: null, confidence: null, tasks: {} };
}
function createSession(body) {
  const name = text(body.participant_name, 80);
  if (!name) throw new HttpError(400, 'Enter the participant’s name.');
  if (body.consent !== true) throw new HttpError(400, 'Consent is needed before the test can start.');
  if (!VARIANTS.includes(body.first)) throw new HttpError(400, 'Choose a test order.');
  const request = text(body.request_id, 64);
  if (!request) throw new HttpError(400, 'Missing request ID.');
  const existing = db.sessions.find((s) => s.request_id === request);
  if (existing) return { session: existing, created: false };
  const now = new Date();
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  const single = body.single === true;
  const session = {
    session_id: `CU-${day}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
    request_id: request,
    participant_name: name,
    participant_id: text(body.participant_id, 40) || null,
    desired_course: text(body.desired_course, 160) || null,
    test_order: single ? [body.first] : (body.first === 'subject' ? ['subject', 'level'] : ['level', 'subject']),
    consent: { given: true, at: now.toISOString() },
    created_at: now.toISOString(), updated_at: now.toISOString(),
    status: 'in_progress', completed_at: null, left_at: null,
    variants: { subject: newVariant(), level: newVariant() },
    events: []
  };
  db.sessions.push(session);
  return { session, created: true };
}

function cleanEvent(e) {
  if (!e || typeof e !== 'object' || !EVENT_TYPES.has(e.type)) return null;
  const id = text(e.id, 64);
  if (!id || Number.isNaN(Date.parse(e.ts)) || !VARIANTS.includes(e.variant)) return null;
  const task = study.tasks.some((t) => t.id === e.task) ? e.task : null;
  const data = e.data && typeof e.data === 'object' && !Array.isArray(e.data) ? e.data : {};
  if (JSON.stringify(data).length > 8000) return null;
  return { id, seq: Number(e.seq) || 0, ts: new Date(e.ts).toISOString(), type: e.type, variant: e.variant, task, attempt: task ? Math.max(1, Number(e.attempt) || 1) : null, data };
}

/** Moves the session summary forward. First answer wins, so a repeated submission changes nothing. */
function applyEvent(s, e) {
  const v = s.variants[e.variant];
  const t = e.task ? (v.tasks[e.task] ||= { status: 'not_started', attempts: 0, started_at: null, finished_at: null, outcome: null, independent: null, note: '' }) : null;
  switch (e.type) {
    case 'variant_started':
      if (v.status === 'not_started') { v.status = 'in_progress'; v.started_at = e.ts; }
      break;
    case 'session_resumed': s.left_at = null; break;
    case 'session_left': if (s.status !== 'completed') s.left_at = e.ts; break;
    case 'task_started':
      if (t && !t.finished_at) { t.status = 'in_progress'; t.started_at ||= e.ts; t.attempts = Math.max(t.attempts, e.attempt); }
      break;
    case 'task_finished':
      if (t && !t.finished_at) { t.finished_at = e.ts; t.status = 'awaiting_outcome'; }
      break;
    case 'task_outcome':
      if (t && t.status !== 'done') {
        t.status = 'done';
        if (OUTCOMES.includes(e.data.outcome)) setOutcome(t, e.data, 'during_test', e.ts);
      }
      break;
    case 'confidence_rated': {
      const c = Number(e.data.value);
      if (v.confidence === null && Number.isInteger(c) && c >= 1 && c <= 5) v.confidence = c;
      break;
    }
    case 'variant_completed': {
      const done = ['applied', 'enquired', 'stopped'].includes(e.data?.how) || study.tasks.every((x) => v.tasks[x.id]?.status === 'done');
      if (v.status !== 'completed' && done) {
        v.status = 'completed'; v.completed_at = e.ts;
        v.completion_how = e.data?.how || 'completed';
        if (s.test_order.every((x) => s.variants[x].status === 'completed')) { s.status = 'completed'; s.completed_at = e.ts; }
      }
      break;
    }
    default:
  }
}
function setOutcome(t, d, when, at) {
  t.outcome = d.outcome;
  t.independent = INDEPENDENT.includes(d.independent) ? d.independent : null;
  t.note = text(d.note, 500);
  t.marked = { when, at };
}

/** What the participant's browser may know: progress, never the success criteria or results. */
function progress(s) {
  const variants = {};
  for (const v of VARIANTS) {
    const x = s.variants[v];
    variants[v] = {
      status: x.status, confidence: x.confidence,
      tasks: Object.fromEntries(study.tasks.map((t) => {
        const r = x.tasks[t.id];
        return [t.id, r ? { status: r.status, attempts: r.attempts, outcome: r.outcome } : { status: 'not_started', attempts: 0, outcome: null }];
      })),
      total_ms: study.tasks.reduce((sum, t) => sum + (sessionMetrics(s, study, Date.now())[v][t.id]?.observed.duration_ms || 0), 0)
    };
  }
  return { session_id: s.session_id, participant_name: s.participant_name, desired_course: s.desired_course || null, test_order: s.test_order, status: s.status, variants };
}

/* ---------- exports ---------- */
const csvCell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheets running text as a formula
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (rows) => '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

function tasksCsv() {
  const head = ['session_id', 'participant_name', 'participant_id', 'session_status', 'session_started', 'test_order', 'prototype', 'prototype_position', 'task_id', 'task',
    'observed_outcome', 'observed_independently_reached', 'observed_gave_up', 'observed_duration_s', 'observed_time_to_first_selection_s', 'observed_clicks', 'observed_clicks_without_effect',
    'observed_back_navigations', 'observed_filter_changes', 'observed_repeated_selections', 'observed_attempts', 'observed_restarts', 'observed_first_category', 'observed_final_destination',
    'inferred_target_reached', 'inferred_time_to_target_s', 'inferred_backtracks', 'inferred_unnecessary_clicks', 'inferred_category_changes', 'inferred_abandoned',
    'time_included_in_averages', 'confidence_1_to_5', 'researcher_note', 'flags'];
  const s2 = (x) => (x === null || x === undefined ? null : Math.round(x / 100) / 10);
  const rows = [head];
  for (const s of db.sessions) {
    const m = sessionMetrics(s, study, Date.now());
    for (const v of s.test_order) for (const t of study.tasks) {
      const x = m[v][t.id];
      const base = [s.session_id, s.participant_name, s.participant_id, s.status, s.created_at, s.test_order.join(' then '), v, s.test_order.indexOf(v) + 1, t.id, t.short];
      if (!x) { rows.push([...base, ...Array(21).fill(null), s.variants[v].confidence, null, 'Not attempted']); continue; }
      const o = x.observed; const i = x.inferred;
      rows.push([...base, o.outcome, o.independent, o.gave_up, s2(o.duration_ms), s2(o.time_to_first_selection_ms), o.clicks, o.clicks_without_effect,
        o.back_navigations, o.filter_changes, o.repeated_selections, o.attempts, o.restarts, o.first_category, o.final_destination?.label ?? null,
        i.target_reached, s2(i.time_to_target_ms), i.backtracks, i.unnecessary_clicks, i.category_changes, i.abandoned,
        x.time_usable, s.variants[v].confidence, o.note, x.flags.join(' ')]);
    }
  }
  return toCsv(rows);
}
function eventsCsv() {
  const rows = [['session_id', 'participant_name', 'timestamp', 'prototype', 'task_id', 'attempt', 'event', 'details']];
  for (const s of db.sessions) for (const e of sortEvents(s.events)) {
    rows.push([s.session_id, s.participant_name, e.ts, e.variant, e.task, e.attempt, e.type, JSON.stringify(e.data)]);
  }
  return toCsv(rows);
}

/* ---------- researcher gate (internal use only, not real authentication) ---------- */
const tokens = new Set();
let failures = []; // recent wrong passcodes
const cookie = (req) => /(?:^|;\s*)cu_researcher=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1];
const requireResearcher = (req) => { if (!tokens.has(cookie(req))) throw new HttpError(401, 'Enter the researcher passcode.'); };
const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());

/* ---------- http ---------- */
const HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };
function send(res, status, body, headers = {}) {
  const isText = typeof body === 'string' || Buffer.isBuffer(body);
  res.writeHead(status, { ...HEADERS, ...(isText ? {} : { 'Content-Type': 'application/json; charset=utf-8' }), ...headers });
  res.end(isText ? body : JSON.stringify(body));
}
async function readBody(req) {
  if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Send JSON.');
  const chunks = []; let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 2_000_000) throw new HttpError(413, 'Request is too large.');
    chunks.push(c);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'Request is not valid JSON.'); }
  if (!body || typeof body !== 'object') throw new HttpError(400, 'Request is not valid JSON.');
  return body;
}
const STATIC = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2' };
const PAGES = new Set(['subject-first.html', 'level-first.html', 'results.html']);

async function serveStatic(res, pathname) {
  const rel = path.posix.normalize(pathname).replace(/^\/+/, '');
  const type = STATIC[path.extname(rel)];
  // Only the three pages and /assets are public. data/ is never served.
  if (!type || !(PAGES.has(rel) || rel.startsWith('assets/'))) throw new HttpError(404, 'Not found.');
  try { send(res, 200, await fsp.readFile(path.join(ROOT, rel)), { 'Content-Type': type }); } catch { throw new HttpError(404, 'Not found.'); }
}

async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  let p; try { p = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Bad address.'); }
  const key = `${req.method} ${p}`;
  let m;

  if (key === 'GET /') return send(res, 302, '', { Location: '/subject-first.html' });
  if (key === 'GET /api/study') {
    const n = { subject: 0, level: 0 };
    db.sessions.forEach((s) => n[s.test_order[0]]++);
    return send(res, 200, {
      levels: programmeData.levels, subjects: programmeData.subjects,
      programmes: programmeData.programmes.map(cleanProg),
      tasks: study.tasks.map(({ id, text: t, start_programme }) => ({ id, text: t, start_programme })),
      suggested_first: n.level < n.subject ? 'level' : 'subject'
    });
  }
  if (key === 'POST /api/sessions') {
    const { session, created } = createSession(await readBody(req));
    if (created) await save();
    return send(res, created ? 201 : 200, progress(session));
  }
  if ((m = /^\/api\/sessions\/([\w-]+)(?:\/(progress|events|outcome))?$/.exec(p))) {
    const s = find(m[1]);
    if (!s) throw new HttpError(404, 'This session no longer exists.');
    if (req.method === 'GET' && m[2] === 'progress') return send(res, 200, progress(s));
    if (req.method === 'POST' && m[2] === 'events') {
      const { events } = await readBody(req);
      if (!Array.isArray(events) || events.length > 500) throw new HttpError(400, 'Send up to 500 events.');
      const known = new Set(s.events.map((e) => e.id));
      let stored = 0; let rejected = 0; let duplicates = 0;
      for (const raw of events) {
        const e = cleanEvent(raw);
        if (!e) { rejected++; continue; }
        if (known.has(e.id)) { duplicates++; continue; }
        known.add(e.id); s.events.push(e); applyEvent(s, e); stored++;
      }
      if (stored) { s.updated_at = new Date().toISOString(); await save(); }
      if (rejected) console.warn(`  ${rejected} event(s) rejected for ${s.session_id}: not a valid event.`);
      return send(res, 200, { stored, duplicates, rejected });
    }
    if (req.method === 'POST' && m[2] === 'outcome') {
      const b = await readBody(req);
      const t = VARIANTS.includes(b.variant) && s.variants[b.variant].tasks[b.task];
      if (!t || !t.finished_at) throw new HttpError(400, 'That task has not been finished.');
      if (!OUTCOMES.includes(b.outcome)) throw new HttpError(400, 'Choose an outcome.');
      if (t.marked) (t.previous_marks ||= []).push({ outcome: t.outcome, independent: t.independent, note: t.note, ...t.marked });
      setOutcome(t, b, 'after_test', new Date().toISOString());
      await save();
      return send(res, 200, { ok: true });
    }
    if (req.method === 'DELETE' && !m[2]) {
      db.sessions = db.sessions.filter((x) => x !== s);
      await save();
      return send(res, 200, { ok: true });
    }
    throw new HttpError(405, 'Not allowed.');
  }

  if (key === 'POST /api/researcher/login') {
    const now = Date.now();
    failures = failures.filter((t) => now - t < 60000);
    if (failures.length >= 10) throw new HttpError(429, 'Too many attempts. Wait a minute and try again.');
    const b = await readBody(req);
    if (!same(String(b.passcode ?? ''), PASSCODE)) { failures.push(now); throw new HttpError(401, 'That passcode is not right.'); }
    const token = crypto.randomBytes(24).toString('hex');
    tokens.add(token);
    return send(res, 200, { ok: true }, { 'Set-Cookie': `cu_researcher=${token}; HttpOnly; SameSite=Strict; Path=/` });
  }
  if (key === 'POST /api/researcher/logout') {
    tokens.delete(cookie(req));
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'cu_researcher=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
  }
  if (p === '/api/results' || p.startsWith('/api/results/') || p.startsWith('/api/export') || p === '/api/notes') {
    const stamp = new Date().toISOString().slice(0, 10);
    const file = (name, type, body) => send(res, 200, body, { 'Content-Type': type, 'Content-Disposition': `attachment; filename="${name}"` });
    if (key === 'GET /api/results/revision') return send(res, 200, { revision });
    if (key === 'GET /api/results') {
      const scope = ['all', 'completed', 'first'].includes(url.searchParams.get('scope')) ? url.searchParams.get('scope') : 'all';
      return send(res, 200, {
        revision, ...report(db.sessions, study, scope), notes: db.notes,
        study: { tasks: study.tasks.map(({ id, short, text: t, min_clicks, discovery }) => ({ id, short, text: t, min_clicks, discovery })), levels: programmeData.levels, subjects: programmeData.subjects,
          programmes: programmeData.programmes.map(({ programme_id, official_name, short_name }) => ({ programme_id, official_name: stripBrand(official_name), short_name: stripBrand(short_name) })) }
      });
    }
    if (key === 'PUT /api/notes') {
      const b = await readBody(req);
      db.notes = { observations: String(b.observations ?? '').slice(0, 20000), conclusions: String(b.conclusions ?? '').slice(0, 20000), updated_at: new Date().toISOString() };
      await save();
      return send(res, 200, db.notes);
    }
    if (key === 'POST /api/results/import') {
      const b = await readBody(req);
      const list = Array.isArray(b.sessions) ? b.sessions : [];
      let added = 0;
      for (const s of list) {
        if (!s || typeof s !== 'object' || !s.session_id || !Array.isArray(s.events)) continue;
        if (!db.sessions.some((x) => x.session_id === s.session_id)) { db.sessions.push(s); added++; }
      }
      if (added) await save();
      return send(res, 200, { added, total: db.sessions.length });
    }
    if (key === 'POST /api/results/clear') {
      if ((await readBody(req)).confirm !== 'DELETE') throw new HttpError(400, 'Type DELETE to confirm.');
      const removed = db.sessions.length;
      db = emptyDb();
      await save();
      return send(res, 200, { removed });
    }
    if (key === 'GET /api/export.csv') return file(`crescent-tasks-${stamp}.csv`, 'text/csv; charset=utf-8', tasksCsv());
    if (key === 'GET /api/export-events.csv') return file(`crescent-events-${stamp}.csv`, 'text/csv; charset=utf-8', eventsCsv());
    if (key === 'GET /api/export.json') {
      const sessions = db.sessions.map((s) => ({ ...s, metrics: sessionMetrics(s, study, Date.now()) }));
      return file(`crescent-study-${stamp}.json`, 'application/json; charset=utf-8', JSON.stringify({ exported_at: new Date().toISOString(), ...db, sessions }, null, 2));
    }
  }
  if (req.method === 'GET' && !p.startsWith('/api/')) return serveStatic(res, p);
  throw new HttpError(404, 'Not found.');
}

const server = http.createServer((req, res) => {
  route(req, res).catch((err) => {
    if (!err.status) console.error(err);
    if (!res.headersSent) send(res, err.status || 500, { error: err.status ? err.message : 'The server could not save or read the data. Check the terminal.' });
    else res.end();
  });
});
server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Try: PORT=3001 npm start` : err.message);
  process.exit(1);
});
if (require.main === module) {
  server.listen(PORT, HOST, () => {
    const base = `http://${HOST === '0.0.0.0' ? 'localhost' : HOST === '127.0.0.1' ? 'localhost' : HOST}:${server.address().port}`;
    console.log(`\n  Crescent usability study is running\n\n  Subject-first   ${base}/subject-first.html\n  Level-first     ${base}/level-first.html\n  Results         ${base}/results.html\n  Data file       ${DB_FILE}`);
    if (!process.env.RESEARCHER_PASSCODE) console.log(`  Passcode        ${PASSCODE}  (set RESEARCHER_PASSCODE to change it)`);
    console.log('\n  Press Ctrl+C to stop.\n');
  });
}
module.exports = { server };
