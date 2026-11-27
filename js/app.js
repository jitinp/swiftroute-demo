// SwiftRoute v2: one static page, hash routes, no login, no backend, no AI.
import { Clock, DAY_START, DAY_END, read, write } from './sync.js?v=16';
import { ctx, ui, esc, fmt, syncFor, stateNow, emit } from './ctx.js?v=16';
import { parseDriverMessage } from './parser.js?v=16';
import { parseCSV } from './rules.js?v=16';
import { aiOn, aiParse } from './ai.js?v=16';
import { viewDriver, viewIssues, viewTrack, viewTrackIndex, viewParser, autoReply } from './views_v1.js?v=16';
import { viewParcels, viewParcel, viewIntake, viewZones, rowToOrder } from './views_ops.js?v=16';
import { viewImpact } from './impact.js?v=16';
import { viewPerformance } from './perf.js?v=16';

const $app = document.getElementById('app');
ctx.day = await fetch('data/day.json').then(r => r.json());
ctx.known = new Set(ctx.day.known_postcodes);
ctx.ab = await fetch('data/address_book.json').then(r => r.json());
ctx.driverById = new Map(ctx.day.drivers.map(d => [d.id, d]));
fetch('data/parser_report.json').then(r => r.ok ? r.json() : null).then(r => { ctx.report = r; render(); }).catch(() => {});

function route() {
  const [, view = '', arg = ''] = location.hash.replace(/^#/, '').split('/');
  return { view: view === 'dispatch' ? 'issues' : view || 'parcels', arg: decodeURIComponent(arg) };
}

const STAGE_TIMES = [[0, 'Hub opens · overnight orders in'], [400, 'Hub scan · routes built by hand'], [480, 'Routes out · vans loading'],
  [510, 'Vans out · first drops'], [600, 'Deliveries · tomorrow\'s orders arriving'], [795, 'Deliveries (projected after 13:15)'], [1140, 'End of day · summary on Impact']];
const JUMPS = [[390, '06:30 Hub opens'], [470, '07:50 Routes out'], [520, '08:40 Vans out'], [630, '10:30 Late orders'], [795, '13:15 Data "now"'], [1020, '17:00 Last drops'], [1145, '19:05 End of day']];

let scrubbing = false;
function clockBar() {
  const s = Clock.state(), now = Clock.now();
  const stage = STAGE_TIMES.filter(([t]) => now >= t).pop()[1];
  document.getElementById('clock').textContent = fmt(now);
  document.getElementById('stage').textContent = stage;
  document.getElementById('playbtn').textContent = s.playing ? '❚❚ Pause' : '▶ Play';
  document.getElementById('playbtn').classList.toggle('primary', !s.playing);
  document.getElementById('speed').value = String(s.speed);
  const sl = document.getElementById('dayslider');
  if (!scrubbing) { sl.value = now; }
  sl.style.setProperty('--pct', Math.round(100 * (+sl.value - DAY_START) / (DAY_END - DAY_START)) + '%');
}

function render() {
  const r = route();
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === r.view || (r.view === 'p' && a.dataset.nav === 'parcels')));
  clockBar();
  const keep = saveFocus();
  const html =
    r.view === 'driver' ? viewDriver(r.arg || 'D-MAN-03')
    : r.view === 'issues' ? viewIssues()
    : r.view === 't' ? (r.arg ? viewTrack(r.arg) : viewTrackIndex())
    : r.view === 'parser' ? viewParser()
    : r.view === 'p' ? viewParcel(r.arg)
    : r.view === 'intake' ? viewIntake()
    : r.view === 'zones' ? viewZones()
    : r.view === 'tomorrow' ? viewZones(ctx.day.tomorrow)
    : r.view === 'impact' ? viewImpact()
    : r.view === 'performance' ? viewPerformance()
    : viewParcels();
  $app.innerHTML = html;
  restoreFocus(keep);
}
ctx.render = render;
function saveFocus() {
  const a = document.activeElement;
  if (!a || !a.id || !$app.contains(a)) return null;
  return { id: a.id, start: a.selectionStart, end: a.selectionEnd };
}
function restoreFocus(k) {
  if (!k) return; const el = document.getElementById(k.id); if (!el) return;
  el.focus(); try { el.setSelectionRange(k.start, k.end); } catch {}
}

// ---------------------------------------------------------------- actions
function addOrders(rows, name) {
  const st = stateNow();
  const orders = [], errors = []; let dupes = 0;
  const seen = new Set();
  rows.forEach((r, i) => {
    const out = rowToOrder(r, i, st, name);
    if (out.dupe || seen.has(out.ref)) { dupes++; return; }
    if (out.error) { errors.push({ row: i + 2, ref: out.ref, error: out.error, raw: r }); return; }
    seen.add(out.order.ref); orders.push(out.order);
  });
  if (orders.length) emit({ type: 'orders_received', orders, batch: name, source: 'merchant' });
  return { name, orders, errors, dupes };
}
// An uploaded file first goes to a draft: every row with its zone, driver, address check and
// place type, before anything is added. Nothing is sent or assigned until "Add".
function stageOrders(rows, name) {
  const st = stateNow();
  const items = [], errors = []; let dupes = 0;
  const seen = new Set();
  rows.forEach((r, i) => {
    // a file upload is the csv_upload channel, whatever the merchant's own system calls it
    const row = { ...r, intake_channel: 'csv_upload' };
    const out = rowToOrder(row, i, st, name);
    if (out.dupe || seen.has(out.ref)) { dupes++; return; }
    if (out.error) { errors.push({ row: i + 2, ref: out.ref, error: out.error, raw: row }); return; }
    seen.add(out.order.ref); items.push({ order: out.order, include: true, to: '', raw: row, idx: i });
  });
  ui.upload = null;
  ui.odraft = { name, items, errors, dupes, v: 1, sendCheck: read('sr.autolink', true), onlyFlagged: false };
}
function commitDraft() {
  const d = ui.odraft; if (!d) return;
  const inc = d.items.filter(x => x.include);
  const send = x => d.sendCheck && !x.noCheck && x.order.aq !== 'good';
  const orders = inc.map(x => ({ ...x.order, checkSent: send(x), noAutoText: !send(x) }));
  if (orders.length) emit({ type: 'orders_received', orders, batch: d.name, source: 'merchant' });
  const flagged = inc.filter(send).map(x => x.order.id);
  if (d.sendCheck && flagged.length) emit({ type: 'send_link', kind: 'address', delivery_ids: flagged, source: 'dispatcher' });
  for (const x of inc) if (x.to) emit({ type: 'reassign', delivery_id: x.order.id, to: x.to, source: 'dispatcher' });
  ui.upload = { name: d.name, orders, errors: d.errors, dupes: d.dupes, texted: d.sendCheck ? flagged.length : 0, skipped: d.items.length - inc.length };
  ui.odraft = null;
}

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b || b.tagName === 'SELECT' || b.type === 'checkbox' || b.type === 'range' || b.type === 'file' || b.tagName === 'TEXTAREA' || (b.tagName === 'INPUT' && b.type !== 'button')) return;
  const a = b.dataset.act, id = b.dataset.id, key = b.dataset.key;
  const r = route(); const drv = r.view === 'driver' ? (r.arg || 'D-MAN-03') : null;
  const resolve = k => k && emit({ type: 'resolve', key: k, source: 'dispatcher' });
  const val = sel => document.getElementById(sel)?.value;
  switch (a) {
    // clock
    case 'play': Clock.state().playing ? Clock.pause() : Clock.play(); break;
    case 'play60': Clock.speed(60); Clock.play(); break;
    case 'step': Clock.skip(15); break;
    case 'skip': Clock.skip(15); break;
    case 'reset': if (confirm('Restart the day at 06:30? This undoes everything done in the app (uploads, edits, driver messages).')) { const c = read('sr.cleared', false); ctx.sync?.reset(); if (c) write('sr.cleared', true); location.reload(); } return;
    case 'clear-data': if (confirm('Clear all orders, including the demo data, and start an empty day at 06:30? Drivers, zones and hubs stay. You can restore the demo data any time.')) { ctx.sync?.reset(); write('sr.cleared', true); write('sr.introhide', false); location.hash = '#/intake'; location.reload(); } return;
    case 'restore-demo': if (confirm('Bring back the demo data (today\'s 497 orders and tomorrow\'s book) and restart at 06:30? Your uploads are removed.')) { ctx.sync?.reset(); location.reload(); } return;
    case 'simfile': {
      const text = await fetch('data/sim_day_orders.csv').then(r => r.text());
      stageOrders(parseCSV(text), 'sim_day_orders.csv'); break;
    }
    // driver
    case 'dstop': ui.dstop = { ...(ui.dstop || {}), [b.dataset.driver]: id }; ui.failOpen = ui.lateOpen = ui.probOpen = null; break;
    case 'delivered': emit({ type: 'delivered', driver: drv, delivery_id: id, source: 'button' }); ui.failOpen = ui.lateOpen = ui.probOpen = null; break;
    case 'fail-open': ui.failOpen = ui.failOpen === id ? null : id; ui.lateOpen = ui.probOpen = null; break;
    case 'late-open': ui.lateOpen = ui.lateOpen === id ? null : id; ui.failOpen = ui.probOpen = null; break;
    case 'prob-open': ui.probOpen = ui.probOpen === id ? null : id; ui.failOpen = ui.lateOpen = null; break;
    case 'fail': emit({ type: 'failed', driver: drv, delivery_id: id, reason: b.dataset.reason, source: 'button' }); ui.failOpen = null; break;
    case 'late': emit({ type: 'late', driver: drv, minutes: +b.dataset.min, cause: 'reported', source: 'button' }); ui.lateOpen = null; break;
    case 'prob': {
      const k = b.dataset.kind;
      emit(k === 'vehicle' ? { type: 'vehicle', driver: drv, problem: 'reported from app', minutes: null, source: 'button' }
        : k === 'damaged' ? { type: 'parcel_problem', driver: drv, delivery_id: id, detail: 'damaged', source: 'button' }
        : { type: 'problem', driver: drv, delivery_id: id, detail: k === 'parking' ? "can't park" : 'other', source: 'button' });
      ui.probOpen = null; break;
    }
    case 'send': {
      const text = ui.draft.trim(); if (!text) return;
      const st = stateNow();
      const open = [...st.stops.values()].filter(x => x.driver === drv && x.status === 'pending' && x.loadAt != null).sort((x, y) => x.seq - y.seq);
      const cur = open.find(x => x.id === ui.dstop?.[drv]) || open[0];
      let events = parseDriverMessage(text).events;
      // rules first (offline, free); only what they can't read goes to the AI, and only when online
      if (events.length === 1 && events[0].type === 'unknown' && aiOn() && navigator.onLine && syncFor('van-' + drv).isOnline()) {
        ui.draft = ''; ui.aiBusy = true; render();
        try { const ai = await aiParse(text); if (ai.events.some(e => e.type !== 'unknown')) events = ai.events; } catch (err) { console.warn('AI fallback skipped:', err.message); }
        ui.aiBusy = false;
      }
      const parsed = events.map(p => (p.type === 'failed' || p.type === 'delivered') && !p.delivery_id && cur && !(p.count > 1) ? { ...p, delivery_id: cur.id } : p);
      emit({ type: 'driver_message', driver: drv, text, parsed, source: ui.channel });
      ui.draft = ''; break;
    }
    case 'ai-try': {
      const text = (ui.ptry || '').trim(); if (!text) return;
      ui.aiTry = { text, busy: true }; render();
      try { const r = await aiParse(text); ui.aiTry = { text, ...r }; } catch (err) { ui.aiTry = { text, error: err.name === 'AbortError' ? 'timed out after 8 s' : err.message }; }
      break;
    }
    // issues board
    case 'rebook': emit({ type: 'rebook', delivery_id: id, when: 'tomorrow', source: 'dispatcher' }); resolve(key); break;
    case 'rebook-all': {
      const st = stateNow();
      for (const x of st.exceptions.filter(x => x.kind === 'failed' && (ui.city === 'all' || ctx.driverById.get(x.driver)?.city === ui.city))) {
        emit({ type: 'rebook', delivery_id: x.stop, when: 'tomorrow', source: 'dispatcher' }); resolve(x.key);
      }
      break;
    }
    case 'reassign-open': ui.reassignOpen = ui.reassignOpen === key ? null : key; break;
    case 'reassign': for (const sid of b.dataset.ids.split(',').filter(Boolean)) emit({ type: 'reassign', delivery_id: sid, to: b.dataset.to, source: 'dispatcher' });
      if (key && !key.startsWith('risk-')) resolve(key); ui.reassignOpen = null; break;
    case 'call': emit({ type: 'call', delivery_id: id, outcome: 'call logged (simulated)', source: 'dispatcher' }); break;
    case 'call-driver': emit({ type: 'note', source: 'dispatcher', key }); resolve(key); break;
    case 'cascade-apply': {
      const x = stateNow().exceptions.find(e => e.key === key); if (!x) break;
      const texts = {};
      for (const m of x.plan) {
        if (m.to) { emit({ type: 'reassign', delivery_id: m.id, to: m.to, source: 'dispatcher' }); texts[m.id] = `your parcel is now with another van, new time to follow on the tracking link`; }
        else { emit({ type: 'rebook', delivery_id: m.id, when: 'tomorrow', priority: true, why: 'Delay knock-on: would land after the shift ends', source: 'dispatcher' }); texts[m.id] = 'sorry, delayed: coming tomorrow, first on the route. Reply to pick another day'; }
      }
      for (const l of x.late) texts[l.id] = `running late, new arrival ~${fmt(l.eta)}`;
      emit({ type: 'notify_customers', delivery_ids: Object.keys(texts), texts, why: 'delay knock-on', source: 'dispatcher' });
      resolve(key); break;
    }
    case 'notify-risk': {
      const st = stateNow();
      const n = st.exceptions.filter(x => x.kind === 'risk' && x.driver === b.dataset.driver).length;
      emit({ type: 'notify', driver: b.dataset.driver, count: n, source: 'dispatcher' });
      alert(`Simulated: ${n} customers sent an SMS with their new arrival window and tracking link.`); break;
    }
    case 'resolve': resolve(key); break;
    // parcels list
    case 'pf': ui.pf[b.dataset.k] = b.dataset.k === 'page' ? +b.dataset.v : b.dataset.v; if (b.dataset.k !== 'page') ui.pf.page = 0; break;
    case 'pf-clear': Object.assign(ui.pf, { q: '', stage: '', city: '', driver: '', merchant: '', zone: '', page: 0 }); break;
    case 'sel-clear': ui.sel.clear(); break;
    case 'intro-hide': write('sr.introhide', true); break;
    case 'bulk-reassign': { const to = val('bulk-to'); if (!to) return; const city = ctx.driverById.get(to).city; const st = stateNow();
      for (const pid of ui.sel) if (st.byId.get(pid)?.city === city) emit({ type: 'reassign', delivery_id: pid, to, source: 'dispatcher' }); ui.sel.clear(); break; }
    case 'bulk-date': { const d = val('bulk-date'); for (const pid of ui.sel) emit({ type: 'change_date', delivery_id: pid, date: d, source: 'dispatcher' }); ui.sel.clear(); break; }
    case 'bulk-link': { const st = stateNow(); const ids = [...ui.sel];
      emit({ type: 'send_link', kind: 'address', delivery_ids: ids.filter(i => st.byId.get(i)?.addrOpen), source: 'dispatcher' });
      emit({ type: 'send_link', kind: 'presence', delivery_ids: ids.filter(i => !st.byId.get(i)?.addrOpen), source: 'dispatcher' }); ui.sel.clear(); break; }
    case 'bulk-hold': for (const pid of ui.sel) emit({ type: 'hold', delivery_id: pid, on: true, source: 'dispatcher' }); ui.sel.clear(); break;
    // parcel detail
    case 'pd-date': emit({ type: 'change_date', delivery_id: id, date: val('pd-date'), source: 'dispatcher' }); break;
    case 'pd-win': { const [s, en] = val('pd-win').split('-').map(Number); emit({ type: 'change_window', delivery_id: id, start: s, end: en, source: 'dispatcher' }); break; }
    case 'pd-drv': emit({ type: 'reassign', delivery_id: id, to: val('pd-drv'), source: 'dispatcher' }); break;
    case 'pd-addr': emit({ type: 'edit_address', delivery_id: id, address: val('pd-addr').trim(), postcode: val('pd-pc').trim(), source: 'dispatcher' }); break;
    case 'pd-hold': emit({ type: 'hold', delivery_id: id, on: !!b.dataset.on, source: 'dispatcher' }); break;
    case 'pd-cancel': if (!confirm('Cancel this order? (demo: it can\'t be undone except with Reset)')) return; emit({ type: 'cancel', delivery_id: id, why: 'by dispatcher', source: 'dispatcher' }); break;
    case 'pd-link': emit({ type: 'send_link', kind: b.dataset.kind, delivery_ids: [id], delivery_id: id, source: 'dispatcher' }); break;
    // intake
    case 'sample': {
      const text = await fetch('data/sample_merchant_orders.csv').then(r => r.text());
      stageOrders(parseCSV(text), 'sample_merchant_orders.csv'); break;
    }
    case 'manual': {
      const merchant = ctx.day.merchants.find(([mid]) => mid === val('mf-merchant'));
      const row = { merchant_id: merchant[0], merchant_name: merchant[1], intake_channel: 'phone', requested_delivery_date: val('mf-date'), service_requested: val('mf-service'),
        customer_name: val('mf-name').trim(), address_line: val('mf-addr').trim(), postcode: val('mf-pc').trim(), payment_mode: val('mf-pay'), cod_amount_gbp: val('mf-cod') };
      const res = addOrders([row], 'manual entry');
      ui.manual = res.orders.length
        ? { result: `Added <a href="#/p/${res.orders[0].ref}">${res.orders[0].ref}</a> for ${res.orders[0].date === ctx.day.date ? 'today' : 'tomorrow'} · zone ${esc(res.orders[0].zone)} · address check: <b>${res.orders[0].aq === 'good' ? 'OK' : esc(res.orders[0].aq.replace('_', ' ') + ' (' + res.orders[0].aq_reasons.join('; ') + ')')}</b>. The driver is shown on its page once synced.` }
        : { ...row, name: row.customer_name, address: row.address_line, postcode: row.postcode, result: `Not added: ${esc(res.errors[0]?.error || 'duplicate')}` };
      break;
    }
    // customer
    case 'c-confirm': emit({ type: 'customer_confirm', delivery_id: id, source: 'customer' }); break;
    case 'c-retry': emit({ type: 'customer_confirm', delivery_id: id, source: 'customer' }); emit({ type: 'customer_enquiry', delivery_id: id, intent: 'retry_today', needs_human: true, source: 'customer', text: 'Customer asked for another try today' }); break;
    case 'c-neighbour-open': ui.custAction[id] = ui.custAction[id] === 'neighbour' ? null : 'neighbour'; break;
    case 'c-resched-open': ui.custAction[id] = ui.custAction[id] === 'resched' ? null : 'resched'; break;
    case 'c-neighbour': emit({ type: 'customer_neighbour', delivery_id: id, neighbour: val('nb').trim() || 'next door', source: 'customer' }); ui.custAction[id] = null; break;
    case 'c-resched': emit({ type: 'customer_reschedule', delivery_id: id, when: b.dataset.when, source: 'customer' }); ui.custAction[id] = null; break;
    case 'c-fixaddr': emit({ type: 'customer_fix_address', delivery_id: id, detail: val('addrfix').trim(), source: 'customer' }); break;
    case 'c-sample': document.getElementById('cmsg').value = b.dataset.text; return;
    case 'c-send': {
      const text = val('cmsg').trim(); if (!text) return;
      const st = stateNow(); const pageStop = st.byId.get(id);
      const rep = autoReply(text, st, pageStop);
      (ui.custChat[id] ||= []).push({ me: true, html: esc(text) }, { me: false, html: rep.html });
      const did = rep.x?.id || id;
      emit({ type: 'customer_enquiry', delivery_id: did, intent: rep.p.intent, needs_human: rep.p.needs_human, text, source: 'customer', driver: rep.x?.driver });
      if (rep.neighbour) emit({ type: 'customer_neighbour', delivery_id: did, neighbour: 'next door', source: 'customer' });
      break;
    }
    case 'goref': location.hash = '#/t/' + val('refbox').trim(); return;
    case 'zcity': ui.zoneCity = b.dataset.v; break;
    case 'perf': { const f = ui.perf; if (f[b.dataset.k] === b.dataset.v && ['driver', 'zone'].includes(b.dataset.k)) f[b.dataset.k] = ''; else f[b.dataset.k] = b.dataset.v; window.scrollTo(0, 0); break; }
    case 'draft-add': commitDraft(); window.scrollTo(0, 0); break;
    case 'draft-discard': ui.odraft = null; break;
    case 'draft-all': for (const x of ui.odraft.items) x.include = b.dataset.v === '1'; ui.odraft.v++; break;
    case 'draft-flagged': ui.odraft.onlyFlagged = !ui.odraft.onlyFlagged; break;
    case 'draft-check': ui.odraft.sendCheck = !ui.odraft.sendCheck; break;
    case 'draft-fix': { // edit one row's address in the draft and re-run the check
      const d = ui.odraft, x = d.items[+b.dataset.i], k = b.dataset.i;
      const row = { ...x.raw, address_line: val('dfa-' + k).trim(), postcode: val('dfp-' + k).trim() };
      const out = rowToOrder(row, x.idx, stateNow(), d.name);
      if (out.error) { x.fixError = out.error; break; }
      Object.assign(x, { order: { ...out.order, id: x.order.id, ref: x.order.ref }, raw: row, fixError: '', edited: true }); d.v++; break;
    }
    case 'draft-rejfix': case 'up-rejfix': { // a rejected row: correct it and bring it in
      const list = a === 'draft-rejfix' ? ui.odraft.errors : ui.upload.errors, k = +b.dataset.i, e = list[k];
      const row = { ...e.raw, address_line: val('rja-' + k).trim(), postcode: val('rjp-' + k).trim(), city: val('rjc-' + k).trim() || e.raw.city };
      if (a === 'draft-rejfix') {
        const out = rowToOrder(row, e.row - 2, stateNow(), ui.odraft.name);
        if (out.error) { e.error = out.error; e.raw = row; break; }
        list.splice(k, 1); ui.odraft.items.unshift({ order: out.order, include: true, to: '', raw: row, idx: e.row - 2, edited: true }); ui.odraft.v++;
      } else {
        const res = addOrders([row], ui.upload.name);
        if (res.errors.length) { e.error = res.errors[0].error; e.raw = row; break; }
        list.splice(k, 1); ui.upload.orders.push(...res.orders);
      }
      break;
    }
    case 'up-addr': emit({ type: 'edit_address', delivery_id: id, address: val('ua-' + id).trim(), postcode: val('up-' + id).trim(), source: 'dispatcher' }); break;
    case 'up-cancel': emit({ type: 'cancel', delivery_id: id, why: 'rejected at upload', source: 'dispatcher' }); break;
    case 'up-linkall': { const st = stateNow(); const ids = ui.upload.orders.map(o => st.byId.get(o.id)).filter(p => p && p.addrOpen && !p.links.length && p.status !== 'cancelled').map(p => p.id);
      if (ids.length) emit({ type: 'send_link', kind: 'address', delivery_ids: ids, source: 'dispatcher' }); break; }
    case 'perf-clear': Object.assign(ui.perf, { city: '', driver: '', zone: '' }); break;
    case 'zdate': ui.zoneDate = b.dataset.v; break;
    default: return;
  }
  render();
});

document.addEventListener('change', async e => {
  const t = e.target, a = t.dataset.act;
  if (a === 'offline') { ctx.sync.setForcedOffline(t.checked); render(); }
  else if (a === 'pick-driver') location.hash = '#/driver/' + t.value;
  else if (a === 'chan') ui.channel = t.value;
  else if (a === 'city') { ui.city = t.value; render(); }
  else if (a === 'showall') { ui.showAll = t.checked; render(); }
  else if (a === 'speed') { Clock.speed(+t.value); render(); }
  else if (a === 'jump') { if (t.value) Clock.jump(+t.value); t.value = ''; render(); }
  else if (a === 'pfs') { ui.pf[t.dataset.k] = t.value; ui.pf.page = 0; if (t.dataset.k === 'city') ui.pf.driver = ''; render(); }
  else if (a === 'sel') { t.checked ? ui.sel.add(t.dataset.id) : ui.sel.delete(t.dataset.id); render(); }
  else if (a === 'sel-page') { document.querySelectorAll('[data-act="sel"]').forEach(c => t.checked ? ui.sel.add(c.dataset.id) : ui.sel.delete(c.dataset.id)); render(); }
  else if (a === 'autolink') { write('sr.autolink', t.checked); render(); }
  else if (a === 'perfs') { ui.perf[t.dataset.k] = t.value; if (t.dataset.k === 'city') { ui.perf.driver = ''; ui.perf.zone = ''; } if (t.dataset.k === 'driver') ui.perf.zone = ''; render(); }
  else if (a === 'draft-nocheck') { const x = ui.odraft.items[+t.dataset.i]; x.noCheck = !t.checked; render(); }
  else if (a === 'draft-inc') { const x = ui.odraft.items[+t.dataset.i]; x.include = t.checked; ui.odraft.v++; render(); }
  else if (a === 'draft-to') { const x = ui.odraft.items[+t.dataset.i]; x.to = t.value; ui.odraft.v++; render(); }
  else if (a === 'doff') { emit({ type: 'driver_off', driver: t.dataset.driver, date: t.dataset.date, on: !t.checked, source: 'dispatcher' }); render(); }
  else if (a === 'zmove') { emit({ type: 'assign_zone', date: t.dataset.date, city: t.dataset.city, zone: t.dataset.zone, to: t.value, source: 'dispatcher' }); render(); }
  else if (a === 'csvfile' && t.files[0]) { const text = await t.files[0].text(); stageOrders(parseCSV(text), t.files[0].name); t.value = ''; render(); }
  else if (a === 'capture') { ui.capture = +t.value; render(); }
});
document.addEventListener('input', e => {
  const a = e.target.dataset.act;
  if (a === 'draft') { ui.draft = e.target.value; render(); }
  if (a === 'ptry') { ui.ptry = e.target.value; render(); }
  if (a === 'pq') { ui.pf.q = e.target.value; ui.pf.page = 0; render(); }
  if (a === 'capture') { ui.capture = +e.target.value; render(); }
  if (a === 'scrub') { Clock.set({ t: +e.target.value, playing: false }); render(); }
});
// dragging the day slider pauses the replay and moves the clock; let go to stay there
document.addEventListener('pointerdown', e => { if (e.target.id === 'dayslider') scrubbing = true; });
document.addEventListener('pointerup', () => { if (scrubbing) { scrubbing = false; render(); } });
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && e.target.id === 'draft') { e.preventDefault(); document.querySelector('[data-act="send"]')?.click(); }
  if (e.key === 'Enter' && e.target.id === 'cmsg') document.querySelector('[data-act="c-send"]')?.click();
});

// drag-and-drop a CSV onto the Add orders page
document.addEventListener('dragover', e => { const z = e.target.closest?.('#dropzone'); if (z) { e.preventDefault(); z.classList.add('over'); } });
document.addEventListener('dragleave', e => { e.target.closest?.('#dropzone')?.classList.remove('over'); });
document.addEventListener('drop', async e => {
  const z = e.target.closest?.('#dropzone'); if (!z) return; e.preventDefault();
  const f = e.dataTransfer.files[0]; if (!f) return;
  stageOrders(parseCSV(await f.text()), f.name); render();
});
window.addEventListener('hashchange', () => { document.querySelector('details.more')?.removeAttribute('open'); ui.seenKeys = null; ui.flashKeys.clear(); ui.reassignOpen = null; render(); window.scrollTo(0, 0); });
// While playing, redraw when the sim minute changes; never while someone is typing or picking.
let lastMin = null;
setInterval(() => {
  const now = Clock.now(), typing = document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName) && document.activeElement.type !== 'checkbox' && document.activeElement.type !== 'range';
  if (now >= DAY_END && Clock.state().playing) Clock.pause();
  if (now !== lastMin) { lastMin = now; typing ? clockBar() : render(); }
}, 500);
syncFor('office');
render();

// offline: save the app on the device so it opens with no signal (sw.js)
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(err => console.warn('offline mode unavailable:', err.message));
