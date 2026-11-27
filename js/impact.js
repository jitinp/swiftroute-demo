// Business impact: what the day's replay counted, plus an annual estimate with a capture-rate slider.
// Every figure carries its source. Estimates are estimates: nothing here is measured from a live run.
import { ctx, ui, esc, fmt, money, syncFor, stateNow } from './ctx.js?v=17';
import { ASSUME } from './state.js?v=17';
import { DAY_START, DAY_END } from './sync.js?v=17';

const DELAY_SHARE = 0.25; // assumption: share of delay cost (overtime, SLA credits) recoverable by acting on driver texts earlier

export function model(day, capture) {
  const B = day.baseline, W = B.annual.waste, H = B.hours_per_day, C = B.cost_model;
  const r = ctx.report?.customer_intents?.where_is_my_parcel_share ?? 0.351;
  const notIn = (B.failure_reason_share.customer_not_in || 0) + (B.failure_reason_share.no_answer_on_phone || 0);
  const addrX = B.address_excess_share_of_failures;
  const failBase = W.failed_first_attempts + W.redelivery_runs + W.returns_to_origin;
  const failAddr = Math.min(0.9, addrX + notIn * (1 - addrX));
  const levers = [
    { k: 'Failed deliveries', base: failBase, baseSrc: `failed first attempts ${money(W.failed_first_attempts)} + redelivery runs ${money(W.redelivery_runs)} + returns to sender ${money(W.returns_to_origin)} (waste_ledger.csv, annualised)`,
      share: failAddr, shareSrc: `${(addrX * 100).toFixed(0)}% of failures are the excess from vague / wrong-postcode addresses (fail ${(B.failure_rate.vague * 100).toFixed(0)}% / ${(B.failure_rate.wrong_postcode * 100).toFixed(0)}% vs ${(B.failure_rate.good * 100).toFixed(0)}% for good ones), plus ${(notIn * 100).toFixed(0)}% of the rest are "not in / no answer" (deliveries.csv). Fixed at intake and pre-confirmed by text` },
    { k: 'Customer support handling', base: W.support_handling, baseSrc: 'support_handling (waste_ledger.csv, annualised)',
      share: r, shareSrc: `${(r * 100).toFixed(0)}% of customer messages are "where is my parcel" (parser over customer_enquiries.csv), answered by the auto-reply and tracking link` },
    { k: 'Delays: overtime + SLA credits', base: W.overtime_from_delays + W.sla_credits_on_late, baseSrc: `overtime from delays ${money(W.overtime_from_delays)} + SLA credits ${money(W.sla_credits_on_late)} (waste_ledger.csv)`,
      share: DELAY_SHARE, shareSrc: `assumption: ${DELAY_SHARE * 100}% is recoverable by seeing delays and breakdowns as they're texted and moving drops earlier` },
  ].map(l => ({ ...l, save: l.base * l.share * capture }));
  const cash = levers.reduce((a, l) => a + l.save, 0);
  const hourRate = C.dispatcher_per_day_gbp / 8;
  const hours = [
    { k: 'Morning route build', h: H.morning_route_build, src: 'dispatch_activity.csv: morning_route_build', how: 'zone rule does the first pass' },
    { k: 'Driver check-in calls', h: H.driver_checkin, src: 'dispatch_activity.csv: driver_checkin', how: 'status comes from the driver app, last-seen and quiet flags' },
    { k: 'Exception triage', h: H.exception_triage, src: 'dispatch_activity.csv: exception_triage', how: 'Issues board: only what needs a person, with one-click fixes' },
    { k: 'Reroute decisions', h: H.reroute_decision, src: 'dispatch_activity.csv: reroute_decision', how: 'delay knock-on plan proposes the moves (drivers with spare time, else tomorrow first); one click to apply' },
    { k: 'Failed delivery admin', h: H.failed_delivery_admin, src: 'dispatch_activity.csv: failed_delivery_admin', how: '19:00 sweep rebooks failed drops first on tomorrow\'s route, or returns refused ones' },
    { k: 'End-of-day reconciliation', h: H.end_of_day_reconciliation, src: 'dispatch_activity.csv: end_of_day_reconciliation', how: 'every parcel has one record and a timeline; the day closes with an automatic summary' },
    { k: 'Outbound customer callbacks', h: H.customer_callback_outbound, src: 'dispatch_activity.csv: customer_callback_outbound', how: 'affected customers are texted automatically (delays, rebooks, address checks)' },
  ].map(x => ({ ...x, saved: x.h * capture }));
  const hSaved = hours.reduce((a, x) => a + x.saved, 0);
  // Double the volume. Coordination hours follow a straight line in deliveries (fitted on the data);
  // each task is assumed to grow at that same rate, so the hours freed grow with it.
  const G = B.coordination_growth, allH = Object.values(H).reduce((a, b) => a + b, 0);
  const need = (v) => G.intercept_h + G.slope_h_per_delivery * v;
  const taskH = hours.reduce((a, x) => a + x.h, 0);
  const at = (v) => ({ v, need: need(v), freed: taskH * capture * need(v) / allH });
  const v0 = 500, now = at(v0), dbl = at(2 * v0);
  const breakEven = (dbl.need - now.need) / (taskH * dbl.need / allH);
  const growth = { G, now, dbl, short: dbl.need - dbl.freed - now.need, breakEven };
  return { levers, cash, hours, hSaved, hourRate, hoursValue: hSaved * hourRate * 365, profit: B.annual.profit_gbp, waste: B.annual.waste_total, B, wismo: r, growth };
}

export function viewImpact() {
  syncFor('office');
  const st = stateNow(), day = ctx.day, S = st.stats;
  const c = ui.capture / 100;
  const M = model(day, c), lo = model(day, 0.2), hi = model(day, 0.4);
  const B = M.B, C = B.cost_model;
  const frac = Math.max(0, Math.min(1, (st.now - DAY_START) / (DAY_END - DAY_START)));
  const failCost = B.unit_cost.failed_first_attempts + B.unit_cost.redelivery_runs;
  const avoidedGbp = S.avoided.length * failCost;
  const autoGbp = S.autoMinutes * C.support_cost_per_minute_gbp;
  const tomorrowN = st.parcels.filter(p => p.date === day.tomorrow && p.status !== 'cancelled').length;
  const typicalDay = Math.round(B.annual.deliveries / 365);
  const routeMin = B.hours_per_day.morning_route_build * 60 * c * Math.min(1, S.autoAssigned / typicalDay);
  const todayP = st.parcels.filter(p => p.origDate === day.date);
  const delivered = todayP.filter(p => p.status === 'delivered').length;
  const attempted = todayP.filter(p => p.done_at != null && ['delivered', 'failed', 'returned'].includes(p.status) || (p.status === 'rebooked' && p.done_at != null)).length;
  const eod = st.now >= 19 * 60;
  const pctOfProfit = M.cash / M.profit;

  return `<div class="wrap">
  <h1>Business impact <small class="muted">estimates, not measurements</small></h1>
  <p class="muted" style="margin-top:-4px">Two different things on this page. <b>Per year</b> (the big cards and the line-by-line table): what the tools could be worth, worked out from six months of CSVs, scaled to a year. <b>This one day</b> (the right-hand column and the end-of-day summary): what the replay of Thu 26 Nov actually counted. A good day here is evidence for the yearly estimate; it doesn't change it.</p>
  ${eod ? `<h2>End of day · Thu 26 Nov <small class="muted">this one replayed day</small></h2><div class="card"><table class="kv">
      <tr><th>Delivered today</th><td><b>${delivered}</b> of ${todayP.length} (${Math.round(100 * delivered / Math.max(1, attempted))}% of attempts)</td></tr>
      <tr><th>Rebooked for tomorrow</th><td>${S.rebookedEOD} at the end-of-day sweep, ${todayP.filter(p => p.status === 'rebooked').length} in all</td></tr>
      <tr><th>Returned to sender</th><td>${S.returned}</td></tr>
      <tr><th>Failures avoided</th><td>${S.avoided.length} (${money(avoidedGbp, 2)})</td></tr>
      <tr><th>Customer messages</th><td>${S.autoAnswered} answered automatically, ${S.humanEnquiries} to the team</td></tr>
      <tr><th>Tomorrow's book</th><td>${tomorrowN} parcels so far, assigned by zone · <a href="#/tomorrow">see the plan</a></td></tr>
      <tr><th>Dispatcher actions</th><td>${S.dispatcherActions} in the app today</td></tr>
    </table><small class="muted">Data until 13:15 is real; after that outcomes are projected. In the data, first-attempt failure is ${(B.failure_rate.all * 100).toFixed(1)}%.</small></div>` : ''}
  <h2>Per year</h2>
  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(240px,1fr))">
    <div class="card hero"><small>Avoidable cost the data shows</small><div class="stat">${money(M.waste)}<small>/yr</small></div><small class="muted">waste_ledger.csv, ${B.period}, ×365/${B.days_covered}</small></div>
    <div class="card hero"><small>SwiftRoute's annual profit</small><div class="stat">${money(M.profit)}<small>/yr</small></div><small class="muted">daily_pnl.csv contribution, same period, on ${money(B.annual.revenue_gbp)} revenue</small></div>
    <div class="card hero ok"><small>Cash this could keep, at ${ui.capture}% capture</small><div class="stat">${money(M.cash)}<small>/yr</small></div><small>= <b>${Math.round(pctOfProfit * 100)}% of current profit</b>. Range ${money(lo.cash)}–${money(hi.cash)} at 20–40%.</small></div>
    <div class="card hero"><small>Office time freed, at ${ui.capture}%</small><div class="stat">${M.hSaved.toFixed(1)}<small> h/day</small></div><small class="muted">of ${M.hours.reduce((a, x) => a + x.h, 0).toFixed(1)} h/day on the tasks the app takes on. Worth ${money(M.hoursValue)}/yr at the dispatcher rate, but only cash if the rota changes.</small></div>
  </div>
  <div class="card row"><b>Capture rate</b><input type="range" min="10" max="60" step="5" value="${ui.capture}" data-act="capture" id="capture" style="flex:1;max-width:360px"><b>${ui.capture}%</b>
    <small class="muted">The share of each addressable cost the tools actually remove in practice. 20–40% is a conservative range for a first year; there is no live data to measure it yet.</small></div>

  <div class="board">
  <div>
    <h2>Annual estimate, line by line</h2>
    <div class="card" style="overflow-x:auto"><table>
      <tr><th>Cost line</th><th>Baseline /yr</th><th>Addressable</th><th>× capture</th><th>Estimate /yr</th></tr>
      ${M.levers.map(l => `<tr><td><b>${l.k}</b><br><small class="muted">${esc(l.baseSrc)}</small></td><td>${money(l.base)}</td><td>${Math.round(l.share * 100)}%<br><small class="muted">${esc(l.shareSrc)}</small></td><td>${ui.capture}%</td><td><b>${money(l.save)}</b></td></tr>`).join('')}
      <tr><th>Total cash</th><th>${money(M.levers.reduce((a, l) => a + l.base, 0))}</th><th></th><th></th><th>${money(M.cash)}</th></tr>
    </table></div>
    <div class="card" style="overflow-x:auto"><table>
      <tr><th>Office task</th><th>Today h/day</th><th>How it shrinks</th><th>Freed h/day</th></tr>
      ${M.hours.map(x => `<tr><td>${x.k}<br><small class="muted">${x.src}</small></td><td>${x.h}</td><td><small>${x.how}</small></td><td><b>${x.saved.toFixed(2)}</b></td></tr>`).join('')}
      <tr><td colspan="4"><small class="muted">All coordination work in dispatch_activity.csv adds up to ${Object.values(B.hours_per_day).reduce((a, b) => a + b, 0).toFixed(1)} h/day. Customer enquiry time is in the support cash line above, not here, so it isn't counted twice. Rates: dispatcher ${money(C.dispatcher_per_day_gbp)}/day, support agent ${money(C.support_agent_per_day_gbp)}/day (cost_model.csv).</small></td></tr>
    </table></div>
    ${(() => { const g = M.growth, h1 = (v) => v.toFixed(1); const ok = g.short <= 0; return `<div class="card">
      <h3 style="margin-top:0">If volume doubled: 500 to 1,000 deliveries a day <details class="info" style="vertical-align:middle"><summary aria-label="How to read this">i</summary><div class="infobox"><b>How to read this.</b> If SwiftRoute went from 500 to 1,000 deliveries a day, how many hours of coordination would the office face? The first row projects that from six months of the office's own task log. The second row is the part the app takes off people, at the capture rate set by the slider above (the share of that work the app actually removes in practice). The last row is what's left for people. If it stays at or below today's ${M.growth.now.need.toFixed(1)} hours, the current team copes without hiring.</div></details></h3>
      <table>
        <tr><th></th><th>500 a day</th><th>1,000 a day</th></tr>
        <tr><td>Office coordination needed<br><small class="muted">straight line through ${g.G.days} days of dispatch_activity.csv against deliveries (r = ${g.G.r})</small></td><td>${h1(g.now.need)} h/day</td><td>${h1(g.dbl.need)} h/day</td></tr>
        <tr><td>Freed by the app, at ${ui.capture}% capture<br><small class="muted">the tasks above, grown at the same rate as all coordination</small></td><td>${h1(g.now.freed)} h/day</td><td>${h1(g.dbl.freed)} h/day</td></tr>
        <tr><td><b>Left for people</b></td><td>${h1(g.now.need - g.now.freed)} h/day</td><td><b>${h1(g.dbl.need - g.dbl.freed)} h/day</b></td></tr>
      </table>
      <p style="margin-bottom:0"><b>${ok ? `At ${ui.capture}% capture, the team handles 1,000 a day with less coordination than it does today at 500 (${h1(g.now.need)} h/day).` : `At ${ui.capture}% capture, 1,000 a day leaves ${h1(g.short)} h/day more than the team does today at 500 (${h1(g.now.need)} h/day): about ${(g.short / 6.8).toFixed(1)} more people at 6.8 working hours each.`}</b>
      It breaks even at <b>${Math.round(g.breakEven * 100)}% capture</b>.</p>
      <small class="muted">Today's team is taken as fully loaded at 500 a day (the dispatchers already log 77–89% of their shifts). The line is fitted on 6 months that never went above 519 a day, so 1,000 is an extrapolation. Driver hours and van capacity are not in this card.</small>
    </div>`; })()}
    <p class="muted"><small>Not counted: fuel and van time from tighter zones (no route optimiser here), merchant churn from late deliveries, and the software's own cost (free tiers, static hosting).</small></p>
  </div>
  <div>
    <h2>This one day: counted in the replay so far <small class="muted">${fmt(st.now)}</small></h2>
    <div class="card"><div class="meter"><span style="width:${Math.round(frac * 100)}%"></span></div><small class="muted">${Math.round(frac * 100)}% of the day (06:30–19:30) replayed</small></div>
    <div class="card kpi"><span class="stat">${S.avoided.length}</span><div><b>failed attempts avoided</b> ≈ ${money(avoidedGbp, 2)}<br><small class="muted">In the data these drops failed (no answer, not in, address not found). Here the customer had confirmed, named a neighbour, or the address was fixed first. Assumes ${ASSUME.hold_rate * 100}% of those hold. ${money(failCost, 2)} each = failed attempt + redelivery run (waste_ledger.csv unit costs).</small>
      ${S.avoided.length ? `<br><small>${S.avoided.slice(-6).map(a => `<a href="#/p/${a.ref}">${a.ref}</a>`).join(' · ')}</small>` : ''}</div></div>
    <div class="card kpi"><span class="stat">${S.autoAnswered}</span><div><b>customer messages answered automatically</b> ≈ ${Math.round(S.autoMinutes)} min, ${money(autoGbp, 2)}<br><small class="muted">Today's real messages from customer_enquiries.csv. Minutes are what the team actually spent on these in the data; ${money(C.support_cost_per_minute_gbp, 2)}/min (cost_model.csv). ${S.humanEnquiries} still went to a person, with the status attached.</small></div></div>
    <div class="card kpi"><span class="stat">${S.fixesApp}</span><div><b>addresses fixed or confirmed through the app</b><br><small class="muted">${S.links} confirm texts sent, ${S.responses} replies (simulated at ${ASSUME.response_rate * 100}%). By hand in the data today: ${S.fixesData}.</small></div></div>
    <div class="card kpi"><span class="stat">${S.autoAssigned}</span><div><b>orders auto-assigned by zone</b> ≈ ${Math.round(routeMin)} min of route build<br><small class="muted">Tomorrow's book plus uploads. Route build is ${B.hours_per_day.morning_route_build} h/day for ~${typicalDay} parcels; credited pro rata at ${ui.capture}% capture.</small></div></div>
    <div class="card kpi"><span class="stat">${(M.hours[1].saved * frac).toFixed(1)}</span><div><b>h of check-in calls replaced</b> (estimate, pro rata)<br><small class="muted">${B.events_per_day.driver_checkin} check-ins a day in the data; driver status now comes from the app.</small></div></div>
    ${eod ? '' : `<p class="muted"><small>The end-of-day summary for this replayed day appears at the top of this page at 19:00.</small></p>`}
  </div></div></div>`;
}
