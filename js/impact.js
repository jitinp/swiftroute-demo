// Business impact: what the day's replay counted, plus an annual estimate with a capture-rate slider.
// Every figure carries its source. Estimates are estimates: nothing here is measured from a live run.
import { ctx, ui, esc, fmt, money, syncFor, stateNow } from './ctx.js?v=21';
import { ASSUME } from './state.js?v=21';
import { DAY_START, DAY_END } from './sync.js?v=21';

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
  // Office time. Each task has its own share the app takes over: an assumption, stated next to it, not a
  // measurement (the app has never run for real). Tasks the app does outright get high shares; tasks that
  // still need a person's judgement get lower ones. The capture slider is for the cash lines only.
  const hours = [
    { k: 'Driver check-in calls', h: H.driver_checkin, rate: 0.85, src: 'dispatch_activity.csv: driver_checkin', how: 'drivers mark each stop in one tap or by text, so status rolls in without a call; the app flags drivers who go quiet' },
    { k: 'Morning route build', h: H.morning_route_build, rate: 0.85, src: 'dispatch_activity.csv: morning_route_build', how: 'every order is assigned by zone as it arrives, stops are numbered, and the rota re-plans itself when someone is off' },
    { k: 'Failed delivery admin', h: H.failed_delivery_admin, rate: 0.8, src: 'dispatch_activity.csv: failed_delivery_admin', how: 'the 19:00 sweep rebooks failed drops first on tomorrow\'s route, or returns refused ones' },
    { k: 'Outbound customer callbacks', h: H.customer_callback_outbound, rate: 0.75, src: 'dispatch_activity.csv: customer_callback_outbound', how: 'affected customers are texted automatically (delays, rebooks, address checks)' },
    { k: 'End-of-day reconciliation', h: H.end_of_day_reconciliation, rate: 0.7, src: 'dispatch_activity.csv: end_of_day_reconciliation', how: 'every parcel has one record and a timeline; the day closes with an automatic summary' },
    { k: 'Reroute decisions', h: H.reroute_decision, rate: 0.6, src: 'dispatch_activity.csv: reroute_decision', how: 'the delay plan proposes the moves (drivers with spare time, else tomorrow first); a person approves in one click' },
    { k: 'Exception triage', h: H.exception_triage, rate: 0.5, src: 'dispatch_activity.csv: exception_triage', how: 'the Issues board shows only what needs a person, with the fix attached; judgement calls stay human' },
    { k: 'Customer enquiries taken by dispatch', h: H.customer_enquiry, rate: r, src: 'dispatch_activity.csv: customer_enquiry', how: `the ${(r * 100).toFixed(0)}% that are "where is my parcel" are answered by the tracking link and auto-reply (share from the parser over customer_enquiries.csv)` },
  ].map(x => ({ ...x, saved: x.h * x.rate }));
  const hSaved = hours.reduce((a, x) => a + x.saved, 0);
  // Double the volume. Coordination hours follow a straight line in deliveries (fitted on the data);
  // each task is assumed to grow at that same rate, so the hours freed grow with it.
  const G = B.coordination_growth, allH = Object.values(H).reduce((a, b) => a + b, 0);
  const share = hSaved / allH;   // share of all coordination the app takes on
  const need = (v) => G.intercept_h + G.slope_h_per_delivery * v;
  const at = (v, k = 1) => ({ v, need: need(v), freed: need(v) * share * k });
  const v0 = 500, now = at(v0), dbl = at(2 * v0), half = at(2 * v0, 0.5);
  const growth = { G, now, dbl, half, share, spare: now.need - (dbl.need - dbl.freed), spareHalf: now.need - (half.need - half.freed) };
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
  const routeMin = B.hours_per_day.morning_route_build * 60 * 0.85 * Math.min(1, S.autoAssigned / typicalDay);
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
    <div class="card hero ok"><small>Office time the app takes on, at 500 a day</small><div class="stat">${M.growth.now.freed.toFixed(1)}<small> h/day</small></div><small><b>${Math.round(M.growth.share * 100)}% of all coordination</b> (${M.growth.now.need.toFixed(1)} h/day), about ${(M.growth.now.freed / 6.8).toFixed(1)} people's work. Worth ${money(M.growth.now.freed * M.hourRate * 365)}/yr at the dispatcher rate: the hiring it avoids as volume grows.</small></div>
  </div>
  <div class="card row"><b>Capture rate <small class="muted">(cash lines)</small></b><input type="range" min="10" max="60" step="5" value="${ui.capture}" data-act="capture" id="capture" style="flex:1;max-width:360px"><b>${ui.capture}%</b>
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
      <tr><th>Office task</th><th>Today h/day</th><th>How the app takes it on</th><th>Share taken</th><th>Freed h/day</th></tr>
      ${M.hours.map(x => `<tr><td>${x.k}<br><small class="muted">${x.src}</small></td><td>${x.h}</td><td><small>${x.how}</small></td><td>${Math.round(x.rate * 100)}%</td><td><b>${x.saved.toFixed(2)}</b></td></tr>`).join('')}
      <tr><td colspan="5"><small class="muted">Hours are from dispatch_activity.csv (all coordination: ${Object.values(B.hours_per_day).reduce((a, b) => a + b, 0).toFixed(1)} h/day). The shares are assumptions about what each feature does, not measurements: the app has never run on a real day. Merchant queries, hub coordination and email are left as they are. The support agent's own enquiry time is in the cash lines, not here. Rates: dispatcher ${money(C.dispatcher_per_day_gbp)}/day, support agent ${money(C.support_agent_per_day_gbp)}/day (cost_model.csv).</small></td></tr>
    </table></div>
    ${(() => { const g = M.growth, h1 = (v) => v.toFixed(1); return `<div class="card">
      <h3 style="margin-top:0">If volume doubled: 500 to 1,000 deliveries a day <details class="info" style="vertical-align:middle"><summary aria-label="How to read this">i</summary><div class="infobox"><b>How to read this.</b> If SwiftRoute went from 500 to 1,000 deliveries a day, how many hours of coordination would the office face? The first row projects that from six months of the office's own task log. The second row is the part the app takes on, using the shares in the table above. The last row is what's left for people. If it stays at or below today's ${h1(g.now.need)} hours, the current team copes without hiring.</div></details></h3>
      <table>
        <tr><th></th><th>500 a day</th><th>1,000 a day</th></tr>
        <tr><td>Office coordination needed<br><small class="muted">straight line through ${g.G.days} days of dispatch_activity.csv against deliveries (r = ${g.G.r})</small></td><td>${h1(g.now.need)} h/day</td><td>${h1(g.dbl.need)} h/day</td></tr>
        <tr><td>Taken on by the app<br><small class="muted">${Math.round(g.share * 100)}% of coordination, from the task table above</small></td><td>${h1(g.now.freed)} h/day</td><td>${h1(g.dbl.freed)} h/day</td></tr>
        <tr><td><b>Left for people</b></td><td>${h1(g.now.need - g.now.freed)} h/day</td><td><b>${h1(g.dbl.need - g.dbl.freed)} h/day</b></td></tr>
      </table>
      <p style="margin-bottom:0"><b>${g.spare >= 0 ? `The current team handles 1,000 a day with ${h1(g.spare)} h/day to spare against what it does today at 500 (${h1(g.now.need)} h/day). No new hire.` : `1,000 a day leaves ${h1(-g.spare)} h/day more than the team does today at 500 (${h1(g.now.need)} h/day).`}</b>
      ${g.spareHalf >= 0 ? `Even if every share above were half as good, it still fits (${h1(g.spareHalf)} h/day to spare).` : `If every share above were half as good, it would be ${h1(-g.spareHalf)} h/day over: about ${(-g.spareHalf / 6.8).toFixed(1)} more people.`}</p>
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
    <div class="card kpi"><span class="stat">${S.autoAssigned}</span><div><b>orders auto-assigned by zone</b> ≈ ${Math.round(routeMin)} min of route build<br><small class="muted">Tomorrow's book plus uploads. Route build is ${B.hours_per_day.morning_route_build} h/day for ~${typicalDay} parcels; credited pro rata at the 85% route-build share.</small></div></div>
    <div class="card kpi"><span class="stat">${(M.hours[0].saved * frac).toFixed(1)}</span><div><b>h of check-in calls replaced</b> (estimate, pro rata)<br><small class="muted">${B.events_per_day.driver_checkin} check-ins a day in the data; driver status now comes from the app.</small></div></div>
    ${eod ? '' : `<p class="muted"><small>The end-of-day summary for this replayed day appears at the top of this page at 19:00.</small></p>`}
  </div></div></div>`;
}
