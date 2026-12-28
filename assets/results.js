'use strict';
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const V = { subject: 'Subject-first', level: 'Level-first' };
  const PAGE = { subject: 'subject-first.html', level: 'level-first.html' };
  const OUT = { success: 'Completed', difficulty: 'Completed with difficulty', fail: 'Not completed' };
  const VS = ['subject', 'level'];
  const ui = { scope: 'all', person: null, screen: 'start', device: null, layer: 'clicks' };
  let data = null; let notesLoaded = false;

  const pct = (x) => (x === null ? '–' : `${Math.round(x * 100)}%`);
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
    if (res.status === 401 && !url.endsWith('/login')) { showGate(); }
    if (!res.ok) throw Object.assign(new Error(out.error || 'Something went wrong.'), { status: res.status });
    return out;
  }

  /* ---------- gate ---------- */
  function showGate() { data = null; notesLoaded = false; $('#dash').hidden = true; $('#gate').hidden = false; $('#pass').focus(); }
  $('#gate form').onsubmit = async (ev) => {
    ev.preventDefault();
    const e = $('#pass-e'); e.hidden = true;
    try { await api('/api/researcher/login', 'POST', { passcode: $('#pass').value }); $('#pass').value = ''; await load(); } catch (err) { e.textContent = err.status ? err.message : 'The server is not responding. Check that it is running.'; e.hidden = false; }
  };
  $('#logout').onclick = async () => { try { await api('/api/researcher/logout', 'POST', {}); } finally { showGate(); } };

  /* ---------- load and refresh ---------- */
  async function load() {
    data = await api(`/api/results?scope=${ui.scope}`);
    $('#gate').hidden = true; $('#dash').hidden = false; $('#offline').hidden = true;
    $('#updated').textContent = `Updated ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}.`;
    if (!notesLoaded) { $('#n-obs').value = data.notes.observations; $('#n-con').value = data.notes.conclusions; notesLoaded = true; }
    render();
  }
  setInterval(async () => {
    if (!data || document.hidden) return;
    try {
      const { revision } = await api('/api/results/revision');
      $('#offline').hidden = true;
      // Wait while the researcher is choosing something, so a refresh does not reset it.
      if (data && revision !== data.revision && !document.activeElement?.closest('.mark, select')) await load();
    } catch (e) { if (!e.status) $('#offline').hidden = false; }
  }, 5000);

  function render() {
    renderSummary();
    const none = data.sessions.length === 0;
    $('#filled').hidden = none; $('#empty').hidden = !none;
    if (none) {
      $('#empty').innerHTML = `<div class="empty"><h2>No sessions recorded yet</h2><p>Results appear here once a participant starts a test. Nothing is estimated or filled in beforehand.</p>
        <p class="row" style="margin-top:16px"><a class="btn primary" href="subject-first.html">Open subject-first</a><a class="btn" href="level-first.html">Open level-first</a></p></div>`;
      return;
    }
    renderCompare(); renderTasks(); renderPeople(); renderMap(); renderConclusion();
  }

  /* ---------- A. summary ---------- */
  function renderSummary() {
    const s = data.summary;
    const f = (dt, dd, small = '') => `<div><dt>${dt}</dt><dd>${dd}${small ? `<small>${small}</small>` : ''}</dd></div>`;
    $('#summary').innerHTML = `<h2>Study summary</h2><dl class="figures">
      ${f('Participants', s.participants, `${s.sessions} session${s.sessions === 1 ? '' : 's'}`)}
      ${f('Completed sessions', s.completed, 'both prototypes finished')}
      ${f('Incomplete sessions', s.incomplete, 'kept and shown separately')}
      ${f('Tasks attempted', s.attempted, 'both prototypes')}
      ${f('Task completion', pct(s.completion.value), `${s.completion.count} of ${s.completion.n} marked tasks`)}</dl>
      <p class="notice">These are internal test sessions. They show how these participants used the prototypes and do not represent all prospective students.${s.sessions ? ` Order balance: ${s.orders.subject} started subject-first, ${s.orders.level} started level-first.` : ''}${s.unmarked ? ` <strong>${s.unmarked} finished task${s.unmarked === 1 ? ' has' : 's have'} no outcome yet</strong> and ${s.unmarked === 1 ? 'is' : 'are'} left out of completion rates. Mark ${s.unmarked === 1 ? 'it' : 'them'} under Participants.` : ''}</p>`;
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
      case 'cta_clicked': return d.value === 'apply' ? 'Clicked Apply now' : 'Clicked Make an enquiry';
      case 'back_navigation': return `Went back to the ${scr[d.to]} (${by[d.method]})`;
      case 'unavailable_link': return `Clicked “${d.label}” in the site menu, which is not part of the prototype`;
      case 'click': return d.miss ? `Clicked with no effect (${scr[d.screen]})` : `Click: ${d.element}`;
      case 'hover': return `Hovered ${(d.ms / 1000).toFixed(1)} s over ${d.element === 'filter:all' ? 'All' : ([...data.study.subjects, ...data.study.levels].find((x) => x.id === d.element.split(':')[1])?.label || d.element)}`;
      case 'page_hidden': return 'Switched away from the page'; case 'page_visible': return 'Returned to the page';
      default: return e.type;
    }
  }
  const NAVTYPES = new Set(['category_selected', 'filter_changed', 'programme_selected', 'section_opened', 'back_navigation', 'task_restarted']);

  function renderPeople() {
    const list = [...data.sessions].sort((a, b) => b.created_at.localeCompare(a.created_at));
    if (!list.some((s) => s.session_id === ui.person)) ui.person = list[0].session_id;
    const s = list.find((x) => x.session_id === ui.person);
    const wasOpen = $('#people details')?.open;
    const status = s.status === 'completed' ? 'Completed' : s.left_at ? 'Stopped early' : 'Incomplete';
    const next = s.test_order.find((v) => s.variants[v].status !== 'completed');
    $('#people').innerHTML = `<h2>Participants</h2>
      <div class="controls"><div class="field"><label for="who">Participant</label><select id="who">${list.map((x) => `<option value="${esc(x.session_id)}">${esc(x.participant_name)}${x.participant_id ? ` (${esc(x.participant_id)})` : ''}, ${when(x.created_at)}${x.status === 'completed' ? '' : ', incomplete'}</option>`).join('')}</select></div>
        ${next ? `<a class="btn" target="_blank" rel="noopener" href="${PAGE[next]}?session=${encodeURIComponent(s.session_id)}">Resume this session</a>` : ''}<button class="btn danger" id="del-one">Delete this session</button><span id="one-status" role="status"></span></div>
      <dl class="facts"><div><dt>Session ID</dt><dd>${esc(s.session_id)}</dd></div><div><dt>Status</dt><dd>${status}</dd></div><div><dt>Test order</dt><dd>${s.test_order.map((v) => V[v]).join(', then ')}</dd></div><div><dt>Started</dt><dd>${when(s.created_at)}</dd></div>
        ${VS.map((v) => `<div><dt>Confidence, ${V[v].toLowerCase()}</dt><dd>${s.variants[v].confidence ? `${s.variants[v].confidence} of 5` : 'Not rated'}</dd></div>`).join('')}</dl>
      ${s.test_order.map((v) => person(s, v)).join('')}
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
    return `<div class="person"><h3 style="margin-top:20px">${key(v)}</h3><div class="scroll"><table><thead><tr><th scope="col">Task</th><th scope="col">Outcome</th><th scope="col">Time</th><th scope="col">Backtracks</th><th scope="col">Clicks</th><th scope="col">Navigation and selections</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  }
  // Clicks that caused a selection are already listed as that selection.
  const readable = (e) => e.type !== 'pointer_grid' && (e.type !== 'click' || e.data.miss);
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

  load().catch((e) => { showGate(); if (!e.status) { $('#pass-e').textContent = 'The server is not responding. Start it with npm start.'; $('#pass-e').hidden = false; } });
})();
