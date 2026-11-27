// Parcel-centred screens: Parcels (home), parcel detail, Intake, Zones and Tomorrow's plan.
import { ctx, ui, esc, dLabel, RISK_LABEL, fmt, syncFor, stateNow, dateLabel, money } from './ctx.js?v=13';
import { STAGES, ASSUME, SHIFT_END, MIN_PER_STOP } from './state.js?v=13';
import { capFor, checkAddress, h01, normPostcode, classifyAddress } from './rules.js?v=13';
import { derive } from './state.js?v=13';
import { Clock } from './sync.js?v=13';
import { read } from './sync.js?v=13';
import { statusChip } from './views_v1.js?v=13';

export const DRV_COLORS = ['#2f6fd0', '#e06a1b', '#17956a', '#9c4fd1'];
const STAGE_ORDER = Object.keys(STAGES);
const cityDrivers = city => ctx.day.drivers.filter(d => d.city === city);
const colorOf = id => { const d = ctx.driverById.get(id); if (!d) return '#999'; return DRV_COLORS[cityDrivers(d.city).findIndex(x => x.id === id) % 4]; };
const stageChip = p => {
  const cls = { delivered: 'ok', failed: 'bad', needs_fix: 'warn', on_hold: 'warn', cancelled: 'bad', returned: 'bad', rebooked: 'info', out_for_delivery: 'info' }[p.stage] || '';
  return `<span class="chip ${cls}">${STAGES[p.stage]}${p.stage === 'rebooked' && p.rebook_for ? ' → ' + esc(p.rebook_for) : ''}</span>`;
};
const flagChips = p => [
  ...p.risk.map(r => `<span class="chip warn">${RISK_LABEL[r]}</span>`),
  p.addrOpen ? '<span class="chip warn">address unconfirmed</span>' : '',
  p.fixed?.app ? `<span class="chip ok">address ${p.fixed.by === 'customer' ? 'confirmed by customer' : 'fixed'}</span>` : '',
  p.customer.confirmed != null ? '<span class="chip ok">will be in</span>' : '',
  p.customer.neighbour ? '<span class="chip ok">neighbour</span>' : '',
  p.service === 'express' ? '<span class="chip bad">express</span>' : '',
  p.priority && !['delivered', 'cancelled', 'returned'].includes(p.status) ? '<span class="chip info">first on route</span>' : '',
  p.atRisk ? '<span class="chip warn">at risk</span>' : '',
].join(' ');

// ---------------------------------------------------------------- Parcels (home)
export function viewParcels() {
  syncFor('office');
  const st = stateNow(), day = ctx.day, f = ui.pf;
  const inDate = p => f.date === 'all' ? true : f.date === 'today' ? (p.date === day.date || p.origDate === day.date) : p.date === day.tomorrow;
  const base = st.parcels.filter(inDate);
  const qn = f.q.trim().toLowerCase();
  const rows = base.filter(p => (!f.stage || p.stage === f.stage) && (!f.city || p.city === f.city) && (!f.driver || p.driver === f.driver)
    && (!f.merchant || p.merchant === f.merchant) && (!f.zone || p.zone === f.zone)
    && (!qn || [p.ref, p.id, p.postcode, p.merchant, p.name, p.address].some(v => String(v).toLowerCase().includes(qn))));
  rows.sort((a, b) => (a.city.localeCompare(b.city)) || ((a.driver || '').localeCompare(b.driver || '')) || ((a.seq ?? 999) - (b.seq ?? 999)) || a.ref.localeCompare(b.ref));
  const byStage = {}; for (const p of base) byStage[p.stage] = (byStage[p.stage] || 0) + 1;
  const PAGE = 100, pages = Math.max(1, Math.ceil(rows.length / PAGE)); f.page = Math.min(f.page, pages - 1);
  const shown = rows.slice(f.page * PAGE, f.page * PAGE + PAGE);
  const opt = (v, cur, l = v) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`;
  const zonesList = [...new Set(st.parcels.map(p => p.zone))].sort();
  const sel = [...ui.sel].filter(id => st.byId.get(id)?.visible);
  const selCity = sel.length ? st.byId.get(sel[0]).city : null;
  const eod = st.now >= 19 * 60;

  return `<div class="wrap">
  ${intro(st)}
  <div class="row spread"><h1>Parcels <small class="muted">${rows.length} of ${base.length} ${f.date === 'all' ? '' : dateLabel(f.date === 'today' ? day.date : day.tomorrow).toLowerCase()}</small></h1>
    <div class="row"><a class="chip info" href="#/intake">+ Upload or add orders</a>${eod ? '<a class="chip ok" href="#/impact">End-of-day summary →</a>' : ''}</div></div>
  <div class="row" style="margin-bottom:8px">
    ${['today', 'tomorrow', 'all'].map(d => `<button class="sm ${f.date === d ? 'primary' : ''}" data-act="pf" data-k="date" data-v="${d}">${d === 'all' ? 'Today + tomorrow' : d[0].toUpperCase() + d.slice(1)}</button>`).join('')}
    <span class="muted">|</span>
    <button class="sm ${!f.stage ? 'primary' : 'ghost'}" data-act="pf" data-k="stage" data-v="">All stages</button>
    ${STAGE_ORDER.filter(s => byStage[s] || (f.date !== 'tomorrow' && ['at_hub', 'out_for_delivery', 'delivered', 'failed'].includes(s)) || f.stage === s).map(s => `<button class="sm ${f.stage === s ? 'primary' : 'ghost'}" data-act="pf" data-k="stage" data-v="${s}">${STAGES[s]} <b>${byStage[s] || 0}</b></button>`).join('')}
  </div>
  <div class="row" style="margin-bottom:8px">
    <input id="pq" data-act="pq" placeholder="Search ref, postcode, merchant, name" value="${esc(f.q)}" style="min-width:260px">
    <select data-act="pfs" data-k="city"><option value="">All cities</option>${['Manchester', 'Leeds', 'Birmingham'].map(c => opt(c, f.city)).join('')}</select>
    <select data-act="pfs" data-k="driver"><option value="">All drivers</option>${day.drivers.filter(d => !f.city || d.city === f.city).map(d => opt(d.id, f.driver, d.label + ' · ' + d.city)).join('')}</select>
    <select data-act="pfs" data-k="merchant"><option value="">All merchants</option>${day.merchants.map(([, n]) => opt(n, f.merchant)).join('')}${[...new Set(st.parcels.map(p => p.merchant))].filter(m => !day.merchants.some(([, n]) => n === m)).map(m => opt(m, f.merchant)).join('')}</select>
    <select data-act="pfs" data-k="zone"><option value="">All zones</option>${zonesList.map(z => opt(z, f.zone)).join('')}</select>
    ${f.q || f.city || f.driver || f.merchant || f.zone || f.stage ? '<button class="sm ghost" data-act="pf-clear">Clear filters</button>' : ''}
  </div>
  ${sel.length ? `<div class="card note row">${sel.length} selected ·
    <select id="bulk-to"><option value="">Reassign to…</option>${cityDrivers(selCity).map(d => `<option value="${d.id}">${d.label}</option>`).join('')}</select><button class="sm" data-act="bulk-reassign">Reassign</button>
    <select id="bulk-date"><option value="${day.date}">Today</option><option value="${day.tomorrow}">Tomorrow</option><option value="2026-11-28">Sat 28 Nov</option></select><button class="sm" data-act="bulk-date">Move date</button>
    <button class="sm" data-act="bulk-link">Send confirm link</button><button class="sm" data-act="bulk-hold">Hold</button>
    <button class="sm ghost" data-act="sel-clear">Clear selection</button>
    ${new Set(sel.map(id => st.byId.get(id).city)).size > 1 ? '<small class="muted">Reassign works within one city; pick parcels from one city.</small>' : ''}</div>` : ''}
  <div class="card" style="overflow-x:auto;padding:0"><table class="ptable">
    <tr><th><input type="checkbox" data-act="sel-page" ${shown.length && shown.every(p => ui.sel.has(p.id)) ? 'checked' : ''}></th><th>Order</th><th>Merchant</th><th>Customer</th><th>Deliver to</th><th>Zone</th><th>Driver</th><th>Stop</th><th>Window</th><th>ETA / done</th><th>Status</th><th>Flags</th></tr>
    ${shown.map(p => `<tr>
      <td><input type="checkbox" data-act="sel" data-id="${p.id}" ${ui.sel.has(p.id) ? 'checked' : ''}></td>
      <td><a href="#/p/${p.ref}"><b>${p.ref}</b></a>${f.date === 'all' || p.date !== p.origDate ? `<br><small class="muted">${dateLabel(p.date)}</small>` : ''}</td>
      <td>${esc(p.merchant)}<br><small class="muted">${p.channel.replace('_', ' ')}</small></td>
      <td>${esc(p.name)}</td>
      <td>${esc(p.address)}<br><b>${esc(p.postcode)}</b> <small class="muted">${p.city}</small><br><small class="muted">${esc(p.propLabel || '')} · ~${Math.round(p.dropMin)} min at door</small></td>
      <td>${esc(p.zone)}</td>
      <td class="nowrap">${p.driver ? `<span class="dot" style="background:${colorOf(p.driver)}"></span>${dLabel(p.driver)}` : '<span class="muted">–</span>'}</td>
      <td>${p.driver ? p.seq ?? '–' : '–'}</td>
      <td>${fmt(p.win_start)}–${fmt(p.win_end)}</td>
      <td>${p.done_at != null && ['delivered', 'failed', 'returned'].includes(p.status) ? fmt(p.done_at) : p.eta != null && p.status === 'pending' ? '~' + fmt(p.eta) : '–'}</td>
      <td>${stageChip(p)}</td>
      <td>${flagChips(p)}</td></tr>`).join('') || `<tr><td colspan="12" class="muted pad">${!st.parcels.length ? (read('sr.cleared', false) ? 'No orders. The data is cleared: <a href="#/intake">+ Add orders</a> to upload a CSV.' : 'No orders yet. Press ▶ Play.') : f.stage === 'out_for_delivery' ? `Nothing is out for delivery at ${fmt(st.now)}. Vans are out 08:40–17:00: drag the day slider at the top back to, say, 11:00.` : f.stage === 'at_hub' ? `Nothing is waiting at the hub at ${fmt(st.now)}. Parcels sit there 06:30–08:40: drag the day slider back.` : 'No parcels match.'}</td></tr>`}
  </table></div>
  ${pages > 1 ? `<div class="row" style="margin-top:8px">${Array.from({ length: pages }, (_, i) => `<button class="sm ${i === f.page ? 'primary' : 'ghost'}" data-act="pf" data-k="page" data-v="${i}">${i + 1}</button>`).join('')}</div>` : ''}
  </div>`;
}

function intro(st) {
  if (read('sr.introhide', false)) return '';
  const playing = st.now > 390;
  return `<div class="card intro"><div class="row spread"><b>Start here</b><button class="sm ghost" data-act="intro-hide">Hide</button></div>
  <small>${read('sr.cleared', false) ? `<b>Empty day:</b> the demo orders are cleared. ${st.parcels.length ? st.parcels.length + ' orders you uploaded are loaded.' : 'Go to <b>+ Add orders</b> and upload a CSV (or use the full-day file), then press Play.'} <a href="#/intake">Restore the demo data</a>` : `Today's 497 orders (Thu 26 Nov 2026) are <b>already loaded</b> from the data. You don't need to upload anything to start. To try your own CSV instead, <a href="#/intake">clear the data</a> first.`}</small>
  <div class="start">
    <div class="step"><b>1. Watch the day happen</b><small class="muted">Replays from 06:30: hub scans, vans out, deliveries, failures, driver texts. About 13 minutes at 60×.</small><br>
      <button class="primary" data-act="play60">${playing ? '▶ Keep playing at 60×' : '▶ Play the day at 60×'}</button></div>
    <div class="step"><b>2. Add orders</b><small class="muted">Upload a merchant CSV (there's a one-click sample) or type one order. Each gets an address check and a driver.</small><br>
      <a class="btn" href="#/intake">+ Add orders</a></div>
    <div class="step"><b>3. See what it's worth</b><small class="muted">The £ case: avoidable cost vs profit, and what this replay saved.</small><br>
      <a class="btn" href="#/impact">£ Impact</a></div>
  </div>
  <small class="muted">${read('sr.cleared', false) ? `Uploaded orders are simulated: hub scan 07:30, vans out 08:40, about ${8} min a stop, and failures at the rates in deliveries.csv for that address quality (good 8%, vague 18%, wrong postcode 24%).` : "Real data until 13:15; after that, outcomes are projected. Tomorrow's orders are simulated."}</small></div>`;
}

export const SIM_N = 420;
const CHANNEL = {
  api: ['API', "The merchant's shop or warehouse system sends each order to SwiftRoute by itself, no person involved"],
  portal: ['Web portal', "The merchant's staff type the order into SwiftRoute's website"],
  csv_upload: ['CSV upload', 'A spreadsheet of orders, like the file you upload above'],
  email: ['Email', 'Emailed in; SwiftRoute staff retype it (slow, typos happen)'],
  phone: ['Phone', 'Phoned in; staff type it with the "Add one order" form below'],
};
// who's working today: untick a driver for a day off; orders and open parcels adjust
function workingCard(st) {
  const day = ctx.day, T = day.date;
  const cities = ['Manchester', 'Leeds', 'Birmingham'].map(city => {
    const ds = cityDrivers(city), on = ds.filter(d => !st.off.has(T + '|' + d.id));
    const room = on.reduce((a, d) => a + Math.min(capFor(d), Math.floor((SHIFT_END - 520) / MIN_PER_STOP)), 0);
    const booked = st.parcels.filter(p => p.city === city && p.date === T && !['cancelled', 'returned'].includes(p.status)).length;
    return `<div class="step"><b>${city}</b> <small class="muted">${on.length} of ${ds.length} working</small>
      <div>${ds.map(d => `<label style="display:block;margin:3px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"><input type="checkbox" style="margin-right:6px" data-act="doff" data-driver="${d.id}" data-date="${T}" ${st.off.has(T + '|' + d.id) ? '' : 'checked'}><span class="dot" style="background:${colorOf(d.id)}"></span>${d.label} <small class="muted">${esc(d.name)} · ${st.parcels.filter(p => p.date === T && p.driver === d.id && !['cancelled', 'returned'].includes(p.status)).length} today, max ${capFor(d)}</small></label>`).join('')}</div>
      <small class="${booked > room ? 'bad' : 'muted'}">Room today ≈ ${room} stops · booked ${booked}${booked > room ? ' · over: the rest roll to tomorrow' : ''}</small></div>`;
  });
  return `<div class="card"><b>Who's working today</b> <small class="muted">Untick a driver for a day off. New orders skip them, their parcels that haven't left the hub go to the others, and what no one has room for moves to tomorrow, first on the route. Set this before uploading to see it plan around the gap.</small>
    <div class="start">${cities.join('')}</div></div>`;
}
// which data is loaded: the demo day from the CSVs, or an empty day with only uploads
function dataSourceCard(st) {
  const cleared = read('sr.cleared', false);
  const mine = st.parcels.filter(p => !p.fromData).length;
  return cleared
    ? `<div class="card intro"><div class="row spread"><span><b>Empty day.</b> <small>The demo orders are cleared. ${mine ? `${mine} orders you added are loaded.` : 'Upload a CSV below, then press ▶ Play.'} Drivers, zones and hubs stay.</small></span>
        <span class="row"><button class="sm" data-act="clear-data">Clear again</button><button class="sm ghost" data-act="restore-demo">Restore the demo data</button></span></div></div>`
    : `<div class="card"><div class="row spread"><span><small><b>Demo data loaded:</b> today's 497 orders and tomorrow's book come from the CSVs. Add <b>extra</b> orders below, or start from an empty day and upload your own.</small></span>
        <button class="sm" data-act="clear-data">Clear all data and start empty</button></div></div>`;
}

// ---------------------------------------------------------------- parcel detail
export function viewParcel(ref) {
  syncFor('office');
  const st = stateNow(), day = ctx.day;
  const p = st.byId.get(ref) || st.parcels.find(x => x.ref === String(ref).toUpperCase());
  if (!p || !p.visible) return `<div class="wrap"><h1>${esc(ref)}</h1><p class="muted">Not found${p ? ' yet: this order arrives at ' + fmt(p.received) : ''}.</p><a href="#/parcels">← Parcels</a></div>`;
  const d = ctx.driverById.get(p.driver);
  const open = !['delivered', 'returned', 'cancelled'].includes(p.status);
  const windows = [[p.win_start, p.win_end], ...[[540, 780], [780, 1020], [540, 660], [660, 780], [1020, 1260]].filter(([a, b]) => a !== p.win_start || b !== p.win_end)];
  return `<div class="wrap">
  <p><a href="#/parcels">← Parcels</a></p>
  <div class="row spread"><h1>${p.ref} <small class="muted">${p.id}</small></h1><div class="row">${stageChip(p)} ${flagChips(p)}</div></div>
  <div class="board">
    <div>
      <div class="card"><table class="kv">
        <tr><th>Delivery date</th><td>${dateLabel(p.date)}${p.date !== p.origDate ? ` <small class="muted">(was ${dateLabel(p.origDate)})</small>` : ''}</td></tr>
        <tr><th>Merchant</th><td>${esc(p.merchant)} · received ${fmt(p.received)}${p.received < 0 ? ' yesterday' : ''} via ${p.channel.replace('_', ' ')}</td></tr>
        <tr><th>Customer</th><td>${esc(p.name)} <small class="muted">${p.customer_id || ''}</small></td></tr>
        <tr><th>From</th><td>${(h => h ? `${h.id} hub, ${esc(h.address)}, ${p.city} <small class="muted">· vans load here from ${h.opens}. Merchants' parcels arrive overnight; the data has no merchant pickup addresses.</small>` : '–')(ctx.day.hubs[p.city])}</td></tr>
        <tr><th>Deliver to</th><td>${esc(p.address)}, <b>${esc(p.postcode)}</b>, ${p.city}${p.access_note ? `<br><small class="muted">Note: ${esc(p.access_note)}</small>` : ''}</td></tr>
        <tr><th>Place</th><td>${esc(p.propLabel || '')} · <b>~${Math.round(p.dropMin)} min at the door</b> <small class="muted">${p.propWhy ? esc(p.propWhy) : 'from the delivery data'} · plus ~4 min driving between stops; both go into the ETA and the driver's day</small></td></tr>
        <tr><th>Address check</th><td>${p.aq === 'good' ? '<span class="chip ok">OK</span>' : `<span class="chip warn">${p.aq.replace('_', ' ')}</span> ${esc((p.aq_reasons || []).join('; '))}`} ${p.fixed ? `<small>fixed ${fmt(p.fixed.t)} by ${p.fixed.by}${p.fixed.app ? '' : ' (as in the data)'}</small>` : ''}</td></tr>
        <tr><th>Zone</th><td>${esc(p.zone)} (${p.district})</td></tr>
        <tr><th>Driver</th><td>${d ? `<span class="dot" style="background:${colorOf(p.driver)}"></span><b>${d.label}</b> ${esc(d.name)} · ${d.vehicle} ${d.vehicle_type.replace(/_/g, ' ')} (${d.plate})` : '<span class="muted">not assigned yet</span>'}${p.assignRule ? `<br><small class="muted">Rule: ${esc(p.assignRule)}</small>` : ''}</td></tr>
        <tr><th>Stop</th><td>${p.driver ? p.seq ?? '–' : '–'}</td></tr>
        <tr><th>Window</th><td>${fmt(p.win_start)}–${fmt(p.win_end)} · ${p.service}</td></tr>
        <tr><th>${p.status === 'pending' ? 'ETA' : 'Done'}</th><td>${p.status === 'pending' && p.eta != null ? '~' + fmt(p.eta) : p.done_at != null ? fmt(p.done_at) : '–'}${p.projected && p.status !== 'pending' && p.fromData ? ' <small class="muted">(projected outcome)</small>' : ''}</td></tr>
        <tr><th>Payment</th><td>${p.payment === 'cod' ? `Cash on delivery £${p.cod_gbp.toFixed(2)}` : 'Prepaid'}</td></tr>
      </table>
      <div class="row" style="margin-top:8px"><a class="chip info" href="#/t/${p.ref}" target="_blank">Customer's tracking page</a>${p.driver && p.date === day.date ? `<a class="chip info" href="#/driver/${p.driver}" target="_blank">${dLabel(p.driver)}'s driver screen</a>` : ''}</div></div>
      ${open ? `<h2>Change</h2><div class="card grid" style="gap:10px">
        <div class="row"><b style="min-width:90px">Date</b><select id="pd-date">${[[day.date, 'Today'], [day.tomorrow, 'Tomorrow'], ['2026-11-28', 'Sat 28 Nov'], ['2026-11-30', 'Mon 30 Nov']].map(([v, l]) => `<option value="${v}" ${v === p.date ? 'selected' : ''}>${l}</option>`).join('')}</select><button class="sm" data-act="pd-date" data-id="${p.id}">Change date</button></div>
        <div class="row"><b style="min-width:90px">Window</b><select id="pd-win">${windows.map(([a, b]) => `<option value="${a}-${b}" ${a === p.win_start && b === p.win_end ? 'selected' : ''}>${fmt(a)}–${fmt(b)}</option>`).join('')}</select><button class="sm" data-act="pd-win" data-id="${p.id}">Change window</button></div>
        <div class="row"><b style="min-width:90px">Driver</b><select id="pd-drv">${cityDrivers(p.city).map(x => `<option value="${x.id}" ${x.id === p.driver ? 'selected' : ''}>${x.label} · ${x.vehicle_type.replace(/_/g, ' ')}</option>`).join('')}</select><button class="sm" data-act="pd-drv" data-id="${p.id}">Reassign</button></div>
        <div class="row"><b style="min-width:90px">Address</b><input id="pd-addr" value="${esc(p.address)}" style="flex:2;min-width:200px"><input id="pd-pc" value="${esc(p.postcode)}" style="width:100px"><button class="sm" data-act="pd-addr" data-id="${p.id}">Save + re-check</button></div>
        <div class="row"><b style="min-width:90px">Other</b>
          <button class="sm" data-act="pd-hold" data-id="${p.id}" data-on="${p.held ? '' : '1'}">${p.held ? 'Release hold' : 'Hold'}</button>
          ${p.addrOpen || p.risk.length ? `<button class="sm" data-act="pd-link" data-id="${p.id}" data-kind="${p.addrOpen ? 'address' : 'presence'}">Text customer a confirm link</button>` : ''}
          <button class="sm ghost" data-act="pd-cancel" data-id="${p.id}">Cancel order</button></div>
        <small class="muted">Every change is an event on this parcel's timeline; the driver's and customer's screens read the same timeline.</small>
      </div>` : ''}
    </div>
    <div><h2>Timeline</h2><div class="card timeline">
      ${p.timeline.map(e => `<div class="tl ${e.cls}"><span class="t">${fmt(e.t)}${e.t < 0 ? '<small> (yest.)</small>' : ''}</span><span class="who who-${e.who}">${e.who}</span><span>${esc(e.text)}</span></div>`).join('')}
      ${p.status === 'pending' && p.fromData && p.outcome && p.done_at == null ? '' : ''}
    </div>
    <small class="muted">data = from the CSVs · system = this app's rules · merchant / driver / dispatcher / customer = people (simulated replies are marked)</small></div>
  </div></div>`;
}

// ---------------------------------------------------------------- Intake
export function viewIntake() {
  syncFor('office');
  const st = stateNow(), day = ctx.day, B = day.baseline;
  const todayRecv = st.parcels.filter(p => p.received >= 0 && p.received <= st.now);
  const overnight = st.parcels.filter(p => p.received < 0);
  const ch = {}; for (const p of [...overnight, ...todayRecv]) ch[p.channel] = (ch[p.channel] || 0) + 1;
  const chTotal = Object.values(ch).reduce((a, b) => a + b, 0) || 1;
  const dataCh = B.intake_channels, dataTotal = Object.values(dataCh).reduce((a, b) => a + b, 0);
  const queue = st.parcels.filter(p => p.addrOpen && p.loadAt == null && p.status !== 'cancelled').sort((a, b) => a.date.localeCompare(b.date) || a.received - b.received);
  const autolink = read('sr.autolink', true);
  const flaggedAll = st.parcels.filter(p => p.flagged);
  const u = ui.upload, m = ui.manual || {};
  const merchants = day.merchants;
  return `<div class="wrap">
  <h1>Add orders</h1>
  ${dataSourceCard(st)}
  ${workingCard(st)}
  <div class="card dropzone" id="dropzone">
    <b>Upload a merchant CSV</b>
    <p><small>Drop a .csv file here, or</small></p>
    <div class="row" style="justify-content:center"><button class="primary" data-act="simfile">Use the full-day file (${SIM_N} orders for today, 3 cities)</button><button data-act="sample">Use the small sample (41 orders for tomorrow)</button>
      <label class="btn" style="cursor:pointer">Choose a file…<input type="file" id="csvfile" accept=".csv,text/csv" data-act="csvfile" style="display:none"></label></div>
    <p><small class="muted">Columns: <code>order_intake.csv</code>'s, plus <code>customer_name, address_line, postcode, city, payment_mode, cod_amount_gbp</code>. Download <a href="data/sim_day_orders.csv" download>the full-day file</a> or <a href="data/sample_merchant_orders.csv" download>the small sample</a> to see the format. Rows dated today go out with the vans at 08:40 if they're in by 08:25; later ones are carried to tomorrow at 19:00.</small></p>
    ${u && !ui.odraft ? uploadResult(u, st) : ''}
  </div>
  ${ui.odraft ? draftView(ui.odraft, st) : ''}
  <div class="board">
  <div>
    <h2>Where today's orders came from</h2>
    <div class="card"><div class="row" style="margin-bottom:6px"><span class="stat">${overnight.length + todayRecv.length}</span><small class="muted">${read('sr.cleared', false) ? 'orders you added (the demo data is cleared)' : `${overnight.length} overnight (yesterday 09:00 to midnight) + ${todayRecv.length} since midnight, from the demo data${st.parcels.some(p => !p.fromData) ? ' plus what you added' : ''}`}</small></div>
      <table><tr><th>How it arrived</th><th>What that means</th><th>Today</th><th class="muted">Jun–Nov, for comparison</th></tr>
      ${[...new Set([...Object.keys(dataCh), ...Object.keys(ch)])].sort((a, b) => (ch[b] || 0) - (ch[a] || 0) || (dataCh[b] || 0) - (dataCh[a] || 0)).map(c => `<tr class="${ch[c] ? '' : 'muted'}"><td class="nowrap"><b>${CHANNEL[c]?.[0] || esc(c)}</b></td><td><small>${CHANNEL[c]?.[1] || ''}</small></td>
        <td class="nowrap">${ch[c] ? `<b>${ch[c]}</b> <small class="muted">${Math.round(100 * ch[c] / chTotal)}%</small>` : '<small>0</small>'}</td>
        <td class="nowrap muted"><small>${dataCh[c] ? Math.round(100 * dataCh[c] / dataTotal) + '%' : '–'}</small></td></tr>`).join('')}</table>
      <small class="muted">A file you upload here always counts as CSV upload. All channels go through the same address check and zone rule.</small></div>

    <h2>Add one order</h2>
    <div class="card grid" style="gap:8px">
      <div class="row"><select id="mf-merchant">${merchants.map(([id, n]) => `<option value="${id}">${esc(n)}</option>`).join('')}</select>
        <select id="mf-date"><option value="${day.tomorrow}">Tomorrow</option><option value="${day.date}">Today</option></select>
        <select id="mf-service"><option>standard</option><option>express</option></select>
        <select id="mf-pay"><option value="prepaid">Prepaid</option><option value="cod">Cash on delivery</option></select><input id="mf-cod" placeholder="£ COD" style="width:80px"></div>
      <div class="row"><input id="mf-name" placeholder="Customer name" value="${esc(m.name || '')}"><input id="mf-addr" placeholder="Address line, e.g. 12 Church Road" style="flex:1;min-width:200px" value="${esc(m.address || '')}"><input id="mf-pc" placeholder="Postcode" style="width:100px" value="${esc(m.postcode || '')}"></div>
      <div class="row"><button class="primary" data-act="manual">Check + add</button><small class="muted">Try "Flat above the bakery" with M20 2BW to see the vague-address flag.</small></div>
      ${m.result ? `<div class="note">${m.result}</div>` : ''}
    </div>
  </div>
  <div>
    <h2>Address needs a fix (${queue.length})</h2>
    <div class="card"><label class="switch"><input type="checkbox" data-act="autolink" ${autolink ? 'checked' : ''}> Text flagged customers a confirm link automatically</label>
      <p class="muted"><small>${flaggedAll.length} of ${st.parcels.length} orders so far (${Math.round(100 * flaggedAll.length / Math.max(1, st.parcels.length))}%) were flagged vague or wrong-postcode at intake (data: ${Math.round(100 * (B.address_intake.vague + B.address_intake.wrong_postcode) / B.address_intake.total)}% of all orders, and only ${B.address_intake.corrected_before_dispatch.toLocaleString()} of ${(B.address_intake.vague + B.address_intake.wrong_postcode).toLocaleString()} were corrected before dispatch).
      Links go out from 07:00. <b>Simulated:</b> ${ASSUME.response_rate * 100}% of customers reply within about 2 hours (an assumption; there's no response data).</small></p>
      <p class="muted"><small>${st.stats.fixesApp} fixed or confirmed through the app so far, ${st.stats.fixesData} fixed by hand (as in the data).</small></p></div>
    ${queue.slice(0, 25).map(p => `<div class="card exc risk"><div class="row spread"><span><a href="#/p/${p.ref}"><b>${p.ref}</b></a> · ${dateLabel(p.date)} · ${dLabel(p.driver)}</span><span class="chip warn">${p.aq.replace('_', ' ')}</span></div>
      <small>${esc(p.name)}, ${esc(p.address)}, <b>${esc(p.postcode)}</b> (${esc(p.zone)})</small><br>
      <small class="muted">${p.links.length ? `Link sent ${fmt(p.links[p.links.length - 1].t)}, no reply yet` : 'No link sent'}${p.scanAt != null ? ' · at hub, loads soon' : ''}</small>
      <div class="acts row"><a class="sm chip info" href="#/p/${p.ref}">Fix address</a><button class="sm" data-act="pd-link" data-id="${p.id}" data-kind="address">Send link${p.links.length ? ' again' : ''}</button></div></div>`).join('') || '<p class="muted">Nothing waiting.</p>'}
    ${queue.length > 25 ? `<p class="muted"><small>+${queue.length - 25} more (they show an "address unconfirmed" flag in Parcels).</small></p>` : ''}
    <h2>How orders are assigned</h2>
    <div class="card"><small><b>A simple rule, not route optimisation.</b> Each zone has one owner driver per day (balanced on typical volume and van size). A new order goes to its zone's owner; if that driver is full, to the least-loaded driver in the city. Stops are numbered zone by zone outward from the hub. Move a zone on <a href="#/zones">Zones</a> or <a href="#/tomorrow">Tomorrow</a> and new orders follow.
    Today's routes come from the data (built by hand, ${B.hours_per_day.morning_route_build} h a day across the three cities).</small></div>
  </div></div></div>`;
}

function uploadResult(u, st) {
  const ok = u.orders, bad = u.errors;
  const byDrv = {};
  for (const o of ok) { const p = st.byId.get(o.id); if (p?.driver) byDrv[p.driver] = (byDrv[p.driver] || 0) + 1; }
  const flagged = ok.filter(o => o.aq !== 'good').map(o => st.byId.get(o.id) || o);
  const open = flagged.filter(p => p.addrOpen && p.status !== 'cancelled');
  const unsent = open.filter(p => !(p.links || []).length);
  const rolled = ok.map(o => st.byId.get(o.id)).filter(p => p?.rolled);
  const todo = open.length + bad.length;
  const rowState = p => p.status === 'cancelled' ? '<span class="chip bad">Cancelled</span>'
    : !p.addrOpen ? `<span class="chip ok">✓ ${p.fixed?.by === 'customer' ? 'Customer confirmed' : 'Fixed'}</span>`
    : (p.links || []).length ? `<small class="muted">Link sent ${fmt(p.links[p.links.length - 1].t)}, no reply yet</small>` : '<small class="muted">Not texted yet</small>';
  return `<div class="card" style="text-align:left;margin-top:12px">
    <div class="row"><b>${esc(u.name)}</b><span class="chip ok">${ok.length} added</span>${u.texted ? `<span class="chip info">${u.texted} texted to confirm their address</span>` : ''}${rolled.length ? `<span class="chip warn">${rolled.length} moved to tomorrow: no room today</span>` : ''}${u.dupes ? `<span class="chip">${u.dupes} already loaded</span>` : ''}${u.skipped ? `<span class="chip">${u.skipped} left out</span>` : ''}
      ${ok.length ? `<a class="btn" style="margin-left:auto" href="${ok.some(o => o.date === ctx.day.date) ? '#/zones' : '#/tomorrow'}">See them on Zones →</a>` : ''}</div>
    ${Object.keys(byDrv).length ? `<p><small class="muted">Assigned by zone:</small> ${Object.entries(byDrv).sort().map(([d, n]) => `<span class="chip"><span class="dot" style="background:${colorOf(d)}"></span>${dLabel(d)} ${n}</span>`).join(' ')}</p>` : ''}
    ${rolled.length ? `<p><small>${rolled.length} of today's orders didn't fit: the drivers working in ${[...new Set(rolled.map(p => p.city))].join(', ')} are full or would finish after ${fmt(SHIFT_END)}. They're booked for tomorrow, first on the route, and the customer is told.</small></p>` : ''}
    ${flagged.length || bad.length ? `<div class="note" style="margin:8px 0"><b>${todo ? `${todo} need${todo === 1 ? 's' : ''} you` : 'Nothing left to do'}</b>
      <small>${todo ? `For each row below: <b>correct the address</b> and press Save (it's re-checked at once), <b>text the customer</b> a link to confirm it themselves, or <b>cancel</b> the order. The rest of the file is assigned and needs nothing.` : 'Every flagged address is fixed, confirmed or cancelled.'}</small>
      ${unsent.length ? `<button class="sm primary" data-act="up-linkall" style="margin-left:8px">Text all ${unsent.length} not yet texted</button>` : ''}</div>
    <div style="overflow:auto;max-height:520px"><table class="ptable">
      <tr><th>Order</th><th>Problem</th><th>Address (edit here)</th><th>Status</th><th>Actions</th></tr>
      ${bad.map((e, i) => `<tr><td><b>${esc(e.ref)}</b><br><small class="muted">row ${e.row} · not added</small></td><td><span class="chip bad">Rejected</span><br><small>${esc(e.error)}</small></td>
        <td class="nowrap"><input id="rja-${i}" value="${esc(e.raw?.address_line || '')}" style="width:210px"> <input id="rjp-${i}" value="${esc(e.raw?.postcode || '')}" placeholder="Postcode" style="width:84px"> <input id="rjc-${i}" value="${esc(e.raw?.city || '')}" placeholder="City" style="width:96px"></td>
        <td><small class="muted">We deliver in Manchester, Leeds and Birmingham postcodes only</small></td>
        <td class="nowrap"><button class="sm primary" data-act="up-rejfix" data-i="${i}">Fix + add</button></td></tr>`).join('')}
      ${flagged.map(p => { const live = p.addrOpen && p.status !== 'cancelled';
        return `<tr class="${live ? '' : 'muted'}"><td><a href="#/p/${p.ref}"><b>${p.ref}</b></a><br><small class="muted">${esc(p.name)} · ${dLabel(p.driver)}</small></td>
        <td><span class="chip ${p.aq === 'good' ? 'ok' : 'warn'}">${o2label(p)}</span><br><small>${esc((p.aq_reasons || []).join('; '))}</small></td>
        <td class="nowrap">${live ? `<input id="ua-${p.id}" value="${esc(p.address)}" style="width:210px"> <input id="up-${p.id}" value="${esc(p.postcode)}" style="width:84px">` : `${esc(p.address)}, <b>${esc(p.postcode)}</b>`}</td>
        <td>${rowState(p)}</td>
        <td class="nowrap">${live ? `<button class="sm primary" data-act="up-addr" data-id="${p.id}">Save + re-check</button> <button class="sm" data-act="pd-link" data-id="${p.id}" data-kind="address">${(p.links || []).length ? 'Text again' : 'Text link'}</button> <button class="sm ghost" data-act="up-cancel" data-id="${p.id}">Cancel order</button>` : ''}</td></tr>`; }).join('')}
    </table></div>
    <small class="muted">The customer's link opens their tracking page with a "confirm or correct your address" box. Simulated: ${ASSUME.response_rate * 100}% reply within about 2 hours. Fixed rows stay listed here, greyed out, until the next upload.</small>` : '<p><small class="muted">Every address passed the check. Nothing to do.</small></p>'}
  </div>`;
}
const o2label = o => o.aq === 'vague' ? 'Vague address' : o.aq === 'wrong_postcode' ? 'Wrong postcode' : 'Fixed';

// ---------------------------------------------------------------- draft (review before adding)
let draftCache = { v: null, st: null };
function draftView(d, st) {
  const inc = d.items.filter(x => x.include);
  const key = d.v + '|' + inc.length + '|' + st.now + '|' + ctx.sync.all().length;
  if (draftCache.v !== key) {
    // preview = the real state with these orders added now: same zone rule, rota and capacity
    const ev = { id: 'draft', type: 'orders_received', orders: inc.map(x => x.order), batch: d.name, source: 'merchant', at: st.now, received: st.now };
    const extra = [...ctx.sync.outbox(), ev, ...inc.filter(x => x.to).map((x, i) => ({ id: 'draft-r' + i, type: 'reassign', delivery_id: x.order.id, to: x.to, source: 'dispatcher', at: st.now, received: st.now }))];
    draftCache = { v: key, st: derive(ctx.day, ctx.sync.all(), st.now, extra, { known: ctx.known, autolink: false, cleared: read('sr.cleared', false), ab: ctx.ab }) };
  }
  const P = draftCache.st, day = ctx.day;
  const flagged = d.items.filter(x => x.order.aq !== 'good');
  const kinds = {}; let door = 0; for (const x of inc) { const k = x.order.propLabel.split(',')[0]; kinds[k] = (kinds[k] || 0) + 1; door += x.order.dropMin; }
  const byDrv = {}; let rolled = 0; for (const x of inc) { const p = P.byId.get(x.order.id); if (p?.rolled) rolled++; else if (p?.driver) byDrv[p.driver] = (byDrv[p.driver] || 0) + 1; }
  const shown = d.items.map((x, i) => ({ x, i })).filter(({ x }) => !d.onlyFlagged || x.order.aq !== 'good');
  const today = d.items.some(x => x.order.date === day.date);
  return `<div class="card" id="draft" style="border:2px solid var(--brand)">
    <div class="row spread"><h2 style="margin:0">Draft: ${esc(d.name)} <small class="muted">nothing is added until you press Add</small></h2>
      <span class="row"><button class="sm ghost" data-act="draft-discard">Discard</button><button class="primary" data-act="draft-add" ${inc.length ? '' : 'disabled'}>Add ${inc.length} order${inc.length === 1 ? '' : 's'}${d.sendCheck && flagged.filter(x => x.include).length ? ` + text ${flagged.filter(x => x.include).length}` : ''}</button></span></div>
    <div class="row" style="margin:6px 0">
      <span class="chip ok">${inc.length} of ${d.items.length} selected</span>
      ${flagged.length ? `<span class="chip warn">${flagged.length} address${flagged.length === 1 ? '' : 'es'} not verified</span>` : '<span class="chip ok">all addresses verified</span>'}
      ${d.errors.length ? `<span class="chip bad">${d.errors.length} rejected</span>` : ''}${d.dupes ? `<span class="chip">${d.dupes} already loaded</span>` : ''}
      ${Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<span class="chip">${esc(k)} ${n}</span>`).join('')}
      <span class="chip info">~${Math.round(door / 60 * 10) / 10} h at doors in all</span>
      ${rolled ? `<span class="chip warn">${rolled} won't fit today → tomorrow</span>` : ''}
    </div>
    <div class="note row spread">
      <span>${flagged.length ? `<b>Address check for all ${flagged.length} unverified</b>: ${d.sendCheck ? `on Add, each of these customers gets a "please confirm your address" text with a link (simulated SMS).` : 'off: no texts will be sent; they wait in "Address needs a fix" below.'}` : 'Every address passed the check.'}</span>
      ${flagged.length ? `<button class="sm ${d.sendCheck ? 'primary' : ''}" data-act="draft-check">${d.sendCheck ? '✓ Send address check' : 'Send address check to all unverified'}</button>` : ''}</div>
    ${flagged.length || d.errors.length ? `<p style="margin:6px 0"><small><b>What to do:</b> rows in yellow have an address the check couldn't confirm. Correct it in the row and press <b>Re-check</b>, or untick <b>Add</b> to leave the order out. ${d.errors.length ? 'Rejected rows (red, at the top) are not in the file until you fix them. ' : ''}Then press <b>Add</b> at the top.</small></p>` : ''}
    ${Object.keys(byDrv).length ? `<p style="margin:6px 0"><small class="muted">Drivers, by the zone rule and today's rota:</small> ${Object.entries(byDrv).sort().map(([id, n]) => `<span class="chip"><span class="dot" style="background:${colorOf(id)}"></span>${dLabel(id)} ${n}</span>`).join(' ')}</p>` : ''}
    <div class="row" style="margin:6px 0"><button class="sm ghost" data-act="draft-all" data-v="1">Select all</button><button class="sm ghost" data-act="draft-all" data-v="0">Select none</button>
      <button class="sm ${d.onlyFlagged ? 'primary' : 'ghost'}" data-act="draft-flagged">Only unverified addresses</button>
      <small class="muted">Untick a row to leave it out. Change the driver to override the zone rule.${today ? ' Rows for today go out at 08:40 if added by 08:25.' : ''}</small></div>
    <div style="overflow:auto;max-height:560px"><table class="ptable">
      <tr><th>Add</th><th>Order</th><th>Customer</th><th>Deliver to</th><th>Zone</th><th>Driver</th><th>Address check</th><th>Place</th><th>At door</th><th>Day</th></tr>
      ${d.errors.map((e, i) => `<tr style="background:var(--bad-bg,#fdecea)"><td><small class="muted">–</small></td><td><b>${esc(e.ref)}</b><br><small class="muted">row ${e.row}</small></td><td>${esc(e.raw?.customer_name || '')}</td>
        <td class="nowrap" colspan="3"><input id="rja-${i}" value="${esc(e.raw?.address_line || '')}" style="width:190px"> <input id="rjp-${i}" value="${esc(e.raw?.postcode || '')}" placeholder="Postcode" style="width:80px"> <input id="rjc-${i}" value="${esc(e.raw?.city || '')}" placeholder="City" style="width:90px"> <button class="sm primary" data-act="draft-rejfix" data-i="${i}">Fix + include</button></td>
        <td colspan="4"><span class="chip bad">Rejected</span> <small>${esc(e.error)}</small></td></tr>`).join('')}
      ${shown.map(({ x, i }) => { const o = x.order, p = P.byId.get(o.id); const drivers = day.drivers.filter(dd => dd.city === o.city); const warn = o.aq !== 'good';
        return `<tr class="${x.include ? '' : 'muted'}" ${warn && x.include ? 'style="background:var(--warn-bg,#fff8e1)"' : ''}><td><input type="checkbox" data-act="draft-inc" data-i="${i}" ${x.include ? 'checked' : ''}></td>
        <td><b>${esc(o.ref)}</b><br><small class="muted">${esc(o.merchant)}</small></td><td>${esc(o.name)}</td>
        <td${warn ? ' class="nowrap"' : ''}>${warn && x.include ? `<input id="dfa-${i}" value="${esc(o.address)}" style="width:190px"><br><input id="dfp-${i}" value="${esc(o.postcode)}" style="width:80px"> <button class="sm" data-act="draft-fix" data-i="${i}">Re-check</button>${x.fixError ? `<br><small class="bad">${esc(x.fixError)}</small>` : ''}` : `${esc(o.address)}<br><b>${esc(o.postcode)}</b>`} <small class="muted">${o.city}</small>${x.edited && !warn ? ' <span class="chip ok">edited</span>' : ''}</td><td>${esc(o.zone)}</td>
        <td class="nowrap">${x.include ? `<select data-act="draft-to" data-i="${i}"><option value="">${p?.rolled ? 'none today' : p?.driver ? 'Auto: ' + dLabel(p.driver) : 'Auto'}</option>${drivers.map(dd => `<option value="${dd.id}" ${x.to === dd.id ? 'selected' : ''}>${dd.label}</option>`).join('')}</select>${p?.assignRule && !x.to ? `<br><small class="muted">${esc(p.assignRule)}</small>` : ''}` : '<small class="muted">left out</small>'}</td>
        <td>${o.aq === 'good' ? '<span class="chip ok">OK</span>' : `<span class="chip warn">${o.aq === 'vague' ? 'Vague' : 'Wrong postcode'}</span><br><small class="muted">${esc(o.aq_reasons.join('; '))}</small>${d.sendCheck && x.include ? `<br><label class="nowrap"><input type="checkbox" data-act="draft-nocheck" data-i="${i}" ${x.noCheck ? '' : 'checked'}> <small>text a confirm link on Add</small></label>` : ''}`}</td>
        <td>${esc(o.propLabel)}<br><small class="muted">${esc(o.propWhy)}</small></td><td><b>~${Math.round(o.dropMin)} min</b></td>
        <td>${p?.rolled ? '<span class="chip warn">Tomorrow (no room)</span>' : o.date === day.date ? 'Today' : o.date === day.tomorrow ? 'Tomorrow' : esc(o.date)}</td></tr>`; }).join('')}
    </table></div>
    <small class="muted">Place type: known addresses use the delivery history (customers.csv); new ones are read from the text (Flat 4C = flat on floor 4, a business name = office, number + street = house). Minutes at the door are medians from deliveries.csv. Text rules get the type right 98.5% of the time on the customer list (node test/address_class_test.mjs).</small>
  </div>`;
}

// normalise a merchant row into an order (runs before the event is written)
export function rowToOrder(r, i, st, batch) {
  const day = ctx.day;
  const chk = checkAddress({ address: r.address_line, postcode: r.postcode, city: r.city }, day, ctx.known);
  const ref = (r.order_ref || `ORD-M${String(Date.now()).slice(-5)}${i}`).toUpperCase();
  if (!chk.ok) return { error: chk.error, ref };
  if (st.parcels.some(p => p.ref === ref)) return { dupe: true, ref };
  const merchant = day.merchants.find(([id]) => id === r.merchant_id)?.[1] || r.merchant_name || 'Unknown merchant';
  const pay = r.payment_mode === 'cod' ? 'cod' : 'prepaid';
  const risk = []; if (chk.quality !== 'good') risk.push('address_' + chk.quality); if (pay === 'cod') risk.push('cod');
  const jitter = (k) => (h01(ref, k) - 0.5) * 0.02;
  const place = classifyAddress(r.address_line, chk.postcode, ctx.ab);
  return { order: {
    id: r.delivery_id || 'DL-' + ref.replace(/^[A-Z]+-/, 'U'), ref, date: r.requested_delivery_date || day.tomorrow,
    merchant, merchant_id: r.merchant_id || '', channel: r.intake_channel || 'csv_upload', service: r.service_requested === 'express' ? 'express' : 'standard',
    aq: chk.quality, aq_reasons: chk.reasons, customer_id: r.customer_id || '', name: r.customer_name || '',
    address: r.address_line, postcode: chk.postcode, district: chk.district, city: chk.city, zone: chk.zone,
    lat: +(chk.lat + jitter('lat')).toFixed(5), lng: +(chk.lng + jitter('lng')).toFixed(5),
    property: place.type, floor: place.floor ?? 0, lift: 'n/a', dropMin: place.dropMin, propLabel: place.label, propWhy: place.why, propKnown: !!place.known, access_note: r.notes || '', weight: '', payment: pay, cod_gbp: pay === 'cod' ? +(r.cod_amount_gbp || 0) : 0,
    win_start: null, win_end: null, risk, batch,
  } };
}
export { normPostcode };

// ---------------------------------------------------------------- Zones + Tomorrow's plan
export function viewZones(fixedDate) {
  syncFor('office');
  const st = stateNow(), day = ctx.day;
  const date = fixedDate || (ui.zoneDate === 'tomorrow' ? day.tomorrow : day.date);
  const city = ui.zoneCity, all = city === 'all';
  const tomorrow = date === day.tomorrow;
  const cities = all ? ['Manchester', 'Leeds', 'Birmingham'] : [city];
  return `<div class="wrap">
  <div class="row spread"><h1>${fixedDate ? "Tomorrow's plan" : 'Zones'} <small class="muted">${all ? 'All cities' : city} · ${dateLabel(date)}</small></h1>
    <div class="row">${['all', 'Manchester', 'Leeds', 'Birmingham'].map(c => `<button class="sm ${c === city ? 'primary' : ''}" data-act="zcity" data-v="${c}">${c === 'all' ? 'All cities' : c}</button>`).join('')}
    ${fixedDate ? '' : `<span class="muted">|</span>${['today', 'tomorrow'].map(d => `<button class="sm ${ui.zoneDate === d ? 'primary' : ''}" data-act="zdate" data-v="${d}">${d[0].toUpperCase() + d.slice(1)}</button>`).join('')}`}</div></div>
  <p class="muted"><small>${tomorrow ? `Tomorrow is assigned by the zone rule as orders arrive (simple rule, not route optimisation): every zone has one driver, so one van covers one area. Orders keep arriving until about 22:00, as in the data.`
    : "Today's routes come from the data: built by hand each morning, so a zone is often split across several vans. Compare with Tomorrow."} Moving a zone moves its open parcels and every new order in that zone. Untick <b>Working</b> for a driver who is off: their parcels that haven't left the hub go to the other drivers.</small></p>
  ${all ? allCities(st, date) : cityBlock(st, city, date, !!fixedDate)}
  </div>`;
}

const zoneOwner = (st, date, city, z) => st.overrides.get(`${date}|${city}|${z}`) || ctx.day.zone_plan[city][z];
const ownerSelect = (st, date, city, z, drivers) => `<select data-act="zmove" data-zone="${esc(z)}" data-date="${date}" data-city="${city}">${drivers.map(d => `<option value="${d.id}" ${d.id === zoneOwner(st, date, city, z) ? 'selected' : ''}>${d.label}${st.off.has(date + '|' + d.id) ? ' (off)' : ''}</option>`).join('')}</select>`;
const workingRow = (st, date, drivers, extra = 1) => `<tr><td><small class="muted">Working</small></td>${drivers.map(d => { const offd = st.off.has(date + '|' + d.id); const live = date === ctx.day.date && st.drivers.get(d.id)?.status; return `<td><input type="checkbox" data-act="doff" data-driver="${d.id}" data-date="${date}" ${offd ? '' : 'checked'} title="${d.name}">${live && !offd ? `<br><span class="chip ${live.startsWith('finishes') || live.startsWith('van') ? 'bad' : ''}" style="font-size:11px">${esc(live)}</span>` : ''}</td>`; }).join('')}${'<td></td>'.repeat(extra)}</tr>`;

// one table: every zone in every city, its owner, and parcels per driver
function allCities(st, date) {
  const day = ctx.day;
  return ['Manchester', 'Leeds', 'Birmingham'].map(city => {
    const drivers = cityDrivers(city);
    const ps = st.parcels.filter(p => p.city === city && p.date === date && p.status !== 'cancelled' && p.status !== 'returned');
    const zones = Object.keys(day.zones[city]).sort((a, b) => day.zones[city][a].dist_km - day.zones[city][b].dist_km);
    const cnt = (z, d) => ps.filter(p => p.zone === z && p.driver === d).length;
    return `<h2>${city} <small class="muted">hub ${day.hubs[city].id} · ${ps.length} parcels</small></h2>
    <div class="card" style="overflow-x:auto"><table>
      <tr><th>Zone</th>${drivers.map(d => `<th class="nowrap"><span class="dot" style="background:${colorOf(d.id)}"></span>${d.label} <small class="muted">${esc(d.name.split(' ')[0])}</small></th>`).join('')}<th>Owner (gets new orders)</th><th>Total</th></tr>
      ${workingRow(st, date, drivers, 2)}
      ${zones.map(z => { const nz = drivers.filter(d => cnt(z, d.id)).length; return `<tr class="${nz > 1 ? 'split' : ''}"><td><b>${esc(z)}</b> <small class="muted">${day.zones[city][z].district}</small>${nz > 1 ? ' <span class="chip warn">split ' + nz + ' ways</span>' : ''}</td>
        ${drivers.map(d => `<td>${cnt(z, d.id) || '<span class="muted">·</span>'}</td>`).join('')}<td>${ownerSelect(st, date, city, z, drivers)}</td><td>${ps.filter(p => p.zone === z).length}</td></tr>`; }).join('')}
      <tr><th>Total</th>${drivers.map(d => { const n = ps.filter(p => p.driver === d.id).length; return `<th>${n} <small class="muted">/ ${capFor(d)}</small></th>`; }).join('')}<th></th><th>${ps.length}</th></tr>
    </table></div>`;
  }).join('') + '<p class="muted"><small>"/ 45" = the most stops that driver takes in a day (van capacity, or usual stops + 10). Pick one city for the map.</small></p>';
}

function cityBlock(st, city, date, showCards) {
  const day = ctx.day;
  const drivers = cityDrivers(city);
  const ps = st.parcels.filter(p => p.city === city && p.date === date && p.status !== 'cancelled' && p.status !== 'returned');
  const zones = Object.keys(day.zones[city]).sort((a, b) => day.zones[city][a].dist_km - day.zones[city][b].dist_km);
  const cnt = (z, d) => ps.filter(p => p.zone === z && p.driver === d).length;
  const tomorrow = date === day.tomorrow;
  return `${showCards ? `<div class="drivers" style="margin-bottom:12px">${drivers.map(d => { const n = ps.filter(p => p.driver === d.id).length, cap = capFor(d); return `<div class="card drv"><div class="row spread"><b><span class="dot" style="background:${colorOf(d.id)}"></span>${d.label}</b><small class="muted">${d.vehicle_type.replace(/_/g, ' ')}</small></div>
    <div class="row"><span class="stat">${n}</span><small class="muted">of ~${cap} stops</small></div><div class="meter"><span style="width:${Math.min(100, 100 * n / cap)}%;background:${n > cap ? 'var(--bad)' : colorOf(d.id)}"></span></div>
    <small>${zones.filter(z => cnt(z, d.id)).map(z => `${esc(z)} ${cnt(z, d.id)}`).join(' · ') || 'no parcels'}</small></div>`; }).join('')}</div>` : ''}
  <div class="board">
    <div class="card">${scatter(ps, city, drivers, zones)}</div>
    <div>
      <div class="card" style="overflow-x:auto"><table>
        <tr><th>Zone</th>${drivers.map(d => `<th><span class="dot" style="background:${colorOf(d.id)}"></span>${d.label}</th>`).join('')}<th>Owner</th></tr>
        ${workingRow(st, date, drivers)}
        ${zones.map(z => { const nonzero = drivers.filter(d => cnt(z, d.id)).length; return `<tr class="${nonzero > 1 ? 'split' : ''}"><td><b>${esc(z)}</b>${nonzero > 1 ? ' <span class="chip warn">split ' + nonzero + ' ways</span>' : ''}</td>
          ${drivers.map(d => `<td>${cnt(z, d.id) || '<span class="muted">·</span>'}</td>`).join('')}
          <td>${ownerSelect(st, date, city, z, drivers)}</td></tr>`; }).join('')}
        <tr><th>Total</th>${drivers.map(d => `<th>${ps.filter(p => p.driver === d.id).length}</th>`).join('')}<th>${ps.length}</th></tr>
      </table></div>
      <small class="muted">Owner = who gets new orders in that zone${tomorrow ? '' : ' (and open parcels when you change it)'}. Zone plan from typical volume over the last 4 weeks. If the owner is off, has a van problem, has no time left today, or is full, the order goes to the least-loaded available driver in the city.</small>
    </div>
  </div>`;
}

function scatter(ps, city, drivers, zones) {
  const day = ctx.day, hub = day.hubs[city];
  const pts = [...ps.map(p => [p.lat, p.lng]), [hub.lat, hub.lng], ...zones.map(z => [day.zones[city][z].lat, day.zones[city][z].lng])];
  const la = pts.map(p => p[0]), lo = pts.map(p => p[1]);
  const k = Math.cos(hub.lat * Math.PI / 180);
  const minLa = Math.min(...la) - 0.01, maxLa = Math.max(...la) + 0.01, minLo = Math.min(...lo) - 0.015, maxLo = Math.max(...lo) + 0.015;
  const W = 560, H = Math.round(W * (maxLa - minLa) / ((maxLo - minLo) * k)) || 400;
  const x = g => ((g - minLo) / (maxLo - minLo) * W).toFixed(1), y = a => ((maxLa - a) / (maxLa - minLa) * H).toFixed(1);
  return `<svg viewBox="0 0 ${W} ${H}" class="scatter" role="img" aria-label="Parcels in ${city} coloured by driver">
    ${zones.map(z => { const c = day.zones[city][z]; return `<text x="${x(c.lng)}" y="${y(c.lat)}" class="zlabel">${esc(z)}</text>`; }).join('')}
    ${ps.map(p => `<a href="#/p/${p.ref}"><circle cx="${x(p.lng)}" cy="${y(p.lat)}" r="${p.status === 'delivered' ? 3 : 4.5}" fill="${p.driver ? colorOf(p.driver) : '#999'}" fill-opacity="${p.status === 'delivered' ? 0.35 : 0.85}"><title>${p.ref} · ${esc(p.zone)} · ${dLabel(p.driver)} · ${STAGES[p.stage]}</title></circle></a>`).join('')}
    <rect x="${+x(hub.lng) - 6}" y="${+y(hub.lat) - 6}" width="12" height="12" class="hub"><title>Hub ${hub.id}</title></rect>
    <text x="${+x(hub.lng) + 9}" y="${+y(hub.lat) + 4}" class="zlabel">hub</text>
  </svg>
  <div class="row"><small>${drivers.map(d => `<span class="dot" style="background:${colorOf(d.id)}"></span>${d.label} ${ps.filter(p => p.driver === d.id).length}`).join(' · ')}${ps.some(p => !p.driver) ? ` · <span class="dot" style="background:#999"></span>unassigned ${ps.filter(p => !p.driver).length}` : ''} · faded = delivered · no map tiles, works offline</small></div>`;
}
