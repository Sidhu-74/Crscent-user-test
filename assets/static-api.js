'use strict';
/*
 * Browser-only adapter used exclusively in the static GitHub Pages build.
 * Mirrors server.js /api/* endpoints using localStorage and lib/metrics.js
 * so the prototypes and results dashboard work without a Node.js backend.
 * Sessions stay in this browser's localStorage (not shared across devices).
 */
(() => {
  if (!window.CU_STATIC) return;

  const DB_KEY = 'cu-static-db';
  const AUTH_KEY = 'cu-static-auth';
  const PASSCODE = window.CU_PASSCODE || 'crescent-research';
  const EVENT_TYPES = new Set(['variant_started', 'task_started', 'task_restarted', 'task_finished', 'task_outcome', 'confidence_rated',
    'variant_completed', 'session_resumed', 'session_left', 'category_selected', 'filter_changed', 'programme_selected', 'results_viewed',
    'section_opened', 'cta_clicked', 'back_navigation', 'unavailable_link', 'click', 'hover', 'pointer_grid', 'pointer_path', 'page_hidden', 'page_visible']);
  const OUTCOMES = ['success', 'difficulty', 'fail'];
  const INDEPENDENT = ['yes', 'no'];
  const VARIANTS = ['subject', 'level'];
  const origFetch = window.fetch.bind(window);
  const FB_URL = (window.CU_FIREBASE_URL || '').trim().replace(/\/+$/, '');
  const USE_CLOUD = /^https:\/\/[^/]+/i.test(FB_URL);

  async function fbReq(path, method = 'GET', body) {
    const res = await origFetch(`${FB_URL}/${path}.json`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    if (!res.ok) throw new HttpError(res.status, `Cloud DB error (${res.status}). Check Firebase database rules.`);
    return res.json();
  }
  function normalizeSession(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const evs = Array.isArray(raw.events) ? raw.events : (raw.events && typeof raw.events === 'object' ? Object.values(raw.events) : []);
    const variants = raw.variants || { subject: newVariant(), level: newVariant() };
    for (const v of VARIANTS) {
      variants[v] = { ...newVariant(), ...(variants[v] || {}) };
      variants[v].tasks = variants[v].tasks || {};
    }
    return {
      ...raw,
      test_order: Array.isArray(raw.test_order) ? raw.test_order : Object.values(raw.test_order || ['subject']),
      variants,
      events: evs.filter(Boolean)
    };
  }
  async function fbLoadSessions() {
    const raw = await fbReq('sessions');
    if (!raw || typeof raw !== 'object') return [];
    return Object.values(raw).map(normalizeSession).filter(Boolean);
  }
  async function fbLoadSession(sid) {
    const raw = await fbReq(`sessions/${encodeURIComponent(sid)}`);
    return normalizeSession(raw);
  }
  async function fbBumpRev() {
    const rev = Date.now();
    await fbReq('meta', 'PATCH', { revision: rev }).catch(() => {});
    return rev;
  }
  async function fbSaveSessionObj(s) {
    const eventMap = {};
    for (const e of (s.events || [])) if (e && e.id) eventMap[e.id] = e;
    const payload = { ...s, events: eventMap };
    await fbReq(`sessions/${encodeURIComponent(s.session_id)}`, 'PUT', payload);
    await fbBumpRev();
  }

  const emptyDb = () => ({ schema_version: 1, revision: 1, sessions: [], notes: { observations: '', conclusions: '', updated_at: null } });
  const loadDb = () => {
    try {
      const parsed = JSON.parse(localStorage.getItem(DB_KEY) || 'null');
      return parsed && Array.isArray(parsed.sessions) ? { ...emptyDb(), ...parsed } : emptyDb();
    } catch { return emptyDb(); }
  };
  const saveDb = (db) => {
    db.revision = (db.revision || 0) + 1;
    try { localStorage.setItem(DB_KEY, JSON.stringify(db)); } catch { /* quota exceeded */ }
    return db.revision;
  };
  const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const isAuthed = () => { try { return sessionStorage.getItem(AUTH_KEY) === '1'; } catch { return false; } };
  const setAuthed = (on) => { try { on ? sessionStorage.setItem(AUTH_KEY, '1') : sessionStorage.removeItem(AUTH_KEY); } catch { /* ignore */ } };
  const uid = (bytes = 6) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();

  let studyReady = null;
  function loadStudy() {
    if (!studyReady) {
      studyReady = Promise.all([
        origFetch('./data/programmes.json').then((r) => r.json()),
        origFetch('./data/tasks.json').then((r) => r.json())
      ]).then(([programmeData, taskData]) => ({
        programmeData,
        taskData,
        tasks: taskData.tasks,
        analysis: taskData.analysis,
        byId: new Map(programmeData.programmes.map((p) => [p.programme_id, p])),
        subjectLabel: new Map(programmeData.subjects.map((s) => [s.id, s.label])),
        levelLabel: new Map(programmeData.levels.map((s) => [s.id, s.label]))
      }));
    }
    return studyReady;
  }

  class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
  const jsonRes = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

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
  function createSession(db, body) {
    const name = text(body.participant_name, 80);
    if (!name) throw new HttpError(400, 'Enter the participant\u2019s name.');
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
      session_id: `CU-${day}-${uid(6)}`,
      request_id: request,
      participant_name: name,
      participant_id: text(body.participant_id, 40) || null,
      desired_course: text(body.desired_course, 160) || null,
      test_order: single ? [body.first] : (body.first === 'subject' ? ['subject', 'level'] : ['level', 'subject']),
      consent: { given: true, at: now.toISOString() },
      created_at: now.toISOString(),
      updated_at: now.toISOString(),
      status: 'in_progress',
      completed_at: null,
      left_at: null,
      variants: { subject: newVariant(), level: newVariant() },
      events: []
    };
    db.sessions.push(session);
    return { session, created: true };
  }
  function cleanEvent(e, study) {
    if (!e || typeof e !== 'object' || !EVENT_TYPES.has(e.type)) return null;
    const id = text(e.id, 64);
    if (!id || Number.isNaN(Date.parse(e.ts)) || !VARIANTS.includes(e.variant)) return null;
    const task = study.tasks.some((t) => t.id === e.task) ? e.task : null;
    const data = e.data && typeof e.data === 'object' && !Array.isArray(e.data) ? e.data : {};
    if (JSON.stringify(data).length > 8000) return null;
    return { id, seq: Number(e.seq) || 0, ts: new Date(e.ts).toISOString(), type: e.type, variant: e.variant, task, attempt: task ? Math.max(1, Number(e.attempt) || 1) : null, data };
  }
  function setOutcome(t, d, when, at) {
    t.outcome = d.outcome;
    t.independent = INDEPENDENT.includes(d.independent) ? d.independent : null;
    t.note = text(d.note, 500);
    t.marked = { when, at };
  }
  function applyEvent(s, e, study) {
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
  function progress(s, study) {
    const metrics = window.CUMetrics.sessionMetrics(s, study, Date.now());
    const variants = {};
    for (const v of VARIANTS) {
      const x = s.variants[v];
      variants[v] = {
        status: x.status,
        confidence: x.confidence,
        tasks: Object.fromEntries(study.tasks.map((t) => {
          const r = x.tasks[t.id];
          return [t.id, r ? { status: r.status, attempts: r.attempts, outcome: r.outcome } : { status: 'not_started', attempts: 0, outcome: null }];
        })),
        total_ms: study.tasks.reduce((sum, t) => sum + (metrics[v][t.id]?.observed.duration_ms || 0), 0)
      };
    }
    return { session_id: s.session_id, participant_name: s.participant_name, desired_course: s.desired_course || null, test_order: s.test_order, status: s.status, variants };
  }
  function ingestEvents(db, sid, events, study) {
    const s = db.sessions.find((x) => x.session_id === sid);
    if (!s) throw new HttpError(404, 'This session no longer exists.');
    if (!Array.isArray(events) || events.length > 500) throw new HttpError(400, 'Send up to 500 events.');
    const known = new Set(s.events.map((e) => e.id));
    let stored = 0; let rejected = 0; let duplicates = 0;
    for (const raw of events) {
      const e = cleanEvent(raw, study);
      if (!e) { rejected++; continue; }
      if (known.has(e.id)) { duplicates++; continue; }
      known.add(e.id); s.events.push(e); applyEvent(s, e, study); stored++;
    }
    if (stored) { s.updated_at = new Date().toISOString(); saveDb(db); }
    return { stored, duplicates, rejected };
  }

  /* ---------- exports ---------- */
  const csvCell = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const toCsv = (rows) => '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  function download(name, type, content) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function buildTasksCsv(db, study) {
    const head = ['session_id', 'participant_name', 'participant_id', 'session_status', 'session_started', 'test_order', 'prototype', 'prototype_position', 'task_id', 'task',
      'observed_outcome', 'observed_independently_reached', 'observed_gave_up', 'observed_duration_s', 'observed_time_to_first_selection_s', 'observed_clicks', 'observed_clicks_without_effect',
      'observed_back_navigations', 'observed_filter_changes', 'observed_repeated_selections', 'observed_attempts', 'observed_restarts', 'observed_first_category', 'observed_final_destination',
      'inferred_target_reached', 'inferred_time_to_target_s', 'inferred_backtracks', 'inferred_unnecessary_clicks', 'inferred_category_changes', 'inferred_abandoned',
      'time_included_in_averages', 'confidence_1_to_5', 'researcher_note', 'flags'];
    const s2 = (x) => (x === null || x === undefined ? null : Math.round(x / 100) / 10);
    const rows = [head];
    for (const s of db.sessions) {
      const m = window.CUMetrics.sessionMetrics(s, study, Date.now());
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
  function buildEventsCsv(db) {
    const rows = [['session_id', 'participant_name', 'timestamp', 'prototype', 'task_id', 'attempt', 'event', 'details']];
    for (const s of db.sessions) for (const e of window.CUMetrics.sortEvents(s.events)) {
      rows.push([s.session_id, s.participant_name, e.ts, e.variant, e.task, e.attempt, e.type, JSON.stringify(e.data)]);
    }
    return toCsv(rows);
  }

  /* ---------- route handler ---------- */
  async function handleApi(urlStr, init = {}) {
    const url = new URL(urlStr, location.href);
    const p = url.pathname;
    const method = (init.method || 'GET').toUpperCase();
    const key = `${method} ${p}`;
    const body = init.body ? (typeof init.body === 'string' ? JSON.parse(init.body) : init.body) : {};
    const study = await loadStudy();
    const db = loadDb();
    let m;

    if (key === 'GET /api/study') {
      const sessions = USE_CLOUD ? await fbLoadSessions().catch(() => db.sessions) : db.sessions;
      const n = { subject: 0, level: 0 };
      sessions.forEach((s) => n[s.test_order[0]]++);
      return jsonRes(200, {
        levels: study.programmeData.levels,
        subjects: study.programmeData.subjects,
        programmes: study.programmeData.programmes.map(cleanProg),
        tasks: study.tasks.map(({ id, text: t, start_programme }) => ({ id, text: t, start_programme })),
        suggested_first: n.level < n.subject ? 'level' : 'subject'
      });
    }
    if (key === 'POST /api/sessions') {
      const { session, created } = createSession(db, body);
      if (USE_CLOUD) {
        if (created) await fbSaveSessionObj(session);
        return jsonRes(created ? 201 : 200, progress(session, study));
      }
      if (created) saveDb(db);
      return jsonRes(created ? 201 : 200, progress(session, study));
    }
    if ((m = /^\/api\/sessions\/([\w-]+)(?:\/(progress|events|outcome))?$/.exec(p))) {
      if (USE_CLOUD) {
        const s = await fbLoadSession(m[1]);
        if (!s) throw new HttpError(404, 'This session no longer exists.');
        if (method === 'GET' && m[2] === 'progress') return jsonRes(200, progress(s, study));
        if (method === 'POST' && m[2] === 'events') {
          if (!Array.isArray(body.events) || body.events.length > 500) throw new HttpError(400, 'Send up to 500 events.');
          const known = new Set(s.events.map((e) => e.id));
          const patch = {};
          let stored = 0; let rejected = 0; let duplicates = 0;
          for (const raw of body.events) {
            const e = cleanEvent(raw, study);
            if (!e) { rejected++; continue; }
            if (known.has(e.id)) { duplicates++; continue; }
            known.add(e.id); s.events.push(e); applyEvent(s, e, study); patch[e.id] = e; stored++;
          }
          if (stored) {
            s.updated_at = new Date().toISOString();
            await fbReq(`sessions/${encodeURIComponent(m[1])}/events`, 'PATCH', patch);
            await fbReq(`sessions/${encodeURIComponent(m[1])}`, 'PATCH', {
              updated_at: s.updated_at, status: s.status, completed_at: s.completed_at, left_at: s.left_at, variants: s.variants
            });
            await fbBumpRev();
          }
          return jsonRes(200, { stored, duplicates, rejected });
        }
        if (method === 'POST' && m[2] === 'outcome') {
          const t = VARIANTS.includes(body.variant) && s.variants[body.variant].tasks[body.task];
          if (!t || !t.finished_at) throw new HttpError(400, 'That task has not been finished.');
          if (!OUTCOMES.includes(body.outcome)) throw new HttpError(400, 'Choose an outcome.');
          setOutcome(t, body, 'after_test', new Date().toISOString());
          await fbReq(`sessions/${encodeURIComponent(m[1])}`, 'PATCH', { variants: s.variants, updated_at: new Date().toISOString() });
          await fbBumpRev();
          return jsonRes(200, { ok: true });
        }
        if (method === 'DELETE' && !m[2]) {
          await fbReq(`sessions/${encodeURIComponent(m[1])}`, 'DELETE');
          await fbBumpRev();
          return jsonRes(200, { ok: true });
        }
        throw new HttpError(405, 'Not allowed.');
      }
      const s = db.sessions.find((x) => x.session_id === m[1]);
      if (!s) throw new HttpError(404, 'This session no longer exists.');
      if (method === 'GET' && m[2] === 'progress') return jsonRes(200, progress(s, study));
      if (method === 'POST' && m[2] === 'events') return jsonRes(200, ingestEvents(db, m[1], body.events, study));
      if (method === 'POST' && m[2] === 'outcome') {
        const t = VARIANTS.includes(body.variant) && s.variants[body.variant].tasks[body.task];
        if (!t || !t.finished_at) throw new HttpError(400, 'That task has not been finished.');
        if (!OUTCOMES.includes(body.outcome)) throw new HttpError(400, 'Choose an outcome.');
        if (t.marked) (t.previous_marks ||= []).push({ outcome: t.outcome, independent: t.independent, note: t.note, ...t.marked });
        setOutcome(t, body, 'after_test', new Date().toISOString());
        saveDb(db);
        return jsonRes(200, { ok: true });
      }
      if (method === 'DELETE' && !m[2]) {
        db.sessions = db.sessions.filter((x) => x !== s);
        saveDb(db);
        return jsonRes(200, { ok: true });
      }
      throw new HttpError(405, 'Not allowed.');
    }
    if (key === 'POST /api/researcher/login') {
      if (String(body.passcode ?? '') !== PASSCODE) throw new HttpError(401, 'That passcode is not right.');
      setAuthed(true);
      return jsonRes(200, { ok: true });
    }
    if (key === 'POST /api/researcher/logout') {
      setAuthed(false);
      return jsonRes(200, { ok: true });
    }
    if (p === '/api/results' || p.startsWith('/api/results/') || p === '/api/notes') {
      if (key === 'GET /api/results/revision') {
        if (USE_CLOUD) {
          const rev = await fbReq('meta/revision');
          return jsonRes(200, { revision: rev || 1 });
        }
        return jsonRes(200, { revision: db.revision });
      }
      if (key === 'GET /api/results') {
        const scope = ['all', 'completed', 'first'].includes(url.searchParams.get('scope')) ? url.searchParams.get('scope') : 'all';
        const sessions = USE_CLOUD ? await fbLoadSessions() : db.sessions;
        const rev = USE_CLOUD ? ((await fbReq('meta/revision')) || 1) : db.revision;
        const notes = USE_CLOUD ? ((await fbReq('notes')) || db.notes) : db.notes;
        return jsonRes(200, {
          revision: rev,
          ...window.CUMetrics.report(sessions, study, scope),
          notes,
          study: {
            tasks: study.tasks.map(({ id, short, text: t, min_clicks, discovery }) => ({ id, short, text: t, min_clicks, discovery })),
            levels: study.programmeData.levels,
            subjects: study.programmeData.subjects,
            programmes: study.programmeData.programmes.map(({ programme_id, official_name, short_name }) => ({ programme_id, official_name: stripBrand(official_name), short_name: stripBrand(short_name) }))
          }
        });
      }
      if (key === 'PUT /api/notes') {
        const nextNotes = { observations: String(body.observations ?? '').slice(0, 20000), conclusions: String(body.conclusions ?? '').slice(0, 20000), updated_at: new Date().toISOString() };
        if (USE_CLOUD) { await fbReq('notes', 'PUT', nextNotes); await fbBumpRev(); return jsonRes(200, nextNotes); }
        db.notes = nextNotes;
        saveDb(db);
        return jsonRes(200, db.notes);
      }
      if (key === 'POST /api/results/import') {
        const list = Array.isArray(body.sessions) ? body.sessions : [];
        if (USE_CLOUD) {
          const existing = new Set((await fbLoadSessions()).map((x) => x.session_id));
          let added = 0;
          for (const s of list) {
            if (!s || typeof s !== 'object' || !s.session_id || !Array.isArray(s.events)) continue;
            if (!existing.has(s.session_id)) { await fbSaveSessionObj(s); existing.add(s.session_id); added++; }
          }
          return jsonRes(200, { added, total: existing.size });
        }
        let added = 0;
        for (const s of list) {
          if (!s || typeof s !== 'object' || !s.session_id || !Array.isArray(s.events)) continue;
          if (!db.sessions.some((x) => x.session_id === s.session_id)) { db.sessions.push(s); added++; }
        }
        if (added) saveDb(db);
        return jsonRes(200, { added, total: db.sessions.length });
      }
      if (key === 'POST /api/results/clear') {
        if (body.confirm !== 'DELETE') throw new HttpError(400, 'Type DELETE to confirm.');
        if (USE_CLOUD) {
          const count = (await fbLoadSessions()).length;
          await fbReq('sessions', 'DELETE');
          await fbBumpRev();
          return jsonRes(200, { removed: count });
        }
        const removed = db.sessions.length;
        const fresh = emptyDb();
        fresh.revision = (db.revision || 0) + 1;
        localStorage.setItem(DB_KEY, JSON.stringify(fresh));
        return jsonRes(200, { removed });
      }
    }
    throw new HttpError(404, 'Not found.');
  }

  /* ---------- intercept fetch, sendBeacon, and export links ---------- */
  window.fetch = (input, init) => {
    const raw = typeof input === 'string' ? input : input?.url || '';
    if (raw.startsWith('/api/')) {
      return handleApi(raw, init).catch((err) => jsonRes(err.status || 500, { error: err.message || 'Something went wrong.' }));
    }
    return origFetch(input, init);
  };

  const origBeacon = navigator.sendBeacon?.bind(navigator);
  navigator.sendBeacon = (url, data) => {
    if (typeof url === 'string' && url.startsWith('/api/sessions/') && url.endsWith('/events')) {
      const m = /^\/api\/sessions\/([\w-]+)\/events$/.exec(url);
      if (m && data && typeof data.text === 'function') {
        data.text().then((txt) => handleApi(url, { method: 'POST', body: txt })).catch(() => {});
        return true;
      }
    }
    return origBeacon ? origBeacon(url, data) : false;
  };

  document.addEventListener('click', async (ev) => {
    const a = ev.target.closest('a[href^="/api/export"]');
    if (!a) return;
    ev.preventDefault();
    const study = await loadStudy();
    const db = USE_CLOUD
      ? { ...loadDb(), sessions: await fbLoadSessions(), notes: (await fbReq('notes').catch(() => null)) || loadDb().notes }
      : loadDb();
    const stamp = new Date().toISOString().slice(0, 10);
    const href = a.getAttribute('href');
    if (href === '/api/export.csv') download(`usability-tasks-${stamp}.csv`, 'text/csv; charset=utf-8', buildTasksCsv(db, study));
    else if (href === '/api/export-events.csv') download(`usability-events-${stamp}.csv`, 'text/csv; charset=utf-8', buildEventsCsv(db));
    else if (href === '/api/export.json') {
      const sessions = db.sessions.map((s) => ({ ...s, metrics: window.CUMetrics.sessionMetrics(s, study, Date.now()) }));
      download(`usability-study-${stamp}.json`, 'application/json; charset=utf-8', JSON.stringify({ exported_at: new Date().toISOString(), ...db, sessions }, null, 2));
    }
  });

  /* Subtle sync status notice in the results dashboard (GitHub Pages mode). */
  document.addEventListener('DOMContentLoaded', () => {
    const dash = document.getElementById('dash');
    if (!dash) return;
    const note = document.createElement('p');
    note.className = 'hint';
    note.style.cssText = 'max-width:1160px;margin:10px auto 0;padding:0 24px;font-weight:600;';
    note.style.color = USE_CLOUD ? '#165934' : '#8c3f08';
    note.textContent = USE_CLOUD
      ? '● Live cloud sync active — results from all participants and devices update automatically.'
      : '⚠ Not connected to a cloud database yet — sessions only save on each user’s own browser. Set window.CU_FIREBASE_URL in assets/cloud-config.js to sync all users live.';
    const main = dash.querySelector('main');
    if (main) dash.insertBefore(note, main);
  });
})();
