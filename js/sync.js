// Sync layer. Every action is written to a per-device outbox first, then pushed to the
// shared log when the device is "online". v1 backend = the browser itself:
//   outbox  -> localStorage  sr.outbox.<deviceId>
//   shared  -> localStorage  sr.log           (stands in for the server)
//   notify  -> BroadcastChannel 'swiftroute' + 'storage' events (other tabs update live)
// To swap in a real free backend (Supabase, Firebase, a Cloudflare Worker + KV, a Google
// Sheet), implement the same interface: enqueue / flush / all / subscribe / pending.

const LOG_KEY = 'sr.log';
const chan = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('swiftroute') : null;

export function read(key, dflt) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : dflt; } catch { return dflt; }
}
export function write(key, v) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { console.warn('storage full?', e); }
}
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// The pretend server. Replace these three functions to use a real backend.
const LocalServer = {
  push(events) { const log = read(LOG_KEY, []); const have = new Set(log.map(e => e.id));
    // 'received' = simulated time the office got it; 'at' = when the driver did it
    for (const e of events) if (!have.has(e.id)) log.push({ ...e, synced_real: Date.now(), received: Math.max(e.at ?? 0, Clock.now()) });
    write(LOG_KEY, log); chan?.postMessage({ kind: 'log' }); return Promise.resolve(true); },
  pull() { return Promise.resolve(read(LOG_KEY, [])); },
  reset() { for (const k of Object.keys(localStorage)) if (k.startsWith('sr.')) localStorage.removeItem(k); chan?.postMessage({ kind: 'reset' }); },
};

export function createSync(deviceId, server = LocalServer) {
  const outKey = 'sr.outbox.' + deviceId;
  const offKey = 'sr.offline.' + deviceId;
  const listeners = new Set();
  let flushing = false;
  let lastSynced = read('sr.lastsync.' + deviceId, null);

  const api = {
    deviceId,
    isOnline: () => navigator.onLine && !read(offKey, false),
    forcedOffline: () => read(offKey, false),
    setForcedOffline(v) { write(offKey, !!v); emit(); if (!v) api.flush(); },
    outbox: () => read(outKey, []),
    pending: () => read(outKey, []).length,
    lastSynced: () => lastSynced,
    enqueue(ev) {
      const e = { id: uid(), device: deviceId, created_real: Date.now(), ...ev };
      write(outKey, [...read(outKey, []), e]);
      emit();
      api.flush();
      return e;
    },
    async flush() {
      if (flushing || !api.isOnline()) return false;
      const box = read(outKey, []);
      if (!box.length) return true;
      flushing = true;
      try {
        await server.push(box);
        // remove only what we pushed (more may have been queued meanwhile)
        const sent = new Set(box.map(e => e.id));
        write(outKey, read(outKey, []).filter(e => !sent.has(e.id)));
        lastSynced = Clock.now(); write('sr.lastsync.' + deviceId, lastSynced);
      } finally { flushing = false; emit(); }
      if (read(outKey, []).length) return api.flush(); // more arrived while pushing
      return true;
    },
    all: () => read(LOG_KEY, []),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    reset: () => server.reset(),
  };
  function emit() { for (const fn of listeners) fn(); }

  chan && (chan.onmessage = () => emit());
  window.addEventListener('storage', e => { if (!e.key || e.key.startsWith('sr.')) emit(); });
  window.addEventListener('online', () => { emit(); api.flush(); });
  window.addEventListener('offline', emit);
  setInterval(() => api.flush(), 5000); // retry loop, like a background sync
  return api;
}

// Shared day clock for the replay. Starts paused at 06:30 (hub opens) on Thu 26 Nov 2026.
// Play / Pause / Step / speed are shared across tabs through localStorage.
export const DAY_START = 6 * 60 + 30, DAY_END = 19 * 60 + 30;
export const Clock = {
  state() { return read('sr.clock', { t: DAY_START, a: Date.now(), playing: false, speed: 10 }); },
  exact() {
    const s = this.state();
    return s.playing ? Math.min(DAY_END, s.t + (Date.now() - s.a) / 60000 * s.speed) : s.t;
  },
  now() { return Math.floor(this.exact()); },
  set(patch) { const t = this.exact(); write('sr.clock', { ...this.state(), t, a: Date.now(), ...patch }); chan?.postMessage({ kind: 'clock' }); },
  play() { if (this.exact() >= DAY_END) this.set({ t: DAY_START }); this.set({ playing: true }); },
  pause() { this.set({ playing: false }); },
  speed(x) { this.set({ speed: x }); },
  jump(t) { this.set({ t: Math.max(DAY_START, Math.min(DAY_END, t)) }); },
  skip(min) { this.jump(Math.floor(this.exact()) + min); },
};
