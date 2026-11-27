#!/usr/bin/env python3
"""Build app/data/day.json for the v2 day replay (standard library only).

One file holds everything the static app needs:
  - today's 497 parcels (Thu 26 Nov 2026) with their full real timeline: intake, address
    check, hub scan, load, arrival, outcome. Outcomes up to 13:15 are real. The 148 parcels
    still on vans at 13:15 get a *projected* outcome: their arrival time comes from the data,
    and failure is drawn deterministically at the failure rates the data shows for that
    address quality and payment mode.
  - tomorrow's book (Fri 27 Nov). The data stops at 26 Nov, so this is SIMULATED: last
    Friday's (20 Nov) orders replayed a week later, arriving through today at the same times
    of day. They have no driver yet; the app assigns them by zone as they arrive.
  - drivers, hubs, zones, postcode districts, merchants, today's driver texts and customer
    messages, and the baselines behind the business-impact panel.

The data is synthetic, so names and full addresses are included (the brief allows it).
Run: python3 app/scripts/build_day.py
"""
import csv, json, os, hashlib
from collections import Counter, defaultdict
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.normpath(os.path.join(HERE, '..', '..', 'data'))
OUT = os.path.normpath(os.path.join(HERE, '..', 'data', 'day.json'))
TODAY, TOMORROW, CLONE_FROM = '2026-11-26', '2026-11-27', '2026-11-20'
REAL_UNTIL = 13 * 60 + 15
DAY0 = datetime.strptime(TODAY, '%Y-%m-%d')
LOOKBACK_DAYS = 14


def rows(name):
    with open(os.path.join(DATA, name), newline='') as f:
        return list(csv.DictReader(f))


def mins(ts, shift_days=0):
    """timestamp -> minutes relative to today 00:00 (negative = yesterday)."""
    if not ts:
        return None
    if len(ts) == 16:
        ts += ':00'
    t = datetime.strptime(ts, '%Y-%m-%d %H:%M:%S') + timedelta(days=shift_days)
    return round((t - DAY0).total_seconds() / 60)


def h01(*parts):
    """deterministic 0..1 from a string"""
    return int(hashlib.md5('|'.join(map(str, parts)).encode()).hexdigest()[:8], 16) / 0xFFFFFFFF


deliveries = rows('deliveries.csv')
intake = {r['delivery_id']: r for r in rows('order_intake.csv')}
customers = {r['customer_id']: r for r in rows('customers.csv')}
staff = {r['staff_id']: r for r in rows('staff.csv')}
vehicles = {r['vehicle_id']: r for r in rows('vehicles.csv')}
hubs = {r['city']: {'id': r['hub_id'], 'code': r['city_code'], 'lat': float(r['lat']), 'lng': float(r['lng']),
                    'address': r['address'], 'opens': r['opens']} for r in rows('hubs.csv')}

# ---- failure model from history (everything before today)
hist = [r for r in deliveries if r['date'] < TODAY]
fail_n, all_n = Counter(), Counter()
reasons = Counter()
for r in hist:
    failed = r['attempts'] != '1' or r['status'] != 'delivered'
    for k in (r['address_quality'], r['payment_mode']):
        fail_n[k] += failed
        all_n[k] += 1
    fail_n['all'] += failed
    all_n['all'] += 1
    if r['failure_reason']:
        reasons[r['failure_reason']] += 1
rate = {k: fail_n[k] / all_n[k] for k in all_n}
reason_total = sum(reasons.values())
reason_share = {k: v / reason_total for k, v in reasons.most_common()}

since = (DAY0 - timedelta(days=LOOKBACK_DAYS)).strftime('%Y-%m-%d')
recent_fail = {}
for r in deliveries:
    if since <= r['date'] < TODAY and r['status'] != 'delivered':
        recent_fail[r['customer_id']] = r['date']

# ---- hub scans and loads from delivery_events
scan, load = {}, {}
for r in rows('delivery_events.csv'):
    if not r['event_at'].startswith(TODAY):
        continue
    if r['event'] == 'scanned_at_hub':
        scan[r['delivery_id']] = mins(r['event_at'])
    elif r['event'] == 'loaded_out_for_delivery':
        load[r['delivery_id']] = mins(r['event_at'])

# ---- route release (the manual morning route build) per city today
release = {}
for r in rows('dispatch_activity.csv'):
    if r['date'] == TODAY and r['activity_type'] == 'morning_route_build':
        release[r['city']] = mins(r['started_at']) + round(float(r['duration_minutes']))

# ---- drivers
routes_today = [r for r in rows('routes.csv') if r['date'] == TODAY]
recent_stops = defaultdict(list)
for r in rows('routes.csv'):
    if r['date'] >= '2026-10-27':
        recent_stops[r['driver_id']].append(int(r['planned_stops']))


def label(did):
    city, n = did.split('-')[1], int(did.split('-')[2])
    return f'{city} {n}'


drivers = []
for r in routes_today:
    v = vehicles[r['vehicle_id']]
    cap = int(v['capacity_parcels'])
    drivers.append({
        'id': r['driver_id'], 'label': label(r['driver_id']), 'name': staff[r['driver_id']]['full_name'],
        'city': r['city'], 'hub': r['hub_id'], 'vehicle': r['vehicle_id'], 'vehicle_type': v['type'],
        'plate': v['plate'], 'known_issue': v['known_issue'], 'capacity': cap,
        'typical_stops': round(sum(recent_stops[r['driver_id']]) / len(recent_stops[r['driver_id']])),
        'zones': r['zones'].split('|'), 'planned_stops': int(r['planned_stops']), 'departed': mins(r['departed_at']),
    })
drivers.sort(key=lambda d: d['id'])

# ---- postcode districts -> zone + centroid (for address checks and placing new orders)
dist_acc = defaultdict(lambda: {'n': Counter(), 'lat': [], 'lng': [], 'city': Counter()})
for c in customers.values():
    if c['address_quality'] == 'wrong_postcode':
        continue
    d = c['postcode'].split()[0]
    a = dist_acc[d]
    a['n'][c['zone']] += 1
    a['city'][c['city']] += 1
    a['lat'].append(float(c['lat']))
    a['lng'].append(float(c['lng']))
districts = {}
for d, a in dist_acc.items():
    zone, n = a['n'].most_common(1)[0]
    if n < 20:
        continue
    districts[d] = {'city': a['city'].most_common(1)[0][0], 'zone': zone,
                    'lat': round(sum(a['lat']) / len(a['lat']), 5), 'lng': round(sum(a['lng']) / len(a['lng']), 5)}

# zones per city, ordered by distance from the hub (used to number stops on new routes)
zones = defaultdict(dict)
for d, v in districts.items():
    h = hubs[v['city']]
    zones[v['city']][v['zone']] = {'district': d, 'lat': v['lat'], 'lng': v['lng'],
                                   'dist_km': round((((v['lat'] - h['lat']) * 111) ** 2 + ((v['lng'] - h['lng']) * 68) ** 2) ** .5, 1)}

# typical daily volume per zone over the last 4 weeks -> one-driver-per-zone plan (greedy, capacity-weighted)
vol = Counter()
ndays = len({r['date'] for r in deliveries if '2026-10-29' <= r['date'] < TODAY})
for r in deliveries:
    if '2026-10-29' <= r['date'] < TODAY:
        vol[(r['city'], r['zone'])] += 1
zone_plan = {}
for city in zones:
    ds = [d for d in drivers if d['city'] == city]
    load_ = {d['id']: 0.0 for d in ds}
    cap = {d['id']: min(d['capacity'], d['typical_stops'] + 10) for d in ds}
    plan = {}
    for z in sorted(zones[city], key=lambda z: -vol[(city, z)]):
        v = vol[(city, z)] / ndays
        best = min(ds, key=lambda d: ((load_[d['id']] + v) / cap[d['id']], d['id']))
        plan[z] = best['id']
        load_[best['id']] += v
        zones[city][z]['typical_daily'] = round(v, 1)
    zone_plan[city] = plan


def person(cid, d):
    c = customers.get(cid, {})
    return {'customer_id': cid, 'name': c.get('full_name', ''), 'phone_pref': c.get('preferred_channel', '')}


def risk_flags(aq, pay, cid):
    out = []
    if aq in ('vague', 'wrong_postcode'):
        out.append('address_' + aq)
    if pay == 'cod':
        out.append('cod')
    if cid in recent_fail:
        out.append('prev_failed')
    return out


def base_parcel(r, i, ref, did, date, shift):
    c = customers.get(r['customer_id'], {})
    return {
        'id': did, 'ref': ref, 'date': date,
        'merchant': i['merchant_name'], 'merchant_id': i['merchant_id'], 'channel': i['intake_channel'],
        'received': mins(i['received_at'], shift), 'service': r['service_type'],
        'aq': i['address_quality_at_intake'],
        'customer_id': r['customer_id'], 'name': c.get('full_name', ''),
        'address': r['address_line'], 'postcode': r['postcode'], 'district': r['postcode'].split()[0],
        'city': r['city'], 'zone': r['zone'], 'lat': float(r['lat']), 'lng': float(r['lng']),
        'property': r['property_type'], 'floor': int(r['floor'] or 0), 'lift': r['has_lift'],
        'access_note': r['access_note'], 'weight': r['weight_band'],
        'payment': r['payment_mode'], 'cod_gbp': float(r['cod_amount_gbp'] or 0),
        'win_start': mins(r['promised_window_start'], shift), 'win_end': mins(r['promised_window_end'], shift),
        'risk': risk_flags(i['address_quality_at_intake'], r['payment_mode'], r['customer_id']),
    }


parcels = []
reason_keys = list(reason_share)
for r in deliveries:
    if r['date'] != TODAY:
        continue
    i = intake[r['delivery_id']]
    p = base_parcel(r, i, r['order_ref'], r['delivery_id'], TODAY, 0)
    # the data's own manual fix before dispatch: a dispatcher corrected it during the early shift
    if i['address_corrected_before_dispatch'] == 'yes':
        p['fixed_at'] = max(p['received'] + 5, 6 * 60 + 30 + round(h01(p['id'], 'fix') * 60))
    p.update({
        'driver': r['assigned_driver_id'], 'seq': int(r['stop_seq']),
        'assigned': release.get(r['city'], 7 * 60 + 50),
        'scan': scan.get(r['delivery_id']), 'load': load.get(r['delivery_id']),
        'planned': mins(r['planned_arrival']), 'arrive': mins(r['arrived_at']),
    })
    if r['status'] == 'delivered':
        p.update(outcome='delivered', done_at=mins(r['delivered_at']), projected=False)
    elif r['status'] == 'attempt_failed':
        p.update(outcome='failed', reason=r['failure_reason'], done_at=mins(r['first_attempt_at']), projected=False)
    else:  # still on the van at 13:15: project from the data's failure rates
        pf = rate[r['address_quality']] * (rate['cod'] / rate['all'] if r['payment_mode'] == 'cod' else rate['prepaid'] / rate['all'])
        done = p['arrive'] + max(2, round(float(r['dwell_minutes'] or 4)))
        if h01(p['id'], 'outcome') < pf:
            x, acc, reason = h01(p['id'], 'reason'), 0, reason_keys[-1]
            for k in reason_keys:
                acc += reason_share[k]
                if x < acc:
                    reason = k
                    break
            if r['address_quality'] != 'good' and h01(p['id'], 'addr') < 0.5:
                reason = 'address_not_found'
            p.update(outcome='failed', reason=reason, done_at=done, projected=True)
        else:
            p.update(outcome='delivered', done_at=done, projected=True)
    p['drift'] = int(r['minutes_vs_plan'] or 0)
    parcels.append(p)

# ---- tomorrow (simulated): last Friday's book, replayed one week later, unassigned
next_ref = max(int(p['ref'][4:]) for p in parcels) + 1
next_dl = max(int(p['id'][3:]) for p in parcels) + 1
src = sorted([r for r in deliveries if r['date'] == CLONE_FROM], key=lambda r: r['delivery_id'])
for k, r in enumerate(src):
    i = intake[r['delivery_id']]
    p = base_parcel(r, i, f'ORD-{next_ref + k}', f'DL-{next_dl + k}', TOMORROW, 7)
    p['cloned_from'] = r['delivery_id']
    p['risk'] = risk_flags(i['address_quality_at_intake'], r['payment_mode'], r['customer_id'])
    parcels.append(p)

# ---- today's driver texts and customer messages
msgs = []
for r in rows('driver_messages.csv'):
    if r['sent_at'].startswith(TODAY):
        sent = mins(r['sent_at'])
        msgs.append({'id': r['message_id'], 'driver': r['driver_id'], 'channel': r['channel'], 'text': r['raw_text'],
                     'sent': sent, 'received': sent + int(r['queued_offline_minutes'] or 0)})
enq = []
for r in rows('customer_enquiries.csv'):
    if r['received_at'].startswith(TODAY):
        enq.append({'id': r['enquiry_id'], 'channel': r['channel'], 'text': r['raw_text'], 'city': r['city'],
                    'delivery': r['linked_delivery_id'] or None, 'at': mins(r['received_at']),
                    'handling_minutes': float(r['handling_minutes'] or 0)})

# ---- baselines for the impact panel (all from the data; annualised x 365 / days covered)
pnl = rows('daily_pnl.csv')
days = len({r['date'] for r in pnl})
ann = 365 / days
tot = Counter()
for r in pnl:
    for k in ('revenue_gbp', 'total_cost_gbp', 'contribution_gbp', 'deliveries_booked', 'deliveries_completed'):
        tot[k] += float(r[k])
waste = defaultdict(lambda: [0.0, 0.0])
for r in rows('waste_ledger.csv'):
    waste[r['category']][0] += float(r['cost_gbp'])
    waste[r['category']][1] += float(r['units'])
act = defaultdict(lambda: [0.0, 0])
act_day = Counter()
for r in rows('dispatch_activity.csv'):
    act[r['activity_type']][0] += float(r['duration_minutes'] or 0)
    act[r['activity_type']][1] += 1
    act_day[r['date']] += float(r['duration_minutes'] or 0)

# How office coordination grows with volume: a straight line through each full day's
# logged coordination hours (dispatch_activity.csv) against deliveries booked (daily_pnl.csv).
vol_day = Counter()
for r in pnl:
    vol_day[r['date']] += float(r['deliveries_booked'])
fit_days = sorted(d for d in vol_day if d in act_day and d < TODAY)
fx = [vol_day[d] for d in fit_days]; fy = [act_day[d] / 60 for d in fit_days]
mx, my = sum(fx) / len(fx), sum(fy) / len(fy)
sxx = sum((x - mx) ** 2 for x in fx); syy = sum((y - my) ** 2 for y in fy)
sxy = sum((x - mx) * (y - my) for x, y in zip(fx, fy))
recent = fit_days[-28:]
growth = {
    'days': len(fit_days), 'slope_h_per_delivery': round(sxy / sxx, 5), 'intercept_h': round(my - sxy / sxx * mx, 2),
    'r': round(sxy / (sxx * syy) ** 0.5, 2),
    'recent_volume': round(sum(vol_day[d] for d in recent) / len(recent)),
    'recent_hours': round(sum(act_day[d] for d in recent) / len(recent) / 60, 1),
}
all_enq = rows('customer_enquiries.csv')
hm = [float(r['handling_minutes']) for r in all_enq if r['handling_minutes']]
cost = {r['parameter']: float(r['value']) for r in rows('cost_model.csv')}
aq_n = Counter(r['address_quality_at_intake'] for r in intake.values())
aq_fixed = Counter(r['address_quality_at_intake'] for r in intake.values() if r['address_corrected_before_dispatch'] == 'yes')
failures = sum(reasons.values())
addr_excess = sum(all_n[q] * (rate[q] - rate['good']) for q in ('vague', 'wrong_postcode'))

baseline = {
    'days_covered': days, 'period': f"{min(r['date'] for r in pnl)} to {max(r['date'] for r in pnl)}",
    'annual': {
        'revenue_gbp': round(tot['revenue_gbp'] * ann), 'total_cost_gbp': round(tot['total_cost_gbp'] * ann),
        'profit_gbp': round(tot['contribution_gbp'] * ann), 'deliveries': round(tot['deliveries_booked'] * ann),
        'waste': {k: round(v[0] * ann) for k, v in waste.items()},
        'waste_total': round(sum(v[0] for v in waste.values()) * ann),
    },
    'unit_cost': {k: round(v[0] / v[1], 2) for k, v in waste.items() if v[1]},
    'hours_per_day': {k: round(v[0] / 60 / days, 2) for k, v in act.items()},
    'events_per_day': {k: round(v[1] / days, 1) for k, v in act.items()},
    'coordination_growth': growth,
    'enquiries_per_day': round(len(all_enq) / days, 1), 'enquiry_avg_minutes': round(sum(hm) / len(hm), 1),
    'failure_rate': {k: round(v, 4) for k, v in rate.items()},
    'failure_reason_share': {k: round(v, 3) for k, v in reason_share.items()},
    'address_intake': {'total': sum(aq_n.values()), 'vague': aq_n['vague'], 'wrong_postcode': aq_n['wrong_postcode'],
                       'corrected_before_dispatch': aq_fixed['vague'] + aq_fixed['wrong_postcode']},
    'address_excess_share_of_failures': round(addr_excess / failures, 3),
    'intake_channels': dict(Counter(r['intake_channel'] for r in intake.values())),
    'cost_model': cost,
}

# ---- "address book": every real postcode we have delivered to (a stand-in for a Royal Mail PAF
# lookup). Wrong-postcode customers are left out: their postcodes don't exist.
known_postcodes = sorted({c['postcode'] for c in customers.values() if c['address_quality'] != 'wrong_postcode'})

# ---- a sample merchant upload, in order_intake.csv's columns plus the address columns a merchant
# file needs (order_intake.csv itself has no address). Real customers, mixed address quality,
# plus two broken rows so the upload shows its row errors.
SAMPLE = os.path.normpath(os.path.join(HERE, '..', 'data', 'sample_merchant_orders.csv'))
pick = {'good': 28, 'vague': 7, 'wrong_postcode': 4}
chosen = []
for q, n in pick.items():
    pool = sorted([c for c in customers.values() if c['address_quality'] == q and (q != 'vague' or not any(ch.isdigit() for ch in c['address_line']))],
                  key=lambda c: h01(c['customer_id'], 'sample'))
    chosen += pool[:n]
chosen.sort(key=lambda c: h01(c['customer_id'], 'order'))
cols = ['order_ref', 'delivery_id', 'merchant_id', 'merchant_name', 'intake_channel', 'received_at', 'requested_delivery_date',
        'service_requested', 'address_quality_at_intake', 'address_corrected_before_dispatch', 'notes',
        'customer_id', 'customer_name', 'address_line', 'postcode', 'city', 'payment_mode', 'cod_amount_gbp']
with open(SAMPLE, 'w', newline='') as f:
    w = csv.writer(f)
    w.writerow(cols)
    for k, c in enumerate(chosen):
        cod = c['usual_payment'] == 'cod'
        w.writerow([f'MF-{24100 + k}', '', 'M-10', 'Marsden Flowers', 'csv_upload', '', TOMORROW,
                    'express' if k % 5 == 0 else 'standard', '', '', 'flowers, keep upright' if k % 3 == 0 else '',
                    c['customer_id'], c['full_name'], c['address_line'], c['postcode'], c['city'],
                    'cod' if cod else 'prepaid', f'{20 + k % 4 * 7.5:.2f}' if cod else '0'])
    w.writerow(['MF-24140', '', 'M-10', 'Marsden Flowers', 'csv_upload', '', TOMORROW, 'standard', '', '', '',
                '', 'Priya Sandhu', '14 Mill Lane', '', 'Leeds', 'prepaid', '0'])
    w.writerow(['MF-24141', '', 'M-10', 'Marsden Flowers', 'csv_upload', '', TOMORROW, 'standard', '', '', '',
                '', 'Tom Ellery', '3 Harbour View', 'PL1 2AB', 'Plymouth', 'prepaid', '0'])

out = {
    'note': 'SwiftRoute demo day. Synthetic data. Tomorrow\'s book is simulated (20 Nov replayed a week later). '
            'Outcomes after 13:15 today are projected from the data\'s failure rates.',
    'date': TODAY, 'tomorrow': TOMORROW, 'real_until': REAL_UNTIL, 'clone_from': CLONE_FROM,
    'hubs': hubs, 'drivers': drivers, 'zones': zones, 'zone_plan': zone_plan, 'districts': districts,
    'route_release': release,
    'known_postcodes': known_postcodes,
    'merchants': sorted({(r['merchant_id'], r['merchant_name']) for r in intake.values()}),
    'parcels': parcels, 'driver_messages': msgs, 'customer_enquiries': enq, 'baseline': baseline,
}
os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, 'w') as f:
    json.dump(out, f, separators=(',', ':'))
t = [p for p in parcels if p['date'] == TODAY]
print(f'wrote {OUT} ({os.path.getsize(OUT) // 1024} KB): {len(t)} today '
      f'({sum(1 for p in t if p.get("projected"))} projected, {sum(1 for p in t if p["outcome"] == "failed")} failed), '
      f'{len(parcels) - len(t)} tomorrow, {len(drivers)} drivers, release {release}')
print('zone plan', zone_plan)
print('waste', baseline['annual']['waste_total'], 'profit', baseline['annual']['profit_gbp'], 'unit', baseline['unit_cost'])
