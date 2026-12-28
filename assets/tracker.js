'use strict';
/*
 * Event queue. Events wait in localStorage until the server confirms them,
 * so a reload or a dropped connection does not lose any. The server ignores repeats by event id.
 * Never records: typed text, clipboard, page contents, or raw pointer paths.
 */
window.Tracker = (() => {
  let sid = null; let queue = []; let seq = 0; let context = {}; let busy = null; let timer = null; let failing = false;
  let onStatus = () => {}; let onGone = () => {};
  const key = () => `cu-queue:${sid}`;
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''));
  const persist = () => { try { queue.length ? localStorage.setItem(key(), JSON.stringify(queue)) : localStorage.removeItem(key()); } catch { /* storage unavailable: memory only */ } };

  function open(id, handlers = {}) {
    sid = id; onStatus = handlers.onStatus || onStatus; onGone = handlers.onGone || onGone;
    try { queue = JSON.parse(localStorage.getItem(key())) || []; } catch { queue = []; }
  }
  function track(type, data = {}) {
    if (!sid) return;
    queue.push({ id: uid(), seq: seq++, ts: new Date().toISOString(), type, ...context, data });
    persist();
    clearTimeout(timer);
    timer = setTimeout(flush, 1200);
  }
  async function send() {
    while (queue.length) {
      const batch = queue.slice(0, 100);
      const res = await fetch(`/api/sessions/${sid}/events`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: batch }) });
      if (res.status === 404) { queue = []; persist(); sid = null; onGone(); return; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const sent = new Set(batch.map((e) => e.id));
      queue = queue.filter((e) => !sent.has(e.id));
      persist();
    }
  }
  /** Resolves true when everything is stored on the server. */
  function flush() {
    clearTimeout(timer);
    if (!sid) return Promise.resolve(false);
    if (busy) return busy.then(() => (queue.length ? flush() : true));
    busy = send().then(() => { failing = false; onStatus(true); return true; }, () => {
      failing = true; onStatus(false);
      timer = setTimeout(flush, 4000);
      return false;
    }).finally(() => { busy = null; });
    return busy.then((ok) => ok);
  }
  /** Last chance when the page closes. The queue stays in storage in case this does not arrive. */
  function flushOnExit() {
    if (sid && queue.length) {
      const body = JSON.stringify({ events: queue.slice(0, 100) });
      if (body.length < 60000) navigator.sendBeacon(`/api/sessions/${sid}/events`, new Blob([body], { type: 'application/json' }));
    }
  }
  return { open, track, flush, flushOnExit, uid, setContext: (c) => { context = c; }, isFailing: () => failing };
})();
