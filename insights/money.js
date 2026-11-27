dash.calc('money_split', {
  title: 'Revenue split into each cost and contribution',
  description: 'Revenue, every cost line in the daily P&L (largest first) and the contribution left over, for the City, From and To filters.',
  inputs: ['pnl'],
  fn: (pnl) => {
    const p = dash.params();
    const P = pnl.filter((r) => (!p.city || r.city === p.city) && (!p.from || r.date >= p.from) && (!p.to || r.date <= p.to));
    const s = (k) => P.reduce((a, r) => a + (Number(r[k]) || 0), 0);
    const r2 = (v) => v == null || !isFinite(v) ? null : Math.round(v * 100) / 100;
    const days = new Set(P.map((r) => r.date)).size || 1;
    const g = p.grain === 'week' ? 7 : p.grain === 'month' ? 365.25 / 12 : 1;
    const rev = s('revenue_gbp');
    const lines = [
      ['Driver pay (base hours)', s('driver_pay_gbp') - s('of_which_overtime_gbp'), false],
      ['Driver overtime', s('of_which_overtime_gbp'), true],
      ['Office staff pay', s('office_staff_gbp'), false],
      ['Hubs', s('hub_fixed_gbp'), false],
      ['Vehicles (running and fixed)', s('vehicle_running_gbp') + s('vehicle_fixed_gbp'), false],
      ['Admin and software', s('admin_software_gbp'), false],
      ['Redelivery runs', s('redelivery_cost_gbp'), true],
      ['Returns to origin', s('rto_cost_gbp'), true],
      ['SLA credits', s('sla_credit_gbp'), true],
      ['Support handling', s('support_handling_gbp'), true]
    ].sort((a, b) => b[1] - a[1]);
    const row = (line, kind, amt, avoidable) => ({line, kind, avoidable: !!avoidable, amount: r2(amt), per_day: r2(amt / days), per_period: r2(amt / days * g), pct_of_revenue: rev ? r2(amt / rev * 100) : null});
    return [row('Revenue', 'revenue', rev)].concat(lines.map(([l, a, av]) => row(l, 'cost', a, av)), [row('Profit (contribution)', 'result', s('contribution_gbp'))]);
  }
});

dash.calc('coord_rows', {
  title: 'Coordination tasks (dispatch log plus support desk)',
  description: 'Every dispatch task, plus each customer enquiry the support agent handled, one row each, with its start time in minutes after midnight, for the City, From and To filters. The rows are prepared from dispatch_activity.csv, customer_enquiries.csv and staff.csv by the build script shown on the coord dataset.',
  inputs: ['coord'],
  fn: (coord) => {
    const p = dash.params();
    return coord
      .filter((r) => (!p.city || r.city === p.city) && (!p.from || r.date >= p.from) && (!p.to || r.date <= p.to))
      .map((r) => Object.assign({}, r, {minutes: Number(r.minutes) || 0, cost_gbp: Number(r.cost_gbp) || 0, interrupted: r.interrupted || ''}));
  }
});

dash.calc('coord_total', {
  title: 'Coordination time on an average day',
  description: 'Each log is divided by the days it covers (the support desk log starts later), then the two are added up. Full-time people assumes an 8-hour day.',
  inputs: ['coord_rows', 'f_staff'],
  fn: (rows, staff) => {
    const r1 = (v) => Math.round(v * 10) / 10;
    const per = (src) => { const R = rows.filter((r) => r.source === src); const days = new Set(R.map((r) => r.date)).size; return {R, days, min: R.reduce((a, r) => a + r.minutes, 0), cost: R.reduce((a, r) => a + r.cost_gbp, 0)}; };
    const D = per('dispatch'), S = per('support desk');
    const pd = (x, k) => x.days ? x[k] / x.days : 0;
    const minPerDay = pd(D, 'min') + pd(S, 'min');
    const tasksPerDay = (D.days ? D.R.length / D.days : 0) + (S.days ? S.R.length / S.days : 0);
    const roles = d3.rollups(staff.filter((s) => s.role && s.role !== 'driver'), (v) => v.length, (s) => String(s.role).replace(/_/g, ' '));
    const team = roles.sort((a, b) => b[1] - a[1]).map(([r, n]) => n + ' ' + r + (n > 1 ? 's' : ''));
    const interrupted = D.min ? D.R.filter((r) => r.interrupted === 'yes').reduce((a, r) => a + r.minutes, 0) / D.min * 100 : null;
    const pg = dash.params().grain, g = pg === 'week' ? 7 : pg === 'month' ? 365.25 / 12 : 1;
    return [{
      days: Math.max(D.days, S.days),
      hours_per_period: r1(minPerDay / 60 * g),
      cost_per_period: Math.round((pd(D, 'cost') + pd(S, 'cost')) * g),
      tasks_per_period: Math.round(tasksPerDay * g),
      hours_per_day: r1(minPerDay / 60),
      full_time_people: r1(minPerDay / 60 / 8),
      cost_per_day: Math.round(pd(D, 'cost') + pd(S, 'cost')),
      tasks_per_day: Math.round(tasksPerDay),
      avg_minutes: tasksPerDay ? r1(minPerDay / tasksPerDay) : null,
      interrupted_pct: interrupted == null ? null : r1(interrupted),
      team: team.length > 1 ? team.slice(0, -1).join(', ') + ' and ' + team[team.length - 1] : (team[0] || '')
    }];
  }
});

dash.calc('coord_tasks', {
  title: 'Coordination time by task on an average day',
  description: 'Hours a day, tasks a day and average minutes for each kind of coordination task, each log divided by the days it covers.',
  inputs: ['coord_rows'],
  fn: (rows) => {
    const days = {}; for (const src of ['dispatch', 'support desk']) days[src] = new Set(rows.filter((r) => r.source === src).map((r) => r.date)).size || 1;
    const by = new Map();
    for (const r of rows) { const o = by.get(r.task) || {task: r.task, source: r.source, tasks: 0, minutes: 0, roles: new Map()}; o.tasks++; o.minutes += r.minutes; o.roles.set(r.role, (o.roles.get(r.role) || 0) + r.minutes); by.set(r.task, o); }
    const plural = (r, n) => n > 1 ? r + 's' : r;
    const people = new Map(); for (const r of rows) { const s = people.get(r.role) || new Set(); s.add(r.person); people.set(r.role, s); }
    const doneBy = (o) => [...o.roles.entries()].sort((a, b) => b[1] - a[1]).map(([r]) => plural(r, (people.get(r) || new Set()).size)).join(' + ');
    const pg = dash.params().grain, g = pg === 'week' ? 7 : pg === 'month' ? 365.25 / 12 : 1;
    return [...by.values()].map((o) => ({task: o.task, done_by: doneBy(o), hours_per_period: Math.round(o.minutes / 60 / days[o.source] * g * 10) / 10, tasks_per_period: Math.round(o.tasks / days[o.source] * g * 10) / 10, hours_per_day: Math.round(o.minutes / 60 / days[o.source] * 10) / 10, tasks_per_day: Math.round(o.tasks / days[o.source] * 10) / 10, avg_minutes: Math.round(o.minutes / o.tasks * 10) / 10, total_hours: Math.round(o.minutes / 6) / 10})).sort((a, b) => b.hours_per_day - a.hours_per_day);
  }
});

dash.calc('coord_people', {
  title: 'Coordination hours a day by person',
  description: 'Each person’s coordination hours divided by the days they logged work, and that as a share of an 8-hour day.',
  inputs: ['coord_rows'],
  fn: (rows) => {
    const by = new Map();
    for (const r of rows) { const o = by.get(r.person) || {person: r.person, role: r.role, minutes: 0, tasks: 0, days: new Set()}; o.minutes += r.minutes; o.tasks++; o.days.add(r.date); by.set(r.person, o); }
    return [...by.values()].map((o) => { const hpd = o.minutes / 60 / o.days.size; return {person: o.person, role: o.role, hours_per_day: Math.round(hpd * 10) / 10, tasks_per_day: Math.round(o.tasks / o.days.size), pct_of_8h_day: Math.round(hpd / 8 * 100), days: o.days.size}; }).sort((a, b) => b.hours_per_day - a.hours_per_day);
  }
});

dash.calc('coord_hours', {
  title: 'People busy coordinating, hour by hour, on an average day',
  description: 'Each task’s minutes are spread over the clock hours it ran in, summed per hour and divided by 60 and by the days each log covers. 1.0 means one person busy for the whole hour.',
  inputs: ['coord_rows'],
  fn: (rows) => {
    const days = {}; for (const src of ['dispatch', 'support desk']) days[src] = new Set(rows.filter((r) => r.source === src).map((r) => r.date)).size || 1;
    const bins = new Map();
    for (const r of rows) {
      if (r.start_min == null || !Number.isFinite(r.start_min)) continue;
      let t = r.start_min, left = r.minutes;
      while (left > 0) { const h = Math.floor(t / 60); const take = Math.min(left, (h + 1) * 60 - t); const o = bins.get(h) || {hour: h, dispatch: 0, support_desk: 0}; o[r.source === 'dispatch' ? 'dispatch' : 'support_desk'] += take / 60 / days[r.source]; bins.set(h, o); t += take; left -= take; }
    }
    return [...bins.values()].map((o) => ({hour: o.hour, dispatch: Math.round(o.dispatch * 100) / 100, support_desk: Math.round(o.support_desk * 100) / 100})).sort((a, b) => a.hour - b.hour);
  }
});

(function () {
  const F = window.SR_fmt.F;
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const colors = () => (dash.colors && dash.colors.length ? dash.colors : d3.schemeTableau10);
  const col = (i) => { const c = colors(); return c[i % c.length]; };
  const hrs = (v) => v == null || !isFinite(v) ? '—' : d3.format(',.1f')(v) + ' h';
  const status = (el, d, what) => {
    if (d.status === 'ok') return true;
    el.replaceChildren(mk('p', 'sr-note', d.status === 'loading' ? 'Loading…' : d.status === 'error' || d.status === 'missing' ? what + ' didn’t load.' : 'Waiting for access to ' + what + '.'));
    return false;
  };
  const tipAt = (tip, host, ev, head, lines) => {
    tip.replaceChildren(mk('div', 'sr-tip-h', head));
    lines.forEach(([l, v]) => { const row = mk('div'); if (l) row.append(l + ': '); row.append(mk('b', null, v)); tip.append(row); });
    tip.hidden = false; const [px, py] = d3.pointer(ev, host); const tw = tip.offsetWidth; let left = px + 14; if (left + tw > host.clientWidth) left = Math.max(0, px - tw - 14);
    tip.style.left = left + 'px'; tip.style.top = Math.max(0, py - 12) + 'px';
  };

  const K = (name, src, field, f) => dash.draw(name, (el) => {
    const k = dash.data(src); const r = k.status === 'ok' && k.data && k.data[0];
    if (k.status !== 'loading') el.classList.remove('dash-skeleton');
    el.textContent = r ? f(r[field]) : '—';
  });
  K('k-cost', 'kpis', 'cost', F.gbp); K('k-cost-day', 'kpis', 'cost_per_period', F.gbp);
  K('c-hpd', 'coord_total', 'hours_per_period', (v) => v == null ? '—' : d3.format('.1f')(v) + ' hours');
  K('c-fte', 'coord_total', 'full_time_people', (v) => v == null ? '—' : d3.format('.1f')(v));
  K('c-cpd', 'coord_total', 'cost_per_period', F.gbp);
  K('c-team', 'coord_total', 'team', (v) => v || '—');
  K('c-days', 'coord_total', 'days', F.int);
  K('c-tpd', 'coord_total', 'tasks_per_period', F.int);
  K('c-avg', 'coord_total', 'avg_minutes', (v) => v == null ? '—' : d3.format('.1f')(v) + ' min');
  K('c-int', 'coord_total', 'interrupted_pct', (v) => v == null ? '—' : d3.format('.0f')(v) + '% of the time');

  dash.draw('waterfall', (el) => {
    const d = dash.data('money_split');
    if (!status(el, d, 'The P&L')) return;
    const rows = d.data || [];
    if (!rows.length || !rows[0].amount) { el.replaceChildren(mk('p', 'sr-note', 'No revenue in these filters.')); return; }
    el.replaceChildren();
    const W = Math.max(260, el.clientWidth), rowH = 30, H = rows.length * rowH + 28;
    const svg = d3.select(el).append('svg').attr('width', W).attr('height', H).attr('role', 'img').attr('aria-label', 'Revenue split into each cost line and the contribution left over');
    const label = (r) => r.line + (r.avoidable ? ' †' : '');
    const val = (r) => F.gbp(r.amount) + (r.kind === 'revenue' ? '' : ' · ' + d3.format('.1f')(r.pct_of_revenue) + '%');
    const meas = (texts) => { const g = svg.append('g'); let w = 0; texts.forEach((t) => { w = Math.max(w, g.append('text').attr('class', 'sr-measure').text(t).node().getComputedTextLength()); }); g.remove(); return w; };
    const ml = Math.min(meas(rows.map(label)) + 12, W * 0.42), mr = meas(rows.map(val)) + 10;
    let run = rows[0].amount; const segs = [];
    rows.forEach((r) => {
      if (r.kind === 'revenue') segs.push([0, r.amount]);
      else if (r.kind === 'cost') { segs.push([run - r.amount, run]); run -= r.amount; }
      else segs.push([Math.min(0, r.amount), Math.max(0, r.amount)]);
    });
    const lo = Math.min(0, d3.min(segs, (s) => s[0]));
    const x = d3.scaleLinear([lo, rows[0].amount], [ml, W - mr]).nice();
    const y = d3.scaleBand(rows.map((r, i) => i), [4, H - 24]).padding(0.25);
    svg.append('g').attr('class', 'sr-grid-x').attr('transform', `translate(0,${H - 24})`).call(d3.axisBottom(x).ticks(Math.max(2, Math.floor((W - ml - mr) / 90))).tickFormat((v) => (v < 0 ? '−£' : '£') + d3.format('~s')(Math.abs(v))).tickSize(-(H - 28)).tickPadding(6));
    const tip = mk('div', 'sr-tip'); tip.hidden = true;
    rows.forEach((r, i) => {
      const [a, b] = segs[i];
      const fill = r.kind === 'revenue' ? col(0) : r.kind === 'cost' ? col(1) : (r.amount >= 0 ? 'var(--color-ok)' : 'var(--color-bad)');
      svg.append('rect').attr('x', x(a)).attr('width', Math.max(1, x(b) - x(a))).attr('y', y(i)).attr('height', y.bandwidth()).attr('rx', 2).style('fill', fill)
        .on('mousemove', (ev) => tipAt(tip, el, ev, r.line, [['Total', F.gbp(r.amount)], [({week: 'Average week', month: 'Average month'})[dash.params().grain] || 'Average day', F.gbp(r.per_period)]].concat(r.kind === 'revenue' ? [] : [['Share of revenue', d3.format('.1f')(r.pct_of_revenue) + '%']]).concat(r.avoidable ? [['', 'Includes avoidable cost']] : [])))
        .on('mouseleave', () => { tip.hidden = true; });
      if (i < rows.length - 1 && r.kind !== 'result') { const xr = r.kind === 'revenue' ? x(b) : x(a); svg.append('line').attr('x1', xr).attr('x2', xr).attr('y1', y(i) + y.bandwidth()).attr('y2', y(i + 1)).style('stroke', 'var(--cds-chart-reference)').style('stroke-dasharray', '2,2'); }
      svg.append('text').attr('class', 'sr-measure').attr('x', ml - 8).attr('y', y(i) + y.bandwidth() / 2).attr('dy', '0.35em').attr('text-anchor', 'end').text(label(r)).style('fill', r.kind === 'cost' ? null : 'var(--color-fg)');
      svg.append('text').attr('class', 'sr-val').attr('x', x(Math.max(a, b)) + 6).attr('y', y(i) + y.bandwidth() / 2).attr('dy', '0.35em').text(val(r));
    });
    el.append(tip);
  });

  const bars = (el, rows, label, value, text, max, ref, sub) => {
    el.replaceChildren();
    if (!rows.length) { el.append(mk('p', 'sr-note', 'No coordination work in these filters.')); return; }
    const top = max || d3.max(rows, value) || 1;
    rows.forEach((r) => {
      const row = mk('div', 'sr-hrow'); row.style.gridTemplateColumns = 'minmax(0,1.4fr) minmax(0,1.2fr) minmax(0,1.5fr)'; row.style.marginBottom = '8px';
      const l = mk('span', 'sr-hrow-l'); l.title = label(r); l.style.whiteSpace = 'normal';
      const name = mk('span', null, label(r)); name.style.color = 'var(--color-fg)'; l.append(name);
      if (sub && sub(r)) { l.append(mk('br'), sub(r)); }
      const t = mk('div', 'sr-track'), f = mk('div', 'sr-fill'); t.style.height = '12px'; t.style.position = 'relative'; f.style.width = Math.min(100, value(r) / top * 100) + '%'; f.style.backgroundColor = col(0); t.append(f);
      if (ref) { const m = mk('div'); m.style.cssText = 'position:absolute;top:-3px;bottom:-3px;width:2px;background-color:var(--color-fg)'; m.style.left = (ref / top * 100) + '%'; t.append(m); }
      const v = mk('span'); v.append(...text(r)); row.append(l, t, v); el.append(row);
    });
  };
  dash.draw('coord-tasks', (el) => {
    const d = dash.data('coord_tasks'); if (!status(el, d, 'The coordination logs')) return;
    const ga = ({week: 'a week', month: 'a month'})[dash.params().grain] || 'a day';
    bars(el, d.data, (r) => r.task.replace(/ \((dispatcher|support desk)\)$/, ''), (r) => r.hours_per_day, (r) => [mk('b', null, hrs(r.hours_per_period) + ' ' + ga), mk('br'), d3.format(',.0f')(r.tasks_per_period) + ' × ' + d3.format('.0f')(r.avg_minutes) + ' min'], null, null, (r) => 'by ' + r.done_by);
  });
  dash.draw('coord-people', (el) => {
    const d = dash.data('coord_people'); if (!status(el, d, 'The coordination logs')) return;
    const top = Math.max(8, d3.max(d.data, (r) => r.hours_per_day) || 0) * 1.05;
    const full = (r) => r.role === 'dispatcher';
    bars(el, d.data, (r) => r.person, (r) => r.hours_per_day, (r) => full(r)
      ? [mk('b', null, hrs(r.hours_per_day) + ' logged'), mk('br'), r.pct_of_8h_day + '% of a shift']
      : [mk('b', null, hrs(r.hours_per_day) + ' logged'), mk('br'), 'rest of the day not recorded'], top, 8, (r) => r.role);
  });
  dash.draw('coord-hours', (el) => {
    const d = dash.data('coord_hours'); if (!status(el, d, 'The coordination logs')) return;
    const rows = d.data || [];
    el.replaceChildren();
    if (!rows.length) { el.append(mk('p', 'sr-note', 'No coordination work in these filters.')); return; }
    const keys = [['dispatch', 'Dispatchers and ops manager'], ['support_desk', 'Support desk']];
    const lg = mk('div', 'sr-legend'); keys.forEach(([, n], i) => { const it = mk('span'), sw = mk('span', 'sr-sw'); sw.style.backgroundColor = col(i); it.append(sw, n); lg.append(it); }); el.append(lg);
    const W = Math.max(240, el.clientWidth), H = 300, ml = 64, mb = 22, mt = 8;
    const svg = d3.select(el).append('svg').attr('width', W).attr('height', H).attr('role', 'img').attr('aria-label', 'Average number of people busy coordinating in each hour of the day');
    const x = d3.scaleBand(rows.map((r) => r.hour), [ml, W - 6]).padding(0.15);
    const y = d3.scaleLinear([0, Math.max(1, d3.max(rows, (r) => r.dispatch + r.support_desk) || 1)], [H - mb, mt]).nice();
    svg.append('g').attr('class', 'sr-grid-y').attr('transform', `translate(${ml},0)`).call(d3.axisLeft(y).ticks(4).tickFormat((v) => d3.format('.1~f')(v) + (v === 1 ? ' person' : ' people')).tickSize(-(W - ml - 6)).tickPadding(4));
    const every = Math.ceil(40 / x.step());
    svg.append('g').attr('transform', `translate(0,${H - mb})`).call(d3.axisBottom(x).tickSizeOuter(0).tickFormat((h, i) => i % every ? '' : String(h).padStart(2, '0') + ':00'));
    const tip = mk('div', 'sr-tip'); tip.hidden = true;
    const ppl = (v) => d3.format('.1f')(v) + (Math.abs(v - 1) < 0.05 ? ' person' : ' people');
    rows.forEach((r) => {
      let base = 0;
      keys.forEach(([k], i) => { const v = r[k]; if (!v) return; svg.append('rect').attr('x', x(r.hour)).attr('width', x.bandwidth()).attr('y', y(base + v)).attr('height', Math.max(0, y(base) - y(base + v))).style('fill', col(i)); base += v; });
      svg.append('rect').attr('x', x(r.hour)).attr('width', x.step()).attr('y', mt).attr('height', H - mb - mt).style('fill', 'transparent')
        .on('mousemove', (ev) => tipAt(tip, el, ev, String(r.hour).padStart(2, '0') + ':00 to ' + String(r.hour + 1).padStart(2, '0') + ':00, average day', [['Dispatchers and ops manager', ppl(r.dispatch) + ' busy'], ['Support desk', ppl(r.support_desk) + ' busy'], ['Together', ppl(r.dispatch + r.support_desk)]]))
        .on('mouseleave', () => { tip.hidden = true; });
    });
    el.append(tip);
  });
})();
