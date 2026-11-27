#!/usr/bin/env python3
"""Make app/data/sim_day_orders.csv: a full day of merchant orders to upload after
"Clear all data". Customers (names, addresses, postcodes, address quality) are drawn
from ../data/customers.csv, so every postcode maps to a real zone in the app.
Run from app/:  python3 scripts/make_sim_orders.py"""
import csv, json, os, random

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
DATA = os.path.join(os.path.dirname(APP), 'data')
OUT = os.path.join(APP, 'data', 'sim_day_orders.csv')
N, TODAY = 420, '2026-11-26'

rnd = random.Random(26112026)
day = json.load(open(os.path.join(APP, 'data', 'day.json')))
merchants = day['merchants']
drivers_per_city = {}
for d in day['drivers']:
    drivers_per_city[d['city']] = drivers_per_city.get(d['city'], 0) + 1
custs = [c for c in csv.DictReader(open(os.path.join(DATA, 'customers.csv')))]
by_city = {c: [x for x in custs if x['city'] == c] for c in drivers_per_city}
total_drv = sum(drivers_per_city.values())

cols = ['order_ref', 'delivery_id', 'merchant_id', 'merchant_name', 'intake_channel', 'received_at',
        'requested_delivery_date', 'service_requested', 'address_quality_at_intake',
        'address_corrected_before_dispatch', 'notes', 'customer_id', 'customer_name', 'address_line',
        'postcode', 'city', 'payment_mode', 'cod_amount_gbp']
rows = []
for city, n_drv in drivers_per_city.items():
    k = round((N - 2) * n_drv / total_drv)
    for c in rnd.sample(by_city[city], k):
        m = rnd.choice(merchants)
        cod = c['usual_payment'] == 'cod'
        rows.append({'merchant_id': m[0], 'merchant_name': m[1],
                     'intake_channel': 'csv_upload',  # the whole file is one CSV upload
                     'requested_delivery_date': TODAY, 'service_requested': 'express' if rnd.random() < 0.2 else 'standard',
                     'notes': c['access_note'], 'customer_id': c['customer_id'], 'customer_name': c['full_name'],
                     'address_line': c['address_line'], 'postcode': c['postcode'], 'city': city,
                     'payment_mode': 'cod' if cod else 'prepaid', 'cod_amount_gbp': f"{rnd.choice([15, 20, 35, 49.99, 60]):.2f}" if cod else '0'})
while len(rows) < N - 2:   # rounding: top up from the biggest city
    c = rnd.choice(by_city['Manchester']); r = dict(rows[0]); r.update(customer_id=c['customer_id'], customer_name=c['full_name'], address_line=c['address_line'], postcode=c['postcode'], city='Manchester', notes=c['access_note']); rows.append(r)
rows = rows[:N - 2]
rnd.shuffle(rows)
# two rows the address check must reject
rows.append({'merchant_id': 'M-01', 'merchant_name': 'NorthRetail Group', 'intake_channel': 'csv_upload', 'requested_delivery_date': TODAY,
             'service_requested': 'standard', 'customer_name': 'No Postcode', 'address_line': '12 High Street', 'postcode': '', 'city': 'Leeds', 'payment_mode': 'prepaid', 'cod_amount_gbp': '0'})
rows.append({'merchant_id': 'M-02', 'merchant_name': 'Pennine Supplies', 'intake_channel': 'csv_upload', 'requested_delivery_date': TODAY,
             'service_requested': 'standard', 'customer_name': 'Out Of Area', 'address_line': '4 Harbour Road', 'postcode': 'PL1 2AB', 'city': 'Plymouth', 'payment_mode': 'prepaid', 'cod_amount_gbp': '0'})
for i, r in enumerate(rows, 1):
    r['order_ref'] = f'SIM-{i:04d}'
with open(OUT, 'w', newline='') as f:
    w = csv.DictWriter(f, fieldnames=cols)
    w.writeheader()
    for r in rows:
        w.writerow({c: r.get(c, '') for c in cols})
print(f'{len(rows)} rows -> {OUT}; per city', {c: sum(r["city"] == c for r in rows) for c in drivers_per_city})
