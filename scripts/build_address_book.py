#!/usr/bin/env python3
"""Build app/data/address_book.json for the address-type classifier and drop times.

  drop        median minutes at the door (walk from the van + hand-over) per property type,
              from deliveries.csv approach_minutes + dwell_minutes, Jun-Nov 2026
  flat_floor  the same for flats by floor, when the lift is unknown (floors 4-5 are slow:
              many have no lift; 6+ always had one in the data)
  book        addresses SwiftRoute has delivered to before (customers.csv): exact
              property type, floor and lift, keyed by "address line|postcode" in lower case
Run from app/:  python3 scripts/build_address_book.py
"""
import csv, json, os, statistics as st
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
DATA = os.path.join(os.path.dirname(APP), 'data')

by_type, by_floor = defaultdict(list), defaultdict(list)
travel = []
for r in csv.DictReader(open(os.path.join(DATA, 'deliveries.csv'))):
    if not r['dwell_minutes'] or not r['arrived_at']:
        continue
    m = float(r['approach_minutes']) + float(r['dwell_minutes'])
    by_type[r['property_type']].append(m)
    travel.append(float(r['travel_minutes']))
    if r['property_type'].startswith('flat'):
        by_floor[min(int(r['floor'] or 0), 6)].append(m)

book = {}
for c in csv.DictReader(open(os.path.join(DATA, 'customers.csv'))):
    key = (c['address_line'].strip() + '|' + c['postcode'].replace(' ', '')).lower()
    book[key] = [c['property_type'], int(c['floor'] or 0)]

out = {
    'note': 'Medians from deliveries.csv (approach + dwell minutes); book from customers.csv. Built by app/scripts/build_address_book.py',
    'drop': {k: round(st.median(v), 1) for k, v in by_type.items()},
    'all': round(st.median([x for v in by_type.values() for x in v]), 1),
    'flat_floor': {str(k): round(st.median(v), 1) for k, v in sorted(by_floor.items())},
    'travel_mean': round(st.mean(travel), 1),
    'book': book,
}
path = os.path.join(APP, 'data', 'address_book.json')
json.dump(out, open(path, 'w'), separators=(',', ':'))
print(f"{len(book)} addresses, {os.path.getsize(path) // 1024} KB -> {path}")
print(out['drop'], out['flat_floor'], 'travel', out['travel_mean'])
