#!/usr/bin/env python3
"""Build app/data/history.json for the Performance screen: Jun-Nov 2026 rolled up per
day x driver x zone, from ../data (read only). Today (2026-11-26) is left out: it is the
replayed day the app compares against.

Late-delivery causes. Each van's route is traced stop by stop: how far behind plan it is
at each arrival (minutes_vs_plan) splits into
  late_start  already behind at the first stop, beyond that leg's own overrun
  traffic     legs that took longer than planned (actual minus planned travel)
  incident    the same, on a leg where city_conditions.csv reports a road incident in that zone
  slow_drops  extra time spent at earlier doors (parking, stairs, waiting, failed attempts)
and a late delivery is labelled with the largest share. If the plan itself had the stop
arriving after the window closed, it is 'overbooked' (a planning problem, not a road one).
Run from app/:  python3 scripts/build_history.py
"""
import csv, json, os
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
DATA = os.path.join(os.path.dirname(APP), 'data')
TODAY = '2026-11-26'
REASONS = ['address_not_found', 'customer_not_in', 'no_answer_on_phone', 'access_denied',
           'reschedule_requested', 'refused_delivery', 'cod_payment_unavailable']
CAUSES = ['overbooked', 'late_start', 'traffic', 'incident', 'slow_drops']


def mins(ts):
    return int(ts[11:13]) * 60 + int(ts[14:16]) + int(ts[17:19]) / 60 if ts else None


cond = {}
for r in csv.DictReader(open(os.path.join(DATA, 'city_conditions.csv'))):
    cond[(r['date'], r['city'], int(r['hour']))] = r

# key: date|driver|zone -> counters
agg = defaultdict(lambda: defaultdict(float))
routes = defaultdict(list)
for r in csv.DictReader(open(os.path.join(DATA, 'deliveries.csv'))):
    if r['date'] >= TODAY or not r['assigned_driver_id'] or r['status'] == 'out_for_delivery':
        continue
    routes[r['route_id']].append(r)
    a = agg[(r['date'], r['assigned_driver_id'], r['zone'])]
    a['stops'] += 1
    a['route_min'] += float(r['travel_minutes'] or 0) + float(r['approach_minutes'] or 0) + float(r['dwell_minutes'] or 0)
    a['dwell_min'] += float(r['dwell_minutes'] or 0)
    a['revenue'] += float(r['revenue_gbp'] or 0)
    a['margin'] += float(r['margin_gbp'] or 0)
    if r['failure_reason']:
        a['failed'] += 1
        a['f_' + r['failure_reason']] += 1
        if r['address_quality'] != 'good':
            a['f_badaddr'] += 1

for rid, stops in routes.items():
    stops.sort(key=lambda r: int(r['stop_seq'] or 0))
    acc = dict(late_start=0.0, traffic=0.0, incident=0.0, slow_drops=0.0)
    prev = None
    for i, r in enumerate(stops):
        if r['minutes_vs_plan'] == '' or not r['arrived_at']:
            continue
        mvp = float(r['minutes_vs_plan'])
        leg = float(r['travel_minutes'] or 0) - float(r['planned_travel_minutes'] or 0)
        c = cond.get((r['date'], r['city'], int(mins(r['arrived_at']) // 60)))
        acc['incident' if c and c['incident_zone'] == r['zone'] and leg > 0 else 'traffic'] += leg
        if prev is None:
            acc['late_start'] += mvp - leg
        else:
            acc['slow_drops'] += mvp - prev - leg
        prev = mvp
        late = float(r['minutes_late'] or 0) if r['attempts'] == '1' else 0  # 2nd attempts are failures, not delays
        if late <= 0:
            continue
        a = agg[(r['date'], r['assigned_driver_id'], r['zone'])]
        a['late'] += 1
        a['late_min'] += late
        planned, win_end = mins(r['planned_arrival']), mins(r['promised_window_end'])
        if planned is not None and win_end is not None and planned > win_end:
            cause = 'overbooked'
        else:
            cause = max(acc, key=lambda k: acc[k])
        a['c_' + cause] += 1

shifts = {}
for r in csv.DictReader(open(os.path.join(DATA, 'driver_shifts.csv'))):
    if r['date'] < TODAY:
        shifts[r['date'] + '|' + r['driver_id']] = [round(float(r['hours']), 2), round(float(r['overtime_hours']), 2), round(float(r['overtime_pay_gbp']), 2)]

cols = ['stops', 'failed'] + ['f_' + x for x in REASONS] + ['f_badaddr', 'late', 'late_min'] + ['c_' + x for x in CAUSES] + ['route_min', 'dwell_min', 'revenue', 'margin']
rows = []
for (date, drv, zone), a in sorted(agg.items()):
    rows.append([date, drv, zone] + [round(a[c], 1) if c in ('route_min', 'dwell_min', 'late_min', 'revenue', 'margin') else int(a[c]) for c in cols])

out = {'note': 'Jun-Nov 2026 from deliveries.csv, driver_shifts.csv and city_conditions.csv; built by app/scripts/build_history.py',
       'reasons': REASONS, 'causes': CAUSES, 'cols': ['date', 'driver', 'zone'] + cols, 'rows': rows, 'shifts': shifts}
path = os.path.join(APP, 'data', 'history.json')
json.dump(out, open(path, 'w'), separators=(',', ':'))
tot = defaultdict(float)
for r in rows:
    for i, c in enumerate(out['cols'][3:]):
        tot[c] += r[3 + i]
print(f"{len(rows)} rows, {os.path.getsize(path) // 1024} KB -> {path}")
print({c: round(tot[c]) for c in ['stops', 'failed', 'late'] + ['c_' + x for x in CAUSES]})
