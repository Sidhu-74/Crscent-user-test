'use strict';
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const V = { subject: 'Subject-first', level: 'Level-first' };
  const PAGE = { subject: 'subject-first.html', level: 'level-first.html' };
  const OUT = { success: 'Completed', difficulty: 'Completed with difficulty', fail: 'Not completed' };
  const VS = ['subject', 'level'];
  const ui = { scope: 'all', person: null, screen: 'start', device: null, layer: 'clicks', rVariant: null, rTask: 'all', rMode: 'video', rScreen: 'start' };
  let replayStop = () => {};
  let data = null; let notesLoaded = false;

  const pct = (x) => (x === null ? '–' : `${Math.round(x * 100)}%`);
  function journeyPct(s, v) {
    const evs = s.events.filter((e) => e.variant === v);
    const how = s.variants[v]?.completion_how;
    if (evs.some((e) => e.type === 'cta_clicked' && (e.data?.value === 'apply' || e.data?.value === 'enquire')) || how === 'applied' || how === 'enquired') return 100;
    if (evs.some((e) => e.type === 'programme_selected' || e.type === 'section_opened')) return 80;
    if (evs.some((e) => e.type === 'results_viewed' || e.type === 'filter_changed')) return 60;
    if (evs.some((e) => e.type === 'category_selected')) return 40;
    if (evs.some((e) => e.type === 'variant_started' || e.type === 'task_started') || s.variants[v]?.started_at) return 20;
    return 0;
  }
  function dropoffInfo(s, v) {
    const evs = s.events.filter((e) => e.variant === v);
    const cta = evs.find((e) => e.type === 'cta_clicked' && (e.data?.value === 'apply' || e.data?.value === 'enquire'));
    if (cta) return { done: true, type: cta.data.value === 'enquire' ? 'Enquiry submitted' : 'Application submitted', step: 'Completed (100%)', pct: 100 };
    const left = [...evs].reverse().find((e) => e.type === 'session_left' || (e.type === 'task_finished' && (e.data?.how === 'stopped' || e.data?.how === 'gave_up')));
    const pctVal = journeyPct(s, v);
    const stepMap = { 0: 'Registration', 20: 'Starting page', 40: 'After choosing category', 60: 'Programme list / filters', 80: 'Programme page' };
    const step = left?.data?.dropoff_step || stepMap[pctVal] || 'Starting page';
    const stopped = !!left || s.variants[v]?.completion_how === 'stopped';
    return { done: false, type: stopped ? 'Stopped early' : 'Incomplete', step, pct: pctVal };
  }
  function sessionJourneyPct(s) {
    const vs = s.test_order.length ? s.test_order : VS;
    return Math.round(vs.reduce((sum, v) => sum + journeyPct(s, v), 0) / vs.length);
  }
  const pdfBtn = $('#dl-pdf');
  if (pdfBtn) pdfBtn.onclick = () => {
    const prev = document.title;
    document.title = `usability-results-${new Date().toISOString().slice(0, 10)}`;
    window.print();
    setTimeout(() => { document.title = prev; }, 500);
  };
  const dur = (ms) => { if (ms === null || ms === undefined) return '–'; const s = ms / 1000; return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`; };
  const num = (x) => (x === null || x === undefined ? '–' : (Math.round(x * 10) / 10).toFixed(1));
  const when = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const nTag = (n) => `<span class="n">n = ${n}</span>`;
  const label = (list, id) => data.study[list].find((x) => x.id === id)?.label || id;
  const taskShort = (id) => { const i = data.study.tasks.findIndex((t) => t.id === id); return `Task ${i + 1}: ${data.study.tasks[i].short}`; };
  const key = (v) => `<span class="key ${v}"></span>${V[v]}`;

  async function api(url, method = 'GET', body) {
    const res = await fetch(url, body ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { method });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(out.error || 'Something went wrong.'), { status: res.status });
    return out;
  }

  /* ---------- load and live auto-refresh ---------- */
  async function load() {
    data = await api(`/api/results?scope=${ui.scope}`);
    $('#dash').hidden = false; $('#offline').hidden = true;
    $('#updated').textContent = `Updated ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}.`;
    if (!notesLoaded) { $('#n-obs').value = data.notes.observations; $('#n-con').value = data.notes.conclusions; notesLoaded = true; }
    render();
  }
  async function checkUpdate(force = false) {
    if (document.hidden && !force) return;
    if (!data) { try { await load(); } catch { $('#offline').hidden = false; } return; }
    try {
      const { revision } = await api('/api/results/revision');
      $('#offline').hidden = true;
      // Wait while the researcher is choosing something or watching a replay, so a refresh does not reset it.
      if ((force || revision !== data.revision) && !document.activeElement?.closest('.mark, select, .replay')) await load();
    } catch (e) { if (!e.status) $('#offline').hidden = false; }
  }
  setInterval(() => checkUpdate(), 2000);
  window.addEventListener('storage', (ev) => { if (ev.key === 'cu-static-db') checkUpdate(true); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(true); });

  function render() {
    renderSummary();
    const none = data.sessions.length === 0;
    $('#filled').hidden = none; $('#empty').hidden = !none;
    if (none) {
      $('#empty').innerHTML = `<div class="empty"><h2>No sessions recorded yet</h2><p>Results appear here once a participant starts a test. Nothing is estimated or filled in beforehand.</p>
        <p class="row" style="margin-top:16px"><a class="btn primary" href="subject-first.html">Open subject-first</a><a class="btn" href="level-first.html">Open level-first</a></p></div>`;
      return;
    }
    renderFunnel(); renderCompare(); renderTasks(); renderPeople(); renderMap(); renderConclusion();
  }

  /* ---------- A2. drop-off funnel & hardest steps ---------- */
  function renderFunnel() {
    const el = $('#funnel');
    if (!el) return;
    const all = data.sessions;
    const n = all.length;
    const steps = [
      { label: 'Started test', minPct: 20 },
      { label: 'Chose subject / level', minPct: 40 },
      { label: 'Viewed programme list / filtered', minPct: 60 },
      { label: 'Opened a programme page', minPct: 80 },
      { label: 'Clicked Apply now / Submit enquiry', minPct: 100 }
    ];
    const counts = steps.map((st) => all.filter((s) => sessionJourneyPct(s) >= st.minPct).length);
    let biggestDrop = { label: null, dropped: 0 };
    const funnelRows = steps.map((st, idx) => {
      const reached = counts[idx];
      const prev = idx === 0 ? n : counts[idx - 1];
      const dropped = Math.max(0, prev - reached);
      if (dropped > biggestDrop.dropped) biggestDrop = { label: st.label, dropped };
      const rPct = n ? Math.round((reached / n) * 100) : 0;
      const dPct = prev ? Math.round((dropped / prev) * 100) : 0;
      return `<div class="fstep">
        <div class="flabel"><strong>${st.minPct}%</strong> ${st.label}</div>
        <div class="fbar"><i style="width:${rPct}%"></i></div>
        <div class="fmeta">${reached} of ${n} (${rPct}%)${idx > 0 && dropped > 0 ? `<span class="fdrop">−${dropped} dropped (${dPct}%)</span>` : ''}</div>
      </div>`;
    }).join('');

    // Aggregate "what was hardest to complete" friction signals.
    const dropCounts = new Map();
    let totalBacks = 0; let totalDead = 0; let totalSwitches = 0; let stoppedEarly = 0;
    const firstChoices = [];
    for (const s of all) {
      for (const v of s.test_order) {
        const info = dropoffInfo(s, v);
        if (!info.done) {
          stoppedEarly++;
          dropCounts.set(info.step, (dropCounts.get(info.step) || 0) + 1);
        }
        const evs = s.events.filter((e) => e.variant === v);
        totalBacks += evs.filter((e) => e.type === 'back_navigation').length;
        totalDead += evs.filter((e) => e.type === 'unavailable_link' || (e.type === 'click' && e.data?.miss)).length;
        const cats = evs.filter((e) => e.type === 'category_selected');
        cats.forEach((c, i) => { if (i && c.data?.value !== cats[i - 1].data?.value) totalSwitches++; });
        const startE = evs.find((e) => e.type === 'task_started');
        const firstPick = evs.find((e) => ['category_selected', 'filter_changed', 'programme_selected'].includes(e.type));
        if (startE && firstPick) firstChoices.push(Math.max(0, new Date(firstPick.ts) - new Date(startE.ts)));
      }
    }
    const hardItems = [];
    const topDrop = [...dropCounts].sort((a, b) => b[1] - a[1]);
    topDrop.forEach(([step, cnt]) => hardItems.push({ text: `Stopped / dropped off at “${step}”`, count: cnt, sev: 'high' }));
    if (totalBacks > 0) hardItems.push({ text: `Backtracked to an earlier screen (${totalBacks} total back navigations)`, count: totalBacks, sev: 'mid' });
    if (totalSwitches > 0) hardItems.push({ text: `Changed subject/level choice after first pick (${totalSwitches} switches)`, count: totalSwitches, sev: 'mid' });
    if (totalDead > 0) hardItems.push({ text: `Clicked dead/unavailable links or empty areas (${totalDead} clicks)`, count: totalDead, sev: 'mid' });
    if (firstChoices.length) {
      const avgFirst = firstChoices.reduce((a, b) => a + b, 0) / firstChoices.length;
      if (avgFirst > 4000) hardItems.push({ text: `Slow first choice — took ${dur(avgFirst)} on average before picking a category`, count: firstChoices.length, sev: 'low' });
    }
    el.innerHTML = `<h2>Drop-off funnel &amp; hardest steps</h2>
      <p class="hint">Shows exactly where participants stopped and what slowed them down or blocked completion.</p>
      <div class="funnel">${funnelRows}</div>
      ${biggestDrop.dropped > 0 ? `<p class="notice"><strong>Biggest drop-off step:</strong> reaching “${esc(biggestDrop.label)}” (${biggestDrop.dropped} participant${biggestDrop.dropped === 1 ? '' : 's'} dropped here).</p>` : (n ? '<p class="notice"><strong>No drop-offs yet:</strong> every participant reached 100% completion.</p>' : '')}
      <div class="hard-box"><h3>What was hardest to complete</h3>
      ${hardItems.length ? `<ul class="hard-list">${hardItems.map((h) => `<li class="sev-${h.sev}"><span>${esc(h.text)}</span><strong>${h.count}</strong></li>`).join('')}</ul>` : '<p class="hint">No friction signals or drop-offs recorded yet.</p>'}</div>`;
  }

  /* ---------- A. summary ---------- */
  function renderSummary() {
    const s = data.summary;
    const avgJourney = data.sessions.length ? Math.round(data.sessions.reduce((sum, x) => sum + sessionJourneyPct(x), 0) / data.sessions.length) : null;
    const fullCount = data.sessions.filter((x) => sessionJourneyPct(x) === 100).length;
    const f = (dt, dd, small = '') => `<div><dt>${dt}</dt><dd>${dd}${small ? `<small>${small}</small>` : ''}</dd></div>`;
    $('#summary').innerHTML = `<h2>Study summary</h2><dl class="figures">
      ${f('Participants', s.participants, `${s.sessions} session${s.sessions === 1 ? '' : 's'}`)}
      ${f('Completed sessions', s.completed, `${fullCount} reached 100% journey`)}
      ${f('Incomplete sessions', s.incomplete, 'kept and shown separately')}
      ${f('Journey completion', avgJourney === null ? '–' : `${avgJourney}%`, '100% when Apply / Submit enquiry clicked')}
      ${f('Task completion', pct(s.completion.value), `${s.completion.count} of ${s.completion.n} marked tasks`)}</dl>
      <p class="notice">These are internal test sessions. They show how these participants used the prototypes and do not represent all prospective students.${s.sessions ? ` Breakdown: ${s.orders.subject} Type 1 (subject-first), ${s.orders.level} Type 2 (level-first).` : ''}${s.unmarked ? ` <strong>${s.unmarked} finished task${s.unmarked === 1 ? ' has' : 's have'} no outcome yet</strong> and ${s.unmarked === 1 ? 'is' : 'are'} left out of completion rates. Mark ${s.unmarked === 1 ? 'it' : 'them'} under Participants.` : ''}</p>`;
  }

  /* ---------- B. comparison ---------- */
  function renderCompare() {
    const c = data.comparison;
    const r = (name, kind, k, fmt) => `<tr><th scope="row">${name}<span class="kind">${kind}</span></th>${VS.map((v) => { const x = c[v][k]; return `<td><span class="val">${fmt(x.value)}</span> ${(x.count !== undefined && x.n ? `<span class="n">${x.count} of ${x.n} tasks</span>` : nTag(x.n))}</td>`; }).join('')}</tr>`;
    $('#compare').innerHTML = `<h2>Prototype comparison</h2>
      <div class="controls"><div class="field"><label for="scope">Sessions included</label><select id="scope">
        <option value="all">All sessions, including incomplete</option><option value="completed">Completed sessions only</option><option value="first">First prototype each participant saw</option></select></div></div>
      ${ui.scope === 'first' ? '<p class="hint">This view removes the practice effect: everyone is counted only for the prototype they saw first. It compares different people, so samples are smaller.</p>' : ''}
      <div class="scroll"><table><thead><tr><th scope="col">Metric</th>${VS.map((v) => `<th scope="col">${key(v)} <span class="n">${c[v].participants} participant${c[v].participants === 1 ? '' : 's'}</span></th>`).join('')}</tr></thead><tbody>
      ${r('Task completion rate', 'Researcher’s mark. With or without difficulty.', 'completion', pct)}
      ${r('Reached it independently', 'Researcher’s mark.', 'independent', pct)}
      ${r('Average task completion time', 'Observed. Completed, uninterrupted tasks.', 'time', dur)}
      ${r('Time before first selection', 'Observed. Finished, uninterrupted tasks.', 'first_selection', dur)}
      ${r('Average backtracks per task', 'Inferred from back navigation.', 'backtracks', num)}
      ${r('Average unnecessary clicks per task', 'Inferred. Clicks beyond the shortest route, completed tasks.', 'unnecessary', num)}
      ${r('Average category changes per task', 'Inferred. Changing the first-level choice.', 'category_changes', num)}
      ${r('Average confidence score', 'Participant’s rating, 1 to 5. Not a measure of success.', 'confidence', num)}
      ${r('Task abandonment rate', 'Inferred. Gave up, or left unfinished.', 'abandonment', pct)}
      </tbody></table></div>
      <p class="hint" style="margin-top:14px">n is the sample size. It counts tasks, except for confidence, where it counts participants. A longer time is not automatically worse: people may be reading or comparing.</p>`;
    const sel = $('#scope'); sel.value = ui.scope;
    sel.onchange = async () => { ui.scope = sel.value; try { await load(); $('#scope').focus(); } catch { /* shown by the offline notice */ } };
  }

  /* ---------- C. tasks ---------- */
  function renderTasks() {
    const maxTime = Math.max(1, ...data.study.tasks.flatMap((t) => VS.map((v) => data.tasks[t.id][v].time.value || 0)));
    const bars = (title, t, k, fmt, max) => `<div><h4>${title}</h4>${VS.map((v) => { const x = data.tasks[t.id][v][k]; return `<div class="bar ${v}" title="${V[v]}: ${fmt(x.value)}, n = ${x.n}"><span>${V[v]}</span><span class="track">${x.value ? `<i style="width:${(x.value / max) * 100}%"></i>` : ''}</span><span><b>${fmt(x.value)}</b> ${nTag(x.n)}</span></div>`; }).join('')}</div>`;
    $('#tasks').innerHTML = `<h2>Task by task</h2><p class="hint">Uses the same sessions as the comparison above.</p>${data.study.tasks.map((t) => `<div class="task"><h3>${taskShort(t.id)}</h3><p class="hint">${esc(t.text)}${t.discovery ? '' : ' This task starts on the same programme page in both prototypes, so it works as a control and says little about discovery order.'}</p>
      <div class="bars">${bars('Completion rate', t, 'completion', pct, 1)}${bars('Failure rate', t, 'failure', pct, 1)}${bars('Average time', t, 'time', dur, maxTime)}</div>
      <div class="two">${VS.map((v) => { const d = data.tasks[t.id][v].difficulties; return `<div><h4>${key(v)}: navigation difficulties</h4>${d.length ? `<ul>${d.map((x) => `<li>${esc(x.text)} <span class="n">${x.count} of ${x.n}</span></li>`).join('')}</ul>` : `<p class="hint">${data.tasks[t.id][v].attempted ? 'None detected.' : 'Not attempted yet.'}</p>`}</div>`; }).join('')}</div></div>`).join('')}`;
  }

  /* ---------- D. participants ---------- */
  function describe(e) {
    const d = e.data; const by = { link: 'back link', browser: 'browser Back button', home: 'site name' };
    const scr = { start: 'starting page', results: 'programme list', detail: 'programme page' };
    switch (e.type) {
      case 'variant_started': return `Started ${V[e.variant]}`;
      case 'variant_completed': return `Finished ${V[e.variant]}`;
      case 'task_started': return e.attempt > 1 ? `Resumed after an interruption (attempt ${e.attempt})` : 'Started the task';
      case 'task_restarted': return 'Restarted the task';
      case 'task_finished': return `${d.how === 'gave_up' ? 'Said they could not find it' : 'Said they were finished'}, on: ${d.destination?.label || 'unknown'}`;
      case 'task_outcome': return d.outcome ? `Researcher marked: ${OUT[d.outcome]}` : 'Researcher chose to mark later';
      case 'confidence_rated': return `Rated confidence ${d.value} of 5`;
      case 'session_resumed': return 'Session resumed'; case 'session_left': return 'Stopped the test';
      case 'category_selected': return `Chose ${d.kind}: ${d.label}`;
      case 'filter_changed': return `Filtered by ${d.kind}: ${d.label}`;
      case 'programme_selected': return `Opened ${d.label}`;
      case 'results_viewed': return `Saw a list of ${d.count} programme${d.count === 1 ? '' : 's'}`;
      case 'section_opened': return `Opened the ${d.section} section`;
      case 'cta_clicked': return d.value === 'apply'
        ? `Application submitted (Apply now)${d.label ? ` — ${d.label}` : ''}${d.ref ? ` [${d.ref}]` : ''}`
        : `Enquiry submitted (Submit enquiry)${d.label ? ` — ${d.label}` : ''}${d.ref ? ` [${d.ref}]` : ''}`;
      case 'back_navigation': return `Went back to the ${scr[d.to]} (${by[d.method]})`;
      case 'unavailable_link': return `Clicked “${d.label}” in the site menu, which is not part of the prototype`;
      case 'click': return d.miss ? `Clicked with no effect (${scr[d.screen]})` : `Click: ${d.element}`;
      case 'hover': return `Hovered ${(d.ms / 1000).toFixed(1)} s over ${d.element === 'filter:all' ? 'All' : ([...data.study.subjects, ...data.study.levels].find((x) => x.id === d.element.split(':')[1])?.label || d.element)}`;
      case 'page_hidden': return 'Switched away from the page'; case 'page_visible': return 'Returned to the page';
      default: return e.type;
    }
  }
  const NAVTYPES = new Set(['category_selected', 'filter_changed', 'programme_selected', 'section_opened', 'back_navigation', 'task_restarted']);

  function appliedList(s) {
    return s.events.filter((e) => e.type === 'cta_clicked' && (e.data?.value === 'apply' || e.data?.value === 'enquire')).map((e) => ({
      kind: e.data.value === 'enquire' ? 'Enquiry' : 'Application',
      programme_id: e.data.programme_id,
      label: e.data.label || data.study.programmes.find((p) => p.programme_id === e.data.programme_id)?.official_name || e.data.programme_id || 'Programme',
      ref: e.data.ref || null,
      variant: e.variant,
      ts: e.ts
    }));
  }

  function renderPeople() {
    replayStop();
    const list = [...data.sessions].sort((a, b) => b.created_at.localeCompare(a.created_at));
    if (!list.some((s) => s.session_id === ui.person)) ui.person = list[0].session_id;
    const s = list.find((x) => x.session_id === ui.person);
    if (!s.test_order.includes(ui.rVariant)) ui.rVariant = s.test_order[0];
    const wasOpen = $('#people details')?.open;
    const primaryV = s.test_order[0];
    const drop = dropoffInfo(s, primaryV);
    const status = drop.done ? `Completed — ${drop.type}` : drop.type;
    const next = s.test_order.find((v) => s.variants[v].status !== 'completed');
    const apps = appliedList(s);
    const jPct = sessionJourneyPct(s);
    const appsHtml = apps.length
      ? apps.map((a) => `<span class="badge-ok">✓ ${a.kind}: ${esc(a.label)}${a.ref ? ` (${esc(a.ref)})` : ''} · ${V[a.variant]}</span>`).join('')
      : '<span class="hint">None</span>';
    const evsP = s.events.filter((e) => e.variant === primaryV);
    const backsP = evsP.filter((e) => e.type === 'back_navigation').length;
    const deadP = evsP.filter((e) => e.type === 'unavailable_link' || (e.type === 'click' && e.data?.miss)).length;
    const friction = [];
    if (!drop.done) friction.push(`Stopped at ${drop.step}`);
    if (backsP) friction.push(`${backsP} backtrack${backsP === 1 ? '' : 's'}`);
    if (deadP) friction.push(`${deadP} dead/missed click${deadP === 1 ? '' : 's'}`);
    const frictionHtml = friction.length ? friction.map((f) => `<span class="flag">${esc(f)}</span>`).join('') : '<span class="hint">Smooth journey (no friction detected)</span>';
    $('#people').innerHTML = `<h2>Participants</h2>
      <div class="controls"><div class="field"><label for="who">Participant</label><select id="who">${list.map((x) => { const p = sessionJourneyPct(x); return `<option value="${esc(x.session_id)}">${esc(x.participant_name)}${x.desired_course ? ` — ${esc(x.desired_course)}` : ''}, ${when(x.created_at)} — ${p}%${p === 100 ? ' completed' : ''}</option>`; }).join('')}</select></div>
        ${next ? `<a class="btn" target="_blank" rel="noopener" href="${PAGE[next]}?session=${encodeURIComponent(s.session_id)}">Resume this session</a>` : ''}<button class="btn danger" id="del-one">Delete this session</button><span id="one-status" role="status"></span></div>
      <dl class="facts">
        <div><dt>Session ID</dt><dd>${esc(s.session_id)}</dd></div>
        <div><dt>Desired course</dt><dd>${s.desired_course ? esc(s.desired_course) : '<span class="hint">Not entered</span>'}</dd></div>
        <div><dt>Status</dt><dd>${esc(status)}</dd></div>
        <div><dt>Prototype</dt><dd>${s.test_order.map((v) => V[v]).join(', then ')}</dd></div>
        <div><dt>Started</dt><dd>${when(s.created_at)}</dd></div>
        <div><dt>Journey completed</dt><dd><div class="jpct"><span class="jbar"><i style="width:${jPct}%"></i></span><strong class="${jPct === 100 ? 'pct-done' : ''}">${jPct}%</strong></div></dd></div>
        <div><dt>Drop-off step</dt><dd>${drop.done ? '<span class="badge-ok">None (100%)</span>' : `<span class="flag">${esc(drop.step)}</span>`}</dd></div>
        <div><dt>Applications / Enquiries</dt><dd>${appsHtml}</dd></div>
        <div><dt>Hardest / friction points</dt><dd>${frictionHtml}</dd></div></dl>
      ${s.test_order.map((v) => person(s, v)).join('')}
      <section class="replay" id="person-replay"></section>
      <details ${wasOpen ? 'open' : ''}><summary>Interaction timeline (${s.events.filter(readable).length} events)</summary>${timeline(s)}</details>`;
    $('#who').value = ui.person;
    $('#who').onchange = (ev) => { ui.person = ev.target.value; renderPeople(); $('#who').focus(); };
    const del = $('#del-one');
    del.onclick = async () => {
      if (!del.dataset.sure) { del.dataset.sure = 1; del.textContent = `Yes, delete ${s.participant_name}’s session`; $('#one-status').textContent = 'This cannot be undone.'; return; }
      try { await api(`/api/sessions/${s.session_id}`, 'DELETE'); await load(); } catch (e) { $('#one-status').textContent = e.message; }
    };
    document.querySelectorAll('.mark').forEach((f) => { f.onsubmit = async (ev) => {
      ev.preventDefault();
      const el = f.elements; const st = $('[role=status]', f);
      if (!el.outcome.value) { st.textContent = 'Choose an outcome.'; return; }
      try { await api(`/api/sessions/${s.session_id}/outcome`, 'POST', { variant: f.dataset.v, task: f.dataset.t, outcome: el.outcome.value, independent: el.independent.value, note: f.dataset.note }); await load(); } catch (e) { st.textContent = e.message; }
    }; });
    renderPersonReplay(s);
  }
  function person(s, v) {
    const rows = data.study.tasks.map((t) => {
      const m = s.metrics[v][t.id];
      if (!m) return `<tr><th scope="row">${taskShort(t.id)}</th><td colspan="5" class="hint">Not attempted</td></tr>`;
      const o = m.observed; const i = m.inferred;
      const path = s.events.filter((e) => e.variant === v && e.task === t.id && (NAVTYPES.has(e.type) || (e.type === 'task_started' && e.attempt > 1))).map((e) => esc(describe(e)));
      const opt = (val, l, cur) => `<option value="${val}" ${cur === val ? 'selected' : ''}>${l}</option>`;
      const mark = o.finished ? `<form class="mark" data-v="${v}" data-t="${t.id}" data-note="${esc(o.note)}"><select name="outcome" aria-label="Outcome for ${esc(taskShort(t.id))}">${o.outcome ? '' : '<option value="">Not marked</option>'}${Object.entries(OUT).map(([k, l]) => opt(k, l, o.outcome)).join('')}</select><select name="independent" aria-label="Reached independently"><option value="">Independent?</option>${opt('yes', 'Independently', o.independent)}${opt('no', 'Not independently', o.independent)}</select><button class="btn">Save</button><span role="status"></span></form>` : 'Not finished';
      return `<tr><th scope="row">${taskShort(t.id)}${m.flags.map((x) => `<span class="flag">${esc(x)}</span>`).join('')}${o.note ? `<span class="kind">Note: ${esc(o.note)}</span>` : ''}</th>
        <td>${mark}<span class="kind">System check: ${i.target_reached ? 'expected destination reached' : 'expected destination not detected'}</span></td><td>${dur(o.duration_ms)}<span class="kind">first choice ${dur(o.time_to_first_selection_ms)}</span></td>
        <td>${i.backtracks}</td><td>${o.clicks}<span class="kind">${i.unnecessary_clicks === null ? '' : `${i.unnecessary_clicks} unnecessary`}</span></td><td class="path">${path.length ? path.join(' → ') : 'No selections'}</td></tr>`;
    }).join('');
    const jp = journeyPct(s, v);
    return `<div class="person"><h3 style="margin-top:20px">${key(v)} <span class="badge-pct ${jp === 100 ? 'done' : ''}">Journey ${jp}%${jp === 100 ? ' completed' : ''}</span></h3><div class="scroll"><table><thead><tr><th scope="col">Task</th><th scope="col">Outcome</th><th scope="col">Time</th><th scope="col">Backtracks</th><th scope="col">Clicks</th><th scope="col">Navigation and selections</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  }
  // Clicks that caused a selection are already listed as that selection.
  const readable = (e) => e.type !== 'pointer_grid' && e.type !== 'pointer_path' && (e.type !== 'click' || e.data.miss);

  /* ---------- per-user heatmap & mouse movement video replay ---------- */
  const mmss = (ms) => { const s = Math.max(0, Math.floor((ms || 0) / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  function heatColor(t) {
    // 0 -> blue, 0.4 -> green, 0.7 -> yellow, 1 -> red
    const stops = [[31, 95, 168], [46, 173, 120], [245, 189, 32], [217, 50, 38]];
    const scaled = Math.min(1, Math.max(0, t)) * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.floor(scaled));
    const f = scaled - i;
    const r = Math.round(stops[i][0] + (stops[i + 1][0] - stops[i][0]) * f);
    const g = Math.round(stops[i][1] + (stops[i + 1][1] - stops[i][1]) * f);
    const b = Math.round(stops[i][2] + (stops[i + 1][2] - stops[i][2]) * f);
    return `${r},${g},${b}`;
  }
  function paintHeatDot(ctx, x, y, radius, alpha) {
    const grd = ctx.createRadialGradient(x, y, 0, x, y, radius);
    grd.addColorStop(0, `rgba(217,50,38,${alpha})`);
    grd.addColorStop(0.45, `rgba(245,189,32,${alpha * 0.65})`);
    grd.addColorStop(0.75, `rgba(46,173,120,${alpha * 0.35})`);
    grd.addColorStop(1, 'rgba(31,95,168,0)');
    ctx.fillStyle = grd;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  function buildReplayData(s, variant, taskFilter) {
    const evs = s.events.filter((e) => e.variant === variant && (taskFilter === 'all' || e.task === taskFilter));
    const startTs = evs.length ? new Date(evs[0].ts).getTime() : 0;
    const path = [];
    const clicks = [];
    const banners = [];
    // Track task attempt start timestamps so pointer_path samples (relative to task start) align on one timeline.
    const taskStart = new Map();
    for (const e of evs) {
      const tk = `${e.task}:${e.attempt || 1}`;
      if (e.type === 'task_started' && e.task && !taskStart.has(tk)) taskStart.set(tk, new Date(e.ts).getTime() - startTs);
    }
    let hasExact = false;
    for (const e of evs) {
      const rel = Math.max(0, new Date(e.ts).getTime() - startTs);
      if (e.type === 'pointer_path' && Array.isArray(e.data?.samples)) {
        const tk = `${e.task}:${e.attempt || 1}`;
        const base = (e.task && taskStart.has(tk)) ? taskStart.get(tk) : 0;
        for (const smp of e.data.samples) {
          if (Array.isArray(smp) && smp.length >= 4) {
            hasExact = true;
            path.push({ t: base + Number(smp[0] || 0), xn: Number(smp[1]) || 0, y: Number(smp[2]) || 0, screen: smp[3] || 'start' });
          }
        }
      } else if (e.type === 'click' && e.data?.cell) {
        const xn = Math.round(((Number(e.data.cell[0]) + 0.5) / 24) * 1000);
        const y = Math.round((Number(e.data.cell[1]) + 0.5) * 40);
        clicks.push({ t: rel, xn, y, screen: e.data.screen || 'start', element: e.data.element || '' });
      } else if (e.type === 'cta_clicked' && (e.data?.value === 'apply' || e.data?.value === 'enquire')) {
        banners.push({ t: rel, text: `${e.data.value === 'enquire' ? 'Enquiry' : 'Application'} submitted: ${e.data.label || 'Programme'}` });
      }
    }
    path.sort((a, b) => a.t - b.t);
    // Fallback for older sessions recorded before pointer_path existed: build path from clicks & pointer_grid.
    if (!path.length) {
      for (const c of clicks) path.push({ t: c.t, xn: c.xn, y: c.y, screen: c.screen });
      if (!path.length) {
        const grids = evs.filter((e) => e.type === 'pointer_grid');
        let gt = 0;
        for (const g of grids) {
          for (const [k, n] of Object.entries(g.data.cells || {})) {
            const [cx, cy] = k.split(',').map(Number);
            const xn = Math.round(((cx + 0.5) / 24) * 1000);
            const y = Math.round((cy + 0.5) * 40);
            for (let j = 0; j < Math.min(Number(n) || 1, 3); j++) { path.push({ t: gt, xn, y, screen: g.data.screen || 'start' }); gt += 250; }
          }
        }
      }
    }
    // Normalise timeline start to 0 so playback begins immediately.
    const allT = [...path.map((p) => p.t), ...clicks.map((c) => c.t), ...banners.map((b) => b.t)];
    const minT = allT.length ? Math.min(...allT) : 0;
    path.forEach((p) => { p.t -= minT; });
    clicks.forEach((c) => { c.t -= minT; });
    banners.forEach((b) => { b.t -= minT; });
    const duration = Math.max(1500, ...path.map((p) => p.t), ...clicks.map((c) => c.t), ...banners.map((b) => b.t)) + 600;
    // Pick representative programme/category for iframe previews.
    const cat = evs.find((e) => e.type === 'category_selected')?.data?.value || '';
    const prog = evs.find((e) => e.type === 'programme_selected')?.data?.programme_id || '';
    return { path, clicks, banners, duration, hasExact, cat, prog };
  }
  function screenName(sc) { return sc === 'results' ? 'Programme list' : sc === 'detail' ? 'Programme page' : 'Starting page'; }

  function renderPersonReplay(s) {
    const box = $('#person-replay');
    if (!box) return;
    const opt = (o, cur) => Object.entries(o).map(([k, l]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(l)}</option>`).join('');
    const taskOpts = { all: 'All tasks', ...Object.fromEntries(data.study.tasks.map((t, i) => [t.id, `Task ${i + 1}: ${t.short}`])) };
    const varOpts = Object.fromEntries(s.test_order.map((v) => [v, V[v]]));
    const replay = buildReplayData(s, ui.rVariant, ui.rTask);
    const hasData = replay.path.length > 0 || replay.clicks.length > 0;
    box.innerHTML = `<h3>${esc(s.participant_name)}’s mouse movement heatmap &amp; video replay</h3>
      <p class="hint">${replay.hasExact ? 'Recorded pointer trajectory, clicks, and heatmap for this participant.' : hasData ? 'No high-frequency pointer track in this older session — showing reconstructed heatmap and motion from recorded clicks/cells.' : 'No mouse movement recorded for this selection yet.'}</p>
      <div class="controls">
        <div class="field"><label for="r-var">Prototype</label><select id="r-var">${opt(varOpts, ui.rVariant)}</select></div>
        <div class="field"><label for="r-task">Task</label><select id="r-task">${opt(taskOpts, ui.rTask)}</select></div>
        <div class="field"><label for="r-mode">View</label><select id="r-mode">${opt({ video: 'Mouse movement video', heat: 'Heatmap overlay' }, ui.rMode)}</select></div>
        ${ui.rMode === 'heat' ? `<div class="field"><label for="r-screen">Screen</label><select id="r-screen">${opt({ start: 'Starting page', results: 'Programme list', detail: 'Programme page' }, ui.rScreen)}</select></div>` : ''}
      </div>
      <div id="r-body"></div>
      <p class="legend"><span>Low</span><span class="ramp thermal"></span><span>High</span><span>Thermal mouse activity intensity for ${esc(s.participant_name)}.</span></p>`;
    $('#r-var').onchange = (ev) => { ui.rVariant = ev.target.value; renderPersonReplay(s); };
    $('#r-task').onchange = (ev) => { ui.rTask = ev.target.value; renderPersonReplay(s); };
    $('#r-mode').onchange = (ev) => { ui.rMode = ev.target.value; renderPersonReplay(s); };
    const rScr = $('#r-screen');
    if (rScr) rScr.onchange = (ev) => { ui.rScreen = ev.target.value; renderPersonReplay(s); };
    if (!hasData) { $('#r-body').innerHTML = '<p class="hint">Run a task with mouse movement on this prototype to generate the heatmap and video replay.</p>'; return; }
    if (ui.rMode === 'heat') renderUserHeatmap(s, replay);
    else renderUserVideo(s, replay);
  }

  function previewSrc(variant, screen, cat, prog) {
    const q = new URLSearchParams({ preview: screen });
    if (screen === 'results' && cat) q.set('primary', cat);
    if (screen === 'detail' && prog) q.set('programme', prog);
    return `${PAGE[variant]}?${q}`;
  }

  function renderUserHeatmap(s, replay) {
    const W = 1280; const H = 720;
    const host = $('#r-body');
    const sc = ui.rScreen;
    const pts = replay.path.filter((p) => p.screen === sc);
    const clks = replay.clicks.filter((c) => c.screen === sc);
    const grids = s.events.filter((e) => e.type === 'pointer_grid' && e.variant === ui.rVariant && (ui.rTask === 'all' || e.task === ui.rTask) && e.data.screen === sc);
    host.innerHTML = `<div class="user-heat" id="uheat"></div><p class="hint" style="margin-top:8px">${pts.length} pointer samples · ${clks.length} click${clks.length === 1 ? '' : 's'} on ${screenName(sc)}.</p>`;
    const wrap = $('#uheat');
    const scale = Math.max(0.2, wrap.clientWidth / W);
    const maxY = Math.max(H, ...pts.map((p) => p.y + 80), ...clks.map((c) => c.y + 80));
    const fullH = Math.min(2200, maxY);
    wrap.style.height = `${fullH * scale}px`;
    const f = document.createElement('iframe');
    f.src = previewSrc(ui.rVariant, sc, replay.cat, replay.prog);
    f.title = `${V[ui.rVariant]} preview`; f.tabIndex = -1; f.setAttribute('aria-hidden', 'true');
    f.style.cssText = `width:${W}px;height:${fullH}px;transform:scale(${scale})`;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = fullH;
    const ctx = cv.getContext('2d');
    if (pts.length) {
      pts.forEach((p) => paintHeatDot(ctx, (p.xn / 1000) * W, p.y, 46, 0.16));
    } else {
      grids.forEach((g) => Object.entries(g.data.cells || {}).forEach(([k, n]) => {
        const [cx, cy] = k.split(',').map(Number);
        paintHeatDot(ctx, ((cx + 0.5) / 24) * W, (cy + 0.5) * 40, 52, Math.min(0.45, 0.1 + Number(n) * 0.08));
      }));
    }
    clks.forEach((c) => {
      const cx = (c.xn / 1000) * W;
      ctx.beginPath(); ctx.arc(cx, c.y, 10, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(217,50,38,0.85)'; ctx.fill();
      ctx.lineWidth = 2.5; ctx.strokeStyle = '#fff'; ctx.stroke();
    });
    wrap.append(f, cv);
  }

  function drawBlueprint(ctx, W, H, screen, variant, title, subtitle, bannerText) {
    // Background used when exporting a self-contained .webm video file.
    ctx.fillStyle = '#faf9f7'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#162a5b'; ctx.fillRect(0, 0, W, 56);
    ctx.fillStyle = '#fff'; ctx.font = '600 18px system-ui, sans-serif';
    ctx.fillText(`University Portal · ${V[variant]} · ${screenName(screen)}`, 24, 34);
    ctx.fillStyle = '#cdd6ec'; ctx.font = '400 14px system-ui, sans-serif';
    ctx.fillText(title, W - Math.min(480, ctx.measureText(title).width + 24), 33);
    // Faint layout wireframe matching the prototype page.
    ctx.strokeStyle = '#dadde4'; ctx.fillStyle = '#f0f2f7'; ctx.lineWidth = 1.5;
    if (screen === 'start') {
      ctx.fillRect(64, 110, 360, 44); ctx.fillRect(64, 170, 300, 18);
      for (let i = 0; i < 6; i++) { const y = 100 + i * 74; ctx.fillRect(520, y, 680, 58); ctx.strokeRect(520, y, 680, 58); }
    } else if (screen === 'results') {
      ctx.fillRect(64, 96, 520, 36); ctx.fillRect(64, 148, 760, 40);
      for (let i = 0; i < 6; i++) { const y = 216 + i * 72; ctx.fillRect(64, y, 1136, 56); ctx.strokeRect(64, y, 1136, 56); }
    } else {
      ctx.fillRect(64, 100, 740, 46); ctx.fillRect(64, 168, 740, 48); ctx.fillRect(64, 240, 740, 300); ctx.strokeRect(64, 240, 740, 300);
      ctx.fillRect(860, 100, 340, 200); ctx.strokeRect(860, 100, 340, 200);
      ctx.fillStyle = '#162a5b'; ctx.fillRect(888, 176, 284, 44);
      ctx.fillStyle = '#fff'; ctx.font = '600 16px system-ui, sans-serif'; ctx.fillText('Apply now', 988, 204);
    }
    if (bannerText) {
      ctx.fillStyle = '#165934'; ctx.fillRect(360, 620, 560, 52);
      ctx.fillStyle = '#fff'; ctx.font = '600 17px system-ui, sans-serif';
      ctx.fillText(`✓ ${bannerText}`, 386, 652);
    }
    if (subtitle) {
      ctx.fillStyle = 'rgba(15,25,51,0.82)'; ctx.fillRect(20, H - 46, 240, 30);
      ctx.fillStyle = '#fff'; ctx.font = '600 14px ui-monospace, monospace';
      ctx.fillText(subtitle, 32, H - 26);
    }
  }

  function paintReplayFrame(ctx, W, H, replay, tNow, scrollY) {
    const upto = replay.path.filter((p) => p.t <= tNow);
    const activeScreen = upto.length ? upto[upto.length - 1].screen : (replay.path[0]?.screen || 'start');
    // Heat accumulation for the current screen up to tNow.
    upto.filter((p) => p.screen === activeScreen).forEach((p) => {
      paintHeatDot(ctx, (p.xn / 1000) * W, p.y - scrollY, 34, 0.08);
    });
    // Recent fading trail.
    const trail = upto.filter((p) => p.screen === activeScreen && tNow - p.t < 2400).slice(-28);
    if (trail.length > 1) {
      ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (let i = 1; i < trail.length; i++) {
        const a = 1 - (tNow - trail[i].t) / 2400;
        ctx.strokeStyle = `rgba(106,76,226,${Math.max(0.08, a * 0.85)})`;
        ctx.beginPath();
        ctx.moveTo((trail[i - 1].xn / 1000) * W, trail[i - 1].y - scrollY);
        ctx.lineTo((trail[i].xn / 1000) * W, trail[i].y - scrollY);
        ctx.stroke();
      }
    }
    // Click ripples within 900 ms.
    replay.clicks.filter((c) => c.t <= tNow && tNow - c.t < 900 && c.screen === activeScreen).forEach((c) => {
      const p = (tNow - c.t) / 900;
      const cx = (c.xn / 1000) * W; const cy = c.y - scrollY;
      ctx.strokeStyle = `rgba(217,50,38,${1 - p})`; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(cx, cy, 8 + p * 34, 0, Math.PI * 2); ctx.stroke();
    });
    // Current pointer cursor arrow.
    if (upto.length) {
      const cur = upto[upto.length - 1];
      const cx = (cur.xn / 1000) * W; const cy = cur.y - scrollY;
      ctx.save(); ctx.translate(cx, cy);
      ctx.fillStyle = '#0f1933'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, 22); ctx.lineTo(6, 17); ctx.lineTo(11, 25); ctx.lineTo(15, 23); ctx.lineTo(10, 15); ctx.lineTo(17, 14); ctx.closePath();
      ctx.fill(); ctx.stroke(); ctx.restore();
    }
    return activeScreen;
  }

  function renderUserVideo(s, replay) {
    const W = 1280; const H = 720;
    const host = $('#r-body');
    host.innerHTML = `<div class="replay-stage" id="rstage"><iframe id="rframe" tabindex="-1" aria-hidden="true"></iframe><canvas id="rcanvas" width="${W}" height="${H}"></canvas><div class="replay-hud"><span class="dot"></span><span id="rhud">Starting page</span></div></div>
      <div class="replay-bar">
        <button class="btn primary" type="button" id="rplay">Play</button>
        <input type="range" id="rseek" min="0" max="${replay.duration}" value="0" aria-label="Replay timeline">
        <span class="replay-time" id="rtime">00:00 / ${mmss(replay.duration)}</span>
        <select id="rspeed" aria-label="Playback speed"><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="4">4×</option></select>
        <button class="btn" type="button" id="rdl">Download video (.webm)</button>
        <span class="hint" id="rstatus" role="status"></span>
      </div>`;
    const stage = $('#rstage'); const frame = $('#rframe'); const cv = $('#rcanvas'); const ctx = cv.getContext('2d');
    const playBtn = $('#rplay'); const seek = $('#rseek'); const timeEl = $('#rtime'); const speedEl = $('#rspeed'); const hud = $('#rhud'); const dlBtn = $('#rdl'); const stEl = $('#rstatus');
    const scale = Math.max(0.2, stage.clientWidth / W);
    let shownScreen = null; let raf = null; let playing = false; let tNow = 0; let lastTick = 0;
    const setIframe = (sc, scrollY) => {
      if (sc !== shownScreen) { shownScreen = sc; frame.src = previewSrc(ui.rVariant, sc, replay.cat, replay.prog); }
      frame.style.cssText = `width:${W}px;height:1800px;transform:translateY(${-scrollY * scale}px) scale(${scale})`;
    };
    const drawAt = (t) => {
      tNow = Math.min(replay.duration, Math.max(0, t));
      const upto = replay.path.filter((p) => p.t <= tNow);
      const cur = upto[upto.length - 1] || replay.path[0] || { screen: 'start', y: 0 };
      const scrollY = Math.max(0, Math.min(1080, cur.y - 360));
      setIframe(cur.screen, scrollY);
      ctx.clearRect(0, 0, W, H);
      paintReplayFrame(ctx, W, H, replay, tNow, scrollY);
      const ban = [...replay.banners].reverse().find((b) => b.t <= tNow && tNow - b.t < 4000);
      if (ban) {
        ctx.fillStyle = '#165934'; ctx.fillRect(340, H - 72, 600, 48);
        ctx.fillStyle = '#fff'; ctx.font = '600 17px system-ui, sans-serif';
        ctx.fillText(`✓ ${ban.text}`, 364, H - 42);
      }
      hud.textContent = `${screenName(cur.screen)} · ${mmss(tNow)}`;
      seek.value = Math.round(tNow);
      timeEl.textContent = `${mmss(tNow)} / ${mmss(replay.duration)}`;
    };
    const stop = () => { playing = false; if (raf) { cancelAnimationFrame(raf); raf = null; } playBtn.textContent = 'Play'; };
    replayStop = stop;
    const tick = (now) => {
      if (!playing) return;
      tNow += (now - lastTick) * Number(speedEl.value || 1);
      lastTick = now;
      drawAt(tNow);
      if (tNow >= replay.duration) { stop(); return; }
      raf = requestAnimationFrame(tick);
    };
    playBtn.onclick = () => {
      if (playing) { stop(); return; }
      if (tNow >= replay.duration) tNow = 0;
      playing = true; lastTick = performance.now(); playBtn.textContent = 'Pause';
      raf = requestAnimationFrame(tick);
    };
    seek.oninput = () => { stop(); drawAt(Number(seek.value)); };
    drawAt(0);

    dlBtn.onclick = async () => {
      if (typeof MediaRecorder === 'undefined') { stEl.textContent = 'Video recording is not supported in this browser.'; return; }
      dlBtn.disabled = true; stop();
      const off = document.createElement('canvas'); off.width = W; off.height = H;
      const octx = off.getContext('2d');
      const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
      const stream = off.captureStream(24);
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks = [];
      rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
      const done = new Promise((res) => { rec.onstop = res; });
      rec.start();
      const stepMs = 42;
      const exportDur = Math.min(replay.duration, 25000); // keep export fast (~real-time capped)
      const factor = replay.duration / exportDur;
      for (let et = 0; et <= exportDur; et += stepMs) {
        const vt = Math.min(replay.duration, et * factor);
        const upto = replay.path.filter((p) => p.t <= vt);
        const cur = upto[upto.length - 1] || replay.path[0] || { screen: 'start', y: 0 };
        const sy = Math.max(0, Math.min(1080, cur.y - 360));
        const ban = [...replay.banners].reverse().find((b) => b.t <= vt && vt - b.t < 4000);
        drawBlueprint(octx, W, H, cur.screen, ui.rVariant, `${s.participant_name}`, `${mmss(vt)} / ${mmss(replay.duration)}`, ban?.text);
        paintReplayFrame(octx, W, H, replay, vt, sy);
        stEl.textContent = `Recording video ${Math.round((et / exportDur) * 100)}%…`;
        await new Promise((r) => setTimeout(r, 16));
      }
      rec.stop();
      await done;
      const url = URL.createObjectURL(new Blob(chunks, { type: mime || 'video/webm' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${s.participant_name.replace(/[^\w-]+/g, '-').toLowerCase() || 'user'}-${ui.rVariant}-mouse-replay.webm`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      dlBtn.disabled = false;
      stEl.textContent = 'Video downloaded.';
    };
  }
  function timeline(s) {
    let prev = null;
    return `<div class="timeline" tabindex="0" role="region" aria-label="Interaction timeline"><table><thead><tr><th scope="col">Time</th><th scope="col">Since last</th><th scope="col">Prototype</th><th scope="col">Task</th><th scope="col">Event</th></tr></thead><tbody>${s.events.filter(readable).map((e) => {
      const t = new Date(e.ts); const gap = prev === null ? '' : dur(t - prev); prev = t;
      return `<tr><td>${t.toLocaleTimeString()}</td><td>${gap}</td><td>${V[e.variant]}</td><td>${e.task ? data.study.tasks.findIndex((x) => x.id === e.task) + 1 : ''}</td><td>${esc(describe(e))}</td></tr>`;
    }).join('')}</tbody></table></div>`;
  }

  /* ---------- E. interaction map ---------- */
  const WIDTH = { desktop: 1280, tablet: 820, mobile: 390 };
  let mapRun = 0;
  function events(type) {
    return data.sessions.flatMap((s) => s.events.filter((e) => e.type === type && (ui.scope !== 'completed' || s.status === 'completed') && (ui.scope !== 'first' || s.test_order[0] === e.variant)));
  }
  function renderMap() {
    const clicks = events('click').filter((e) => e.data.cell); const grids = events('pointer_grid');
    const devices = ['desktop', 'tablet', 'mobile'].filter((d) => [...clicks, ...grids].some((e) => e.data.device === d));
    if (!devices.includes(ui.device)) ui.device = devices[0] || 'desktop';
    const opt = (o, cur) => Object.entries(o).map(([k, l]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${l}</option>`).join('');
    $('#map').innerHTML = `<h2>Interaction map</h2><p class="hint">Aggregated interaction data from all included sessions and tasks, in 40-pixel cells. It shows where people clicked or moved, not why.</p>
      <div class="controls">
        <div class="field"><label for="m-screen">Screen</label><select id="m-screen">${opt({ start: 'Starting page', results: 'Programme list', detail: 'Programme page' }, ui.screen)}</select></div>
        <div class="field"><label for="m-device">Screen size</label><select id="m-device">${opt({ desktop: 'Desktop', tablet: 'Tablet', mobile: 'Mobile' }, ui.device)}</select></div>
        <div class="field"><label for="m-layer">Show</label><select id="m-layer">${opt({ clicks: 'Clicks and taps', pointer: 'Pointer presence (mouse only)' }, ui.layer)}</select></div></div>
      <div class="maps">${VS.map((v) => `<div><h3>${key(v)} <span class="n" id="mn-${v}"></span></h3><div class="mapbox" id="mb-${v}"></div></div>`).join('')}</div>
      <p class="legend"><span>Fewer</span><span class="ramp"></span><span>More</span><span>Each map is scaled to its own busiest cell.</span></p>
      ${ui.screen === 'start' ? '' : '<p class="hint">The page behind the map is an example. Participants saw different programmes in the same layout.</p>'}
      <div class="two" style="margin-top:28px">${VS.map((v) => used(v)).join('')}</div>`;
    for (const k of ['screen', 'device', 'layer']) $(`#m-${k}`).onchange = (ev) => { ui[k] = ev.target.value; renderMap(); $(`#m-${k}`).focus(); };
    const id = ++mapRun;
    VS.forEach((v) => paint(v, clicks, grids, id));
  }
  function used(v) {
    const c = new Map(); const hov = new Map();
    events('click').filter((e) => e.variant === v && e.data.screen === ui.screen).forEach((e) => { const k = e.data.element || 'none'; c.set(k, (c.get(k) || 0) + 1); });
    events('hover').filter((e) => e.variant === v).forEach((e) => { const h = hov.get(e.data.element) || [0, 0]; hov.set(e.data.element, [h[0] + e.data.ms, h[1] + 1]); });
    const name = (k) => { const [a, ...b] = k.split(':'); const x = b.join(':');
      if (k === 'none') return 'Nothing clickable'; if (a === 'back') return 'Back link'; if (a === 'home') return 'Site name';
      if (a === 'nav') return `Menu: ${x}`; if (a === 'cta') return x === 'apply' ? 'Apply now' : 'Make an enquiry'; if (a === 'section') return `Tab: ${x}`;
      if (a === 'programme') return data.study.programmes.find((p) => p.programme_id === x)?.short_name || x;
      if (x === 'all') return 'Filter: All';
      const l = [...data.study.subjects, ...data.study.levels].find((y) => y.id === x)?.label || x; return a === 'filter' ? `Filter: ${l}` : l; };
    const top = [...c].sort((a, b) => b[1] - a[1]).slice(0, 8);
    return `<div><h4>${key(v)}: most used controls on this screen</h4>${top.length ? `<table><thead><tr><th scope="col">Control</th><th scope="col">Clicks</th><th scope="col">Average hover</th></tr></thead><tbody>${top.map(([k, n]) => { const h = hov.get(k); return `<tr><td>${esc(name(k))}</td><td>${n}</td><td>${h ? `${dur(h[0] / h[1])} <span class="n">${h[1]} hover${h[1] === 1 ? '' : 's'}</span>` : '–'}</td></tr>`; }).join('')}</tbody></table>` : '<p class="hint">No clicks recorded.</p>'}</div>`;
  }
  function paint(v, clicks, grids, id) {
    const match = (e) => e.variant === v && e.data.screen === ui.screen && e.data.device === ui.device;
    const cells = new Map(); let total = 0;
    const add = (k, n) => { cells.set(k, (cells.get(k) || 0) + n); total += n; };
    if (ui.layer === 'clicks') clicks.filter(match).forEach((e) => add(e.data.cell.join(','), 1));
    else grids.filter(match).forEach((e) => Object.entries(e.data.cells).forEach(([k, n]) => add(k, Number(n) || 0)));
    $(`#mn-${v}`).textContent = ui.layer === 'clicks' ? `${total} click${total === 1 ? '' : 's'}` : `${total} pointer sample${total === 1 ? '' : 's'}`;
    const W = WIDTH[ui.device]; const box = $(`#mb-${v}`); const scale = box.clientWidth / W;
    const count = (type, f) => { const c = new Map(); events(type).filter((e) => e.variant === v).forEach((e) => c.set(f(e), (c.get(f(e)) || 0) + 1)); return [...c].sort((a, b) => b[1] - a[1])[0]?.[0]; };
    const q = new URLSearchParams({ preview: ui.screen });
    if (ui.screen === 'results') { const p = count('category_selected', (e) => e.data.value); if (p) q.set('primary', p); }
    if (ui.screen === 'detail') { const p = count('programme_selected', (e) => e.data.programme_id); if (p) q.set('programme', p); }
    const f = document.createElement('iframe');
    f.src = `${PAGE[v]}?${q}`; f.title = `${V[v]} screen, for reference`; f.tabIndex = -1; f.setAttribute('aria-hidden', 'true');
    f.style.cssText = `width:${W}px;height:700px;transform:scale(${scale})`;
    box.style.height = `${700 * scale}px`;
    box.append(f);
    const max = Math.max(1, ...cells.values()); const cw = W / 24;
    const rows = Math.max(0, ...[...cells.keys()].map((k) => Number(k.split(',')[1]) + 1));
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', `${V[v]}: ${total} interactions. The table below lists the most used controls.`);
    svg.innerHTML = [...cells].map(([k, n]) => { const [x, y] = k.split(',').map(Number); return `<rect x="${x * cw + 1}" y="${y * 40 + 1}" width="${cw - 2}" height="38" fill="rgba(106,76,226,${0.15 + 0.7 * (n / max)})"><title>${n}</title></rect>`; }).join('');
    box.append(svg);
    const fit = (h) => { h = Math.min(Math.max(h, rows * 40, 500), 2400); f.style.height = `${h}px`; box.style.height = `${h * scale}px`; svg.setAttribute('viewBox', `0 0 ${W} ${h}`); };
    fit(700);
    f.onload = () => { let tries = 0; const wait = () => { if (id !== mapRun) return; const site = f.contentDocument?.querySelector('#site main'); if (site) fit(f.contentDocument.documentElement.scrollHeight); else if (tries++ < 40) setTimeout(wait, 50); }; wait(); };
  }

  /* ---------- F. conclusion ---------- */
  function renderConclusion() {
    const c = data.conclusion; const g = c.signals; const req = c.required;
    const text = (s, fmt, word) => {
      if (!s.n) return 'No completed sessions with this measure yet.';
      const pair = `Subject-first ${fmt(s.subject)}, level-first ${fmt(s.level)}.`;
      if (!c.enough) return `${pair} Too few sessions to say which is ${word}.`;
      return s.lead === 'none' ? `${pair} No clear difference.` : `${pair} <strong>${V[s.lead]}</strong> was ${word} for ${s.toward} of ${s.n} participants.`;
    };
    const row = (q, a, n) => `<tr><th scope="row">${q}</th><td>${a}</td><td class="n">n = ${n}</td></tr>`;
    const probs = (v) => (c.problems[v].length ? c.problems[v].map((p) => `${taskShort(p.task)} (${p.count} of ${p.n})`).join('; ') : 'None');
    const rec = c.recommendation;
    $('#conclusion').innerHTML = `<h2>What the comparison shows so far</h2>
      <p class="hint">Completed sessions only, comparing each participant with themselves. n counts participants.</p>
      <div class="scroll"><table><thead><tr><th scope="col">Question</th><th scope="col">Finding</th><th scope="col">Sample</th></tr></thead><tbody>
      ${row('Which had better task completion?', text(g.completion, pct, 'higher'), g.completion.n)}
      ${row('Which had lower navigation friction?<span class="kind">Inferred: unnecessary clicks per task, same tasks in both</span>', text(g.friction, num, 'lower'), g.friction.n)}
      ${row('Which had faster discovery?<span class="kind">Time to reach the expected destination, tasks 1 to 3</span>', text(g.discovery, dur, 'faster'), g.discovery.n)}
      ${row('Which received higher confidence?<span class="kind">Preference, kept separate from success</span>', text(g.confidence, num, 'higher'), g.confidence.n)}
      ${row('Which tasks exposed problems?<span class="kind">Marked difficult or not completed, or abandoned</span>', c.completed ? `Subject-first: ${probs('subject')}.<br>Level-first: ${probs('level')}.` : 'No completed sessions yet.', c.completed)}
      </tbody></table></div>
      <div class="notice"><h3>Preliminary recommendation</h3>${!rec
        ? `<p>Not enough data yet. This needs ${req.completed} completed sessions, with at least ${req.per_order} in each test order. So far there are ${c.completed}: ${c.per_order.subject} subject-first and ${c.per_order.level} level-first.</p>`
        : rec.result === 'inconclusive'
          ? `<p><strong>No clear winner.</strong> Subject-first leads on ${rec.leads.subject} of 4 measures and level-first on ${rec.leads.level}. A recommendation needs a lead on at least ${req.leads}, without worse task completion.</p>`
          : `<p><strong>${V[rec.result]} looks stronger with these participants.</strong> It leads on ${rec.leads[rec.result]} of 4 measures and does not have worse task completion. Treat this as a prompt for discussion, and check it against your own observations and more participants.</p>`}</div>`;
  }

  /* ---------- notes and clearing ---------- */
  $('.notes').onsubmit = async (ev) => {
    ev.preventDefault();
    try { await api('/api/notes', 'PUT', { observations: $('#n-obs').value, conclusions: $('#n-con').value }); $('#n-status').textContent = 'Notes saved.'; } catch (e) { $('#n-status').textContent = e.status ? e.message : 'Not saved: the server is not responding.'; }
  };
  $('.notes').oninput = () => { $('#n-status').textContent = 'Unsaved changes.'; };
  $('#del').oninput = () => { $('.clear button').disabled = $('#del').value !== 'DELETE'; };
  $('.clear').onsubmit = async (ev) => {
    ev.preventDefault();
    try { const r = await api('/api/results/clear', 'POST', { confirm: $('#del').value }); $('#del').value = ''; $('.clear button').disabled = true; notesLoaded = false; await load(); $('#del-status').textContent = `${r.removed} session${r.removed === 1 ? '' : 's'} deleted.`; } catch (e) { $('#del-status').textContent = e.message; }
  };

  load().catch(() => { $('#offline').hidden = false; });
})();
