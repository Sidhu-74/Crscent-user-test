'use strict';
/*
 * Both prototypes run this file. FLOWS below holds everything that differs between them:
 * the opening question and which attribute comes first.
 */
(() => {
  const VARIANT = document.body.dataset.variant;
  const FLOWS = {
    subject: { page: 'subject-first.html', label: 'Subject-first', first: 'subject', then: 'level', list: 'subjects', thenList: 'levels',
      heading: 'What would you like to study?', lead: 'Explore programmes based on your interests.', back: 'All subjects', filter: 'Filter by level' },
    level: { page: 'level-first.html', label: 'Level-first', first: 'level', then: 'subject', list: 'levels', thenList: 'subjects',
      heading: 'What level of study are you looking for?', lead: 'Choose your academic level to discover programmes.', back: 'All levels', filter: 'Filter by subject' }
  };
  const FLOW = FLOWS[VARIANT];
  const OTHER = VARIANT === 'subject' ? 'level' : 'subject';
  const { track, flush } = Tracker;
  const app = document.getElementById('app');
  const live = document.getElementById('live');
  const params = new URLSearchParams(location.search);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (sel, root = app) => root.querySelector(sel);
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* not available */ } } };
  const ACTIVE = 'cu-active-session';

  let study; let session = null; let run = null; // run = the task in progress
  let view = null;
  const applied = new Map(); // programme_id -> confirmation code for this session

  async function api(url, options = {}) {
    const res = await fetch(url, options.body ? { ...options, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.body) } : options);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(body.error || 'Something went wrong.'), { status: res.status });
    return body;
  }
  function screen(html, title) {
    app.innerHTML = html;
    document.title = `${title} – University Portal`;
    window.scrollTo(0, 0);
    const h = $('h1');
    if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
  }
  const clock = (msTotal) => { const s = Math.round(msTotal / 1000); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; };

  /* ================= registration ================= */
  const studyTop = () => `<header class="study-top"><div class="wrap"><span class="wordmark">University Portal</span></div></header>`;

  async function registration(message = '') {
    session = null;
    let saved = null;
    const id = store.get(ACTIVE);
    if (id) {
      try {
        saved = await api(`/api/sessions/${id}/progress`);
        if (saved.status === 'completed' || !saved.test_order.includes(VARIANT)) saved = null;
      } catch (e) { if (e.status === 404) store.set(ACTIVE, null); }
    }
    const typeLabel = VARIANT === 'subject' ? 'Type 1 — Subject-first' : 'Type 2 — Level-first';
    const typeIntro = VARIANT === 'subject'
      ? 'Start by choosing a subject area, narrow down the programmes, open the one you want, and click Apply now or Submit enquiry to finish.'
      : 'Start by choosing a degree level (UG, PG, or Ph.D.), narrow down the programmes, open the one you want, and click Apply now or Submit enquiry to finish.';
    screen(`${studyTop()}
      <main class="wrap study">
        <div class="stack">
          <p class="step">${typeLabel}</p>
          <h1>Find your programme: a short usability test</h1>
          <p class="lead">${typeIntro}</p>
          <p>Enter your name and the course you want to study to begin immediately. We are testing the website design, not you — you can stop at any time.</p>
          ${message ? `<p role="status"><strong>${esc(message)}</strong></p>` : ''}
          ${saved ? `<section class="resume" aria-labelledby="resume-h"><h2 id="resume-h">Unfinished session</h2>
            <p>${esc(saved.participant_name)} has a session that was not finished. Everything recorded so far is saved.</p>
            <div class="row"><button class="btn primary" data-act="resume">Resume this session</button><button class="btn" data-act="forget">Start someone new</button></div></section>` : ''}
        </div>
        <form class="form" novalidate>
          <h2>Start the test</h2>
          <div class="field"><label for="name">Participant name</label><input type="text" id="name" maxlength="80" autocomplete="off" required aria-describedby="name-e"><p class="error" id="name-e" hidden></p></div>
          <div class="field"><label for="course">What course do you want to study?</label><input type="text" id="course" maxlength="160" autocomplete="off" required placeholder="e.g., B.Tech Computer Science, MBA, BCA…" aria-describedby="course-e"><p class="error" id="course-e" hidden></p></div>
          <div class="field"><label for="pid">Participant ID <span class="hint">(optional)</span></label><input type="text" id="pid" maxlength="40" autocomplete="off"></div>
          <div class="consent"><h3>What is recorded</h3>
            <p>This prototype records your interactions, selections, navigation paths and completion progress, with your name and desired course, for UX research.</p>
            <ul><li>It includes where you click, how long you hover over choices, and your mouse movement for heatmap and replay review.</li><li>It does not record passwords, your clipboard, or anything outside this page.</li><li>You can stop at any time using “Stop test” in the header.</li></ul>
            <label class="choice"><input type="checkbox" id="consent" aria-describedby="consent-e"><span>I agree to take part and to this being recorded.</span></label>
            <p class="error" id="consent-e" hidden></p></div>
          <p class="error" id="form-e" role="alert" hidden></p>
          <div class="row"><button class="btn primary" type="submit">Start test</button><button class="btn" type="button" data-act="cancel">Cancel</button></div>
        </form>
      </main>`, `${typeLabel} – Register`);

    const form = $('form');
    const requestId = Tracker.uid(); // the same form can only ever create one session
    const problem = (sel, input, msg) => { const e = $(sel); e.textContent = msg; e.hidden = !msg; input?.setAttribute('aria-invalid', String(!!msg)); };
    $('[data-act=cancel]').onclick = () => registration('Cancelled. Nothing was recorded.');
    if (saved) {
      $('[data-act=resume]').onclick = () => begin(saved, true);
      $('[data-act=forget]').onclick = () => { store.set(ACTIVE, null); $('.resume').remove(); $('#name').focus(); };
    }
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const name = $('#name'); const course = $('#course'); const consent = $('#consent'); const submit = $('[type=submit]');
      problem('#name-e', name, name.value.trim() ? '' : 'Enter the participant’s name.');
      problem('#course-e', course, course.value.trim() ? '' : 'Enter the course you want to study.');
      problem('#consent-e', consent, consent.checked ? '' : 'Tick the box to agree before starting.');
      problem('#form-e', null, '');
      if (!name.value.trim()) return name.focus();
      if (!course.value.trim()) return course.focus();
      if (!consent.checked) return consent.focus();
      submit.disabled = true;
      try {
        const s = await api('/api/sessions', { method: 'POST', body: { request_id: requestId, participant_name: name.value, desired_course: course.value, participant_id: $('#pid').value, first: VARIANT, single: true, consent: true } });
        store.set(ACTIVE, s.session_id);
        await begin(s, false);
      } catch (e) {
        submit.disabled = false;
        problem('#form-e', null, e.status ? e.message : 'The session could not be started because the server is not responding. Check that it is running, then try again.');
      }
    };
  }

  /* ================= session flow ================= */
  function nextVariant(s) { return s.test_order.find((v) => s.variants[v].status !== 'completed') || null; }
  const goTo = (v, id) => { location.href = `${FLOWS[v].page}?session=${encodeURIComponent(id)}`; };

  async function begin(s, resuming) {
    Tracker.open(s.session_id, {
      onStatus: (ok) => { const n = $('#unsaved'); if (n) n.hidden = ok; },
      onGone: () => { run = null; store.set(ACTIVE, null); registration('This session was deleted from the results dashboard, so the test has stopped.'); }
    });
    await flush(); // anything left over from before a reload
    session = s = await api(`/api/sessions/${s.session_id}/progress`);
    const due = nextVariant(s);
    if (!due) return thanks();
    if (due !== VARIANT) return goTo(due, s.session_id);
    history.replaceState(null, '', `${FLOW.page}?session=${encodeURIComponent(s.session_id)}`);
    Tracker.setContext({ variant: VARIANT, task: null, attempt: null });
    if (resuming || s.variants[VARIANT].status === 'in_progress') track('session_resumed');
    if (s.variants[VARIANT].status === 'not_started') { track('variant_started', { viewport: `${innerWidth}x${innerHeight}`, touch: matchMedia('(pointer: coarse)').matches }); s.variants[VARIANT].status = 'in_progress'; }
    advance();
  }
  function advance() {
    const mine = session.variants[VARIANT];
    const i = study.tasks.findIndex((t) => mine.tasks[t.id].status !== 'done');
    if (i >= 0) {
      const task = study.tasks[i];
      // Go straight into the portal — no intermediate "Task 1 of 4" screen.
      return startTask(task, 0);
    }
    return thanks();
  }

  function intro(task, i) {
    Tracker.setContext({ variant: VARIANT, task: null, attempt: null });
    screen(`${studyTop(false)}<main class="narrow"><p class="step">Task ${i + 1} of ${study.tasks.length}</p><h1 class="sr">Task ${i + 1}</h1>
      <p class="task-text">${esc(task.text)}</p>
      <p class="hint">The task stays at the top of the page while you work.</p>
      <div class="row"><button class="btn primary" data-act="go">Start task</button><button class="linkbtn" data-act="leave">Stop the test</button></div></main>`, `Task ${i + 1}`);
    $('[data-act=go]').onclick = () => startTask(task, i);
    $('[data-act=leave]').onclick = leave;
  }

  function startTask(task, i) {
    const rec = session.variants[VARIANT].tasks[task.id];
    rec.attempts += 1; rec.status = 'in_progress';
    run = { task, i, token: Tracker.uid(), depth: 0, grid: new Map(), path: [], startedAt: performance.now(), maxStep: 20 };
    Tracker.setContext({ variant: VARIANT, task: task.id, attempt: rec.attempts });
    track('task_started', { index: 1, desired_course: session.desired_course || null });
    screen(`<p class="unsaved" id="unsaved" role="status" ${Tracker.isFailing() ? '' : 'hidden'}>Connection lost. Your answers are kept on this device and will be saved when it returns.</p>
      <div id="site"></div>`, FLOW.label);
    observe($('#site'));
    open(initialView(), { replace: true, initial: true });
  }
  function stepPct() {
    if (!view) return run?.maxStep || 20;
    const cur = view.screen === 'detail' ? 80 : view.screen === 'results' ? 60 : 20;
    if (run) run.maxStep = Math.max(run.maxStep || 20, cur);
    return run?.maxStep || cur;
  }
  function dropoffLabel(sc) {
    return sc === 'detail' ? 'Programme page' : sc === 'results' ? 'Programme list' : 'Starting page';
  }
  function stopMidway() {
    const pct = stepPct();
    const sc = view?.screen || 'start';
    const dest = destination();
    const labelText = `Stopped at ${dropoffLabel(sc)}${dest?.label ? ` (${dest.label})` : ''}`;
    flushGrid();
    flushPath();
    endHover();
    track('session_left', { screen: sc, dropoff_step: dropoffLabel(sc), journey_pct: pct, destination: dest });
    if (run) {
      track('task_finished', { how: 'stopped', destination: dest, journey_pct: pct, dropoff_step: dropoffLabel(sc) });
      track('task_outcome', { outcome: 'fail', independent: 'no', note: labelText });
      session.variants[VARIANT].tasks[run.task.id].status = 'done';
      run = null; view = null;
    }
    Tracker.setContext({ variant: VARIANT, task: null, attempt: null });
    track('variant_completed', { how: 'stopped', journey_pct: pct, dropoff_step: dropoffLabel(sc) });
    app.innerHTML = '<p class="loading" role="status">Saving…</p>';
    flush().finally(() => thanks({ stopped: true, pct, step: dropoffLabel(sc), destLabel: dest?.label || '' }));
  }
  function initialView() {
    const p = run?.task.start_programme && byId(run.task.start_programme);
    return p ? { screen: 'detail', primary: p[FLOW.first], filter: 'all', programme: p.programme_id, section: 'overview' } : { screen: 'start' };
  }
  function destination() {
    const labels = { start: 'Starting page', results: view.primary && `${label(FLOW.list, view.primary)}${view.filter !== 'all' ? `, ${label(FLOW.thenList, view.filter)}` : ''}`, detail: view.programme && byId(view.programme).official_name };
    return { screen: view.screen, programme_id: view.programme || null, section: view.section || null, label: labels[view.screen] };
  }
  function finishTask(how) {
    if (!run) return;
    flushGrid();
    flushPath();
    endHover();
    track('task_finished', { how, destination: destination() });
    const { task, i } = run;
    run = null; view = null;
    session.variants[VARIANT].tasks[task.id].status = 'awaiting_outcome';
    flush();
    outcome(task, i);
  }

  function outcome(task, i) {
    Tracker.setContext({ variant: VARIANT, task: task.id, attempt: session.variants[VARIANT].tasks[task.id].attempts });
    screen(`${studyTop(false)}<main class="narrow"><p class="step">Task ${i + 1} of ${study.tasks.length} is finished. The timer has stopped.</p>
      <h1>Researcher: record the outcome</h1>
      <form class="form" novalidate>
        <fieldset class="field"><legend>How did the task go?</legend>
          ${[['success', 'Completed successfully'], ['difficulty', 'Completed with difficulty'], ['fail', 'Not completed']].map(([v, l]) => `<label class="choice"><input type="radio" name="outcome" value="${v}"><span>${l}</span></label>`).join('')}</fieldset>
        <fieldset class="field"><legend>Did they reach the correct programme or page on their own?</legend>
          ${[['yes', 'Yes, without help'], ['no', 'No, or only with help']].map(([v, l]) => `<label class="choice"><input type="radio" name="independent" value="${v}"><span>${l}</span></label>`).join('')}</fieldset>
        <div class="field"><label for="note">Note <span class="hint">(optional)</span></label><textarea id="note" rows="2" maxlength="500"></textarea></div>
        <p class="error" role="alert" hidden></p>
        <div class="row"><button class="btn primary" type="submit">Save and continue</button><button class="linkbtn" type="button" data-act="later">Mark later in the dashboard</button></div>
      </form></main>`, 'Record outcome');
    const form = $('form');
    const save = (data) => {
      track('task_outcome', data);
      const rec = session.variants[VARIANT].tasks[task.id];
      rec.status = 'done'; rec.outcome = data.outcome;
      flush();
      advance();
    };
    form.onsubmit = (ev) => {
      ev.preventDefault();
      const o = form.elements.outcome.value; const ind = form.elements.independent.value;
      if (!o || !ind) { const e = $('.error'); e.textContent = 'Answer both questions, or choose “Mark later in the dashboard”.'; e.hidden = false; return; }
      save({ outcome: o, independent: ind, note: $('#note').value.trim() });
    };
    $('[data-act=later]').onclick = () => save({ outcome: null });
  }

  app.addEventListener('change', () => { const e = app.querySelector('form .error[role=alert]'); if (e) e.hidden = true; });

  function confidence() {
    Tracker.setContext({ variant: VARIANT, task: null, attempt: null });
    screen(`${studyTop(false)}<main class="narrow"><p class="step">One question about this version</p>
      <form class="form" novalidate><h1 id="q">How confident were you that you found the right programme?</h1>
      <div><div class="scale" role="radiogroup" aria-labelledby="q">${[1, 2, 3, 4, 5].map((n) => `<label><input type="radio" name="c" value="${n}" aria-label="${n}${n === 1 ? ', not confident' : n === 5 ? ', very confident' : ''}">${n}</label>`).join('')}</div>
      <div class="ends"><span>Not confident</span><span>Very confident</span></div></div>
      <p class="error" role="alert" hidden></p><div><button class="btn primary" type="submit">Continue</button></div></form></main>`, 'Your confidence');
    $('form').onsubmit = (ev) => {
      ev.preventDefault();
      const c = Number($('form').elements.c.value);
      if (!c) { const e = $('.error'); e.textContent = 'Choose a number from 1 to 5.'; e.hidden = false; return; }
      track('confidence_rated', { value: c });
      session.variants[VARIANT].confidence = c;
      complete();
    };
  }

  async function complete() {
    track('variant_completed');
    app.innerHTML = '<p class="loading" role="status">Saving…</p>';
    if (!await flush()) {
      if (!session) return;
      screen(`${studyTop(false)}<main class="narrow"><h1>Your answers are not saved yet</h1><p>The server is not responding. Everything is kept on this device. Check that the server is running, then try again.</p><div><button class="btn primary">Try again</button></div></main>`, 'Not saved yet');
      $('.btn.primary').onclick = complete;
      return;
    }
    session = await api(`/api/sessions/${session.session_id}/progress`);
    if (!nextVariant(session)) return thanks();
    summary(`<h1>That’s the end of this version</h1><p class="lead">Thank you for working through these tasks.</p>`,
      `<div><button class="btn primary" data-act="next">Continue to the other version</button></div>`, [VARIANT]);
    $('[data-act=next]').onclick = () => goTo(OTHER, session.session_id);
  }
  function thanks(info = null) {
    store.set(ACTIVE, null);
    if (info && info.stopped) {
      screen(`${studyTop()}<main class="narrow">
        <div class="done-card stopped">
          <p class="step">Test completed — stopped early</p>
          <h1>Thank you for your feedback</h1>
          <p class="lead">You stopped at <strong>${esc(info.step)}</strong>. Everything you explored has been recorded.</p>
          <div class="jbar-wrap" aria-label="Journey completion: ${info.pct}%"><div class="jbar"><span class="warn" style="width:${info.pct}%"></span></div><strong>${info.pct}%</strong></div>
          <p class="hint">Your drop-off step and mouse movement replay have been saved to the results portal.</p>
          <div class="row"><a class="btn primary" href="${FLOW.page}">Start a new session</a></div>
        </div>
      </main>`, `Stopped – ${info.pct}% completed`);
      return;
    }
    if (info) {
      const { prog, ref, mode } = info;
      const isEnq = mode === 'enquire';
      const title = isEnq ? 'Enquiry submitted' : 'Application submitted';
      const body = isEnq
        ? `Your enquiry for <strong>${esc(prog.official_name)}</strong> has been submitted successfully.`
        : `Your application for <strong>${esc(prog.official_name)}</strong> has been submitted successfully.`;
      screen(`${studyTop()}<main class="narrow">
        <div class="done-card">
          <div class="ok-badge" aria-hidden="true">✓</div>
          <p class="step">Journey 100% completed</p>
          <h1>${title}</h1>
          <p class="lead">${body}</p>
          <p class="modal-ref">Confirmation ID: <code>${esc(ref)}</code></p>
          <div class="jbar-wrap" aria-label="Journey completion: 100%"><div class="jbar"><span style="width:100%"></span></div><strong>100%</strong></div>
          <p class="hint">This is a usability study prototype — no real submission was sent. Your session and mouse replay have been saved to the results portal.</p>
          <div class="row"><a class="btn primary" href="${FLOW.page}">Start a new session</a></div>
        </div>
      </main>`, `${title} – 100% completed`);
      return;
    }
    const lastV = session.test_order[session.test_order.length - 1] || VARIANT;
    summary('<h1>Thank you. Your testing session has been recorded.</h1><p>You can close this page or hand the device back to the researcher.</p>', `<div><a class="btn" href="${FLOW.page}">Register another participant</a></div>`, [lastV]);
  }
  function summary(top, bottom, variants) {
    const recs = variants.flatMap((v) => Object.values(session.variants[v].tasks));
    const n = (o) => recs.filter((r) => r.outcome === o).length;
    const unmarked = recs.filter((r) => !r.outcome).length;
    screen(`${studyTop(false)}<main class="narrow">${top}
      <div><h2>This version</h2><dl class="tally"><div><dt>Tasks completed</dt><dd>${n('success')}</dd></div><div><dt>Tasks completed with difficulty</dt><dd>${n('difficulty')}</dd></div><div><dt>Tasks not completed</dt><dd>${n('fail')}</dd></div>
      ${unmarked ? `<div><dt>Waiting for the researcher to mark</dt><dd>${unmarked}</dd></div>` : ''}
      <div><dt>Total time on tasks</dt><dd>${clock(variants.reduce((s, v) => s + session.variants[v].total_ms, 0))}</dd></div></dl></div>${bottom}</main>`, 'Finished');
  }
  async function leave() {
    track('session_left');
    const ok = await flush();
    screen(`${studyTop(false)}<main class="narrow"><h1>The test has stopped</h1><p>What was recorded so far is ${ok ? 'saved' : 'kept on this device'} as an unfinished session. You can carry on from the same task, or ask the researcher to delete it.</p>
      <div class="row"><button class="btn primary" data-act="on">Carry on</button><a class="btn" href="${FLOW.page}">Close this session</a></div></main>`, 'Stopped');
    $('[data-act=on]').onclick = () => begin(session, true);
  }

  /* ================= the prototype itself ================= */
  const byId = (id) => study.programmes.find((p) => p.programme_id === id);
  const label = (list, id) => study[list].find((x) => x.id === id)?.label || '';
  const plural = (n) => `${n} programme${n === 1 ? '' : 's'}`;
  const matching = (v) => study.programmes.filter((p) => p[FLOW.first] === v.primary && (v.filter === 'all' || p[FLOW.then] === v.filter));

  /** Show a view and add it to browser history, so the browser's Back button works. */
  function open(next, { replace = false, initial = false } = {}) {
    view = next;
    app.querySelector('.toast')?.remove();
    if (run) {
      if (!replace) run.depth++;
      history[replace ? 'replaceState' : 'pushState']({ token: run.token, depth: run.depth, view: next }, '');
    }
    draw(!initial);
  }
  window.addEventListener('popstate', (ev) => {
    if (!run) return;
    if (ev.state?.token !== run.token) { // stepped out of this task's history: stay in the task
      const from = view.screen;
      if (from !== 'start') track('back_navigation', { from, to: 'start', method: 'browser' });
      run.depth++; view = { screen: 'start' };
      history.pushState({ token: run.token, depth: run.depth, view }, '');
      return draw(true);
    }
    const back = ev.state.depth < run.depth;
    if (back) track('back_navigation', { from: view.screen, to: ev.state.view.screen, method: 'browser' });
    run.depth = ev.state.depth; view = ev.state.view;
    draw(true);
  });

  const NAV = ['About Us', 'Admissions', 'Departments', 'Research'];
  function draw(moveFocus) {
    const site = $('#site');
    site.innerHTML = `<header class="site-top" data-zone="header"><div class="wrap"><button class="wordmark" data-el="home">University Portal</button><nav aria-label="Main">${NAV.map((n) => `<button data-el="nav:${n}">${n}</button>`).join('')}${run ? '<button class="stop-link" data-el="stop">Stop test</button>' : ''}</nav></div></header>
      <main class="site-main" data-zone="main"><div class="wrap">${{ start: drawStart, results: drawResults, detail: drawDetail }[view.screen]()}</div></main>
      <footer class="site-foot" data-zone="footer"><div class="wrap">Research prototype — programme discovery portal.</div></footer>`;
    if (run) stepPct();
    if (view.screen === 'results') track('results_viewed', { [FLOW.first]: view.primary, [FLOW.then]: view.filter === 'all' ? null : view.filter, count: matching(view).length });
    if (moveFocus) { const h = $('h1', site); h.tabIndex = -1; h.focus({ preventScroll: true }); window.scrollTo(0, 0); }
  }
  function drawStart() {
    return `<div class="start"><div class="stack"><h1>${FLOW.heading}</h1><p class="lead">${FLOW.lead}</p></div>
      <ul class="index">${study[FLOW.list].map((c) => `<li><button data-el="category:${c.id}" data-hover><b>${esc(c.label)}</b><span>${plural(study.programmes.filter((p) => p[FLOW.first] === c.id).length)}</span></button></li>`).join('')}</ul></div>`;
  }
  function drawResults() {
    const all = matching({ ...view, filter: 'all' });
    const shown = matching(view);
    const options = [{ id: 'all', label: 'All' }, ...study[FLOW.thenList]];
    const groups = study[FLOW.thenList].map((g) => ({ ...g, items: shown.filter((p) => p[FLOW.then] === g.id) })).filter((g) => g.items.length);
    return `<button class="linkbtn back" data-el="back">Back to ${FLOW.back.toLowerCase()}</button>
      <div class="results-head"><h1>${esc(label(FLOW.list, view.primary))}</h1><p class="lead" id="count">${plural(shown.length)}</p></div>
      <div class="filter" role="group" aria-labelledby="fl"><p class="label" id="fl">${FLOW.filter}</p><div class="row">${options.map((o) => `<button data-el="filter:${o.id}" data-hover aria-pressed="${view.filter === o.id}">${esc(o.label)} (${o.id === 'all' ? all.length : all.filter((p) => p[FLOW.then] === o.id).length})</button>`).join('')}</div></div>
      ${groups.map((g) => `<section class="group"><h2>${esc(g.label)}</h2><ul>${g.items.map((p) => `<li><button class="prog" data-el="programme:${p.programme_id}"><b>${esc(p.official_name)}</b><span>${esc(label('levels', p.level))}</span><span>${esc(p.qualification)}</span></button></li>`).join('')}</ul></section>`).join('')
        || `<p class="none">No programmes are listed here. Choose another filter to see the rest.</p>`}`;
  }
  function drawDetail() {
    const p = byId(view.programme);
    const facts = [['Qualification', p.qualification], ['Level', label('levels', p.level)], ['Subject', label('subjects', p.subject)], ['School', p.official_school]];
    const shared = /^group:/.test(p.eligibility_basis) ? p.eligibility_basis.slice(6) : '';
    const tab = (id, t) => `<button role="tab" id="tab-${id}" data-el="section:${id}" aria-controls="panel" aria-selected="${view.section === id}" tabindex="${view.section === id ? 0 : -1}">${t}</button>`;
    return `<button class="linkbtn back" data-el="back">Back to ${esc(label(FLOW.list, view.primary))}</button>
      <div class="detail"><article><h1>${esc(p.official_name)}</h1><p class="meta">${esc(label('levels', p.level))} programme</p>
        <div class="tabs" role="tablist" aria-label="Programme information">${tab('overview', 'Overview')}${tab('eligibility', 'Eligibility')}</div>
        <div class="panel" id="panel" role="tabpanel" aria-labelledby="tab-${view.section}" tabindex="0">${view.section === 'overview'
          ? `<dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`
          : `<p>${esc(p.eligibility_summary)}</p>${shared ? `<p class="hint">These requirements apply to ${esc(shared)}.</p>` : ''}${p.eligibility_basis === 'not_verified' ? '<p class="hint">Eligibility for this programme has not been verified for this prototype.</p>' : ''}`}</div></article>
        <aside class="next" aria-labelledby="next-h"><h2 id="next-h">Interested in this programme?</h2>${applied.has(p.programme_id)
          ? `<div class="applied-box" role="status"><strong>Submitted</strong><p>Confirmation ID: <code>${esc(applied.get(p.programme_id))}</code></p></div>`
          : `<button class="btn primary" data-el="cta:apply">Apply now</button><button class="btn" data-el="cta:enquire">Submit enquiry</button>`}</aside></div>`;
  }

  function showAppliedModal(prog, ref) {
    $('.modal-back', document)?.remove();
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="app-ok-h">
      <div class="ok-badge" aria-hidden="true">✓</div>
      <h2 id="app-ok-h">Application submitted</h2>
      <p>Your application for <strong>${esc(prog.official_name)}</strong> has been submitted successfully.</p>
      <p class="modal-ref">Confirmation ID: <code>${esc(ref)}</code></p>
      <p class="hint">This is a usability study prototype — no real university application was sent, and your submission has been recorded in the test results.</p>
      <button class="btn primary" type="button" data-close>Done</button>
    </div>`;
    const close = () => back.remove();
    back.addEventListener('click', (ev) => { if (ev.target === back || ev.target.closest('[data-close]')) close(); });
    back.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') close(); });
    app.append(back);
    back.querySelector('[data-close]').focus();
    live.textContent = ''; live.textContent = `Application submitted for ${prog.official_name}. Confirmation ID ${ref}.`;
  }

  let toastTimer;
  function toast(msg) {
    $('.toast', document)?.remove();
    const t = document.createElement('div');
    t.className = 'toast'; t.textContent = msg;
    app.append(t); live.textContent = ''; live.textContent = msg;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.remove(), 4000);
  }

  function act(el, how) {
    const [kind, ...rest] = el.dataset.el.split(':'); const value = rest.join(':');
    if (kind === 'category') { track('category_selected', { kind: FLOW.first, value, label: label(FLOW.list, value) }); open({ screen: 'results', primary: value, filter: 'all' }); }
    else if (kind === 'filter') {
      if (value === view.filter) return;
      track('filter_changed', { kind: FLOW.then, value, from: view.filter, label: value === 'all' ? 'All' : label(FLOW.thenList, value) });
      open({ ...view, filter: value }, { replace: true, initial: true });
      $(`[data-el="filter:${value}"]`).focus();
      live.textContent = plural(matching(view).length);
    } else if (kind === 'programme') { track('programme_selected', { programme_id: value, label: byId(value).official_name }); open({ screen: 'detail', primary: view.primary, filter: view.filter, programme: value, section: 'overview' }); }
    else if (kind === 'section') {
      if (value === view.section) return;
      track('section_opened', { section: value, programme_id: view.programme });
      open({ ...view, section: value }, { replace: true, initial: true });
      $(`#tab-${value}`).focus();
    } else if (kind === 'back') {
      const to = view.screen === 'detail' ? 'results' : 'start';
      track('back_navigation', { from: view.screen, to, method: 'link' });
      open(to === 'start' ? { screen: 'start' } : { screen: 'results', primary: view.primary, filter: view.filter || 'all' });
    } else if (kind === 'home') {
      if (view.screen === 'start') return;
      track('back_navigation', { from: view.screen, to: 'start', method: 'home' });
      open({ screen: 'start' });
    } else if (kind === 'nav') { track('unavailable_link', { label: value, screen: view.screen }); toast(`${value} is not part of this prototype.`); }
    else if (kind === 'stop') { stopMidway(); }
    else if (kind === 'cta') {
      const prog = byId(view.programme);
      const isApply = value === 'apply';
      const prefix = isApply ? 'APP' : 'ENQ';
      const how = isApply ? 'applied' : 'enquired';
      const ref = applied.get(view.programme) || `${prefix}-${Tracker.uid().replace(/-/g, '').slice(0, 6).toUpperCase()}`;
      applied.set(view.programme, ref);
      track('cta_clicked', { value, submitted: true, journey_pct: 100, ref, programme_id: view.programme, label: prog.official_name });
      if (run) {
        flushGrid();
        flushPath();
        endHover();
        track('task_finished', { how, destination: destination(), journey_pct: 100 });
        track('task_outcome', { outcome: 'success', independent: 'yes', note: `${isApply ? 'Applied' : 'Submitted enquiry'} for ${prog.official_name} (${ref})` });
        session.variants[VARIANT].tasks[run.task.id].status = 'done';
        run = null; view = null;
      }
      Tracker.setContext({ variant: VARIANT, task: null, attempt: null });
      track('variant_completed', { how, journey_pct: 100, programme_id: prog.programme_id });
      app.innerHTML = `<p class="loading" role="status">${isApply ? 'Submitting application' : 'Submitting enquiry'}…</p>`;
      flush().finally(() => thanks({ prog, ref, mode: value }));
    }
  }

  /* ---------- what is observed inside the prototype area ---------- */
  const CELL = 40; const COLS = 24;
  const device = () => (innerWidth >= 900 ? 'desktop' : innerWidth > 600 ? 'tablet' : 'mobile');
  function cell(site, ev) {
    const r = site.getBoundingClientRect();
    return [Math.min(COLS - 1, Math.max(0, Math.floor(((ev.clientX - r.left) / r.width) * COLS))), Math.max(0, Math.floor((ev.clientY - r.top) / CELL))];
  }
  let hover = null;
  function endHover() {
    if (hover && run) { const t = Math.round(performance.now() - hover.at); if (t >= 200) track('hover', { element: hover.el, ms: t }); }
    hover = null;
  }
  function flushGrid() {
    if (!run || !run.grid.size) return;
    const cells = {};
    run.grid.forEach((n, k) => { const [s, d, xy] = k.split('|'); ((cells[s] ||= {})[d] ||= {})[xy] = n; });
    run.grid.clear();
    // Very long pages could exceed the event size limit, so each screen and device is its own event.
    for (const [s, ds] of Object.entries(cells)) for (const [d, c] of Object.entries(ds)) {
      const entries = Object.entries(c);
      for (let i = 0; i < entries.length; i += 400) track('pointer_grid', { screen: s, device: d, cells: Object.fromEntries(entries.slice(i, i + 400)) });
    }
  }
  function flushPath() {
    if (!run || !run.path.length) return;
    const items = run.path.splice(0, run.path.length);
    for (let i = 0; i < items.length; i += 150) {
      track('pointer_path', { samples: items.slice(i, i + 150) });
    }
  }
  function observe(site) {
    site.addEventListener('click', (ev) => {
      if (!run) return;
      const el = ev.target.closest('[data-el]');
      const keyboard = ev.detail === 0;
      const data = { screen: view.screen, device: device(), element: el?.dataset.el || null, zone: ev.target.closest('[data-zone]')?.dataset.zone || null, input: keyboard ? 'keyboard' : 'pointer' };
      if (!keyboard) data.cell = cell(site, ev);
      const nothing = !el || (el.dataset.el === `filter:${view.filter}`) || (el.dataset.el === `section:${view.section}`) || (el.dataset.el === 'home' && view.screen === 'start');
      if (nothing) data.miss = true;
      track('click', data);
      if (el) { endHover(); act(el); }
    });
    site.addEventListener('keydown', (ev) => { // arrow keys move between tabs; no keys are recorded
      if (ev.target.getAttribute('role') !== 'tab' || !['ArrowLeft', 'ArrowRight'].includes(ev.key)) return;
      ev.preventDefault();
      site.querySelector('[role=tab][aria-selected=false]').click();
    });
    site.addEventListener('pointerover', (ev) => {
      if (ev.pointerType !== 'mouse') return;
      const el = ev.target.closest('[data-hover]');
      if (el?.dataset.el === hover?.el) return;
      endHover();
      if (el) hover = { el: el.dataset.el, at: performance.now() };
    });
    site.addEventListener('pointerleave', endHover);
    let lastSample = 0;
    let lastPath = 0;
    site.addEventListener('pointermove', (ev) => {
      if (!run || ev.pointerType !== 'mouse') return;
      const now = performance.now();
      if (now - lastSample >= 250) {
        lastSample = now;
        const k = `${view.screen}|${device()}|${cell(site, ev).join(',')}`;
        run.grid.set(k, (run.grid.get(k) || 0) + 1);
      }
      if (now - lastPath >= 90) {
        lastPath = now;
        const r = site.getBoundingClientRect();
        if (r.width > 0) {
          const xn = Math.round(Math.min(1000, Math.max(0, ((ev.clientX - r.left) / r.width) * 1000)));
          const yp = Math.round(Math.max(0, ev.clientY - r.top));
          const dv = device()[0]; // d, t, or m
          run.path.push([Math.round(now - run.startedAt), xn, yp, view.screen, dv]);
          if (run.path.length >= 150) flushPath();
        }
      }
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (!run) return;
    if (document.hidden) { endHover(); flushGrid(); flushPath(); track('page_hidden'); Tracker.flushOnExit(); } else track('page_visible');
  });
  window.addEventListener('pagehide', () => { if (run) { endHover(); flushGrid(); flushPath(); } Tracker.flushOnExit(); });

  /* ================= start ================= */
  (async () => {
    try { study = await api('/api/study'); } catch {
      screen('<main class="narrow"><h1>The study server is not running</h1><p>Start it with <code>npm start</code> in the project folder, then open this page at the address it prints. Opening the file directly will not work.</p></main>', 'Server needed');
      return;
    }
    // Backdrop for the dashboard's interaction map. Records nothing.
    if (params.has('preview')) {
      app.innerHTML = '<div id="site"></div>';
      const want = params.get('preview'); const p = byId(params.get('programme')) || study.programmes[0];
      view = want === 'detail' ? { screen: 'detail', primary: p[FLOW.first], filter: 'all', programme: p.programme_id, section: 'overview' }
        : want === 'results' ? { screen: 'results', primary: params.get('primary') || study[FLOW.list][0].id, filter: 'all' } : { screen: 'start' };
      return draw(false);
    }
    const id = params.get('session');
    if (id) {
      try { return await begin({ session_id: id }, false); } catch (e) {
        history.replaceState(null, '', FLOW.page);
        return registration(e.status === 404 ? 'That session could not be found. It may have been deleted.' : 'The session could not be opened. Try resuming it below.');
      }
    }
    return registration();
  })();
})();
