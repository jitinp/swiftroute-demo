// Derive the live picture at sim time `now` from: the day file (data/day.json) + the event log.
// Pure function, no DOM. Every screen (parcels, issues, driver, customer, impact) reads it.
//
// Each parcel has one timeline. Its entries come from three places:
//   data      what the CSVs say happened (intake, manual route build, hub scan, load, outcome);
//             outcomes after 13:15 are projected by the build script
//   system    what this app does by itself (address check, zone auto-assign, confirm links,
//             simulated customer replies, end-of-day sweep)
//   log       what people did in the app (drivers, dispatchers, customers)
import { parseDriverMessage, parseCustomerMessage } from './parser.js?v=13';
import { h01, pickDriver, defaultWindow, checkAddress, dropFor, PROP_LABEL, classifyAddress } from './rules.js?v=13';

export const QUIET_MIN = 30;        // flag a driver who hasn't synced for this long
export const MIN_PER_STOP = 8;      // rough minutes per stop for capacity summaries (data: ~7-9)
// Per stop: drive between stops (deliveries.csv mean travel 3.9 min) + time at the door by
// place type (data/address_book.json: house 3.4, flat 5-8 by floor/lift, office 5.6).
export const SWEEP_AT = 19 * 60;    // end-of-day: failed drops rebooked or returned
export const LINK_FROM = 7 * 60;    // customers aren't texted before 07:00
// Latest sensible finish: 90% of shifts in driver_shifts.csv (Jun-Nov) end by 17:20.
// Past this a stop is pushed on (another van, or tomorrow) instead of paying overtime.
export const SHIFT_END = 17 * 60 + 30;
export const HANDOVER_MIN = 45;     // meet another van and swap parcels
const VANS_OUT = 8 * 60 + 40, HUB_SCAN = 7 * 60 + 30;
// Assumptions (no data for these): shown on screen wherever they are used
export const ASSUME = { response_rate: 0.45, hold_rate: 0.7 };

const NOT_IN = new Set(['customer_not_in', 'no_answer_on_phone', 'no_answer']);
export const STAGES = {
  received: 'Received', needs_fix: 'Address needs fix', checked: 'Address checked', assigned: 'Assigned',
  at_hub: 'At hub', out_for_delivery: 'Out for delivery', delivered: 'Delivered', failed: 'Failed',
  rebooked: 'Rebooked', returned: 'Returned to sender', on_hold: 'On hold', cancelled: 'Cancelled',
};

// Today's real driver messages arrive at their *received* time (sent + queued offline);
// today's real customer messages arrive when sent and go through the auto-reply rules.
export function seedEvents(day) {
  const out = [];
  for (const m of day.driver_messages) {
    out.push({ id: 'seed-' + m.id, type: 'driver_message', source: m.channel, actor: m.driver, driver: m.driver,
      text: m.text, parsed: parseDriverMessage(m.text).events, at: m.sent, received: m.received, seed: true });
  }
  for (const q of day.customer_enquiries) {
    const p = parseCustomerMessage(q.text);
    out.push({ id: 'seed-' + q.id, type: 'customer_enquiry', source: 'customer', channel: q.channel, delivery_id: q.delivery,
      text: q.text, intent: p.intent, needs_human: p.needs_human, at: q.at, received: q.at, seed: true, handling_minutes: q.handling_minutes });
  }
  return out;
}

export function derive(day, logEvents, now, extraLocal = [], opts = {}) {
  const T = day.date, TM = day.tomorrow;
  const DATES = { tomorrow: TM, Saturday: '2026-11-28', Monday: '2026-11-30' };
  const autolink = opts.autolink !== false;
  const drivers = new Map(day.drivers.map(d => [d.id, { ...d, lastSeen: null, lastStop: null, lateMin: 0,
    vehicleDown: null, messages: [], cash: 0 }]));
  const label = id => drivers.get(id)?.label || id || '–';
  const parcels = new Map(), byRef = new Map();
  const overrides = new Map(), counts = new Map(), off = new Set();
  const resolved = new Set();
  const exceptions = [], admin = [], log = [];
  const stats = { avoided: [], autoAnswered: 0, autoMinutes: 0, humanEnquiries: 0, links: 0, responses: 0,
    fixesApp: 0, fixesData: 0, autoAssigned: 0, rebookedEOD: 0, returned: 0, customerActions: 0, dispatcherActions: 0 };

  const cleared = !!opts.cleared;  // "Clear all data": start from an empty day, only uploads
  const all = [...(cleared ? [] : seedEvents(day)), ...logEvents, ...extraLocal].filter(e => (e.received ?? e.at) <= now);

  const AB = opts.ab, TRAVEL = AB?.travel_mean ?? 3.9;
  const stopMin = p => TRAVEL + (p.dropMin ?? 4.7);
  // place type: the data's own for demo parcels; uploads carry theirs (older uploads saved
  // before the classifier existed are classified here)
  const place = p => p.propLabel ? {} : p.property && p.property !== 'unknown' && AB?.drop[p.property] != null
    ? { dropMin: dropFor(p.property, p.floor, AB), propLabel: PROP_LABEL[p.property] + (p.floor > 0 ? `, floor ${p.floor}` : '') }
    : (c => ({ property: c.type, floor: c.floor ?? 0, dropMin: c.dropMin, propLabel: c.label, propWhy: c.why }))(classifyAddress(p.address, p.postcode, AB));
  const fresh = (p, extra = {}) => ({ ...p, ...place(p), risk: [...(p.risk || [])], events: [], customer: {}, notes: [], timeline: [],
    flagged: p.aq !== 'good', fixed: null, visible: false, origDate: p.date, dataDriver: p.driver ?? null, driver: null,
    seq: p.seq ?? null, status: p.date === T ? 'pending' : 'planned', links: [], ...extra });
  // The rota is a plan setting: a day off set before the vans leave (or any change for
  // tomorrow) counts from the start of the day, so ticking a driver off and on again
  // re-plans everything from the current rota. Changes after 08:40 apply from that moment.
  const isRota = e => e.type === 'driver_off' && (e.date !== T || (e.received ?? e.at) < VANS_OUT);
  for (const e of all) if (isRota(e)) { const k = e.date + '|' + e.driver; if (e.on) off.add(k); else off.delete(k); }
  if (!cleared) for (const p of day.parcels) { const q = fresh(p, { fromData: true }); parcels.set(q.id, q); byRef.set(q.ref, q.id); }
  for (const e of all) if (e.type === 'orders_received') for (const o of e.orders) {
    const q = fresh({ ...o, received: e.received ?? e.at }, { fromData: false, uploadedBy: e.source, batch: e.batch });
    parcels.set(q.id, q); byRef.set(q.ref, q.id);
  }
  const target = id => id && (parcels.get(id) || parcels.get(byRef.get(String(id).toUpperCase())));

  // ---------- timeline items
  const items = [];
  for (const p of parcels.values()) {
    items.push({ t: p.received, o: 0, k: 'recv', p });
    if (p.fromData && p.date === T) {
      if (p.fixed_at != null) items.push({ t: p.fixed_at, o: 1, k: 'datafix', p });
      items.push({ t: p.assigned, o: 2, k: 'release', p });
      if (p.scan != null) items.push({ t: p.scan, o: 3, k: 'scan', p });
      if (p.load != null) items.push({ t: p.load, o: 4, k: 'load', p });
      items.push({ t: p.done_at, o: 5, k: 'outcome', p });
    }
    if (autolink) {
      const kinds = [];
      if (p.aq !== 'good' && !p.checkSent && !p.noAutoText) kinds.push('address');   // a draft that sent the check itself, or chose not to
      if ((p.risk.includes('cod') || p.risk.includes('prev_failed')) && !p.noAutoText) kinds.push('presence');
      for (const kind of kinds) {
        const lt = p.received >= 20 * 60 ? 31 * 60 : Math.max(p.received + 2, LINK_FROM);
        addLink(p, kind, lt, 'auto');
      }
    }
  }
  for (const e of all) {
    if (e.type === 'send_link') for (const id of e.delivery_ids || []) { const p = target(id); if (p) addLink(p, e.kind, e.received ?? e.at, 'dispatcher'); }
    items.push({ t: e.received ?? e.at, o: 6, k: 'ev', e });
  }
  items.push({ t: SWEEP_AT, o: 9, k: 'sweep' });
  // orders added in the app for today go through the same day: hub scan, vans out, attempt
  items.push({ t: HUB_SCAN, o: 3, k: 'simscan' }, { t: VANS_OUT, o: 4, k: 'vansout' });
  function addLink(p, kind, t, by) {
    items.push({ t, o: 7, k: 'link', p, kind, by });
    if (h01(p.id, kind, 'resp') < ASSUME.response_rate) items.push({ t: t + 10 + Math.floor(h01(p.id, kind, 'when') * 110), o: 8, k: 'resp', p, kind });
  }
  const run = items.filter(i => i.t != null && i.t <= now).sort((a, b) => a.t - b.t || a.o - b.o);

  // ---------- helpers
  const tl = (p, t, who, text, cls = '') => p.timeline.push({ t, who, text, cls });
  const cnt = (date, id, d) => { if (id) counts.set(date + '|' + id, (counts.get(date + '|' + id) || 0) + d); };
  const setDriver = (p, id) => { cnt(p.date, p.driver, -1); p.driver = id; cnt(p.date, id, +1); };
  const isDone = q => ['delivered', 'failed', 'returned', 'cancelled'].includes(q.status);
  const openMin = id => { let m = 0; for (const q of parcels.values()) if (q.visible && q.date === T && q.driver === id && !isDone(q) && !q.held) m += stopMin(q); return m; };
  // why a driver can't take one more parcel for p's date (null = available)
  const unavailFor = (p, t) => d => {
    if (off.has(p.date + '|' + d.id)) return 'is off' + (p.date === T ? ' today' : ' that day');
    if (p.date !== T) return null;
    const vd = d.vehicleDown; if (vd && vd.at + vd.minutes > t) return 'has a van problem';
    if (Math.max(t, VANS_OUT) + d.lateMin + openMin(d.id) + stopMin(p) > SHIFT_END) return `has no time left before ${fmt(SHIFT_END)}`;
    return null;
  };
  const autoAssign = (p, t, prefix = 'Auto-assigned') => {
    const r = pickDriver(p, day, drivers, overrides, counts, unavailFor(p, t));
    // nobody working today has room (time or capacity): roll it to tomorrow, first on the route
    if (r.full && p.date === T && p.loadAt == null && !p.noRoll) {
      p.noRoll = true; p.rolled = true; p.priority = true; stats.rolled = (stats.rolled || 0) + 1;
      tl(p, t, 'system', `No room today: ${r.why.replace(/, so .*$/, '')} and every other ${p.city} driver working today is full or out of time`, 'warn');
      applyDate(p, TM, t, 'system', 'Moved to tomorrow, first on the route');
      tl(p, t, 'system', 'Text sent to customer: "sorry, we can\'t deliver today: coming tomorrow, first on the route. Reply to pick another day" (simulated SMS)');
      return;
    }
    setDriver(p, r.driver); p.seq = null; p.assignedAt = t; p.assignRule = r.why;
    tl(p, t, 'system', `${prefix} to ${label(r.driver)} by the zone rule: ${r.why}`);
  };
  const done = p => ['delivered', 'failed', 'returned', 'cancelled'].includes(p.status);
  const simToday = q => !q.fromData && q.visible && q.date === T && q.status === 'pending' && q.loadAt == null;
  function applyDate(p, date, t, who, why) {
    if (!date || p.date === date) return;
    cnt(p.date, p.driver, -1);
    const was = p.date; p.date = date; cnt(p.date, p.driver, +1);
    if (p.origDate === T && date !== T) { p.status = 'rebooked'; p.rebook_for = date === TM ? 'tomorrow' : date; }
    else if (date === T) p.status = 'pending';
    else p.status = 'planned';
    p.loadAt = date === T ? p.loadAt : null;
    tl(p, t, who, `${why}: ${was} → ${date}`);
    autoAssign(p, t, 'Re-assigned');
  }
  function flip(p, reason) {
    if (reason === 'address_not_found' && p.fixed?.app) return `address was ${p.fixed.by === 'customer' ? 'confirmed by the customer' : 'fixed by a dispatcher'} at ${fmt(p.fixed.t)}`;
    if (NOT_IN.has(reason) && p.customer.confirmed != null) return `customer confirmed they'd be in at ${fmt(p.customer.confirmed)}`;
    if (NOT_IN.has(reason) && p.customer.neighbour) return `customer named a neighbour (${p.customer.neighbour})`;
    return null;
  }
  function reschedule(p, when, t, who) {
    p.customer.reschedule = when;
    applyDate(p, DATES[when] || TM, t, who, `${who === 'customer' ? 'Customer' : 'Simulated customer'} chose another day`);
    p.notes.push('Customer rescheduled to ' + when);
  }

  // ---------- run the day
  // insert an item later in today's run (simulated attempts, pushed back by delays)
  const schedule = (it, from) => {
    if (it.t > now) return;
    let j = from + 1; while (j < run.length && (run[j].t < it.t || (run[j].t === it.t && run[j].o <= it.o))) j++;
    run.splice(j, 0, it);
  };
  for (let ri = 0; ri < run.length; ri++) {
    const it = run[ri];
    const { p, t } = it;
    switch (it.k) {
      case 'recv': {
        p.visible = true;
        tl(p, t, p.fromData ? 'data' : 'merchant', `Order received via ${p.channel.replace('_', ' ')} from ${p.merchant}${p.date !== T ? ` for ${p.date === TM ? 'tomorrow' : p.date}` : ''}`);
        if (p.aq === 'good') tl(p, t, 'system', 'Address check: OK');
        else tl(p, t, 'system', `Address check: ${p.aq === 'vague' ? 'vague address' : 'postcode looks wrong'}${p.aq_reasons?.length ? ' (' + p.aq_reasons.join('; ') + ')' : ''}. Needs a fix or customer confirmation before the van leaves`, 'warn');
        if (!p.fromData || p.date !== T) { autoAssign(p, t); stats.autoAssigned++; }
        break;
      }
      case 'datafix':
        if (!p.fixed) { p.fixed = { t, by: 'dispatcher', app: false }; stats.fixesData++; tl(p, t, 'data', 'Address corrected by a dispatcher by hand (as in the data)'); }
        break;
      case 'release': {
        if (p.date !== T || p.status === 'cancelled') break;
        const ov = overrides.get(`${T}|${p.city}|${p.zone}`);
        if (!p.driver && off.has(T + '|' + (ov || p.dataDriver))) { autoAssign(p, t, `${label(ov || p.dataDriver)} is off today, re-assigned`); break; }
        if (!p.driver) setDriver(p, ov || p.dataDriver);
        p.assignedAt = t;
        tl(p, t, 'data', `Assigned to ${label(p.driver)}, stop #${p.seq}: routes built by hand and released at ${fmt(t)} (as in the data)${ov ? '; zone moved in the app' : ''}`);
        break;
      }
      case 'scan': if (p.date === T && p.status === 'pending') { p.scanAt = t; tl(p, t, 'data', `Scanned in at hub ${drivers.get(p.dataDriver)?.hub || ''}`); } break;
      case 'load':
        if (p.date === T && p.status === 'pending' && !p.held && p.driver) {
          p.loadAt = t; const d = drivers.get(p.driver);
          tl(p, t, 'data', `Loaded on ${d?.vehicle} (${label(p.driver)}), out for delivery`);
          if (d) d.lastSeen = Math.max(d.lastSeen ?? 0, t);
        }
        break;
      case 'outcome': {
        if (p.appOutcome || p.date !== T || p.status !== 'pending' || p.held) {
          if (p.held && p.date === T) tl(p, t, 'system', 'No attempt: parcel on hold');
          break;
        }
        let out = p.outcome, why = null;
        const tag = p.projected ? ' (projected)' : '';
        if (out === 'failed') {
          why = flip(p, p.reason);
          if (why && h01(p.id, 'hold') < ASSUME.hold_rate) {
            out = 'delivered';
            stats.avoided.push({ id: p.id, ref: p.ref, reason: p.reason, why, t, projected: p.projected });
            tl(p, t, 'system', `In the data this attempt failed (${p.reason.replace(/_/g, ' ')}). Here the ${why}, so it counts as delivered. Assumes ${ASSUME.hold_rate * 100}% of such fixes hold`, 'ok');
          } else if (why) tl(p, t, 'system', `The ${why}, but this one still failed (only ${ASSUME.hold_rate * 100}% are assumed to hold)`);
        }
        const d = drivers.get(p.driver);
        p.done_at = t;
        if (out === 'delivered') { p.status = 'delivered'; tl(p, t, 'driver', `Delivered${tag}`, 'ok'); }
        else {
          p.status = 'failed'; p.failure_reason = p.reason;
          p.failInfo = { received: t, offlineMin: 0, source: 'driver app', text: null };
          tl(p, t, 'driver', `Attempt failed: ${p.reason.replace(/_/g, ' ')}${tag}`, 'bad');
        }
        advanceLast(d, p, t);
        if (d) d.lastSeen = Math.max(d.lastSeen ?? 0, t);
        break;
      }
      case 'link':
        p.links.push({ kind: it.kind, t, by: it.by }); stats.links++;
        tl(p, t, 'system', it.kind === 'address' ? 'Text sent: "please confirm your address" with a tracking link (simulated SMS)' : 'Text sent: "will you be in?" with confirm / neighbour / another day (simulated SMS)');
        break;
      case 'resp': {
        if (done(p)) break;
        stats.responses++;
        if (it.kind === 'address') {
          if (!p.fixed) { p.fixed = { t, by: 'customer', app: true }; stats.fixesApp++; dropAddrRisk(p); }
          tl(p, t, 'customer', 'Customer confirmed the address and added the flat / house detail (simulated reply)', 'ok');
        } else {
          const h = h01(p.id, 'presence-kind');
          if (h < 0.7) { p.customer.confirmed = t; tl(p, t, 'customer', "Customer confirmed they'll be in (simulated reply)", 'ok'); }
          else if (h < 0.85) { p.customer.neighbour = 'No. ' + (2 + Math.floor(h01(p.id, 'nb') * 40)); tl(p, t, 'customer', `Customer said leave it with ${p.customer.neighbour} (simulated reply)`, 'ok'); }
          else reschedule(p, 'tomorrow', t, 'sim');
        }
        break;
      }
      case 'simscan':
        for (const q of parcels.values()) if (simToday(q) && q.received <= t) { q.scanAt = t; tl(q, t, 'system', `Scanned in at hub ${day.hubs[q.city]?.id || ''} (simulated)`); }
        break;
      case 'vansout': {
        // app-added parcels go on the van after that driver's data stops, nearest zones first
        const byDrv = new Map();
        for (const q of parcels.values()) if (simToday(q) && q.driver && !q.held && q.received <= t - 15) { if (!byDrv.has(q.driver)) byDrv.set(q.driver, []); byDrv.get(q.driver).push(q); }
        for (const [id, list] of byDrv) {
          const base = [...parcels.values()].filter(q => q.fromData && q.date === T && q.dataDriver === id && q.load != null).length;
          const zd = z => day.zones[list[0].city]?.[z]?.dist_km ?? 99;
          list.sort((a, b) => (!!b.priority - !!a.priority) || zd(a.zone) - zd(b.zone) || b.lat - a.lat || a.id.localeCompare(b.id));
          let acc = base * MIN_PER_STOP;
          list.forEach((q, i) => {
            if (q.scanAt == null) { q.scanAt = t - 10; tl(q, t - 10, 'system', 'Scanned in at hub (simulated)'); }
            q.loadAt = t; q.planned = Math.round(t + 20 + acc + TRAVEL); acc += stopMin(q);
            tl(q, t, 'system', `Loaded on ${drivers.get(id)?.vehicle} (${label(id)}), out for delivery (simulated)`);
            schedule({ t: q.planned, o: 5, k: 'simout', p: q, driver: id, late: 0 }, ri);
          });
          const d = drivers.get(id); if (d) d.lastSeen = Math.max(d.lastSeen ?? 0, t);
        }
        break;
      }
      case 'simout': {
        if (p.date !== T || p.status !== 'pending' || p.held || p.appOutcome) break;
        const d = drivers.get(p.driver);
        if (p.driver !== it.driver) { schedule({ ...it, t: t + HANDOVER_MIN, driver: p.driver }, ri); break; }   // handed to another van
        const down = d?.vehicleDown && d.vehicleDown.at + d.vehicleDown.minutes > t ? d.vehicleDown.at + d.vehicleDown.minutes - t : 0;
        const late = Math.max(0, (d?.lateMin ?? 0) - it.late);
        if (down || late) { schedule({ ...it, t: t + Math.max(down, late), late: d?.lateMin ?? 0 }, ri); break; }
        const B = day.baseline;
        const pFail = (B.failure_rate[p.aq] ?? B.failure_rate.all) + (p.payment === 'cod' ? B.failure_rate.cod - B.failure_rate.prepaid : 0);
        let out = h01(p.id, 'sim-fail') < pFail ? 'failed' : 'delivered', reason = null;
        if (out === 'failed') {
          let x = h01(p.id, 'sim-reason'); reason = 'customer_not_in';
          for (const [r, sh] of Object.entries(B.failure_reason_share)) { if (x < sh) { reason = r; break; } x -= sh; }
          if (p.aq !== 'good' && h01(p.id, 'sim-addr') < 0.5) reason = 'address_not_found';
          p.simFail = reason;  // what would have happened without the app's texts and fixes
          const why = flip(p, reason);
          if (why && h01(p.id, 'hold') < ASSUME.hold_rate) {
            out = 'delivered'; stats.avoided.push({ id: p.id, ref: p.ref, reason, why, t, projected: true });
            tl(p, t, 'system', `Simulated: this attempt would have failed (${reason.replace(/_/g, ' ')}), but the ${why}. Counts as delivered`, 'ok');
          }
        }
        p.done_at = t;
        if (out === 'delivered') { p.status = 'delivered'; tl(p, t, 'driver', 'Delivered (simulated)', 'ok'); }
        else { p.status = 'failed'; p.failure_reason = reason; p.failInfo = { received: t, offlineMin: 0, source: 'driver app', text: null }; tl(p, t, 'driver', `Attempt failed: ${reason.replace(/_/g, ' ')} (simulated)`, 'bad'); }
        advanceLast(d, p, t); if (d) d.lastSeen = Math.max(d.lastSeen ?? 0, t);
        break;
      }
      case 'sweep':
        for (const q of parcels.values()) {
          if (!q.visible || q.date !== T) continue;
          if (q.status === 'failed') {
            if (q.failure_reason === 'refused_delivery' || q.failure_reason === 'refused') { q.status = 'returned'; stats.returned++; tl(q, t, 'system', 'End of day: refused, returned to sender'); }
            else { applyDate(q, TM, t, 'system', 'End of day: failed drop rebooked for a second attempt, first on tomorrow\'s route'); q.priority = true; stats.rebookedEOD++; }
          } else if (q.status === 'pending' && !q.held) { applyDate(q, TM, t, 'system', 'End of day: not attempted, carried to tomorrow, first on the route'); q.priority = true; stats.rebookedEOD++; }
        }
        break;
      case 'ev': applyEvent(it.e); break;
    }
  }

  function dropAddrRisk(p) { p.risk = p.risk.filter(r => !r.startsWith('address')); }

  function applyEvent(e) {
    if (e.type === 'resolve') { resolved.add(e.key); return; }
    const t = e.received ?? e.at;
    if (e.type === 'notify_customers') {
      for (const id of e.delivery_ids || []) { const s = target(id); if (s) tl(s, t, 'system', `Text sent to customer: ${e.texts?.[id] || 'new arrival time'} (simulated SMS)`); }
      log.push({ key: e.id, at: e.at, received: t, title: `${(e.delivery_ids || []).length} customers texted (${e.why || 'update'})` });
      stats.dispatcherActions++; return;
    }
    if (e.type === 'driver_off' && isRota(e)) {
      log.push({ key: e.id, at: e.at, received: t, driver: e.driver, title: `Rota: ${label(e.driver)} ${e.on ? 'off' : 'working'} ${e.date === T ? 'today' : e.date}` });
      stats.dispatcherActions++; return;
    }
    if (e.type === 'driver_off') {
      const k = e.date + '|' + e.driver;
      if (e.on) off.add(k); else off.delete(k);
      let n = 0;
      if (e.on) for (const q of parcels.values()) if (q.visible && q.date === e.date && q.driver === e.driver && !isDone(q) && q.loadAt == null) { autoAssign(q, t, `${label(e.driver)} marked off, re-assigned`); n++; }
      log.push({ key: e.id, at: e.at, received: t, driver: e.driver, title: `${label(e.driver)} ${e.on ? 'off' : 'back on'} ${e.date === T ? 'today' : e.date}${n ? `: ${n} parcels re-assigned` : ''}` });
      stats.dispatcherActions++; return;
    }
    const d = e.driver && drivers.get(e.driver);
    if (d && e.source !== 'dispatcher' && e.source !== 'customer') d.lastSeen = Math.max(d.lastSeen ?? 0, t);
    if (e.source === 'dispatcher') stats.dispatcherActions++;
    if (e.source === 'customer' && !e.seed) stats.customerActions++;
    const items = e.type === 'driver_message' ? e.parsed.map((p, i) => ({ ...p, _i: i })) : [e];
    if (e.type === 'driver_message' && d) d.messages.push(e);

    for (const p of items) {
      const s = target(p.delivery_id) || target(e.delivery_id);
      const key = e.id + ':' + (p._i ?? 0);
      const base = { key, at: e.at, received: t, driver: e.driver ?? s?.driver, text: e.text, source: e.source, ev: p, offlineMin: t - e.at };
      if (s && e.type === 'driver_message') tl(s, t, 'driver', `Driver ${e.source.replace('voice_note_transcript', 'voice note')}: "${e.text}"`);
      switch (p.type) {
        case 'delivered':
          if (s) { s.status = 'delivered'; s.appOutcome = true; s.done_at = e.at; s.events.push(e); advanceLast(drivers.get(s.driver), s, e.at); tl(s, t, 'driver', `Delivered (driver app${t > e.at ? `, synced ${t - e.at} min late` : ''})`, 'ok'); }
          break;
        case 'failed':
          if (s) { s.status = 'failed'; s.appOutcome = true; s.failure_reason = p.reason; s.done_at = e.at; s.events.push(e); s.failInfo = { received: t, offlineMin: t - e.at, source: e.source, text: e.text }; advanceLast(drivers.get(s.driver), s, e.at); tl(s, t, 'driver', `Attempt failed: ${p.reason.replace(/_/g, ' ')} (driver app${t > e.at ? `, synced ${t - e.at} min late` : ''})`, 'bad'); }
          else exceptions.push({ ...base, kind: 'driver', title: 'Failed drop, no ID: ' + p.reason.replace(/_/g, ' ') + (p.count > 1 ? ` x${p.count}` : '') });
          break;
        case 'late':
          if (d) d.lateMin = Math.max(d.lateMin, p.minutes ?? 20);
          exceptions.push({ ...base, kind: 'driver', title: `Running late${p.minutes ? ' ~' + p.minutes + ' min' : ''}${p.cause && p.cause !== 'other' ? ' (' + p.cause + ')' : ''}${p.stops_left ? ', ' + p.stops_left + ' stops left' : ''}` });
          break;
        case 'vehicle':
          if (d) { d.vehicleDown = { at: e.at, minutes: p.minutes ?? 60, problem: p.problem }; d.lateMin = Math.max(d.lateMin, p.minutes ?? 60); }
          exceptions.push({ ...base, kind: 'driver', severity: 'high', title: `Vehicle: ${p.problem}${p.minutes ? ', ~' + p.minutes + ' min' : ''}${p.stops_left ? ', ' + p.stops_left + ' stops on board' : ''}` });
          break;
        case 'help_request':
          exceptions.push({ ...base, kind: 'driver', severity: 'high', title: `Asks for drops to be reassigned${p.area ? ' (' + p.area + ')' : ''}${p.stops_left ? ', ' + p.stops_left + ' left' : ''}` });
          break;
        case 'cash_drop':
          if (d) d.cash = p.amount_gbp || d.cash;
          exceptions.push({ ...base, kind: 'driver', title: `Cash drop needed${p.amount_gbp ? ': £' + p.amount_gbp : ''}` });
          break;
        case 'parcel_problem':
          exceptions.push({ ...base, kind: 'driver', title: `Parcel problem: ${p.detail}` });
          break;
        case 'problem':
          exceptions.push({ ...base, kind: 'driver', title: `Problem at stop: ${p.detail || 'see note'}`, stop: s?.id });
          break;
        case 'admin':
          admin.push({ ...base, title: p.kind });
          break;
        case 'unknown':
          exceptions.push({ ...base, kind: 'review', title: 'Unrecognised message: needs a human read' });
          break;
        // ---- dispatcher actions (Issues board, Parcels, Zones)
        case 'rebook':
          if (s) { applyDate(s, DATES[p.when] || TM, t, 'dispatcher', p.why || 'Rebooked by dispatcher'); s.notes.push(`Rebooked for ${p.when || 'tomorrow'}`); if (p.priority) { s.priority = true; tl(s, t, 'system', 'First on the route that day'); } }
          break;
        case 'reassign':
          if (s) { const from = s.driver; setDriver(s, p.to); s.notes.push(`Reassigned ${label(from)} → ${label(p.to)}`); s.reassigned = s.loadAt != null; if (s.status === 'failed') s.status = 'pending'; tl(s, t, 'dispatcher', `Reassigned ${label(from)} → ${label(p.to)}${s.loadAt != null ? ' (hand-over between vans)' : ''}`); }
          break;
        case 'change_date': if (s) applyDate(s, p.date, t, 'dispatcher', 'Delivery date changed'); break;
        case 'change_window': if (s) { s.win_start = p.start; s.win_end = p.end; tl(s, t, 'dispatcher', `Window changed to ${fmt(p.start)}–${fmt(p.end)}`); } break;
        case 'edit_address':
          if (s) {
            const c = checkAddress({ address: p.address, postcode: p.postcode, city: s.city }, day, opts.known || new Set());
            if (!c.ok) { tl(s, t, 'dispatcher', `Address edit rejected: ${c.error}`, 'bad'); break; }
            const zoneChanged = c.zone !== s.zone;
            Object.assign(s, { address: p.address, postcode: c.postcode, district: c.district, zone: c.zone, aq: c.quality, aq_reasons: c.reasons });
            if (zoneChanged) { s.lat = c.lat; s.lng = c.lng; }
            if (c.quality === 'good') { if (!s.fixed?.app) stats.fixesApp++; s.fixed = { t, by: 'dispatcher', app: true }; dropAddrRisk(s); }
            tl(s, t, 'dispatcher', `Address edited: ${p.address}, ${c.postcode}. Re-check: ${c.quality === 'good' ? 'OK' : c.quality + ' (' + c.reasons.join('; ') + ')'}`, c.quality === 'good' ? 'ok' : 'warn');
            if (zoneChanged && s.loadAt == null) autoAssign(s, t, 'Zone changed, re-assigned');
          }
          break;
        case 'hold': if (s) { s.held = !!p.on; if (s.status === 'pending' || s.status === 'held' || s.status === 'planned') s.status = p.on ? 'held' : (s.date === T ? 'pending' : 'planned'); tl(s, t, 'dispatcher', p.on ? 'Put on hold' : 'Hold released'); } break;
        case 'cancel': if (s && !done(s)) { cnt(s.date, s.driver, -1); s.status = 'cancelled'; s.cancelled = true; tl(s, t, 'dispatcher', 'Cancelled' + (p.why ? ': ' + p.why : ''), 'bad'); } break;
        case 'assign_zone': {
          overrides.set(`${p.date}|${p.city}|${p.zone}`, p.to);
          let n = 0;
          for (const q of parcels.values()) if (q.visible && q.date === p.date && q.city === p.city && q.zone === p.zone && !done(q) && q.driver && q.driver !== p.to) {
            const from = q.driver; setDriver(q, p.to); if (q.loadAt != null) q.reassigned = true; n++;
            tl(q, t, 'dispatcher', `Zone ${p.zone} moved ${label(from)} → ${label(p.to)}`);
          }
          log.push({ ...base, title: `Zone ${p.zone} (${p.date}) → ${label(p.to)}: ${n} parcels moved` });
          break;
        }
        case 'send_link': if (s) tl(s, t, 'dispatcher', 'Dispatcher sent a confirm link'); break;
        case 'call':
          if (s) { s.notes.push(`Customer called at ${fmt(e.at)}: ${p.outcome || 'logged'}`); tl(s, t, 'dispatcher', 'Called customer (simulated)'); }
          break;
        // ---- customer actions (tracking page)
        case 'customer_confirm':
          if (s) { s.customer.confirmed = t; s.notes.push('Customer confirmed they will be in'); tl(s, t, 'customer', "Customer confirmed they'll be in", 'ok'); }
          break;
        case 'customer_neighbour':
          if (s) { s.customer.neighbour = p.neighbour || 'next door'; s.notes.push('Leave with neighbour: ' + (p.neighbour || 'next door')); tl(s, t, 'customer', 'Leave with neighbour: ' + s.customer.neighbour, 'ok'); }
          break;
        case 'customer_fix_address':
          if (s && !s.fixed?.app) { s.fixed = { t, by: 'customer', app: true }; stats.fixesApp++; dropAddrRisk(s); if (p.detail) s.address = p.detail + ', ' + s.address; tl(s, t, 'customer', 'Customer confirmed the address' + (p.detail ? ': ' + p.detail : ''), 'ok'); }
          break;
        case 'customer_reschedule':
          if (s) reschedule(s, p.when || 'tomorrow', t, 'customer');
          exceptions.push({ ...base, kind: 'customer', stop: s?.id, title: `Customer rescheduled ${s?.ref || ''} to ${p.when || 'tomorrow'}: tell driver` });
          break;
        case 'customer_enquiry':
          if (s) tl(s, t, 'customer', `Customer ${e.channel || 'message'}: "${e.text}"${p.needs_human ? ' → team' : ' → answered automatically'}`);
          if (p.needs_human) { stats.humanEnquiries++; exceptions.push({ ...base, kind: 'customer', seed: e.seed, stop: s?.id, title: `Customer: ${p.intent.replace(/_/g, ' ')}${s ? ' (' + s.ref + ')' : ''}` }); }
          else { stats.autoAnswered++; stats.autoMinutes += e.handling_minutes ?? 0; log.push({ ...base, title: 'Auto-replied: ' + p.intent.replace(/_/g, ' ') }); }
          break;
        case 'orders_received':
          log.push({ ...base, title: `${e.orders.length} orders received (${e.batch || 'manual'})` });
          break;
        default:
          log.push({ ...base, title: p.type });
      }
    }
  }

  // ---------- stop numbers + windows for parcels the app assigned (no optimiser:
  // zones nearest the hub first, then north to south inside a zone)
  const vis = [...parcels.values()].filter(p => p.visible);
  const groups = new Map();
  for (const p of vis) if (p.driver && !done(p)) { const k = p.date + '|' + p.driver; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
  for (const [k, list] of groups) {
    const fixedMax = Math.max(0, ...list.filter(p => p.fromData && p.origDate === p.date && p.seq != null).map(p => p.seq));
    const loose = list.filter(p => !(p.fromData && p.origDate === p.date && p.seq != null));
    const zd = z => day.zones[list[0].city]?.[z]?.dist_km ?? 99;
    loose.sort((a, b) => (!!b.priority - !!a.priority) || zd(a.zone) - zd(b.zone) || b.lat - a.lat || a.id.localeCompare(b.id));
    loose.forEach((p, i) => { p.seq = fixedMax + i + 1; });
  }
  for (const p of vis) if (p.win_start == null) [p.win_start, p.win_end] = defaultWindow(p, day);

  // ---------- stage
  for (const p of vis) {
    p.stage = p.status === 'cancelled' ? 'cancelled' : p.status === 'delivered' ? 'delivered' : p.status === 'returned' ? 'returned'
      : p.status === 'rebooked' ? 'rebooked' : p.status === 'failed' ? 'failed' : p.held ? 'on_hold'
      : p.loadAt != null && p.date === T ? 'out_for_delivery' : p.scanAt != null && p.date === T ? 'at_hub'
      : p.driver ? 'assigned' : p.flagged && !p.fixed ? 'needs_fix' : 'checked';
    p.addrOpen = p.flagged && !p.fixed && !done(p);
  }

  // ---------- today's stops (driver, issues and customer views) + ETA
  const stops = new Map(vis.filter(p => p.date === T || p.origDate === T).map(p => [p.id, p]));
  const perDriver = new Map(), accMin = new Map();
  for (const s of [...stops.values()].sort((a, b) => a.seq - b.seq)) {
    if (s.status !== 'pending' || !s.driver) continue;
    const d = drivers.get(s.driver);
    const k = (perDriver.get(s.driver) || 0) + 1; perDriver.set(s.driver, k);
    s.ahead = k - 1;
    // minutes until this stop: drive + door time of every stop before it on this van, plus the drive here
    const before = accMin.get(s.driver) || 0; accMin.set(s.driver, before + stopMin(s));
    const m = Math.round(before + TRAVEL);
    if (s.loadAt == null) { s.eta = Math.max(s.planned ?? s.win_start + 30, now + 60 + m); s.atRisk = false; s.lateBy = 0; continue; }
    const drift = (d.lastStop?.drift ?? 0) + d.lateMin;
    let eta = Math.max((s.planned ?? now) + drift, now + m);
    if (d.vehicleDown) eta = Math.max(eta, d.vehicleDown.at + d.vehicleDown.minutes + m);
    if (s.reassigned) eta = Math.max(eta, now + 45 + m);
    s.eta = eta; s.atRisk = eta > s.win_end; s.lateBy = Math.max(0, eta - s.win_end);
  }
  // ---------- cascade: a delay pushes later stops past the end of the shift. Propose moving
  // them to a driver with spare time (incl. a hand-over), else to tomorrow, first on the route.
  const pendingOf = id => [...stops.values()].filter(s => s.driver === id && s.status === 'pending' && !s.held && s.eta != null).sort((a, b) => a.eta - b.eta);
  const spare = new Map();
  for (const d of drivers.values()) {
    const ps = pendingOf(d.id), last = ps.length ? ps[ps.length - 1].eta : Math.max(now, VANS_OUT);
    const down = d.vehicleDown && d.vehicleDown.at + d.vehicleDown.minutes > now;
    d.lastEta = ps.length ? last : null;
    d.offToday = off.has(T + '|' + d.id);
    d.status = d.offToday ? 'off today' : down ? 'van problem' : ps.length && last > SHIFT_END ? `finishes ~${fmt(last)}` : null;
    spare.set(d.id, d.offToday || down ? 0 : Math.max(0, SHIFT_END - Math.max(last + (ps.length ? stopMin(ps[ps.length - 1]) : 0), now) - HANDOVER_MIN));  // minutes free
  }
  if (now >= VANS_OUT && now < SHIFT_END) for (const d of drivers.values()) {
    const over = pendingOf(d.id).filter(s => s.eta > SHIFT_END);
    if (!over.length) continue;
    const plan = over.map(s => {
      const c = [...drivers.values()].filter(o => o.city === d.city && o.id !== d.id && spare.get(o.id) >= stopMin(s))
        .sort((a, b) => (b.zones?.includes(s.zone) - a.zones?.includes(s.zone)) || spare.get(b.id) - spare.get(a.id))[0];
      if (c) spare.set(c.id, spare.get(c.id) - stopMin(s));
      return { id: s.id, ref: s.ref, zone: s.zone, eta: s.eta, to: c?.id || null };
    });
    const late = pendingOf(d.id).filter(s => s.eta <= SHIFT_END && s.atRisk).map(s => ({ id: s.id, ref: s.ref, eta: s.eta, win_end: s.win_end }));
    const cause = d.vehicleDown ? `van problem (${d.vehicleDown.problem})` : d.lateMin ? `running ~${d.lateMin} min late` : 'behind plan';
    exceptions.push({ key: `cascade:${d.id}:${over.map(s => s.id).sort().join(',')}`, kind: 'cascade', driver: d.id, at: now, received: now, severity: 'high',
      title: `${d.label} can't finish: ${over.length} stop${over.length === 1 ? '' : 's'} would land after ${fmt(SHIFT_END)}`, cause, plan, late });
  }
  for (const d of drivers.values()) {
    d.remaining = perDriver.get(d.id) || 0;
    d.quietFor = d.lastSeen != null ? now - d.lastSeen : null;
    d.quiet = d.remaining > 0 && d.quietFor != null && d.quietFor >= QUIET_MIN;
  }
  for (const s of stops.values()) {
    if (s.status === 'failed') exceptions.push({ key: 'stop:' + s.id, kind: 'failed', stop: s.id, driver: s.driver, at: s.done_at, received: s.failInfo?.received ?? s.done_at, offlineMin: s.failInfo?.offlineMin, source: s.failInfo?.source, text: s.failInfo?.text, severity: 'high',
      title: `Failed: ${(s.failure_reason || '').replace(/_/g, ' ')}` });
    else if (s.status === 'pending' && s.atRisk) exceptions.push({ key: 'risk:' + s.id, kind: 'risk', stop: s.id, driver: s.driver, at: now, received: now,
      title: `At risk: ETA ${fmt(s.eta)}, window ends ${fmt(s.win_end)} (+${s.lateBy} min)` });
  }

  return { parcels: vis, byId: parcels, stops, drivers, exceptions: exceptions.filter(x => !resolved.has(x.key)),
    admin: admin.filter(x => !resolved.has(x.key)), log, resolved, now, stats, overrides, off };
}

function advanceLast(d, s, at) {
  if (!d) return;
  if (!d.lastStop || s.seq >= d.lastStop.seq) d.lastStop = { seq: s.seq, id: s.id, at, drift: Math.max(0, at - (s.planned ?? at)) };
}

export function fmt(min) {
  if (min == null) return '–';
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

export function etaWindow(s) {
  const lo = Math.floor((s.eta - 15) / 15) * 15, hi = lo + 60;
  return [lo, hi];
}
