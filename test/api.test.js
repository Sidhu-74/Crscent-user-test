'use strict';
// Runs against a temporary data folder, so it never touches data/sessions.json.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cu-test-'));
process.env.RESEARCHER_PASSCODE = 'test-pass';
const { server } = require('../server');
let base; let cookie = '';
const call = async (url, method = 'GET', body) => {
  const r = await fetch(base + url, { method, headers: { cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, text, json, headers: r.headers };
};
const disk = () => JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'sessions.json'), 'utf8'));
let n = 0;
const T0 = Date.now() - 600000;
const ev = (variant, type, at, data = {}, task = null, attempt = 1) => ({ id: `e${++n}`, seq: n, ts: new Date(T0 + at).toISOString(), variant, type, task, attempt, data });
const start = async (first, request_id = `r${++n}`) => (await call('/api/sessions', 'POST', { request_id, participant_name: 'Test Person', first, consent: true })).json;
/** One prototype, every task finished in `ms` with `extra` unneeded clicks. */
function play(v, ms, extra, outcome = 'success', confidence = 4) {
  const e = [ev(v, 'variant_started', 0)]; let t = 0;
  const go = (task, steps, end) => { e.push(ev(v, 'task_started', t, {}, task)); steps.forEach((s, i) => { e.push(ev(v, 'click', t + (ms * (i + 1)) / 10, { element: s[2] || 'x', screen: 'start' }, task)); e.push(ev(v, s[0], t + (ms * (i + 1)) / 10, s[1], task)); });
    for (let i = 0; i < extra; i++) e.push(ev(v, 'click', t + ms / 2, { miss: true }, task));
    e.push(ev(v, 'task_finished', t + ms, { how: 'finished', destination: { label: end } }, task)); e.push(ev(v, 'task_outcome', t + ms, { outcome, independent: 'yes' }, task)); t += ms + 1; };
  go('t1', [['category_selected', { value: v === 'subject' ? 'computing' : 'ug' }], ['programme_selected', { programme_id: 'ug-bca' }]]);
  go('t2', [['category_selected', { value: v === 'subject' ? 'business' : 'pg' }], ['programme_selected', { programme_id: 'pg-mba-business-administration' }]]);
  go('t3', [['category_selected', { value: v === 'subject' ? 'law' : 'ug' }], ['results_viewed', { subject: 'law', count: 6 }]]);
  go('t4', [['section_opened', { section: 'eligibility' }]]);
  e.push(ev(v, 'confidence_rated', t, { value: confidence }), ev(v, 'variant_completed', t));
  return e;
}

test.before(async () => { await new Promise((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true }); });

test('participants cannot see criteria, stored data or results', async () => {
  const study = (await call('/api/study')).text;
  assert.ok(!/target|min_clicks/.test(study));
  for (const u of ['/data/sessions.json', '/data/tasks.json', '/server.js', '/assets/../data/sessions.json', '/assets/%2e%2e/data/tasks.json', '/package.json']) assert.equal((await call(u)).status, 404, u);
  for (const u of ['/api/results', '/api/export.csv', '/api/export-events.csv', '/api/export.json']) assert.equal((await call(u)).status, 401, u);
});
test('consent and name are required', async () => {
  assert.equal((await call('/api/sessions', 'POST', { request_id: 'a', participant_name: 'X', first: 'subject', consent: false })).status, 400);
  assert.equal((await call('/api/sessions', 'POST', { request_id: 'a', participant_name: ' ', first: 'subject', consent: true })).status, 400);
});
test('wrong passcode is refused, right one opens an empty dashboard', async () => {
  assert.equal((await call('/api/researcher/login', 'POST', { passcode: 'no' })).status, 401);
  const ok = await call('/api/researcher/login', 'POST', { passcode: 'test-pass' });
  cookie = ok.headers.get('set-cookie').split(';')[0];
  const r = (await call('/api/results')).json;
  assert.equal(r.summary.sessions, 0);
  assert.equal(r.comparison.subject.completion.value, null);
  assert.equal(r.conclusion.recommendation, null);
});
test('repeated submissions change nothing', async () => {
  const a = await start('subject', 'same'); const b = await start('subject', 'same');
  assert.equal(a.session_id, b.session_id);
  const events = play('subject', 1000, 0);
  assert.equal((await call(`/api/sessions/${a.session_id}/events`, 'POST', { events })).json.stored, events.length);
  const again = (await call(`/api/sessions/${a.session_id}/events`, 'POST', { events })).json;
  assert.deepEqual([again.stored, again.duplicates], [0, events.length]);
  assert.equal(disk().sessions[0].events.length, events.length);
  assert.equal(disk().sessions[0].status, 'in_progress', 'kept as incomplete until both prototypes are done');
  await call(`/api/sessions/${a.session_id}/events`, 'POST', { events: play('level', 2000, 2, 'difficulty') });
  assert.equal(disk().sessions[0].status, 'completed');
});
test('metrics match a session worked out by hand', async () => {
  const r = (await call('/api/results')).json; const { subject: s, level: l } = r.comparison;
  assert.deepEqual([s.completion.value, s.completion.n, l.clean_completion.value], [1, 4, 0]);
  assert.deepEqual([s.time.value, l.time.value], [1000, 2000]);
  // extra clicks: none for subject except task 3, where the test plays two clicks for a one-click route
  assert.equal(s.unnecessary.value, 0.25);
  assert.equal(l.unnecessary.value, 2);
  assert.equal(r.tasks.t1.subject.first_selection.value, 100);
});
test('gave up, interrupted and unmarked tasks are handled honestly', async () => {
  const { session_id: id } = await start('level');
  const events = [ev('level', 'variant_started', 0), ev('level', 'task_started', 0, {}, 't1', 1), ev('level', 'category_selected', 500, { value: 'pg' }, 't1', 1),
    ev('level', 'task_started', 90000, {}, 't1', 2), ev('level', 'category_selected', 91000, { value: 'pg' }, 't1', 2), ev('level', 'back_navigation', 92000, { from: 'results', to: 'start' }, 't1', 2),
    ev('level', 'task_finished', 95000, { how: 'gave_up' }, 't1', 2), ev('level', 'task_outcome', 95000, { outcome: null }, 't1', 2), { type: 'keystroke', id: 'bad' }];
  assert.equal((await call(`/api/sessions/${id}/events`, 'POST', { events })).json.rejected, 1);
  const get = async () => (await call('/api/results')).json;
  let r = await get(); const m = r.sessions.find((x) => x.session_id === id).metrics.level.t1;
  assert.deepEqual([m.observed.duration_ms, m.time_usable, m.inferred.abandoned, m.inferred.backtracks, m.inferred.first_choice_off_route, m.observed.restarts], [5000, false, true, 1, true, 1]);
  assert.equal(r.summary.unmarked, 1); assert.equal(r.tasks.t1.level.completion.n, 1, 'unmarked task is not counted as a failure');
  assert.equal((await call(`/api/sessions/${id}/outcome`, 'POST', { variant: 'level', task: 't1', outcome: 'fail', independent: 'no' })).status, 200);
  r = await get(); assert.equal(r.tasks.t1.level.completion.value, 0.5); assert.equal(r.summary.incomplete, 1);
});
test('a recommendation appears only with enough balanced sessions', async () => {
  for (let i = 0; i < 7; i++) {
    const s = await start(i % 2 ? 'subject' : 'level');
    await call(`/api/sessions/${s.session_id}/events`, 'POST', { events: play('subject', 1000, 0, 'success', 5) });
    await call(`/api/sessions/${s.session_id}/events`, 'POST', { events: play('level', 2000, 3, 'success', 3) });
    const c = (await call('/api/results')).json.conclusion;
    if (i < 6) assert.equal(c.recommendation, null); else { assert.equal(c.recommendation.result, 'subject'); assert.equal(c.signals.completion.lead, null === c.signals.completion.lead ? null : 'none'); }
  }
});
test('exports hold every session and neutralise formulas', async () => {
  await call('/api/sessions', 'POST', { request_id: 'f', participant_name: '=1+1, "x"', first: 'subject', consent: true });
  const csv = (await call('/api/export.csv')).text; const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 1 + disk().sessions.length * 8);
  assert.ok(csv.includes(`"'=1+1, ""x"""`));
  assert.equal((await call('/api/export.json')).json.sessions.length, disk().sessions.length);
  assert.ok((await call('/api/export-events.csv')).text.includes('task_finished'));
});
test('clearing needs the typed confirmation', async () => {
  assert.equal((await call('/api/results/clear', 'POST', { confirm: 'yes' })).status, 400);
  assert.ok(disk().sessions.length > 0);
  assert.equal((await call('/api/results/clear', 'POST', { confirm: 'DELETE' })).status, 200);
  assert.equal(disk().sessions.length, 0);
});
