'use strict';
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const V = { subject: 'Type 1 · Subject-first', level: 'Type 2 · Level-first' };
  const V_SHORT = { subject: 'Type 1', level: 'Type 2' };
  const PAGE = { subject: 'subject-first.html', level: 'level-first.html' };
  const OUT = { success: 'Completed', difficulty: 'Completed with difficulty', fail: 'Not completed' };
  const NAVTYPES = new Set(['category_selected', 'filter_changed', 'programme_selected', 'section_opened', 'back_navigation', 'task_restarted', 'cta_clicked']);
  const ui = { filter: 'all', person: null, rMode: 'video', rScreen: 'start', zipping: false };
  let data = null;
  let replayStop = () => {};

  const dur = (ms) => { if (ms === null || ms === undefined || !Number.isFinite(ms)) return '–'; const s = ms / 1000; return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`; };
  const mmss = (ms) => { const s = Math.max(0, Math.floor((ms || 0) / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  const when = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const slug = (s) => String(s || 'user').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'user';
  const screenName = (sc) => sc === 'results' ? 'Programme list' : sc === 'detail' ? 'Programme page' : 'Starting page';

  async function api(url, method = 'GET', body) {
    const res = await fetch(url, body ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { method });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(out.error || 'Something went wrong.'), { status: res.status });
    return out;
  }

  function downloadBlob(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  /* ---------- metrics helpers ---------- */
  const primaryVariant = (s) => s.test_order?.[0] || 'subject';
  function filteredSessions() {
    if (!data) return [];
    const list = [...data.sessions].sort((a, b) => b.created_at.localeCompare(a.created_at));
    if (ui.filter === 'all') return list;
    return list.filter((s) => primaryVariant(s) === ui.filter);
  }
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
  function sessionPct(s) { return journeyPct(s, primaryVariant(s)); }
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
  function submittedList(s) {
    return s.events.filter((e) => e.type === 'cta_clicked' && (e.data?.value === 'apply' || e.data?.value === 'enquire')).map((e) => ({
      kind: e.data.value === 'enquire' ? 'Enquiry' : 'Application',
      label: e.data.label || data.study.programmes.find((p) => p.programme_id === e.data.programme_id)?.official_name || e.data.programme_id || 'Programme',
      ref: e.data.ref || null,
      ts: e.ts
    }));
  }
  function sessionDurationMs(s, v) {
    const evs = s.events.filter((e) => e.variant === v);
    if (evs.length < 2) return null;
    return Math.max(0, new Date(evs[evs.length - 1].ts) - new Date(evs[0].ts));
  }
  function frictionSignals(s, v) {
    const evs = s.events.filter((e) => e.variant === v);
    const drop = dropoffInfo(s, v);
    const backs = evs.filter((e) => e.type === 'back_navigation').length;
    const dead = evs.filter((e) => e.type === 'unavailable_link' || (e.type === 'click' && e.data?.miss)).length;
    const cats = evs.filter((e) => e.type === 'category_selected');
    let switches = 0;
    cats.forEach((c, i) => { if (i && c.data?.value !== cats[i - 1].data?.value) switches++; });
    const items = [];
    if (!drop.done) items.push(`Stopped at ${drop.step}`);
    if (backs) items.push(`${backs} backtrack${backs === 1 ? '' : 's'}`);
    if (switches) items.push(`${switches} category switch${switches === 1 ? '' : 'es'}`);
    if (dead) items.push(`${dead} dead/missed click${dead === 1 ? '' : 's'}`);
    return { backs, dead, switches, items };
  }
  function describe(e) {
    const d = e.data || {};
    const scr = { start: 'starting page', results: 'programme list', detail: 'programme page' };
    switch (e.type) {
      case 'variant_started': return `Opened ${V[e.variant]} (${d.viewport || 'unknown screen'})`;
      case 'variant_completed': return `Session ended (${d.how || 'completed'}, ${d.journey_pct ?? ''}${d.journey_pct !== undefined ? '%' : ''})`;
      case 'task_started': return `Started exploring${d.desired_course ? ` — looking for ${d.desired_course}` : ''}`;
      case 'task_restarted': return 'Restarted';
      case 'task_finished': return d.how === 'stopped' ? `Stopped early at ${d.dropoff_step || 'portal'}` : `Finished (${d.how})`;
      case 'session_left': return `Stopped test at ${d.dropoff_step || scr[d.screen] || 'portal'}`;
      case 'session_resumed': return 'Resumed session';
      case 'category_selected': return `Chose ${d.kind}: ${d.label}`;
      case 'filter_changed': return `Filtered by ${d.kind}: ${d.label}`;
      case 'programme_selected': return `Opened ${d.label}`;
      case 'results_viewed': return `Viewed list (${d.count} programme${d.count === 1 ? '' : 's'})`;
      case 'section_opened': return `Opened ${d.section} tab`;
      case 'cta_clicked': return d.value === 'apply'
        ? `Application submitted — ${d.label || 'Programme'}${d.ref ? ` [${d.ref}]` : ''}`
        : `Enquiry submitted — ${d.label || 'Programme'}${d.ref ? ` [${d.ref}]` : ''}`;
      case 'back_navigation': return `Went back to ${scr[d.to] || d.to}`;
      case 'unavailable_link': return `Clicked menu link “${d.label}” (unavailable)`;
      case 'click': return d.miss ? `Missed click on ${scr[d.screen] || 'page'}` : `Click: ${d.element}`;
      case 'hover': return `Hovered ${(d.ms / 1000).toFixed(1)} s over ${d.element}`;
      default: return e.type;
    }
  }
  const readable = (e) => e.type !== 'pointer_grid' && e.type !== 'pointer_path' && (e.type !== 'click' || e.data?.miss);

  /* ---------- load & live auto-refresh ---------- */
  async function load() {
    data = await api('/api/results?scope=all');
    $('#offline').hidden = true;
    $('#updated').textContent = `Updated ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}.`;
    render();
  }
  async function checkUpdate(force = false) {
    if ((document.hidden && !force) || ui.zipping) return;
    if (!data) { try { await load(); } catch { $('#offline').hidden = false; } return; }
    try {
      const { revision } = await api('/api/results/revision');
      $('#offline').hidden = true;
      if ((force || revision !== data.revision) && !document.activeElement?.closest('.replay, input[type=range], select')) {
        await load();
      }
    } catch (e) { if (!e.status) $('#offline').hidden = false; }
  }
  setInterval(() => checkUpdate(), 2000);
  window.addEventListener('storage', (ev) => { if (ev.key === 'cu-static-db') checkUpdate(true); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(true); });

  /* ---------- view switcher ---------- */
  function render() {
    if (ui.person && data.sessions.some((s) => s.session_id === ui.person)) {
      $('#list-view').hidden = true;
      $('#detail-view').hidden = false;
      renderDetail(data.sessions.find((s) => s.session_id === ui.person));
    } else {
      replayStop();
      ui.person = null;
      $('#detail-view').hidden = true;
      $('#list-view').hidden = false;
      renderList();
    }
  }

  /* ---------- listing view ---------- */
  function renderList() {
    const all = data.sessions;
    const c1 = all.filter((s) => primaryVariant(s) === 'subject').length;
    const c2 = all.filter((s) => primaryVariant(s) === 'level').length;
    const shown = filteredSessions();
    const avgPct = shown.length ? Math.round(shown.reduce((sum, s) => sum + sessionPct(s), 0) / shown.length) : null;
    const done100 = shown.filter((s) => sessionPct(s) === 100).length;
    const stopped = shown.length - done100;

    $('#summary').innerHTML = `<dl class="figures">
      <div><dt>Participants</dt><dd>${shown.length}<small>${ui.filter === 'all' ? `${c1} Type 1 · ${c2} Type 2` : V[ui.filter]}</small></dd></div>
      <div><dt>Completed 100%</dt><dd>${done100}<small>Applied or enquiry submitted</small></dd></div>
      <div><dt>Stopped early</dt><dd>${stopped}<small>Drop-offs recorded</small></dd></div>
      <div><dt>Avg. journey</dt><dd>${avgPct === null ? '–' : `${avgPct}%`}<small>Across shown participants</small></dd></div>
    </dl>`;

    const none = all.length === 0;
    $('#empty').hidden = !none;
    $('#list-wrap').hidden = none;
    if (none) {
      $('#empty').innerHTML = `<div class="empty"><h2>No participants yet</h2><p class="hint">Share either test link below. Participants appear here automatically once they start.</p>
        <p class="row" style="margin-top:16px"><a class="btn primary" href="subject-first.html">Open Type 1 (Subject-first)</a><a class="btn" href="level-first.html">Open Type 2 (Level-first)</a></p></div>`;
      return;
    }

    // Update filter pills & counts
    document.querySelectorAll('.filter-pills button').forEach((btn) => {
      const f = btn.dataset.filter;
      const cnt = f === 'all' ? all.length : f === 'subject' ? c1 : c2;
      btn.setAttribute('aria-pressed', String(ui.filter === f));
      btn.textContent = f === 'all' ? `All (${cnt})` : f === 'subject' ? `Type 1 · Subject-first (${cnt})` : `Type 2 · Level-first (${cnt})`;
      btn.onclick = () => { ui.filter = f; renderList(); };
    });

      if (!shown.length) {
      $('#participant-list').innerHTML = `<div class="empty"><p class="hint">No ${V[ui.filter]} participants yet.</p></div>`;
    } else {
      $('#participant-list').innerHTML = shown.map((s) => {
        const v = primaryVariant(s);
        const drop = dropoffInfo(s, v);
        const apps = submittedList(s);
        const latestApp = apps.length ? apps[apps.length - 1] : null;
        return `<button type="button" class="pcard" data-open="${esc(s.session_id)}">
          <div class="pcard-name"><strong>${esc(s.participant_name)}</strong><small>${when(s.created_at)}</small></div>
          <div><span class="type-tag ${v}">${V_SHORT[v]} · ${v === 'subject' ? 'Subject' : 'Level'}</span></div>
          <div class="pcard-course"><small>${latestApp ? `${latestApp.kind} submitted` : 'Desired course'}</small>${latestApp ? esc(latestApp.label) : (s.desired_course ? esc(s.desired_course) : '–')}</div>
          <div class="pcard-pct"><div class="jpct"><span class="jbar"><i class="${drop.pct === 100 ? 'done' : ''}" style="width:${drop.pct}%"></i></span><strong class="${drop.pct === 100 ? 'pct-done' : ''}">${drop.pct}%</strong></div><span class="pct-sub">${drop.done ? esc(drop.type) : `Stopped: ${esc(drop.step)}`}</span></div>
          <span class="pcard-go">View details →</span>
        </button>`;
      }).join('');
      document.querySelectorAll('[data-open]').forEach((b) => {
        b.onclick = () => { ui.person = b.dataset.open; ui.rMode = 'video'; render(); window.scrollTo(0, 0); };
      });
    }

    renderLatestApps(shown);
    renderFunnel(shown);
  }

  function renderLatestApps(sessions) {
    const box = $('#latest-apps');
    if (!box) return;
    const items = [];
    for (const s of sessions) {
      const v = primaryVariant(s);
      for (const a of submittedList(s)) {
        items.push({ sid: s.session_id, name: s.participant_name, variant: v, ...a });
      }
    }
    items.sort((a, b) => b.ts.localeCompare(a.ts));
    if (!items.length) { box.innerHTML = ''; return; }
    const top = items.slice(0, 8);
    box.innerHTML = `<div class="latest-apps"><h3>Latest applications &amp; enquiries</h3>
      <div class="app-cards">${top.map((a) => `<button type="button" class="app-card" data-open-app="${esc(a.sid)}">
        <span class="badge-ok">✓ ${esc(a.kind)}</span>
        <strong>${esc(a.label)}</strong>
        <small>${esc(a.name)} · ${V_SHORT[a.variant]}${a.ref ? ` · ${esc(a.ref)}` : ''} · ${when(a.ts)}</small>
      </button>`).join('')}</div></div>`;
    box.querySelectorAll('[data-open-app]').forEach((b) => {
      b.onclick = () => { ui.person = b.dataset.openApp; ui.rMode = 'video'; render(); window.scrollTo(0, 0); };
    });
  }

  function renderFunnel(sessions) {
    const el = $('#funnel');
    if (!el) return;
    const n = sessions.length;
    const steps = [
      { label: 'Started test', minPct: 20 },
      { label: 'Chose subject / level', minPct: 40 },
      { label: 'Viewed programme list / filtered', minPct: 60 },
      { label: 'Opened a programme page', minPct: 80 },
      { label: 'Applied / Submitted enquiry', minPct: 100 }
    ];
    const counts = steps.map((st) => sessions.filter((s) => sessionPct(s) >= st.minPct).length);
    let biggest = { label: null, dropped: 0 };
    const rows = steps.map((st, i) => {
      const reached = counts[i];
      const prev = i === 0 ? n : counts[i - 1];
      const dropped = Math.max(0, prev - reached);
      if (dropped > biggest.dropped) biggest = { label: st.label, dropped };
      const rp = n ? Math.round((reached / n) * 100) : 0;
      const dp = prev ? Math.round((dropped / prev) * 100) : 0;
      return `<div class="fstep"><div class="flabel"><strong>${st.minPct}%</strong> ${st.label}</div><div class="fbar"><i style="width:${rp}%"></i></div><div class="fmeta">${reached} of ${n} (${rp}%)${i > 0 && dropped > 0 ? `<span class="fdrop">−${dropped} dropped (${dp}%)</span>` : ''}</div></div>`;
    }).join('');
    const dropCounts = new Map();
    let backs = 0; let dead = 0; let switches = 0;
    sessions.forEach((s) => {
      const v = primaryVariant(s);
      const d = dropoffInfo(s, v);
      if (!d.done) dropCounts.set(d.step, (dropCounts.get(d.step) || 0) + 1);
      const fr = frictionSignals(s, v);
      backs += fr.backs; dead += fr.dead; switches += fr.switches;
    });
    const hard = [...dropCounts].sort((a, b) => b[1] - a[1]).map(([step, c]) => ({ text: `Dropped off at “${step}”`, c, sev: 'high' }));
    if (backs) hard.push({ text: 'Backtracked to an earlier screen', c: backs, sev: 'mid' });
    if (switches) hard.push({ text: 'Switched subject/level choice', c: switches, sev: 'mid' });
    if (dead) hard.push({ text: 'Clicked unavailable link or missed area', c: dead, sev: 'mid' });
    el.innerHTML = `<div class="funnel">${rows}</div>
      ${biggest.dropped > 0 ? `<p class="notice"><strong>Biggest drop-off:</strong> ${esc(biggest.label)} (${biggest.dropped} dropped here).</p>` : (n ? '<p class="notice">Every shown participant reached 100% completion.</p>' : '')}
      <div class="hard-box"><h3>What was hardest to complete</h3>${hard.length ? `<ul class="hard-list">${hard.map((h) => `<li class="sev-${h.sev}"><span>${esc(h.text)}</span><strong>${h.c}</strong></li>`).join('')}</ul>` : '<p class="hint">No drop-offs or friction recorded.</p>'}</div>`;
  }

  /* ---------- participant detail view ---------- */
  function renderDetail(s) {
    replayStop();
    const v = primaryVariant(s);
    const drop = dropoffInfo(s, v);
    const apps = submittedList(s);
    const fr = frictionSignals(s, v);
    const spent = sessionDurationMs(s, v);
    const path = s.events.filter((e) => e.variant === v && NAVTYPES.has(e.type)).map((e) => esc(describe(e)));
    const wasOpen = $('#detail-view details')?.open;

    $('#detail-view').innerHTML = `
      <div class="detail-top">
        <button type="button" class="btn" id="back-list">← All participants</button>
        <div class="row">
          <button type="button" class="btn primary" id="dl-one-zip">Download participant ZIP</button>
          <button type="button" class="btn danger" id="del-one">Delete</button>
          <span id="one-status" class="hint" role="status"></span>
        </div>
      </div>
      <div class="detail-head">
        <h2>${esc(s.participant_name)}</h2>
        <span class="type-tag ${v}">${V[v]}</span>
      </div>
      <dl class="facts">
        <div><dt>Desired course</dt><dd>${s.desired_course ? esc(s.desired_course) : '–'}</dd></div>
        <div><dt>Status</dt><dd>${esc(drop.done ? `Completed — ${drop.type}` : drop.type)}</dd></div>
        <div><dt>Journey completed</dt><dd><div class="jpct"><span class="jbar"><i class="${drop.pct === 100 ? 'done' : ''}" style="width:${drop.pct}%"></i></span><strong class="${drop.pct === 100 ? 'pct-done' : ''}">${drop.pct}%</strong></div></dd></div>
        <div><dt>Drop-off step</dt><dd>${drop.done ? '<span class="badge-ok">None (100%)</span>' : `<span class="flag">${esc(drop.step)}</span>`}</dd></div>
        <div><dt>Time spent</dt><dd>${dur(spent)}</dd></div>
        <div><dt>Started</dt><dd>${when(s.created_at)}</dd></div>
        <div><dt>Submitted</dt><dd>${apps.length ? apps.map((a) => `<span class="badge-ok">✓ ${a.kind}: ${esc(a.label)}${a.ref ? ` (${esc(a.ref)})` : ''}</span>`).join('') : '<span class="hint">None</span>'}</dd></div>
        <div><dt>Hardest / friction</dt><dd>${fr.items.length ? fr.items.map((x) => `<span class="flag">${esc(x)}</span>`).join('') : '<span class="hint">Smooth journey</span>'}</dd></div>
      </dl>
      <div class="path-box"><h3>Journey path</h3><p class="path">${path.length ? path.join(' → ') : 'No selections recorded yet.'}</p></div>
      <section class="replay" id="person-replay"></section>
      <details class="drop-details" ${wasOpen ? 'open' : ''}>
        <summary>Full event timeline (${s.events.filter(readable).length} events)</summary>
        ${timeline(s)}
      </details>`;

    $('#back-list').onclick = () => { replayStop(); ui.person = null; render(); window.scrollTo(0, 0); };
    $('#dl-one-zip').onclick = () => exportZip([s], `${slug(s.participant_name)}-${s.session_id}.zip`);
    const del = $('#del-one');
    del.onclick = async () => {
      if (!del.dataset.sure) { del.dataset.sure = 1; del.textContent = `Confirm delete`; $('#one-status').textContent = 'Click again to delete permanently.'; return; }
      try { await api(`/api/sessions/${s.session_id}`, 'DELETE'); ui.person = null; await load(); } catch (e) { $('#one-status').textContent = e.message; }
    };
    renderPersonReplay(s, v);
  }

  function timeline(s) {
    let prev = null;
    return `<div class="timeline" tabindex="0" role="region" aria-label="Interaction timeline"><table><thead><tr><th>Time</th><th>Since last</th><th>Event</th></tr></thead><tbody>${s.events.filter(readable).map((e) => {
      const t = new Date(e.ts); const gap = prev === null ? '' : dur(t - prev); prev = t;
      return `<tr><td>${t.toLocaleTimeString()}</td><td>${gap}</td><td>${esc(describe(e))}</td></tr>`;
    }).join('')}</tbody></table></div>`;
  }

  /* ---------- heatmap & mouse replay video ---------- */
  function paintHeatDot(ctx, x, y, radius, alpha) {
    const grd = ctx.createRadialGradient(x, y, 0, x, y, radius);
    grd.addColorStop(0, `rgba(217,50,38,${alpha})`);
    grd.addColorStop(0.45, `rgba(245,189,32,${alpha * 0.65})`);
    grd.addColorStop(0.75, `rgba(46,173,120,${alpha * 0.35})`);
    grd.addColorStop(1, 'rgba(31,95,168,0)');
    ctx.fillStyle = grd;
    ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill();
  }
  function buildReplayData(s, variant) {
    const evs = s.events.filter((e) => e.variant === variant);
    const startTs = evs.length ? new Date(evs[0].ts).getTime() : 0;
    const taskStart = new Map();
    for (const e of evs) {
      const tk = `${e.task}:${e.attempt || 1}`;
      if (e.type === 'task_started' && e.task && !taskStart.has(tk)) taskStart.set(tk, new Date(e.ts).getTime() - startTs);
    }
    const path = []; const clicks = []; const banners = [];
    let hasExact = false;
    for (const e of evs) {
      const rel = Math.max(0, new Date(e.ts).getTime() - startTs);
      if (e.type === 'pointer_path' && Array.isArray(e.data?.samples)) {
        const base = taskStart.get(`${e.task}:${e.attempt || 1}`) || 0;
        for (const smp of e.data.samples) {
          if (Array.isArray(smp) && smp.length >= 4) {
            hasExact = true;
            path.push({ t: base + Number(smp[0] || 0), xn: Number(smp[1]) || 0, y: Number(smp[2]) || 0, screen: smp[3] || 'start' });
          }
        }
      } else if (e.type === 'click' && e.data?.cell) {
        clicks.push({ t: rel, xn: Math.round(((Number(e.data.cell[0]) + 0.5) / 24) * 1000), y: Math.round((Number(e.data.cell[1]) + 0.5) * 40), screen: e.data.screen || 'start' });
      } else if (e.type === 'cta_clicked' && (e.data?.value === 'apply' || e.data?.value === 'enquire')) {
        banners.push({ t: rel, text: `${e.data.value === 'enquire' ? 'Enquiry' : 'Application'} submitted: ${e.data.label || 'Programme'}` });
      }
    }
    path.sort((a, b) => a.t - b.t);
    if (!path.length) {
      for (const c of clicks) path.push({ t: c.t, xn: c.xn, y: c.y, screen: c.screen });
      if (!path.length) {
        let gt = 0;
        for (const g of evs.filter((e) => e.type === 'pointer_grid')) {
          for (const [k, n] of Object.entries(g.data.cells || {})) {
            const [cx, cy] = k.split(',').map(Number);
            for (let j = 0; j < Math.min(Number(n) || 1, 3); j++) { path.push({ t: gt, xn: Math.round(((cx + 0.5) / 24) * 1000), y: Math.round((cy + 0.5) * 40), screen: g.data.screen || 'start' }); gt += 250; }
          }
        }
      }
    }
    const allT = [...path.map((p) => p.t), ...clicks.map((c) => c.t), ...banners.map((b) => b.t)];
    const minT = allT.length ? Math.min(...allT) : 0;
    path.forEach((p) => { p.t -= minT; });
    clicks.forEach((c) => { c.t -= minT; });
    banners.forEach((b) => { b.t -= minT; });
    const duration = Math.max(1500, ...path.map((p) => p.t), ...clicks.map((c) => c.t), ...banners.map((b) => b.t)) + 600;
    const cat = evs.find((e) => e.type === 'category_selected')?.data?.value || '';
    const prog = evs.find((e) => e.type === 'programme_selected')?.data?.programme_id || '';
    return { path, clicks, banners, duration, hasExact, cat, prog };
  }
  function previewSrc(variant, screen, cat, prog) {
    const q = new URLSearchParams({ preview: screen });
    if (screen === 'results' && cat) q.set('primary', cat);
    if (screen === 'detail' && prog) q.set('programme', prog);
    return `${PAGE[variant]}?${q}`;
  }
  function drawBlueprint(ctx, W, H, screen, variant, title, subtitle, bannerText) {
    ctx.fillStyle = '#faf9f7'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#162a5b'; ctx.fillRect(0, 0, W, 56);
    ctx.fillStyle = '#fff'; ctx.font = '600 18px system-ui, sans-serif';
    ctx.fillText(`University Portal · ${V[variant]} · ${screenName(screen)}`, 24, 34);
    ctx.fillStyle = '#cdd6ec'; ctx.font = '400 14px system-ui, sans-serif';
    ctx.fillText(title, W - Math.min(460, ctx.measureText(title).width + 24), 33);
    ctx.strokeStyle = '#dadde4'; ctx.fillStyle = '#f0f2f7'; ctx.lineWidth = 1.5;
    if (screen === 'start') {
      ctx.fillRect(64, 110, 360, 44); ctx.fillRect(64, 170, 300, 18);
      for (let i = 0; i < 6; i++) { const y = 100 + i * 74; ctx.fillRect(520, y, 680, 58); ctx.strokeRect(520, y, 680, 58); }
    } else if (screen === 'results') {
      ctx.fillRect(64, 96, 520, 36); ctx.fillRect(64, 148, 760, 40);
      for (let i = 0; i < 6; i++) { const y = 216 + i * 72; ctx.fillRect(64, y, 1136, 56); ctx.strokeRect(64, y, 1136, 56); }
    } else {
      ctx.fillRect(64, 100, 740, 46); ctx.fillRect(64, 168, 740, 48); ctx.fillRect(64, 240, 740, 300); ctx.strokeRect(64, 240, 740, 300);
      ctx.fillRect(860, 100, 340, 220); ctx.strokeRect(860, 100, 340, 220);
      ctx.fillStyle = '#162a5b'; ctx.fillRect(888, 168, 284, 42);
      ctx.fillStyle = '#fff'; ctx.font = '600 15px system-ui, sans-serif'; ctx.fillText('Apply now', 990, 194);
      ctx.strokeStyle = '#162a5b'; ctx.strokeRect(888, 222, 284, 42);
      ctx.fillStyle = '#162a5b'; ctx.fillText('Submit enquiry', 974, 248);
    }
    if (bannerText) {
      ctx.fillStyle = '#165934'; ctx.fillRect(340, 620, 600, 50);
      ctx.fillStyle = '#fff'; ctx.font = '600 17px system-ui, sans-serif';
      ctx.fillText(`✓ ${bannerText}`, 364, 651);
    }
    if (subtitle) {
      ctx.fillStyle = 'rgba(15,25,51,0.82)'; ctx.fillRect(20, H - 46, 220, 30);
      ctx.fillStyle = '#fff'; ctx.font = '600 14px ui-monospace, monospace';
      ctx.fillText(subtitle, 32, H - 26);
    }
  }
  function paintReplayFrame(ctx, W, H, replay, tNow, scrollY) {
    const upto = replay.path.filter((p) => p.t <= tNow);
    const activeScreen = upto.length ? upto[upto.length - 1].screen : (replay.path[0]?.screen || 'start');
    upto.filter((p) => p.screen === activeScreen).forEach((p) => paintHeatDot(ctx, (p.xn / 1000) * W, p.y - scrollY, 34, 0.08));
    const trail = upto.filter((p) => p.screen === activeScreen && tNow - p.t < 2400).slice(-28);
    if (trail.length > 1) {
      ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (let i = 1; i < trail.length; i++) {
        ctx.strokeStyle = `rgba(106,76,226,${Math.max(0.08, (1 - (tNow - trail[i].t) / 2400) * 0.85)})`;
        ctx.beginPath(); ctx.moveTo((trail[i - 1].xn / 1000) * W, trail[i - 1].y - scrollY); ctx.lineTo((trail[i].xn / 1000) * W, trail[i].y - scrollY); ctx.stroke();
      }
    }
    replay.clicks.filter((c) => c.t <= tNow && tNow - c.t < 900 && c.screen === activeScreen).forEach((c) => {
      const p = (tNow - c.t) / 900;
      ctx.strokeStyle = `rgba(217,50,38,${1 - p})`; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc((c.xn / 1000) * W, c.y - scrollY, 8 + p * 34, 0, Math.PI * 2); ctx.stroke();
    });
    if (upto.length) {
      const cur = upto[upto.length - 1];
      ctx.save(); ctx.translate((cur.xn / 1000) * W, cur.y - scrollY);
      ctx.fillStyle = '#0f1933'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, 22); ctx.lineTo(6, 17); ctx.lineTo(11, 25); ctx.lineTo(15, 23); ctx.lineTo(10, 15); ctx.lineTo(17, 14); ctx.closePath();
      ctx.fill(); ctx.stroke(); ctx.restore();
    }
  }
  async function renderHeatmapPngBytes(s, v, replay) {
    const W = 1280; const H = 720;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    const sc = replay.path[replay.path.length - 1]?.screen || 'start';
    drawBlueprint(ctx, W, H, sc, v, `${s.participant_name} — Heatmap`, `${sessionPct(s)}% journey`);
    replay.path.forEach((p) => paintHeatDot(ctx, (p.xn / 1000) * W, Math.min(H - 10, p.y), 42, 0.14));
    replay.clicks.forEach((c) => { ctx.beginPath(); ctx.arc((c.xn / 1000) * W, Math.min(H - 10, c.y), 9, 0, Math.PI * 2); ctx.fillStyle = 'rgba(217,50,38,0.85)'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke(); });
    const blob = await new Promise((res) => cv.toBlob(res, 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  }
  async function renderReplayWebmBytes(s, v, replay, onProgress) {
    if (typeof MediaRecorder === 'undefined') return null;
    const W = 1280; const H = 720;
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
    const exportDur = Math.min(replay.duration, 18000);
    const factor = replay.duration / exportDur;
    for (let et = 0; et <= exportDur; et += stepMs) {
      const vt = Math.min(replay.duration, et * factor);
      const upto = replay.path.filter((p) => p.t <= vt);
      const cur = upto[upto.length - 1] || replay.path[0] || { screen: 'start', y: 0 };
      const sy = Math.max(0, Math.min(1080, cur.y - 360));
      const ban = [...replay.banners].reverse().find((b) => b.t <= vt && vt - b.t < 4000);
      drawBlueprint(octx, W, H, cur.screen, v, s.participant_name, `${mmss(vt)} / ${mmss(replay.duration)}`, ban?.text);
      paintReplayFrame(octx, W, H, replay, vt, sy);
      if (onProgress) onProgress(Math.round((et / exportDur) * 100));
      await new Promise((r) => setTimeout(r, 12));
    }
    rec.stop();
    await done;
    return new Uint8Array(await new Blob(chunks, { type: mime || 'video/webm' }).arrayBuffer());
  }

  function renderPersonReplay(s, v) {
    const box = $('#person-replay');
    if (!box) return;
    const replay = buildReplayData(s, v);
    const hasData = replay.path.length > 0 || replay.clicks.length > 0;
    const opt = (o, cur) => Object.entries(o).map(([k, l]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(l)}</option>`).join('');
    box.innerHTML = `<h3>Mouse movement video &amp; heatmap</h3>
      <p class="hint">${replay.hasExact ? 'Recorded pointer trajectory, clicks, and thermal heatmap.' : hasData ? 'Reconstructed from recorded clicks/cells.' : 'No mouse movement recorded yet.'}</p>
      <div class="controls">
        <div class="field"><label for="r-mode">View</label><select id="r-mode">${opt({ video: 'Mouse movement video', heat: 'Heatmap overlay' }, ui.rMode)}</select></div>
        ${ui.rMode === 'heat' ? `<div class="field"><label for="r-screen">Screen</label><select id="r-screen">${opt({ start: 'Starting page', results: 'Programme list', detail: 'Programme page' }, ui.rScreen)}</select></div>` : ''}
      </div>
      <div id="r-body"></div>
      <p class="legend"><span>Low</span><span class="ramp thermal"></span><span>High</span><span>Thermal mouse activity intensity.</span></p>`;
    $('#r-mode').onchange = (ev) => { ui.rMode = ev.target.value; renderPersonReplay(s, v); };
    const rScr = $('#r-screen');
    if (rScr) rScr.onchange = (ev) => { ui.rScreen = ev.target.value; renderPersonReplay(s, v); };
    if (!hasData) { $('#r-body').innerHTML = '<p class="hint">No pointer data recorded for this participant.</p>'; return; }
    if (ui.rMode === 'heat') {
      const W = 1280; const H = 720; const sc = ui.rScreen;
      const pts = replay.path.filter((p) => p.screen === sc);
      const clks = replay.clicks.filter((c) => c.screen === sc);
      $('#r-body').innerHTML = `<div class="user-heat" id="uheat"></div>`;
      const wrap = $('#uheat'); const scale = Math.max(0.2, wrap.clientWidth / W);
      const fullH = Math.min(2200, Math.max(H, ...pts.map((p) => p.y + 80), ...clks.map((c) => c.y + 80)));
      wrap.style.height = `${fullH * scale}px`;
      const f = document.createElement('iframe');
      f.src = previewSrc(v, sc, replay.cat, replay.prog); f.tabIndex = -1; f.setAttribute('aria-hidden', 'true');
      f.style.cssText = `width:${W}px;height:${fullH}px;transform:scale(${scale})`;
      const cv = document.createElement('canvas'); cv.width = W; cv.height = fullH;
      const ctx = cv.getContext('2d');
      pts.forEach((p) => paintHeatDot(ctx, (p.xn / 1000) * W, p.y, 46, 0.16));
      clks.forEach((c) => { ctx.beginPath(); ctx.arc((c.xn / 1000) * W, c.y, 10, 0, Math.PI * 2); ctx.fillStyle = 'rgba(217,50,38,0.85)'; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = '#fff'; ctx.stroke(); });
      wrap.append(f, cv);
      return;
    }
    const W = 1280; const H = 720;
    $('#r-body').innerHTML = `<div class="replay-stage" id="rstage"><iframe id="rframe" tabindex="-1" aria-hidden="true"></iframe><canvas id="rcanvas" width="${W}" height="${H}"></canvas><div class="replay-hud"><span class="dot"></span><span id="rhud">Starting page</span></div></div>
      <div class="replay-bar">
        <button class="btn primary" type="button" id="rplay">Play</button>
        <input type="range" id="rseek" min="0" max="${replay.duration}" value="0" aria-label="Replay timeline">
        <span class="replay-time" id="rtime">00:00 / ${mmss(replay.duration)}</span>
        <select id="rspeed" aria-label="Speed"><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="4">4×</option></select>
        <button class="btn" type="button" id="rdl">Download video (.webm)</button>
        <span class="hint" id="rstatus" role="status"></span>
      </div>`;
    const stage = $('#rstage'); const frame = $('#rframe'); const cv = $('#rcanvas'); const ctx = cv.getContext('2d');
    const playBtn = $('#rplay'); const seek = $('#rseek'); const timeEl = $('#rtime'); const speedEl = $('#rspeed'); const hud = $('#rhud'); const dlBtn = $('#rdl'); const stEl = $('#rstatus');
    const scale = Math.max(0.2, stage.clientWidth / W);
    let shownScreen = null; let raf = null; let playing = false; let tNow = 0; let lastTick = 0;
    const drawAt = (t) => {
      tNow = Math.min(replay.duration, Math.max(0, t));
      const upto = replay.path.filter((p) => p.t <= tNow);
      const cur = upto[upto.length - 1] || replay.path[0] || { screen: 'start', y: 0 };
      const sy = Math.max(0, Math.min(1080, cur.y - 360));
      if (cur.screen !== shownScreen) { shownScreen = cur.screen; frame.src = previewSrc(v, cur.screen, replay.cat, replay.prog); }
      frame.style.cssText = `width:${W}px;height:1800px;transform:translateY(${-sy * scale}px) scale(${scale})`;
      ctx.clearRect(0, 0, W, H);
      paintReplayFrame(ctx, W, H, replay, tNow, sy);
      const ban = [...replay.banners].reverse().find((b) => b.t <= tNow && tNow - b.t < 4000);
      if (ban) { ctx.fillStyle = '#165934'; ctx.fillRect(340, H - 72, 600, 48); ctx.fillStyle = '#fff'; ctx.font = '600 17px system-ui, sans-serif'; ctx.fillText(`✓ ${ban.text}`, 364, H - 42); }
      hud.textContent = `${screenName(cur.screen)} · ${mmss(tNow)}`;
      seek.value = Math.round(tNow);
      timeEl.textContent = `${mmss(tNow)} / ${mmss(replay.duration)}`;
    };
    const stop = () => { playing = false; if (raf) { cancelAnimationFrame(raf); raf = null; } playBtn.textContent = 'Play'; };
    replayStop = stop;
    const tick = (now) => { if (!playing) return; tNow += (now - lastTick) * Number(speedEl.value || 1); lastTick = now; drawAt(tNow); if (tNow >= replay.duration) { stop(); return; } raf = requestAnimationFrame(tick); };
    playBtn.onclick = () => { if (playing) { stop(); return; } if (tNow >= replay.duration) tNow = 0; playing = true; lastTick = performance.now(); playBtn.textContent = 'Pause'; raf = requestAnimationFrame(tick); };
    seek.oninput = () => { stop(); drawAt(Number(seek.value)); };
    drawAt(0);
    dlBtn.onclick = async () => {
      dlBtn.disabled = true; stop();
      const bytes = await renderReplayWebmBytes(s, v, replay, (p) => { stEl.textContent = `Recording ${p}%…`; });
      if (bytes) { downloadBlob(`${slug(s.participant_name)}-${V_SHORT[v].toLowerCase().replace(/\s+/g, '')}-mouse-replay.webm`, new Blob([bytes], { type: 'video/webm' })); stEl.textContent = 'Video downloaded.'; }
      else stEl.textContent = 'Video export is not supported in this browser.';
      dlBtn.disabled = false;
    };
  }

  /* ---------- ZIP archive export (all filtered or single participant) ---------- */
  const csvCell = (val) => { let s = val === null || val === undefined ? '' : String(val); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const toCsv = (rows) => '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  function summaryCsv(sessions) {
    const rows = [['session_id', 'participant_name', 'type', 'desired_course', 'status', 'journey_pct', 'dropoff_step', 'time_s', 'backtracks', 'dead_clicks', 'category_switches', 'submitted', 'started_at']];
    for (const s of sessions) {
      const v = primaryVariant(s); const d = dropoffInfo(s, v); const fr = frictionSignals(s, v);
      const t = sessionDurationMs(s, v);
      const sub = submittedList(s).map((a) => `${a.kind}: ${a.label}${a.ref ? ` [${a.ref}]` : ''}`).join('; ');
      rows.push([s.session_id, s.participant_name, V[v], s.desired_course || '', d.type, `${d.pct}%`, d.done ? '' : d.step, t ? (t / 1000).toFixed(1) : '', fr.backs, fr.dead, fr.switches, sub, s.created_at]);
    }
    return toCsv(rows);
  }
  function eventsCsvFor(sessions) {
    const rows = [['session_id', 'participant_name', 'timestamp', 'type', 'event', 'details']];
    for (const s of sessions) for (const e of s.events) rows.push([s.session_id, s.participant_name, e.ts, V[e.variant], e.type, JSON.stringify(e.data)]);
    return toCsv(rows);
  }
  function participantReportTxt(s) {
    const v = primaryVariant(s); const d = dropoffInfo(s, v); const fr = frictionSignals(s, v);
    const sub = submittedList(s).map((a) => `  - ${a.kind}: ${a.label}${a.ref ? ` (${a.ref})` : ''}`).join('\n') || '  None';
    const path = s.events.filter((e) => e.variant === v && NAVTYPES.has(e.type)).map((e) => `  -> ${describe(e)}`).join('\n') || '  No selections';
    return [
      `Participant: ${s.participant_name}`,
      `Session ID: ${s.session_id}`,
      `Prototype: ${V[v]}`,
      `Desired course: ${s.desired_course || 'Not entered'}`,
      `Status: ${d.done ? `Completed — ${d.type}` : d.type}`,
      `Journey completed: ${d.pct}%`,
      `Drop-off step: ${d.done ? 'None (100%)' : d.step}`,
      `Time spent: ${dur(sessionDurationMs(s, v))}`,
      `Started: ${when(s.created_at)}`,
      `Friction: ${fr.items.length ? fr.items.join(', ') : 'None detected'}`,
      `\nSubmissions:\n${sub}`,
      `\nJourney path:\n${path}\n`
    ].join('\n');
  }
  async function exportZip(sessions, filename) {
    if (!window.CUZip) { alert('ZIP library failed to load.'); return; }
    if (!sessions.length) { alert('No participants to export.'); return; }
    const bar = $('#zip-status');
    ui.zipping = true;
    bar.hidden = false;
    try {
      const entries = [
        { name: 'summary.csv', data: summaryCsv(sessions) },
        { name: 'events.csv', data: eventsCsvFor(sessions) },
        { name: 'study.json', data: JSON.stringify({ exported_at: new Date().toISOString(), filter: ui.filter, count: sessions.length, sessions }, null, 2) }
      ];
      for (let i = 0; i < sessions.length; i++) {
        const s = sessions[i];
        const v = primaryVariant(s);
        const folder = `participants/${slug(s.participant_name)}-${s.session_id}`;
        bar.textContent = `Building ZIP (${i + 1}/${sessions.length}): packaging ${s.participant_name}…`;
        entries.push({ name: `${folder}/report.txt`, data: participantReportTxt(s) });
        entries.push({ name: `${folder}/report.json`, data: JSON.stringify(s, null, 2) });
        const replay = buildReplayData(s, v);
        if (replay.path.length || replay.clicks.length) {
          const png = await renderHeatmapPngBytes(s, v, replay);
          entries.push({ name: `${folder}/heatmap.png`, data: png });
          const webm = await renderReplayWebmBytes(s, v, replay, (p) => {
            bar.textContent = `Building ZIP (${i + 1}/${sessions.length}): recording video for ${s.participant_name} (${p}%)…`;
          });
          if (webm) entries.push({ name: `${folder}/mouse-replay.webm`, data: webm });
        }
      }
      bar.textContent = 'Finalizing ZIP download…';
      downloadBlob(filename, window.CUZip.create(entries));
      bar.textContent = `ZIP downloaded (${sessions.length} participant${sessions.length === 1 ? '' : 's'} with reports, heatmaps, and videos).`;
      setTimeout(() => { if (!ui.zipping) bar.hidden = true; }, 4500);
    } finally {
      ui.zipping = false;
    }
  }

  /* ---------- header actions & clear ---------- */
  $('#dl-zip').onclick = () => {
    const shown = filteredSessions();
    const tag = ui.filter === 'all' ? 'all' : ui.filter === 'subject' ? 'type1' : 'type2';
    exportZip(shown, `usability-results-${tag}-${new Date().toISOString().slice(0, 10)}.zip`);
  };
  $('#dl-pdf').onclick = () => {
    const prev = document.title;
    const who = ui.person && data?.sessions.find((s) => s.session_id === ui.person);
    document.title = who ? `${slug(who.participant_name)}-usability-report` : `usability-results-${new Date().toISOString().slice(0, 10)}`;
    window.print();
    setTimeout(() => { document.title = prev; }, 500);
  };
  $('#del').oninput = () => { $('.clear button').disabled = $('#del').value !== 'DELETE'; };
  $('.clear').onsubmit = async (ev) => {
    ev.preventDefault();
    try { const r = await api('/api/results/clear', 'POST', { confirm: $('#del').value }); $('#del').value = ''; $('.clear button').disabled = true; ui.person = null; await load(); $('#del-status').textContent = `${r.removed} session${r.removed === 1 ? '' : 's'} deleted.`; } catch (e) { $('#del-status').textContent = e.message; }
  };

  const imp = $('#import-json');
  if (imp) imp.onchange = async () => {
    const st = $('#import-status');
    const file = imp.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const sessions = Array.isArray(parsed) ? parsed : (parsed.sessions || []);
      const r = await api('/api/results/import', 'POST', { sessions });
      st.textContent = `Imported ${r.added} new session${r.added === 1 ? '' : 's'} (${r.total} total).`;
      await load();
    } catch (e) { st.textContent = `Import failed: ${e.message}`; }
    imp.value = '';
  };

  load().catch(() => { $('#offline').hidden = false; });
})();
