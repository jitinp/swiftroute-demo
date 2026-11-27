// v1 screens, now reading the per-parcel timeline: driver, issues (exception board), customer, parser.
import { ctx, ui, esc, dLabel, RISK_LABEL, trackLink, fmt, syncFor, stateNow } from './ctx.js?v=14';
import { etaWindow, STAGES, SHIFT_END, HANDOVER_MIN } from './state.js?v=14';
import { parseDriverMessage, parseCustomerMessage, FAILURE_LABEL } from './parser.js?v=14';
import { aiOn } from './ai.js?v=14';

// ---------------------------------------------------------------- driver
export function viewDriver(driverId) {
  const day = ctx.day;
  const d0 = ctx.driverById.get(driverId);
  if (!d0) return `<div class="phone"><p>Unknown driver ${esc(driverId)}</p></div>`;
  const s = syncFor('van-' + driverId);
  const st = stateNow();
  const d = st.drivers.get(driverId);
  const mine = [...st.stops.values()].filter(x => x.driver === driverId || x.dataDriver === driverId).sort((a, b) => a.seq - b.seq);
  const pending = mine.filter(x => x.status === 'pending' && x.driver === driverId);
  const done = mine.filter(x => x.status !== 'pending' || x.driver !== driverId);
  const loaded = pending.some(x => x.loadAt != null);
  // the driver can pick any loaded stop (customer not in, parking, a quicker order on the street);
  // otherwise the next one in sequence is current
  const picked = pending.find(x => x.id === ui.dstop?.[driverId] && x.loadAt != null);
  const cur = picked || (loaded ? pending.find(x => x.loadAt != null) : null);
  const online = s.isOnline(), q = s.pending();
  const last = s.lastSynced();
  const draftParsed = ui.draft.trim() ? parseDriverMessage(ui.draft).events : [];
  const release = day.route_release[d0.city];

  return `<div class="phone">
  <div class="row spread" style="margin-bottom:8px">
    <select data-act="pick-driver">${day.drivers.map(x => `<option value="${x.id}" ${x.id === driverId ? 'selected' : ''}>${x.label} · ${x.city}</option>`).join('')}</select>
    <span class="muted"><small>${d0.vehicle} · ${d0.vehicle_type.replace(/_/g, ' ')}</small></span>
  </div>
  <div class="netbar ${online ? '' : 'off'}">
    <label class="switch"><input type="checkbox" data-act="offline" ${s.forcedOffline() ? 'checked' : ''}> Offline</label>
    <span>${!navigator.onLine ? '<span class="chip warn">No signal (browser)</span>' : ''}
      ${q ? `<span class="chip warn" id="queue">${q} queued on phone, will sync when online</span>` : online ? `<span class="chip ok" id="queue">✓ All synced${last ? ' at ' + fmt(last) : ''}</span>` : `<span class="chip warn" id="queue">Offline · actions save on the phone</span>`}</span>
  </div>
  ${!mine.length ? `<div class="card">No round yet. Routes are released at ${fmt(release)} (built by hand, as in the data).</div>` : ''}
  ${mine.length && !loaded && pending.length ? `<div class="card note">At the hub: ${pending.length} parcels on your round. Loading starts around ${fmt(Math.min(...pending.map(x => x.load ?? 9e9)))}.</div>` : ''}
  <div class="row spread"><b>${pending.length} stops left${pending.length ? ` <small class="muted">· ~${(pending.reduce((a, x) => a + x.dropMin, 0) / 60).toFixed(1)} h at doors (${pending.filter(x => (x.propLabel || '').startsWith('Flat')).length} flats, ${pending.filter(x => (x.propLabel || '').startsWith('House')).length} houses, ${pending.filter(x => (x.propLabel || '').startsWith('Office')).length} offices)${pending.length ? ', last drop ~' + fmt(pending[pending.length - 1].eta) : ''}</small>` : ''}</b><span class="muted"><small>${done.filter(x => x.status === 'delivered').length} delivered · ${done.filter(x => x.status === 'failed').length} failed${d.lateMin ? ` · running ~${d.lateMin} min late` : ''}</small></span></div>
  ${loaded && pending.length > 1 ? `<small class="muted">Tap any stop to work on it out of order.${picked && picked !== pending.find(x => x.loadAt != null) ? ` <a href="javascript:void 0" data-act="dstop" data-driver="${driverId}" data-id="">Back to the next in sequence</a>` : ''}</small>` : ''}
  ${pending.map(x => stopCard(x, x === cur)).join('') || (mine.length ? '<div class="card">Round complete. Head back to the hub.</div>' : '')}
  ${done.length ? `<details><summary class="muted">Done today (${done.length})</summary>${done.slice().reverse().map(x => `<div class="card row spread"><span><b>#${x.seq}</b> <a href="#/p/${x.ref}">${x.ref}</a> · ${esc(x.zone)}</span>${statusChip(x, driverId)}</div>`).join('')}</details>` : ''}
  </div>
  <div class="compose"><div class="inner">
    <div class="row"><select id="chan" data-act="chan">${['whatsapp', 'sms', 'voice_note_transcript'].map(c => `<option value="${c}" ${ui.channel === c ? 'selected' : ''}>${c === 'voice_note_transcript' ? 'Voice note' : c === 'sms' ? 'SMS' : 'WhatsApp'}</option>`).join('')}</select>
    <small class="muted">Type like you'd text the office${cur ? ` · about stop #${cur.seq} unless you name a DL-` : ''}</small></div>
    <div class="row" style="margin-top:6px;flex-wrap:nowrap"><textarea id="draft" rows="2" placeholder="e.g. no answer, nobody in. or: running 30 mins behind, roadworks" data-act="draft">${esc(ui.draft)}</textarea>
    <button class="primary" data-act="send" ${ui.draft.trim() ? '' : 'disabled'}>Send</button></div>
    <div class="parsed">${ui.aiBusy ? '<span class="chip info">Reading your message with AI…</span>' : ''}${draftParsed.map(e => `<span class="chip ${e.type === 'unknown' ? 'warn' : 'info'}">${esc(describe(e))}</span>`).join('')}</div>
  </div></div>`;

  function stopCard(x, current) {
    const risk = x.risk.map(r => `<span class="chip warn">${RISK_LABEL[r]}</span>`).join(' ');
    const cust = [x.customer.confirmed != null && "confirmed they will be in", x.customer.neighbour && "leave with neighbour: " + x.customer.neighbour].filter(Boolean);
    const tap = !current && x.loadAt != null;
    return `<div class="card stop ${current ? 'current' : ''}" ${tap ? `data-act="dstop" data-driver="${driverId}" data-id="${x.id}" style="cursor:pointer" title="Work on this stop now"` : ''}>
      <div class="row spread"><span class="row"><span class="seq">#${x.seq}</span><span><b>${x.ref}</b> <small>${esc(x.name)}</small><br><small class="muted">${esc(x.address)}, ${esc(x.postcode)}</small><br><small><b>${esc(x.propLabel || '')}${x.lift === 'no' && !(x.propLabel || '').includes('lift') ? ', no lift' : ''}</b> · ~${Math.round(x.dropMin)} min at the door</small></span></span>
      <span style="text-align:right"><small>Window ${fmt(x.win_start)}–${fmt(x.win_end)}</small><br><small class="${x.atRisk ? 'chip bad' : 'muted'}">ETA ${fmt(x.eta)}</small></span></div>
      <div class="row" style="margin-top:6px">${x.service === 'express' ? '<span class="chip bad">Express</span>' : ''}${x.payment === 'cod' ? `<span class="chip warn">Collect £${x.cod_gbp.toFixed(2)}</span>` : ''} ${risk}${x.loadAt == null ? ' <span class="chip">at hub</span>' : ''}</div>
      ${x.access_note ? `<div class="muted"><small>Note: ${esc(x.access_note)}</small></div>` : ''}
      ${cust.map(c => `<div class="note">Customer: ${esc(c)}</div>`).join('')}
      ${x.notes.filter(n => n.startsWith('Reassigned')).map(n => `<div class="note">${esc(n)}</div>`).join('')}
      ${current ? `<div class="bigbtns">
        <button class="b-ok" data-act="delivered" data-id="${x.id}">✓ Delivered</button>
        <button class="b-bad" data-act="fail-open" data-id="${x.id}">✗ Failed</button>
        <button class="b-warn" data-act="late-open" data-id="${x.id}">⏱ Running late</button>
        <button data-act="prob-open" data-id="${x.id}">⚠ Problem</button></div>
        ${ui.failOpen === x.id ? `<div class="picker">${[['no_answer', 'No answer / not in'], ['address_not_found', 'Address not found'], ['access_denied', 'Access denied'], ['reschedule_requested', 'Wants another day'], ['payment_problem', 'COD / card reader'], ['refused', 'Refused']].map(([k, l]) => `<button data-act="fail" data-id="${x.id}" data-reason="${k}">${l}</button>`).join('')}</div>` : ''}
        ${ui.lateOpen === x.id ? `<div class="picker">${[15, 30, 45, 60].map(m => `<button data-act="late" data-min="${m}">+${m} min</button>`).join('')}</div>` : ''}
        ${ui.probOpen === x.id ? `<div class="picker">${[['vehicle', 'Van problem'], ['damaged', 'Parcel damaged'], ['parking', "Can't park"], ['other', 'Something else']].map(([k, l]) => `<button data-act="prob" data-id="${x.id}" data-kind="${k}">${l}</button>`).join('')}</div>` : ''}` : ''}
    </div>`;
  }
}

export function statusChip(x, me) {
  if (me && x.driver !== me && x.status === 'pending') return `<span class="chip info">Moved to ${dLabel(x.driver)}</span>`;
  if (x.status === 'delivered') return `<span class="chip ok">Delivered ${fmt(x.done_at)}</span>`;
  if (x.status === 'failed') return `<span class="chip bad">${FAILURE_LABEL[x.failure_reason] || (x.failure_reason || '').replace(/_/g, ' ')}</span>`;
  if (x.status === 'rebooked') return `<span class="chip info">Rebooked ${esc(x.rebook_for)}</span>`;
  return `<span class="chip">${STAGES[x.stage] || x.status}</span>`;
}

export function describe(e) {
  const s = describe0(e);
  return e.ai ? s + ' · read by AI' : s;
}
function describe0(e) {
  switch (e.type) {
    case 'failed': return `Failed: ${FAILURE_LABEL[e.reason] || e.reason}${e.delivery_id ? ' · ' + e.delivery_id : ''}${e.count > 1 ? ' ×' + e.count : ''}`;
    case 'delivered': return `Delivered${e.delivery_id ? ' · ' + e.delivery_id : ''}`;
    case 'late': return `Running late${e.minutes ? ' ' + e.minutes + ' min' : ''}${e.cause && e.cause !== 'other' ? ' · ' + e.cause : ''}${e.stops_left ? ' · ' + e.stops_left + ' left' : ''}`;
    case 'vehicle': return `Vehicle: ${e.problem}${e.minutes ? ' ~' + e.minutes + ' min' : ''}`;
    case 'help_request': return `Needs drops reassigned${e.stops_left ? ' · ' + e.stops_left : ''}`;
    case 'cash_drop': return `Cash drop${e.amount_gbp ? ' £' + e.amount_gbp : ''}`;
    case 'admin': return `Admin/HR: ${e.kind}`;
    case 'info': return `Info: ${e.kind.replace(/_/g, ' ')}`;
    case 'parcel_problem': return `Parcel: ${e.detail}`;
    case 'round_complete': return `Round complete${e.delivered ? ' · ' + e.delivered + ' delivered' : ''}`;
    case 'unknown': return 'Not understood: goes to a human';
    default: return e.type;
  }
}

// ---------------------------------------------------------------- issues (v1 dispatcher board)
export function viewIssues() {
  syncFor('office');
  const st = stateNow();
  const inCity = x => ui.city === 'all' || ctx.driverById.get(x.driver)?.city === ui.city || (!x.driver && ui.city === 'all');
  const ex = st.exceptions.filter(inCity);
  const sortT = (a, b) => (b.received ?? 0) - (a.received ?? 0);
  const urgent = ex.filter(x => (x.kind === 'driver' || x.kind === 'customer' || x.kind === 'review') && !x.seed).sort(sortT);
  const custQs = ex.filter(x => x.kind === 'customer' && x.seed).sort(sortT);
  const failed = ex.filter(x => x.kind === 'failed').sort(sortT);
  const risk = ex.filter(x => x.kind === 'risk');
  const cascade = ex.filter(x => x.kind === 'cascade');
  const admin = st.admin.filter(inCity).sort(sortT);
  const drivers = [...st.drivers.values()].filter(d => ui.city === 'all' || d.city === ui.city);

  const keys = new Set([...urgent, ...failed, ...admin].map(x => x.key));
  if (ui.seenKeys) for (const k of keys) if (!ui.seenKeys.has(k)) ui.flashKeys.add(k);
  ui.seenKeys = keys;

  const riskByDriver = new Map();
  for (const r of risk) { if (!riskByDriver.has(r.driver)) riskByDriver.set(r.driver, []); riskByDriver.get(r.driver).push(r); }

  return `<div class="wrap">
  <div class="row spread"><h1>Issues</h1>
    <div class="row"><select data-act="city">${['all', 'Manchester', 'Leeds', 'Birmingham'].map(c => `<option value="${c}" ${ui.city === c ? 'selected' : ''}>${c === 'all' ? 'All cities' : c}</option>`).join('')}</select>
    <label class="switch"><input type="checkbox" data-act="showall" ${ui.showAll ? 'checked' : ''}> Show all stops</label></div></div>
  <div class="row" style="margin-bottom:10px">
    <span class="chip bad">${urgent.length} driver / customer issues</span><span class="chip bad">${failed.length} failed drops</span>
    ${cascade.length ? `<span class="chip bad">${cascade.length} delay knock-on${cascade.length === 1 ? '' : 's'}</span>` : ''}<span class="chip warn">${risk.length} stops at risk</span><span class="chip">${admin.length} admin / HR</span><span class="chip ok">${st.stats.autoAnswered} customer questions auto-answered</span>
    <span class="muted"><small>Only what needs a person. Updates itself from synced events; nothing from an offline driver until their phone syncs.</small></span></div>

  <h2>Drivers: last known stop + expected</h2>
  <div class="drivers">${drivers.map(d => driverCard(d, st)).join('')}</div>

  ${ui.showAll ? allStopsTable(st, inCity) : `<div class="board">
    <div>
      <h2>Needs action now</h2>
      ${cascade.map(x => cascadeCard(x, st)).join('')}
      ${urgent.map(x => excCard(x, st)).join('') || '<p class="muted">Nothing from drivers or customers right now.</p>'}
      <h2 class="row spread"><span>Failed drops (${failed.length})</span>${failed.length ? `<button class="sm" data-act="rebook-all">Rebook all for tomorrow + text customers</button>` : ''}</h2>
      ${failed.slice(0, 12).map(x => excCard(x, st)).join('')}
      ${failed.length > 12 ? `<p class="muted"><small>+${failed.length - 12} older failed drops. Use "Rebook all", or the Parcels tab filtered to Failed.</small></p>` : ''}
      ${!failed.length && st.now >= 19 * 60 ? '<p class="muted"><small>End of day: failed drops were rebooked for tomorrow or returned. See Impact for the summary.</small></p>' : ''}
    </div>
    <div>
      <h2>At risk of missing window</h2>
      ${[...riskByDriver.entries()].sort((a, b) => b[1].length - a[1].length).map(([drv, list]) => `<div class="card exc risk">
        <div class="row spread"><b>${dLabel(drv)}</b><span class="chip warn">${list.length} stops</span></div>
        <small class="muted">Worst: ${st.stops.get(list[0].stop).ref} +${Math.max(...list.map(l => st.stops.get(l.stop).lateBy))} min past window</small>
        <div class="acts row"><button class="sm" data-act="reassign-open" data-key="risk-${drv}">Move ${Math.min(5, list.length)} to another driver</button>
        <button class="sm" data-act="notify-risk" data-driver="${drv}">Text customers new ETA</button></div>
        ${ui.reassignOpen === 'risk-' + drv ? reassignPicker(drv, list.slice(-5).map(l => l.stop)) : ''}
        <details><summary><small>List</small></summary><table>${list.map(l => { const x = st.stops.get(l.stop); return `<tr><td>#${x.seq}</td><td><a href="#/p/${x.ref}">${x.ref}</a></td><td>ETA ${fmt(x.eta)}</td><td>ends ${fmt(x.win_end)}</td></tr>`; }).join('')}</table></details>
      </div>`).join('') || '<p class="muted">No stops at risk.</p>'}
      <h2>Customer messages for the team (${custQs.length})</h2>
      <p class="muted"><small>Today's real customer messages that the rules can't answer alone (cancellations, complaints, payment). Each arrives with the parcel's status attached. "Where is my parcel" is answered automatically.</small></p>
      <details><summary><small>Show</small></summary>${custQs.map(x => excCard(x, st)).join('')}</details>
      <h2>Admin / HR pile</h2>
      ${admin.map(x => `<div class="card exc ${ui.flashKeys.has(x.key) ? 'fresh' : ''}"><div class="row spread"><b>${esc(x.title)}</b><small class="muted">${dLabel(x.driver)} · ${fmt(x.received)}</small></div>
        <div class="exc msg">"${esc(x.text)}"</div><div class="acts"><button class="sm" data-act="resolve" data-key="${x.key}">Done</button></div></div>`).join('') || '<p class="muted">Empty.</p>'}
    </div></div>`}
  </div>`;
}

// A delay knocked later stops past the end of the shift: one card per driver with the plan.
function cascadeCard(x, st) {
  const moves = x.plan.filter(p => p.to), tom = x.plan.filter(p => !p.to);
  const byTo = {}; for (const m of moves) (byTo[m.to] ||= []).push(m);
  const texts = x.plan.length + x.late.length;
  return `<div class="card exc high">
    <div class="row spread"><b>${esc(x.title)}</b><small class="muted">${dLabel(x.driver)} · ${fmt(x.received)}</small></div>
    <small>Cause: ${esc(x.cause)}. Last stop now ~${fmt(Math.max(...x.plan.map(p => p.eta)))}. Shift end ${fmt(SHIFT_END)} = when 90% of shifts finish in driver_shifts.csv; later costs overtime.</small>
    <div class="note"><b>Suggested</b>
      <ul style="margin:4px 0 0 18px;padding:0">
        ${Object.entries(byTo).map(([to, l]) => `<li>Move ${l.length} to <b>${dLabel(to)}</b> (has spare time, incl. ${HANDOVER_MIN} min hand-over): ${l.map(m => `<a href="#/p/${m.ref}">${m.ref}</a>`).join(', ')}</li>`).join('')}
        ${tom.length ? `<li>Rebook ${tom.length} for <b>tomorrow, first on the route</b> (nobody has room): ${tom.map(m => `<a href="#/p/${m.ref}">${m.ref}</a>`).join(', ')}</li>` : ''}
        <li>Text ${texts} customer${texts === 1 ? '' : 's'}: new arrival time or new day${x.late.length ? ` (incl. ${x.late.length} staying with ${dLabel(x.driver)} but past their window)` : ''}</li>
      </ul></div>
    <div class="acts row"><button class="sm primary" data-act="cascade-apply" data-key="${esc(x.key)}">Apply plan</button>
      <button class="sm" data-act="reassign-open" data-key="${esc(x.key)}">Choose myself</button>
      <button class="sm ghost" data-act="resolve" data-key="${esc(x.key)}">Ignore</button></div>
    ${ui.reassignOpen === x.key ? reassignPicker(x.driver, x.plan.map(p => p.id), x.key) : ''}
  </div>`;
}

function driverCard(d, st) {
  const next = [...st.stops.values()].filter(x => x.driver === d.id && x.status === 'pending').sort((a, b) => a.seq - b.seq)[0];
  return `<div class="card drv ${d.quiet ? 'quiet' : ''} ${d.vehicleDown ? 'down' : ''}">
    <div class="row spread"><b>${d.label}</b><small class="muted">${d.city}</small></div>
    <small>Last stop #${d.lastStop?.seq ?? '–'} · seen ${fmt(d.lastSeen)}</small><br>
    <small>${d.remaining} left${next ? ` · next #${next.seq} ~${fmt(next.eta)}` : ''}</small><br>
    ${d.quiet ? `<span class="chip warn">Quiet for ${d.quietFor} min</span> ` : ''}${d.vehicleDown ? `<span class="chip bad">Vehicle: ${esc(d.vehicleDown.problem)}</span> ` : ''}${d.lateMin ? `<span class="chip warn">~${d.lateMin} min late</span>` : ''}${d.offToday ? ' <span class="chip">off today</span>' : ''}${d.lastEta > SHIFT_END ? ` <span class="chip bad">finishes ~${fmt(d.lastEta)}</span>` : ''}
    <div><a href="#/driver/${d.id}" target="_blank"><small>open driver screen</small></a></div></div>`;
}

function excCard(x, st) {
  const stop = x.stop ? st.stops.get(x.stop) || st.byId.get(x.stop) : (x.ev?.delivery_id ? st.byId.get(x.ev.delivery_id) : null);
  const cls = x.kind === 'risk' ? 'risk' : x.kind === 'customer' ? 'cust' : x.severity === 'high' || x.kind === 'failed' ? 'high' : '';
  const queued = x.offlineMin > 0 ? `<span class="chip warn">queued ${x.offlineMin} min offline</span>` : '';
  const src = x.source && x.source !== 'button' && x.source !== 'driver app' ? `<span class="chip">${x.source.replace('voice_note_transcript', 'voice note')}</span>` : '';
  const acts = [];
  if (stop && (stop.status === 'pending' || stop.status === 'failed')) {
    acts.push(`<button class="sm" data-act="rebook" data-id="${stop.id}" data-key="${x.key}">Rebook tomorrow</button>`);
    acts.push(`<button class="sm" data-act="reassign-open" data-key="${x.key}">Reassign</button>`);
    acts.push(`<button class="sm" data-act="call" data-id="${stop.id}" data-key="${x.key}">Call customer</button>`);
  } else if (x.kind === 'driver') {
    acts.push(`<button class="sm" data-act="reassign-open" data-key="${x.key}">Move drops</button>`);
    acts.push(`<button class="sm" data-act="call-driver" data-key="${x.key}">Call driver</button>`);
  }
  acts.push(`<button class="sm ghost" data-act="resolve" data-key="${x.key}">Resolve</button>`);
  const area = x.ev?.area;
  const pending = x.kind === 'driver' && !stop ? [...st.stops.values()].filter(s => s.driver === x.driver && s.status === 'pending')
    .sort((a, b) => ((area && b.zone.toLowerCase() === area) - (area && a.zone.toLowerCase() === area)) || b.seq - a.seq).slice(0, 5).map(s => s.id) : stop ? [stop.id] : [];
  return `<div class="card exc ${cls} ${ui.flashKeys.has(x.key) ? 'fresh' : ''}">
    <div class="row spread"><b>${esc(x.title)}</b><small class="muted">${dLabel(x.driver)} · ${fmt(x.received)}</small></div>
    ${stop ? `<div class="row"><small><a href="#/p/${stop.ref}">${stop.ref}</a> · ${esc(stop.zone)} ${stop.district} · window ${fmt(stop.win_start)}–${fmt(stop.win_end)}</small> ${stop.risk.map(r => `<span class="chip warn">${RISK_LABEL[r]}</span>`).join(' ')}</div>` : ''}
    ${x.text ? `<div class="msg">"${esc(x.text)}"</div>` : ''}
    <div class="row">${src}${queued}${stop?.notes.map(n => `<span class="chip info">${esc(n)}</span>`).join('') || ''}</div>
    <div class="acts row">${acts.join('')}</div>
    ${ui.reassignOpen === x.key ? reassignPicker(x.driver, pending, x.key) : ''}
  </div>`;
}

export function reassignPicker(fromDriver, stopIds, key = '') {
  const city = ctx.driverById.get(fromDriver)?.city;
  const st = stateNow();
  const others = [...st.drivers.values()].filter(d => d.city === city && d.id !== fromDriver).sort((a, b) => (!!a.vehicleDown - !!b.vehicleDown) || a.remaining - b.remaining);
  return `<div class="note">Move ${stopIds.length} stop${stopIds.length === 1 ? '' : 's'} to:
    ${others.map(d => `<button class="sm" data-act="reassign" data-to="${d.id}" data-ids="${stopIds.join(',')}" data-key="${key}">${d.label} (${d.remaining} left${d.vehicleDown ? ', van down' : ''})</button>`).join(' ')}</div>`;
}

function allStopsTable(st, inCity) {
  const rows = [...st.stops.values()].filter(inCity).filter(x => x.driver).sort((a, b) => a.driver.localeCompare(b.driver) || a.seq - b.seq);
  return `<h2>All stops (${rows.length})</h2><div class="card" style="overflow-x:auto"><table><tr><th>Driver</th><th>#</th><th>Order</th><th>Zone</th><th>Window</th><th>ETA / done</th><th>Status</th><th>Risk</th></tr>
  ${rows.map(x => `<tr><td>${dLabel(x.driver)}</td><td>${x.seq}</td><td><a href="#/p/${x.ref}">${x.ref}</a></td><td>${esc(x.zone)}</td><td>${fmt(x.win_start)}–${fmt(x.win_end)}</td>
  <td>${x.status === 'pending' ? fmt(x.eta) : fmt(x.done_at)}</td><td>${statusChip(x, x.driver)}${x.atRisk ? ' <span class="chip warn">at risk</span>' : ''}</td><td>${x.risk.map(r => RISK_LABEL[r]).join(', ')}</td></tr>`).join('')}</table></div>`;
}

// ---------------------------------------------------------------- customer
export function findStop(st, ref) {
  ref = String(ref).toUpperCase();
  return st.byId.get(ref)?.visible ? st.byId.get(ref) : st.parcels.find(s => s.ref === ref);
}

export function customerStatus(x, st) {
  const d = st.drivers.get(x.driver);
  const day = ctx.day;
  if (x.status === 'delivered') return { head: 'Delivered', sub: `Delivered at ${fmt(x.done_at)}.`, cls: 'ok' };
  if (x.status === 'cancelled') return { head: 'Cancelled', sub: 'This delivery was cancelled. The sender has been told.', cls: 'bad' };
  if (x.status === 'returned') return { head: 'Returned to sender', sub: 'We could not deliver this one and it is going back to the sender.', cls: 'bad' };
  if (x.status === 'rebooked') return { head: `Rescheduled: ${x.rebook_for}`, sub: `We'll bring it ${x.rebook_for}${x.date === day.tomorrow ? `, between ${fmt(x.win_start)} and ${fmt(x.win_end)}` : ''}. You'll get a reminder that morning.`, cls: 'info' };
  if (x.status === 'failed') return { head: 'We missed you', sub: `Our driver tried at ${fmt(x.done_at)} (${(FAILURE_LABEL[x.failure_reason] || x.failure_reason || '').replace(/_/g, ' ').toLowerCase()}). Tell us what works for the next try.`, cls: 'bad' };
  if (x.status === 'held') return { head: 'On hold', sub: 'We are checking something on this order before it goes out. No action needed from you.', cls: 'warn' };
  if (x.status === 'planned') return { head: `Booked for ${x.date === day.tomorrow ? 'tomorrow' : x.date}`, sub: `Arriving between ${fmt(x.win_start)} and ${fmt(x.win_end)}. We'll text a tighter window on the day.`, cls: 'info' };
  if (x.loadAt == null) return { head: `Arriving today ${fmt(x.win_start)}–${fmt(x.win_end)}`, sub: x.scanAt != null ? 'Your parcel is at our hub and will be loaded on a van shortly.' : 'We have your order and are preparing today\'s rounds.', cls: 'info' };
  const [lo, hi] = etaWindow(x);
  return { head: `Arriving ${fmt(lo)}–${fmt(hi)}`, sub: `Out for delivery with ${d?.label}. ${x.ahead === 0 ? "You're the next stop." : `${x.ahead} stop${x.ahead === 1 ? '' : 's'} before you.`} Driver last checked in at ${fmt(d?.lastSeen)}${d?.quiet ? " (they're in a low-signal area, so this is our best estimate)" : ''}.`, cls: x.atRisk ? 'warn' : 'info' };
}

export function viewTrack(ref) {
  syncFor('cust');
  const st = stateNow();
  const x = findStop(st, ref);
  if (!x) return `<div class="phone"><h1>Order not found</h1><p>We couldn't find ${esc(ref)}. Check the reference on your order email.</p><a href="#/t">Back</a></div>`;
  const cs = customerStatus(x, st);
  const open = ['pending', 'planned'].includes(x.status) && x.loadAt == null || x.status === 'pending';
  const highRisk = x.risk.length > 0 && open && x.customer.confirmed == null && !x.customer.neighbour;
  const canChoose = x.status === 'pending' || x.status === 'failed' || x.status === 'planned';
  const act = ui.custAction[x.id];
  const chat = ui.custChat[x.id] || [];
  return `<div class="phone track">
  <p class="muted"><small>SwiftRoute delivery · ${x.ref} · from ${esc(x.merchant)}</small></p>
  <div class="card"><div class="status">${esc(cs.head)}</div><p>${esc(cs.sub)}</p>
    <div class="row"><span class="chip">${esc(x.zone)}, ${x.city}</span><span class="chip">Promised ${fmt(x.win_start)}–${fmt(x.win_end)}</span>${x.payment === 'cod' ? `<span class="chip warn">£${x.cod_gbp.toFixed(2)} to pay on delivery (card or cash)</span>` : ''}</div>
    ${x.customer.confirmed != null ? '<div class="note">✓ You confirmed you\'ll be in. Thanks.</div>' : ''}
    ${x.customer.neighbour ? `<div class="note">✓ We'll leave it with: ${esc(x.customer.neighbour)}</div>` : ''}
  </div>
  ${x.addrOpen ? `<div class="card" style="border-color:var(--warn)"><b>Is this your address?</b>
    <p>${esc(x.address)}, ${esc(x.postcode)}</p>
    <p class="muted"><small>Our check flagged it (${esc((x.aq_reasons || []).join('; ') || (x.aq === 'vague' ? 'no house or flat number' : 'postcode looks wrong'))}). Add the missing detail so the driver finds you first time.</small></p>
    <div class="row"><input id="addrfix" placeholder="e.g. Flat 3B, or the house number" style="flex:1"><button class="primary" data-act="c-fixaddr" data-id="${x.id}">Confirm</button></div></div>` : ''}
  ${highRisk ? `<div class="card" style="border-color:var(--warn)"><b>Quick check before we set off</b>
    <p class="muted"><small>${x.risk.includes('cod') ? 'This one needs payment on the doorstep. ' : ''}${x.risk.some(r => r.startsWith('address')) ? "We've had trouble finding this address before. " : ''}${x.risk.includes('prev_failed') ? "We missed you recently and don't want to again. " : ''}One tap helps the driver get it right first time.</small></p></div>` : ''}
  ${canChoose ? `<div class="card"><b>${x.status === 'failed' ? 'Next attempt' : 'Will you be in?'}</b>
    <div class="choices" style="margin-top:8px">
      ${x.status !== 'failed' ? `<button class="b-ok" data-act="c-confirm" data-id="${x.id}">I'll be in</button>` : `<button class="b-ok" data-act="c-retry" data-id="${x.id}">Try again today</button>`}
      <button data-act="c-neighbour-open" data-id="${x.id}">Leave with neighbour</button>
      <button data-act="c-resched-open" data-id="${x.id}">Another day</button></div>
    ${act === 'neighbour' ? `<div class="row" style="margin-top:8px"><input id="nb" placeholder="e.g. No. 14, or the shop downstairs" style="flex:1"><button class="primary" data-act="c-neighbour" data-id="${x.id}">Save</button></div>` : ''}
    ${act === 'resched' ? `<div class="row" style="margin-top:8px">${['tomorrow', 'Saturday', 'Monday'].map(w => `<button data-act="c-resched" data-id="${x.id}" data-when="${w}">${w}</button>`).join('')}</div>` : ''}
  </div>` : ''}
  <div class="card"><b>Message us</b> <small class="muted">answered instantly for tracking questions</small>
    ${chat.map(m => `<div class="bubble ${m.me ? 'me' : 'bot'}">${m.html}</div>`).join('')}
    <div class="row" style="margin-top:6px;flex-wrap:nowrap"><input id="cmsg" style="flex:1" placeholder="where is my parcel ${x.ref}?"><button class="primary" data-act="c-send" data-id="${x.id}">Send</button></div>
    <div class="row" style="margin-top:6px">${[`where is my parcel ${x.ref}? it was meant to be here before 13:00`, `can you leave it with next door if nobody answers, order ${x.ref}`, `i want to cancel ${x.ref}, it's been three days`].map(t => `<button class="sm ghost" data-act="c-sample" data-text="${esc(t)}">${esc(t.slice(0, 26))}…</button>`).join('')}</div>
  </div>
  <p class="muted"><small>Dispatcher view of this parcel: <a href="#/p/${x.ref}">${x.ref}</a></small></p></div>`;
}

export function autoReply(text, st, pageStop) {
  const p = parseCustomerMessage(text);
  const x = p.ref ? findStop(st, p.ref) : pageStop;
  if (!x) return { p, x: null, html: "Thanks for getting in touch. Could you send your order number? It starts ORD- and is on your order email. We'll reply straight away with where your parcel is." };
  const cs = customerStatus(x, st);
  const link = `<a href="#/t/${x.ref}">${esc(trackLink(x))}</a>`;
  if (p.intent === 'where_is_my_parcel' || p.intent === 'greeting') return { p, x, html: `${esc(x.ref)}: <b>${esc(cs.head)}</b>. ${esc(cs.sub)}<br>Live tracking: ${link}` };
  if (p.intent === 'leave_with_neighbour') return { p, x, html: `Done: we've told the driver they can leave ${esc(x.ref)} with a neighbour if you're out. You can name the neighbour here: ${link}`, neighbour: true };
  return { p, x, html: `Thanks, that's with our team (${esc(p.intent.replace(/_/g, ' '))}) and someone will reply by ${fmt(st.now + 60)}. Meanwhile: <b>${esc(cs.head)}</b>. Tracking: ${link}` };
}

export function viewTrackIndex() {
  syncFor('cust');
  const st = stateNow();
  const all = [...st.stops.values()];
  const pick = (f, n) => all.filter(f).slice(0, n);
  const groups = [
    ['Address flagged at intake, not yet confirmed', st.parcels.filter(x => x.addrOpen).slice(0, 4)],
    ['Out for delivery, flagged for a pre-delivery check', pick(x => x.status === 'pending' && x.loadAt != null && x.risk.length, 4)],
    ['Out for delivery, at risk of being late', pick(x => x.status === 'pending' && x.atRisk && !x.risk.length, 3)],
    ['Missed attempt today', pick(x => x.status === 'failed', 3)],
    ['Delivered', pick(x => x.status === 'delivered', 2)],
    ['Booked for tomorrow', st.parcels.filter(x => x.status === 'planned').slice(0, 3)],
  ].filter(g => g[1].length);
  return `<div class="wrap"><h1>Customer tracking</h1><p class="muted">Each order gets a link like <code>#/t/ORD-907229</code> in its SMS or email. Pick one:</p>
  ${groups.map(([t, l]) => `<h2>${t}</h2><div class="row">${l.map(x => `<a class="chip info" href="#/t/${x.ref}">${x.ref} · ${esc(x.zone)}</a>`).join('')}</div>`).join('') || '<p class="muted">No orders yet at this time of day. Press Play.</p>'}
  <h2>Or type an order reference</h2><div class="row"><input id="refbox" placeholder="ORD-… or DL-…"><button data-act="goref">Track</button></div></div>`;
}

// ---------------------------------------------------------------- parser page
export function viewParser() {
  syncFor('office');
  const msgs = ctx.day.driver_messages;
  const sample = ctx.day.customer_enquiries.slice(0, 14);
  const r = ctx.report;
  return `<div class="wrap"><h1>Driver message parser</h1>
  <p>Two steps. <b>1. Rules</b> (regular expressions) written against the real wording in <code>driver_messages.csv</code>: free, instant, work on the phone offline. Re-run with <code>node test/parser_test.mjs</code>.
  <b>2. AI fallback</b>, only for a message the rules can't read, and only when the phone is online: Claude Haiku 5.5, the cheapest Claude model (about $0.0001 a message), through a small proxy that keeps the API key off the website. If the AI is off or unreachable, the message goes to a person as before.
  ${aiOn() ? '<span class="chip ok">AI fallback on</span>' : '<span class="chip">AI fallback off</span> <small class="muted">set <code>AI_URL</code> in <code>js/config.js</code> after deploying <code>proxy/</code></small>'}</p>
  ${r ? `<div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr))">
    <div class="card"><div class="stat">${r.coverage.pct}%</div><small>of ${r.coverage.messages.toLocaleString()} real driver messages map to an event type</small></div>
    <div class="card"><div class="stat">${r.families.classified}/${r.families.distinct}</div><small>distinct wordings (IDs and numbers stripped) covered</small></div>
    <div class="card"><div class="stat">${r.gold_seen.pct}%</div><small>correct on ${r.gold_seen.n} hand-labelled examples from the data</small></div>
    <div class="card"><div class="stat">${r.gold_heldout.pct}%</div><small>correct on ${r.gold_heldout.n} hand-written paraphrases not in the data</small></div></div>
    ${r.gold_heldout.misses.length ? `<p class="muted"><small>Held-out misses: ${r.gold_heldout.misses.map(m => `"${esc(m.text)}" (wanted ${m.want}, got ${m.got})`).join('; ')}</small></p>` : ''}
    <p class="muted"><small>Coverage is high because the synthetic data uses about 30 templates. Real drivers will be messier; anything not understood is routed to a human, never dropped.</small></p>` : '<p class="muted">Run <code>node test/parser_test.mjs</code> to generate the hit-rate report.</p>'}
  <h2>Try it</h2>
  <textarea id="ptry" rows="2" data-act="ptry" placeholder="Type a driver message">${esc(ui.ptry || "clutch has gone, stuck on Barlow Moor Road, garage says an hour and a half. 22 drops still on board")}</textarea>
  ${(() => { const txt = ui.ptry || "clutch has gone, stuck on Barlow Moor Road, garage says an hour and a half. 22 drops still on board";
    const rules = parseDriverMessage(txt).events, unknown = rules.length === 1 && rules[0].type === 'unknown';
    const a = ui.aiTry && ui.aiTry.text === txt.trim() ? ui.aiTry : null;
    return `<div class="grid" style="grid-template-columns:1fr 1fr;gap:12px">
      <div><b>Rules</b> <small class="muted">offline, free</small>${unknown ? ' <span class="chip warn">not understood</span>' : ''}<pre>${esc(JSON.stringify(rules, null, 1))}</pre></div>
      <div><b>AI</b> <small class="muted">Claude Haiku 5.5 via the proxy${unknown ? ', used for this one' : ', not needed here: the rules read it'}</small>
        <button class="sm" data-act="ai-try" ${aiOn() && !a?.busy ? '' : 'disabled'}>${a?.busy ? 'Asking…' : 'Ask AI'}</button>
        ${a?.error ? `<p class="bad"><small>${esc(a.error)}</small></p>` : a?.events ? `<pre>${esc(JSON.stringify(a.events.map(({ ai, ...e }) => e), null, 1))}</pre><small class="muted">${a.ms ?? '?'} ms · ${a.usage ? a.usage.input_tokens + ' in / ' + a.usage.output_tokens + ' out tokens' : ''}</small>` : `<p class="muted"><small>${aiOn() ? 'Press Ask AI to compare.' : 'AI is off on this copy of the app.'}</small></p>`}</div></div>`; })()}
  <h2>Today's ${msgs.length} real driver messages, parsed</h2>
  <div class="card" style="overflow-x:auto"><table><tr><th>Sent</th><th>Arrived</th><th>Driver</th><th>Message</th><th>Parsed</th></tr>
  ${msgs.map(m => `<tr><td>${fmt(m.sent)}</td><td>${m.received > m.sent ? `<span class="chip warn">${fmt(m.received)}</span>` : fmt(m.received)}</td><td>${dLabel(m.driver)}</td><td>${esc(m.text)}</td><td>${parseDriverMessage(m.text).events.map(e => `<span class="chip info">${esc(describe(e))}</span>`).join(' ')}</td></tr>`).join('')}</table></div>
  <h2>Customer messages → auto-reply intent</h2>
  ${r?.customer_intents ? `<p class="muted"><small>Over all ${r.customer_intents.messages.toLocaleString()} customer messages in the data: ${(r.customer_intents.where_is_my_parcel_share * 100).toFixed(1)}% are "where is my parcel", ${r.customer_intents.auto_answerable.toLocaleString()} can be answered by the rules alone.</small></p>` : ''}
  <div class="card" style="overflow-x:auto"><table><tr><th>Message</th><th>Intent</th><th>Handled by</th></tr>
  ${sample.map(m => { const p = parseCustomerMessage(m.text); return `<tr><td>${esc(m.text)}</td><td>${p.intent.replace(/_/g, ' ')}</td><td>${p.needs_human ? '<span class="chip warn">team (with status attached)</span>' : '<span class="chip ok">auto-reply</span>'}</td></tr>`; }).join('')}</table></div>
  ${r?.address_rule ? `<h2>Address check rule</h2><div class="card"><small>Checked against the data's own label on every customer address in customers.csv:
    flags <b>${r.address_rule.with_address_book.vague_flagged_pct}%</b> of vague addresses and <b>${r.address_rule.with_address_book.wrong_postcode_flagged_pct}%</b> of wrong postcodes, with <b>${r.address_rule.with_address_book.good_false_flag_pct}%</b> false flags on good ones.
    Wrong postcodes are caught by the address book (every real postcode in the data, standing in for a Royal Mail lookup). Vague addresses are caught only when the line has no house or flat number; a vague address that has a number (a block with no flat number, a business with no name) gets through, so the intake flag in the data catches more than this rule.</small></div>` : ''}
  </div>`;
}
