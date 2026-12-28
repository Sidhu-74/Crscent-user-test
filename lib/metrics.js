'use strict';
/*
 * Turns stored events into metrics.
 * "observed" values are counted straight from events or typed in by a person.
 * "inferred" values are interpretations of those counts and are labelled as such everywhere.
 */
const VARIANTS = ['subject', 'level'];
const DONE = new Set(['success', 'difficulty']);
const ms = (t) => new Date(t).getTime();
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const stat = (list) => {
  const v = list.filter((x) => x !== null && x !== undefined && Number.isFinite(x));
  return { value: mean(v), n: v.length };
};
const rate = (hits, n) => ({ value: n ? hits / n : null, n, count: hits });

function sortEvents(events) {
  return [...events].sort((a, b) => ms(a.ts) - ms(b.ts) || (a.seq || 0) - (b.seq || 0));
}

function hitsTarget(ev, target, byId) {
  const d = ev.data || {};
  if (target.type === 'programme') return ev.type === 'programme_selected' && target.programme_ids.includes(d.programme_id);
  if (target.type === 'section') return ev.type === 'section_opened' && d.section === target.section;
  if (target.type === 'results_for_subject') {
    if (ev.type === 'results_viewed') return d.subject === target.subject && d.count > 0;
    return ev.type === 'programme_selected' && byId.get(d.programme_id)?.subject === target.subject;
  }
  return false;
}

/** First choices that can lead to the target, for either starting point. */
function validFirstChoices(target, variant, byId) {
  if (target.type === 'programme') return new Set(target.programme_ids.map((id) => byId.get(id)?.[variant]));
  if (target.type === 'results_for_subject') {
    return new Set([...byId.values()].filter((p) => p.subject === target.subject).map((p) => p[variant]));
  }
  return null;
}

function taskMetrics(session, variant, task, study, now) {
  const rec = session.variants[variant].tasks[task.id];
  if (!rec || !rec.started_at) return null;
  const byId = study.byId;
  const all = sortEvents(session.events.filter((e) => e.variant === variant && e.task === task.id));
  const last = Math.max(1, ...all.map((e) => e.attempt || 1));
  const evs = all.filter((e) => (e.attempt || 1) === last);
  const of = (type) => evs.filter((e) => e.type === type);
  const start = of('task_started')[0];
  const fin = of('task_finished')[0];
  const t0 = start ? ms(start.ts) : null;
  const since = (e) => (e && t0 !== null ? Math.max(0, ms(e.ts) - t0) : null);

  const clicks = of('click');
  const misses = clicks.filter((e) => e.data?.miss);
  const inactive = of('unavailable_link');
  const cats = of('category_selected');
  const filters = of('filter_changed');
  const progs = of('programme_selected');
  const backs = of('back_navigation');
  const ignore = new Set(task.ignore_as_friction || []);
  const backtracks = backs.filter((e) => !(ignore.has('back_from_detail') && e.data?.from === 'detail'));

  const seen = new Map();
  for (const e of [...cats, ...filters, ...progs]) {
    const k = `${e.type}:${e.data?.value ?? e.data?.programme_id}`;
    seen.set(k, (seen.get(k) || 0) + 1);
  }
  const repeated = [...seen.values()].reduce((s, n) => s + (n - 1), 0);
  let categoryChanges = 0;
  cats.forEach((e, i) => { if (i && e.data?.value !== cats[i - 1].data?.value) categoryChanges++; });

  const firstPick = evs.find((e) => ['category_selected', 'filter_changed', 'programme_selected', 'section_opened'].includes(e.type));
  const hit = evs.find((e) => hitsTarget(e, task.target, byId));
  const finished = !!fin;
  const gaveUp = fin?.data?.how === 'gave_up';
  const lastActivity = ms(session.updated_at);
  const stale = now - lastActivity > study.analysis.inactive_after_minutes * 60000 || !!session.left_at;
  const leftUnfinished = !finished && stale;
  const completed = DONE.has(rec.outcome);

  // Clicks that are reasonable for this task are not treated as friction.
  const exempt = clicks.filter((e) => {
    const el = e.data?.element || '';
    return (ignore.has('section') && el.startsWith('section:'))
      || (ignore.has('programme') && el.startsWith('programme:'))
      || (ignore.has('back_from_detail') && el === 'back' && e.data?.screen === 'detail');
  }).length;
  // Narrowing a list once is sensible use, not friction. Without this, the prototype with longer lists would be penalised.
  const filterClicks = clicks.filter((e) => e.data?.element?.startsWith('filter:') && !e.data.miss).length;
  const freeFilters = Math.min(filterClicks, task.free_filters?.[variant] ?? 0);
  const minClicks = task.min_clicks[variant] ?? 0;
  const unnecessary = finished && completed ? Math.max(0, clicks.length - exempt - freeFilters - minClicks) : null;

  const valid = validFirstChoices(task.target, variant, byId);
  const firstCat = cats[0]?.data?.value ?? null;
  const firstOff = !!(valid && firstCat && !valid.has(firstCat));

  let hidden = 0; let hiddenAt = null;
  for (const e of evs) {
    if (e.type === 'page_hidden') hiddenAt = ms(e.ts);
    if (e.type === 'page_visible' && hiddenAt) { hidden += ms(e.ts) - hiddenAt; hiddenAt = null; }
  }

  const flags = [];
  if (last > 1) flags.push('Interrupted and resumed. Time covers the last attempt only and is left out of averages.');
  if (finished && !rec.outcome) flags.push('Outcome not marked by the researcher.');
  if (leftUnfinished) flags.push('Task was started but never finished.');
  if (hidden > 5000) flags.push(`Page was hidden for ${Math.round(hidden / 1000)} s during this task.`);
  if (completed && !hit) flags.push('Marked complete, but the system did not detect the expected destination.');
  if (rec.outcome === 'fail' && hit) flags.push('Marked not completed, but the system detected the expected destination.');

  return {
    task: task.id,
    variant,
    observed: {
      outcome: rec.outcome || null,
      independent: rec.independent || null,
      note: rec.note || '',
      finished, gave_up: gaveUp,
      duration_ms: finished ? since(fin) : null,
      hidden_ms: hidden,
      time_to_first_selection_ms: since(firstPick),
      clicks: clicks.length,
      clicks_without_effect: misses.length + inactive.length,
      back_navigations: backs.length,
      filter_changes: filters.length,
      repeated_selections: repeated,
      hover_ms: of('hover').reduce((s, e) => s + (e.data?.ms || 0), 0),
      attempts: last,
      restarts: of('task_restarted').length + (last - 1),
      first_category: firstCat,
      final_destination: fin?.data?.destination || null
    },
    inferred: {
      target_reached: !!hit,
      time_to_target_ms: since(hit),
      backtracks: backtracks.length,
      unnecessary_clicks: unnecessary,
      category_changes: categoryChanges,
      first_choice_off_route: firstOff,
      abandoned: gaveUp || leftUnfinished
    },
    time_usable: finished && last === 1,
    closed: finished || leftUnfinished,
    flags
  };
}

function sessionMetrics(session, study, now) {
  const out = { subject: {}, level: {} };
  for (const v of VARIANTS) for (const t of study.tasks) {
    const m = taskMetrics(session, v, t, study, now);
    if (m) out[v][t.id] = m;
  }
  return out;
}

/** Sessions x variants to include for a given scope. */
function inScope(session, variant, scope) {
  if (scope === 'completed') return session.status === 'completed';
  if (scope === 'first') return session.test_order[0] === variant;
  return true;
}

function aggregate(rows) {
  const marked = rows.filter((r) => r.observed.outcome);
  const closed = rows.filter((r) => r.closed);
  const finished = rows.filter((r) => r.observed.finished);
  const completed = marked.filter((r) => DONE.has(r.observed.outcome));
  const indep = rows.filter((r) => ['yes', 'no'].includes(r.observed.independent));
  return {
    completion: rate(completed.length, marked.length),
    clean_completion: rate(marked.filter((r) => r.observed.outcome === 'success').length, marked.length),
    failure: rate(marked.filter((r) => r.observed.outcome === 'fail').length, marked.length),
    independent: rate(indep.filter((r) => r.observed.independent === 'yes').length, indep.length),
    time: stat(completed.filter((r) => r.time_usable).map((r) => r.observed.duration_ms)),
    first_selection: stat(finished.filter((r) => r.time_usable).map((r) => r.observed.time_to_first_selection_ms)),
    backtracks: stat(finished.map((r) => r.inferred.backtracks)),
    unnecessary: stat(completed.map((r) => r.inferred.unnecessary_clicks)),
    category_changes: stat(finished.map((r) => r.inferred.category_changes)),
    abandonment: rate(closed.filter((r) => r.inferred.abandoned).length, closed.length),
    restarted: rate(rows.filter((r) => r.observed.restarts > 0).length, rows.length),
    unmarked: finished.length - marked.filter((r) => r.observed.finished).length,
    attempted: rows.length
  };
}

function difficulties(rows, study, variant) {
  const n = rows.length;
  if (!n) return [];
  const label = (id) => (variant === 'subject' ? study.subjectLabel : study.levelLabel).get(id) || id;
  const out = [];
  const add = (test, text) => { const c = rows.filter(test).length; if (c) out.push({ text, count: c, n }); };
  const off = {};
  rows.filter((r) => r.inferred.first_choice_off_route).forEach((r) => { off[r.observed.first_category] = (off[r.observed.first_category] || 0) + 1; });
  for (const [k, c] of Object.entries(off)) out.push({ text: `First chose “${label(k)}”, which does not contain the target`, count: c, n });
  add((r) => r.inferred.backtracks > 0, 'Went back at least once');
  add((r) => r.inferred.category_changes > 0, `Changed ${variant === 'subject' ? 'subject' : 'level'} after the first choice`);
  add((r) => r.observed.clicks_without_effect > 0, 'Clicked something that had no effect');
  add((r) => r.observed.gave_up, 'Said they could not find it');
  add((r) => r.observed.finished && !r.inferred.target_reached, 'Finished without reaching the expected destination');
  return out.sort((a, b) => b.count - a.count).slice(0, 4);
}

/** Within-participant comparison on completed sessions only. Differences are subject minus level. */
function conclusion(sessions, metrics, study) {
  const cfg = study.analysis;
  const done = sessions.filter((s) => s.status === 'completed');
  const perOrder = { subject: 0, level: 0 };
  done.forEach((s) => perOrder[s.test_order[0]]++);

  const pair = (fn, lowerIsBetter, margin, relative) => {
    const pairs = [];
    for (const s of done) {
      const p = fn(s, metrics.get(s.session_id));
      if (p && p.every((x) => x !== null && Number.isFinite(x))) pairs.push(p);
    }
    const n = pairs.length;
    const subject = mean(pairs.map((p) => p[0])); const level = mean(pairs.map((p) => p[1]));
    if (!n) return { n, subject, level, lead: null };
    const diff = subject - level;
    const size = relative ? Math.abs(diff) / (((subject + level) / 2) || 1) : Math.abs(diff);
    const better = (diff > 0) !== lowerIsBetter ? 'subject' : 'level';
    const toward = pairs.filter((p) => (p[0] !== p[1]) && (((p[0] > p[1]) !== lowerIsBetter ? 'subject' : 'level') === better)).length;
    const untied = pairs.filter((p) => p[0] !== p[1]).length;
    const lead = diff !== 0 && size >= margin && toward / untied >= cfg.min_share_same_direction ? better : 'none';
    return { n, subject, level, lead, toward: diff === 0 ? 0 : toward };
  };
  const rowsOf = (m, v) => Object.values(m[v]);
  const both = (f) => (s, m) => [f(rowsOf(m, 'subject'), s, 'subject'), f(rowsOf(m, 'level'), s, 'level')];

  const completion = pair(both((r) => {
    const k = r.filter((x) => x.observed.outcome);
    return k.length ? k.filter((x) => DONE.has(x.observed.outcome)).length / k.length : null;
  }), false, cfg.margins.completion_rate);
  // Friction uses only tasks completed in both prototypes, so one variant is not compared on easier tasks.
  const shared = (m, test) => study.tasks.filter((t) => m.subject[t.id] && m.level[t.id] && test(m.subject[t.id]) && test(m.level[t.id]));
  const friction = pair((s, m) => {
    const ts = shared(m, (x) => x.inferred.unnecessary_clicks !== null);
    return ['subject', 'level'].map((v) => mean(ts.map((t) => m[v][t.id].inferred.unnecessary_clicks)));
  }, true, cfg.margins.friction_per_task);
  const discovery = pair((s, m) => {
    const ts = shared(m, (x) => x.time_usable && x.inferred.target_reached).filter((t) => t.discovery);
    return ['subject', 'level'].map((v) => mean(ts.map((t) => m[v][t.id].inferred.time_to_target_ms)));
  }, true, cfg.margins.discovery_time_ratio, true);
  const confidence = pair((s) => ['subject', 'level'].map((v) => s.variants[v].confidence ?? null), false, cfg.margins.confidence);

  const signals = { completion, friction, discovery, confidence };
  const enough = done.length >= cfg.min_completed_sessions && Math.min(perOrder.subject, perOrder.level) >= cfg.min_completed_per_order;
  let recommendation = null;
  if (enough) {
    const count = (v) => Object.values(signals).filter((x) => x.lead === v).length;
    const pick = VARIANTS.find((v) => {
      const other = v === 'subject' ? 'level' : 'subject';
      return count(v) >= cfg.leads_needed && completion.lead !== other;
    });
    recommendation = { result: pick || 'inconclusive', leads: { subject: count('subject'), level: count('level') } };
  }
  const problems = {};
  for (const v of VARIANTS) {
    problems[v] = study.tasks.map((t) => {
      const r = done.map((s) => metrics.get(s.session_id)[v][t.id]).filter(Boolean);
      const bad = r.filter((x) => ['fail', 'difficulty'].includes(x.observed.outcome) || x.inferred.abandoned).length;
      return { task: t.id, count: bad, n: r.length };
    }).filter((x) => x.count > 0).sort((a, b) => b.count - a.count);
  }
  return {
    signals, problems, recommendation, enough,
    completed: done.length, per_order: perOrder,
    required: { completed: cfg.min_completed_sessions, per_order: cfg.min_completed_per_order, leads: cfg.leads_needed },
    margins: cfg.margins
  };
}

function report(sessions, study, scope = 'all', now = Date.now()) {
  const metrics = new Map(sessions.map((s) => [s.session_id, sessionMetrics(s, study, now)]));
  const rows = (v, tid) => sessions.filter((s) => inScope(s, v, scope))
    .flatMap((s) => Object.values(metrics.get(s.session_id)[v]).filter((m) => !tid || m.task === tid));
  const every = VARIANTS.flatMap((v) => rows(v));
  const comparison = {}; const tasks = {};
  for (const v of VARIANTS) {
    comparison[v] = aggregate(rows(v));
    const inS = sessions.filter((s) => inScope(s, v, scope));
    comparison[v].confidence = stat(inS.map((s) => s.variants[v].confidence ?? null));
    comparison[v].participants = inS.filter((s) => s.variants[v].started_at).length;
  }
  for (const t of study.tasks) {
    tasks[t.id] = {};
    for (const v of VARIANTS) {
      const r = rows(v, t.id);
      tasks[t.id][v] = { ...aggregate(r), difficulties: difficulties(r, study, v) };
    }
  }
  const people = new Set(sessions.map((s) => (s.participant_id ? `id:${s.participant_id.toLowerCase()}` : s.session_id)));
  return {
    scope,
    summary: {
      participants: people.size,
      sessions: sessions.length,
      completed: sessions.filter((s) => s.status === 'completed').length,
      incomplete: sessions.filter((s) => s.status !== 'completed').length,
      attempted: every.length,
      completion: aggregate(every).completion,
      unmarked: comparison.subject.unmarked + comparison.level.unmarked,
      orders: { subject: sessions.filter((s) => s.test_order[0] === 'subject').length, level: sessions.filter((s) => s.test_order[0] === 'level').length }
    },
    comparison, tasks,
    conclusion: conclusion(sessions, metrics, study),
    sessions: sessions.map((s) => ({ ...s, events: sortEvents(s.events), metrics: metrics.get(s.session_id) }))
  };
}

module.exports = { report, sessionMetrics, sortEvents, VARIANTS };
