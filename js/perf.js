// Performance: deliveries, time and failures per driver and zone, by day / week / month,
// from Jun-Nov 2026 (data/history.json, built by scripts/build_history.py), with the
// replayed day beside it as "with the app".
import { ctx, ui, esc, dLabel, money, fmt, syncFor, stateNow, emit } from './ctx.js?v=16';

const REASON_LABEL = {
  address_not_found: 'Address not found', customer_not_in: 'Customer not in', no_answer_on_phone: 'No answer on phone',
  access_denied: 'Access denied (gate, reception)', reschedule_requested: 'Customer asked for another day',
  refused_delivery: 'Refused at the door', cod_payment_unavailable: 'Cash on delivery: no payment',
};
const REASON_GROUP = {
  address_not_found: 'Address', customer_not_in: 'Nobody home', no_answer_on_phone: 'Nobody home', access_denied: 'Access',
  reschedule_requested: 'Customer choice', refused_delivery: 'Customer choice', cod_payment_unavailable: 'Payment',
};
const CAUSE_LABEL = {
  slow_drops: ['Slow drops earlier on the route', 'extra minutes at earlier doors (parking, stairs, waiting, failed attempts) pile up'],
  traffic: ['Traffic', 'legs took longer than planned'],
  incident: ['Road incident', 'a closure or event in that zone that hour (city_conditions.csv)'],
  overbooked: ['Overbooked plan', 'the route plan already had the stop after its window closed'],
  late_start: ['Late start', 'van already behind at the first stop'],
};
const RANGES = { '4w': ['Last 4 weeks', 28], '3m': ['Last 3 months', 91], all: ['Jun–Nov (all)', 999] };
const pf = () => (ui.perf ||= { period: 'week', range: 'all', city: '', driver: '', zone: '' });
const pct = (a, b, dp = 1) => b ? (100 * a / b).toFixed(dp) + '%' : '–';
const n0 = x => Math.round(x).toLocaleString('en-GB');

let loading = false;
export function viewPerformance() {
  syncFor('office');
  if (!ctx.hist) {
    if (!loading) { loading = true; fetch('data/history.json').then(r => r.json()).then(h => { ctx.hist = h; ctx.render(); }); }
    return '<div class="wrap"><h1>Performance</h1><p class="muted">Loading six months of deliveries…</p></div>';
  }
  const H = ctx.hist, f = pf(), C = Object.fromEntries(H.cols.map((c, i) => [c, i]));
  const cityOf = id => ctx.driverById.get(id)?.city;
  const last = H.rows[H.rows.length - 1][0];
  const from = new Date(Date.parse(last) - (RANGES[f.range][1] - 1) * 864e5).toISOString().slice(0, 10);
  const rows = H.rows.filter(r => r[0] >= from && (!f.city || cityOf(r[1]) === f.city) && (!f.driver || r[1] === f.driver) && (!f.zone || r[2] === f.zone));
  const sum = (list, c) => list.reduce((a, r) => a + r[C[c]], 0);
  const days = new Set(rows.map(r => r[0])).size || 1;
  const T = { stops: sum(rows, 'stops'), failed: sum(rows, 'failed'), late: sum(rows, 'late'), lateMin: sum(rows, 'late_min'), min: sum(rows, 'route_min'), rev: sum(rows, 'revenue'), margin: sum(rows, 'margin'), bad: sum(rows, 'f_badaddr') };

  // ---- per driver
  const byDrv = group(rows, r => r[1]);
  const shift = (id, dates) => { let h = 0, ot = 0, otp = 0, n = 0; for (const d of dates) { const s = H.shifts[d + '|' + id]; if (s) { h += s[0]; ot += s[1]; otp += s[2]; n++; } } return { h, ot, otp, n }; };
  const drvRows = [...byDrv].map(([id, list]) => { const dates = new Set(list.map(r => r[0])); return { id, list, dates, s: shift(id, dates) }; })
    .sort((a, b) => (cityOf(a.id) || '').localeCompare(cityOf(b.id) || '') || a.id.localeCompare(b.id));

  // ---- per zone (with city), for pricing
  const byZone = group(rows, r => cityOf(r[1]) + '|' + r[2]);
  const zoneRows = [...byZone].map(([k, list]) => { const [city, zone] = k.split('|'); const s = sum(list, 'stops'); return { city, zone, s, mps: sum(list, 'route_min') / s, fail: sum(list, 'failed') / s, late: sum(list, 'late') / s, rev: sum(list, 'revenue') / s, margin: sum(list, 'margin') / s, days: new Set(list.map(r => r[0])).size }; })
    .sort((a, b) => b.mps - a.mps);
  const avgMps = T.min / Math.max(1, T.stops), avgMargin = T.margin / Math.max(1, T.stops);

  // ---- reasons, causes, trend
  const reasons = H.reasons.map(k => ({ k, n: sum(rows, 'f_' + k) })).sort((a, b) => b.n - a.n);
  const causes = H.causes.map(k => ({ k, n: sum(rows, 'c_' + k) })).filter(c => c.n).sort((a, b) => b.n - a.n);
  const bucket = d => f.period === 'day' ? d : f.period === 'month' ? d.slice(0, 7) : monday(d);
  const trend = [...group(rows, r => bucket(r[0]))].sort((a, b) => a[0].localeCompare(b[0])).map(([k, list]) => { const s = sum(list, 'stops'); return { k, s, fail: sum(list, 'failed') / s, late: sum(list, 'late') / s, mps: sum(list, 'route_min') / s, partial: f.period === 'week' && new Set(list.map(r => r[0])).size < 6 }; });

  // ---- filter options
  const allDrivers = ctx.day.drivers.filter(d => !f.city || d.city === f.city);
  const zoneOpts = [...new Set(H.rows.filter(r => (!f.city || cityOf(r[1]) === f.city) && (!f.driver || r[1] === f.driver)).map(r => r[2]))].sort();
  const opt = (v, cur, l = v) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`;
  const btn = (k, v, l) => `<button class="sm ${f[k] === v ? 'primary' : 'ghost'}" data-act="perf" data-k="${k}" data-v="${v}">${l}</button>`;
  const scope = [f.city, f.driver && dLabel(f.driver), f.zone].filter(Boolean).join(' · ') || 'All cities';

  return `<div class="wrap">
  <div class="row spread"><h1>Performance <small class="muted">${esc(scope)} · ${RANGES[f.range][0]} · ${n0(T.stops)} deliveries over ${days} days</small></h1></div>
  <div class="card row" style="gap:8px">
    <span class="muted"><small>Group by</small></span>${btn('period', 'day', 'Daily')}${btn('period', 'week', 'Weekly')}${btn('period', 'month', 'Monthly')}
    <span class="muted">|</span>${Object.entries(RANGES).map(([k, [l]]) => btn('range', k, l)).join('')}
    <span class="muted">|</span>
    <select data-act="perfs" data-k="city"><option value="">All cities</option>${['Manchester', 'Leeds', 'Birmingham'].map(c => opt(c, f.city)).join('')}</select>
    <select data-act="perfs" data-k="driver"><option value="">All drivers</option>${allDrivers.map(d => opt(d.id, f.driver, `${d.label} · ${d.name}`)).join('')}</select>
    <select data-act="perfs" data-k="zone"><option value="">All zones</option>${zoneOpts.map(z => opt(z, f.zone)).join('')}</select>
    ${f.city || f.driver || f.zone ? '<button class="sm ghost" data-act="perf-clear">Clear</button>' : ''}
  </div>

  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr))">
    ${tile('Deliveries a day', n0(T.stops / days), `${n0(T.stops)} in ${days} days`)}
    ${tile('Minutes per stop', avgMps.toFixed(1), 'drive + walk + at the door')}
    ${tile('First attempts that fail', pct(T.failed, T.stops), `${n0(T.failed)} failed; ${pct(T.bad, T.failed, 0)} had a vague or wrong address`)}
    ${tile('Delivered late', pct(T.late, T.stops), `avg ${(T.lateMin / Math.max(1, T.late)).toFixed(0)} min past the window`)}
    ${tile('Margin per stop', money(avgMargin, 2), `on ${money(T.rev / Math.max(1, T.stops), 2)} revenue per stop`)}
  </div>

  ${compare(f, T, rows, sum, days)}

  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(380px,1fr))">
    <div>
      <h2>Why first attempts fail <small class="muted">${n0(T.failed)} failures</small></h2>
      <div class="card">${hbars(reasons.map(r => ({ label: REASON_LABEL[r.k], sub: REASON_GROUP[r.k], n: r.n, tip: `${REASON_LABEL[r.k]}: ${n0(r.n)} (${pct(r.n, T.failed)} of failures, ${pct(r.n, T.stops, 2)} of all stops)` })), T.failed)}
        <small class="muted">From deliveries.csv failure_reason. Address and "nobody home" are what the app targets: the address check at intake, and the confirm / neighbour / another-day text before the van leaves.</small></div>
    </div>
    <div>
      <h2>Why deliveries are late <small class="muted">${n0(T.late)} late</small></h2>
      <div class="card">${hbars(causes.map(c => ({ label: CAUSE_LABEL[c.k][0], sub: CAUSE_LABEL[c.k][1], n: c.n, tip: `${CAUSE_LABEL[c.k][0]}: ${n0(c.n)} (${pct(c.n, T.late)})` })), T.late)}
        <small class="muted">Each van's route is traced stop by stop: how far behind plan it is splits into late start, slower legs (traffic, or an incident in that zone), and extra time at earlier doors. A late stop gets the biggest share. Rule in scripts/build_history.py.</small></div>
    </div>
  </div>

  <h2>Trend <small class="muted">${f.period === 'day' ? 'daily' : f.period === 'week' ? 'weekly (week starting Monday)' : 'monthly'}</small></h2>
  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))">
    <div class="card"><b>Deliveries</b>${spark(trend, t => t.s, t => n0(t.s))}</div>
    <div class="card"><b>First-attempt failure rate</b>${spark(trend, t => t.fail, t => pct(t.fail, 1))}</div>
    <div class="card"><b>Delivered late</b>${spark(trend, t => t.late, t => pct(t.late, 1))}</div>
    <div class="card"><b>Minutes per stop</b>${spark(trend, t => t.mps, t => t.mps.toFixed(1))}</div>
  </div>

  <h2>Drivers <small class="muted">click a row to filter</small></h2>
  <div class="card" style="overflow-x:auto"><table class="ptable">
    <tr><th>Driver</th><th>City</th><th>Days</th><th>Deliveries / day</th><th>Hours / day</th><th>Overtime / day</th><th>Min per stop</th><th>First attempts failed</th><th>Late</th><th>Avg late by</th><th>Main delay cause</th></tr>
    ${drvRows.map(({ id, list, dates, s }) => { const st = sum(list, 'stops'), lt = sum(list, 'late'); const mc = H.causes.map(k => [k, sum(list, 'c_' + k)]).sort((a, b) => b[1] - a[1])[0];
      return `<tr class="click" data-act="perf" data-k="driver" data-v="${id}"><td class="nowrap"><b>${dLabel(id)}</b> <small class="muted">${esc(ctx.driverById.get(id)?.name || '')}</small></td><td>${cityOf(id)}</td><td>${dates.size}</td><td>${(st / dates.size).toFixed(1)}</td>
        <td>${f.zone ? '<small class="muted">n/a</small>' : s.n ? (s.h / s.n).toFixed(1) : '–'}</td><td>${f.zone ? '' : s.n ? (s.ot / s.n).toFixed(2) + ' h' : '–'}</td>
        <td>${(sum(list, 'route_min') / st).toFixed(1)}</td><td>${pct(sum(list, 'failed'), st)}</td><td>${pct(lt, st)}</td><td>${lt ? (sum(list, 'late_min') / lt).toFixed(0) + ' min' : '–'}</td><td><small>${mc && mc[1] ? CAUSE_LABEL[mc[0]][0].toLowerCase() : '–'}</small></td></tr>`; }).join('')}
  </table><small class="muted">Hours and overtime from driver_shifts.csv (whole shifts, so blank when one zone is filtered). Minutes per stop = drive + walk + time at the door from deliveries.csv.</small></div>

  <h2>Zones: where time and money go <small class="muted">slowest first · click a row to filter</small></h2>
  <div class="card" style="overflow-x:auto"><table class="ptable">
    <tr><th>Zone</th><th>City</th><th>Deliveries / day</th><th>Min per stop</th><th>vs average</th><th>First attempts failed</th><th>Late</th><th>Revenue / stop</th><th>Margin / stop</th><th>A 50p surcharge would add</th></tr>
    ${zoneRows.map(z => `<tr class="click" data-act="perf" data-k="zone" data-v="${esc(z.zone)}"><td><b>${esc(z.zone)}</b></td><td>${z.city}</td><td>${(z.s / z.days).toFixed(1)}</td><td>${z.mps.toFixed(1)}</td>
      <td>${z.mps > avgMps * 1.1 ? `<span class="chip warn">+${Math.round(100 * (z.mps / avgMps - 1))}% slower</span>` : z.mps < avgMps * 0.9 ? `<span class="chip ok">${Math.round(100 * (1 - z.mps / avgMps))}% faster</span>` : '<small class="muted">about average</small>'}</td>
      <td>${pct(z.fail, 1)}</td><td>${pct(z.late, 1)}</td><td>${money(z.rev, 2)}</td><td>${z.margin < avgMargin * 0.8 ? `<b>${money(z.margin, 2)}</b> <span class="chip warn">low</span>` : money(z.margin, 2)}</td><td>${money(0.5 * z.s / z.days * 365)}/yr</td></tr>`).join('')}
  </table><small class="muted">Margin per stop from deliveries.csv margin_gbp (revenue minus attempt, redelivery, return and SLA costs). Slow, low-margin zones are where a surcharge, a longer window or fewer flats per route pays back. The 50p column = deliveries a day in that zone × £0.50 × 365.</small></div>
  </div>`;
}

// Same day, without vs with the app: the data's (or simulation's) own outcome for each
// attempted stop, against what happened in the replay once the app's actions applied.
// A typical day from the selected history is shown for context only.
function compare(f, T, rows, sum, days) {
  const st = stateNow(), day = ctx.day;
  const ps = st.parcels.filter(p => p.origDate === day.date && p.done_at != null && (p.status === 'delivered' || p.failure_reason)
    && (!f.city || p.city === f.city) && (!f.driver || p.driver === f.driver) && (!f.zone || p.zone === f.zone));
  const n = ps.length;
  const was = p => p.fromData ? (p.outcome === 'failed' ? p.reason : null) : p.simFail || null;
  const now = p => p.status !== 'delivered' ? p.failure_reason : null;
  const cnt = (fn, test) => ps.filter(p => { const r = fn(p); return r && test(r); }).length;
  const any = () => true, addr = r => r === 'address_not_found', home = r => r === 'customer_not_in' || r === 'no_answer_on_phone';
  const lateN = ps.filter(p => p.status === 'delivered' && p.done_at > p.win_end).length;
  const hist = k => sum(rows, k) / Math.max(1, T.stops);
  const bHome = (sum(rows, 'f_customer_not_in') + sum(rows, 'f_no_answer_on_phone')) / Math.max(1, T.stops);
  const P = x => (100 * x).toFixed(1) + '%';
  const line = (label, typical, without, withApp, note) => { const d = withApp - without;
    return `<tr><td>${label}</td><td class="muted">${P(typical)}</td><td>${n ? P(without) : '–'}</td><td>${n ? `<b>${P(withApp)}</b>` : '–'}</td>
      <td>${n && Math.abs(d) >= 0.0005 ? `<span class="chip ${d < 0 ? 'ok' : 'bad'}">${d < 0 ? '▼' : '▲'} ${Math.abs(100 * d).toFixed(1)} pts</span>` : n ? '<small class="muted">same</small>' : ''}</td><td><small class="muted">${note}</small></td></tr>`; };
  const fw = cnt(was, any), fa = cnt(now, any);
  return `<h2>Same day, without vs with the app <small class="muted">same filters</small></h2>
  <div class="card" style="overflow-x:auto"><table>
    <tr><th></th><th>Typical day<br><small class="muted">${RANGES[f.range][0]}</small></th><th>${day.date} without the app<br><small class="muted">what the data says happened</small></th><th>${day.date} with the app<br><small class="muted">replay so far, ${fmt(st.now)}, ${n} attempts</small></th><th>Change</th><th>What drives it</th></tr>
    ${line('First attempts that fail', T.failed / Math.max(1, T.stops), fw / Math.max(1, n), fa / Math.max(1, n), `${fw - fa} failures avoided: the customer confirmed they'd be in, named a neighbour, or the address was fixed before the van left (70% of those assumed to hold)`)}
    ${line('… address not found', hist('f_address_not_found'), cnt(was, addr) / Math.max(1, n), cnt(now, addr) / Math.max(1, n), 'address check at intake + "confirm your address" text')}
    ${line('… nobody home / no answer', bHome, cnt(was, home) / Math.max(1, n), cnt(now, home) / Math.max(1, n), '"will you be in?" text: confirm, neighbour or another day')}
    ${line('Delivered late', T.late / Math.max(1, T.stops), lateN / Math.max(1, n), lateN / Math.max(1, n), 'not changed in the replay: real times are kept. Most lateness comes from slow drops (below), which a text does not fix; the 17:30 capacity rule and the knock-on plan stop new overbooking')}
  </table><small class="muted">${n ? '' : 'Play the replay to fill in the two right-hand columns. '}The fair test is the same day with and without the app; the typical day is context (26 Nov is a busier, worse day than average). Outcomes are real until 13:15 and projected after. With uploaded orders, "without" is the simulated outcome before the app's texts and fixes.</small></div>`;
}

function group(rows, key) { const m = new Map(); for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; }
function monday(d) { const t = new Date(d + 'T00:00:00Z'); const wd = (t.getUTCDay() + 6) % 7; return new Date(t - wd * 864e5).toISOString().slice(0, 10); }
const tile = (label, v, sub) => `<div class="card"><small>${label}</small><div class="stat">${v}</div><small class="muted">${sub}</small></div>`;

// horizontal bars, one hue, sorted; hover shows the exact figure
function hbars(items, total) {
  const max = Math.max(1, ...items.map(i => i.n));
  return `<table class="hbars">${items.map(i => `<tr title="${esc(i.tip)}"><td><b>${esc(i.label)}</b><br><small class="muted">${esc(i.sub)}</small></td>
    <td style="width:45%"><div class="hbar"><span style="width:${(100 * i.n / max).toFixed(1)}%"></span></div></td><td class="nowrap"><b>${pct(i.n, total, 0)}</b> <small class="muted">${n0(i.n)}</small></td></tr>`).join('')}</table>`;
}

// one small column chart per measure (never two scales on one chart); hover = exact value
function spark(t, val, label) {
  if (!t.length) return '<p class="muted">No data.</p>';
  const W = 320, H = 90, pad = 2, bw = Math.max(1, (W - pad * (t.length - 1)) / t.length);
  const vs = t.map(val), max = Math.max(...vs) || 1, min = 0;
  const y = v => H - 4 - (H - 14) * (v - min) / (max - min);
  const avg = vs.reduce((a, b) => a + b, 0) / vs.length;
  return `<svg viewBox="0 0 ${W} ${H + 14}" class="spark" role="img">
    <line x1="0" x2="${W}" y1="${y(avg).toFixed(1)}" y2="${y(avg).toFixed(1)}" class="avgline"><title>Average ${label({ ...t[0], s: avg, fail: avg, late: avg, mps: avg })}</title></line>
    ${t.map((d, i) => { const x = i * (bw + pad), top = y(vs[i]); return `<g class="col${d.partial ? ' partial' : ''}"><rect x="${x.toFixed(1)}" y="0" width="${bw.toFixed(1)}" height="${H}" class="hit"/><rect x="${x.toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${(H - 4 - top).toFixed(1)}" rx="${Math.min(2, bw / 2)}"/><title>${d.k}${d.partial ? ' (part week)' : ''}: ${label(d)}</title></g>`; }).join('')}
    <text x="0" y="${H + 12}" class="axis">${t[0].k}</text><text x="${W}" y="${H + 12}" class="axis" text-anchor="end">${t[t.length - 1].k}</text>
  </svg><small class="muted">Dashed line = average ${label({ ...t[0], s: avg, fail: avg, late: avg, mps: avg })} · hover a bar for its value</small>`;
}
