// Shared state for the views: the day file, UI state, the sync instance, helpers.
import { createSync, Clock, read } from './sync.js?v=14';
import { derive, fmt } from './state.js?v=14';

export const ctx = { day: null, report: null, known: null, driverById: new Map(), sync: null, syncKey: null, render: () => {} };

export const ui = {
  failOpen: null, lateOpen: null, probOpen: null, draft: '', channel: 'whatsapp', city: 'all', showAll: false,
  reassignOpen: null, custChat: {}, custAction: {}, flashKeys: new Set(), seenKeys: null,
  pf: { q: '', date: 'today', stage: '', city: '', driver: '', merchant: '', zone: '', page: 0 }, sel: new Set(),
  zoneCity: 'all', zoneDate: 'today', upload: null, manual: null, capture: 30,
};

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const dLabel = id => ctx.driverById.get(id)?.label || (id ? id : '–');
export const money = (x, dp = 0) => '£' + Number(x).toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp });
export const pct = (x, dp = 0) => (x * 100).toFixed(dp) + '%';
export const RISK_LABEL = { address_vague: 'Vague address', address_wrong_postcode: 'Wrong postcode', cod: 'Cash on delivery', prev_failed: 'Failed recently' };
export const trackLink = s => `${location.origin}${location.pathname}#/t/${s.ref}`;
export { fmt };

export function syncFor(deviceId) {
  if (ctx.syncKey !== deviceId) { ctx.sync = createSync(deviceId); ctx.syncKey = deviceId; ctx.sync.subscribe(() => ctx.render()); }
  return ctx.sync;
}

// derive is ~10 ms; cache it per (sim minute, log size, outbox size, setting)
let cache = { key: null, st: null };
export function stateNow() {
  const s = ctx.sync, now = Clock.now(), log = s.all(), box = s.outbox();
  const autolink = read('sr.autolink', true), cleared = read('sr.cleared', false);
  const key = [now, log.length, box.length, autolink, cleared, ctx.syncKey].join('|');
  if (cache.key !== key) cache = { key, st: derive(ctx.day, log, now, box, { known: ctx.known, autolink, cleared, ab: ctx.ab }) };
  return cache.st;
}
export function emit(ev) { return ctx.sync.enqueue({ at: Clock.now(), ...ev }); }

export const isToday = p => p.date === ctx.day.date;
export const dateLabel = d => d === ctx.day.date ? 'Today' : d === ctx.day.tomorrow ? 'Tomorrow' : d;
