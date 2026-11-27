// Plain rules used at intake: address check, zone lookup, driver assignment.
// No route optimisation: one owner driver per zone, with an overflow rule.

export const h01 = (...parts) => { // deterministic 0..1 from a string (FNV-1a)
  let h = 0x811c9dc5; const s = parts.join('|');
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h / 0xffffffff;
};

const PC = /^([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})$/;
const VAGUE_WORDS = /\b(near|opposite|behind|next to|above|corner of|by the|round the back|the one with)\b/i;

export function normPostcode(pc) {
  const m = String(pc || '').toUpperCase().replace(/\s+/g, '').match(/^([A-Z]{1,2}\d[A-Z\d]?)(\d[A-Z]{2})$/);
  return m ? m[1] + ' ' + m[2] : String(pc || '').toUpperCase().trim();
}

// -> { ok, quality: good|vague|wrong_postcode, reasons[], district, zone, city, error? }
export function checkAddress({ address, postcode, city }, day, known) {
  const reasons = [];
  const pc = normPostcode(postcode);
  if (!String(address || '').trim()) return { ok: false, error: 'No address line' };
  if (!pc) return { ok: false, error: 'No postcode' };
  const m = pc.match(PC);
  if (!m) return { ok: false, error: `"${postcode}" is not a UK postcode` };
  const district = m[1];
  const d = day.districts[district];
  if (!d) return { ok: false, error: `${district} is outside our area (Manchester, Leeds, Birmingham)` };
  let quality = 'good';
  if (city && d.city.toLowerCase() !== String(city).trim().toLowerCase()) { quality = 'wrong_postcode'; reasons.push(`postcode is in ${d.city}, address says ${city}`); }
  if (!/\d/.test(address)) { if (quality === 'good') quality = 'vague'; reasons.push('no house or flat number'); }
  if (VAGUE_WORDS.test(address)) { if (quality === 'good') quality = 'vague'; reasons.push('describes a landmark, not an address'); }
  if (known && !known.has(pc)) { if (quality === 'good') quality = 'wrong_postcode'; reasons.push(`${pc} not found in the address book`); }
  return { ok: true, quality, reasons, postcode: pc, district, zone: d.zone, city: d.city, lat: d.lat, lng: d.lng };
}

export const capFor = d => Math.min(d.capacity, d.typical_stops + 10);

// owner of a zone on a date = latest "move zone" override, else the build-time zone plan.
// Overflow: if the owner is full, the least-loaded driver in the city with room.
// Who gets a new order: the zone's owner, unless they are unavailable or full; then the
// least-loaded available driver in the city. `unavail(d)` returns a reason or null
// (day off, van down, no time left in the shift today).
export function pickDriver(p, day, drivers, overrides, counts, unavail = () => null) {
  const key = `${p.date}|${p.city}|${p.zone}`;
  const owner = overrides.get(key) || day.zone_plan[p.city]?.[p.zone];
  const n = id => counts.get(p.date + '|' + id) || 0;
  const od = drivers.get(owner);
  const ownerWhy = od && unavail(od);
  if (od && !ownerWhy && n(owner) < capFor(od)) return { driver: owner, why: overrides.has(key) ? `zone ${p.zone} moved to ${od.label}` : `${p.zone} → ${od.label} (zone owner)` };
  const load = d => n(d.id) / capFor(d);
  const city = [...drivers.values()].filter(d => d.city === p.city && d.id !== owner);
  const free = city.filter(d => !unavail(d) && n(d.id) < capFor(d)).sort((a, b) => load(a) - load(b));
  const avail = city.filter(d => !unavail(d)).sort((a, b) => load(a) - load(b));
  const alt = free[0] || avail[0] || (od && !ownerWhy ? od : null) || city.sort((a, b) => load(a) - load(b))[0];
  const ownerTxt = `${od?.label || 'owner'} ${ownerWhy || `full (${n(owner)}/${od ? capFor(od) : '?'})`}`;
  const tail = free[0] ? '' : avail[0] ? ' (everyone available is full)' : alt === od ? '' : ' (nobody is available: check the rota)';
  return { driver: alt?.id, full: !free[0], why: alt === od ? `${p.zone} → ${od.label} (zone owner, over capacity: nobody else is free)` : `${ownerTxt}, so ${alt?.label}${tail}` };
}

// promised window for a new order (no optimiser: early zones get the morning)
export function defaultWindow(p, day) {
  const zs = Object.entries(day.zones[p.city] || {}).sort((a, b) => a[1].dist_km - b[1].dist_km).map(([z]) => z);
  const early = zs.indexOf(p.zone) < zs.length / 2;
  if (p.service === 'express') return early ? [540, 660] : [660, 780];
  return early ? [540, 780] : [780, 1020];
}

// tiny CSV parser (quotes, commas, newlines in quotes)
export function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [head, ...body] = rows.filter(r => r.some(x => x.trim()));
  return body.map(r => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}

// ---------------------------------------------------------------- address type + drop time
// What kind of place, and roughly how long the driver spends at the door (walk from the van
// + hand-over). Known addresses use the delivery history; new ones are read from the text.
// AB = data/address_book.json (medians from deliveries.csv).
export const PROP_LABEL = { house: 'House', flat: 'Flat', office: 'Office / shop', unknown: 'Not clear',
  flat_with_lift: 'Flat, lift', flat_low_rise: 'Flat, low-rise', flat_high_no_lift: 'Flat, no lift', business: 'Office / shop' };
const BIZ = /\b(ltd|limited|plc|llp|unit|office|offices|clinic|surgery|opticians?|dental|pharmacy|fitness|gym|legal|solicitors|autos?|garage|studio|salon|cafe|caf[eé]|restaurant|shop|store|stores|bakery|school|college|hotel|bar|pub|centre|center|hall|works|warehouse|depot|supplies|group|services)\b/i;
export function classifyAddress(address, postcode, AB) {
  const a = String(address || '').trim();
  const key = (a + '|' + String(postcode || '').replace(/\s/g, '')).toLowerCase();
  const known = AB?.book?.[key];
  if (known) {
    const [type, floor] = known;
    const kind = type === 'house' ? 'house' : type === 'business' ? 'office' : 'flat';
    return { kind, type, floor, known: true, dropMin: AB.drop[type] ?? AB.all,
      label: PROP_LABEL[type] + (floor > 0 ? `, floor ${floor}` : ''), why: 'delivered here before (customers.csv)' };
  }
  const flat = a.match(/\b(?:flat|apartment|apt)\.?\s*(\d+)?\s*([a-z])?\b/i);
  if (flat) {
    const floor = flat[1] ? Math.min(+flat[1], 30) : null;
    const dropMin = floor == null ? AB?.drop.flat_low_rise ?? 5.5 : AB?.flat_floor[String(Math.min(Math.max(floor, 1), 6))] ?? 6;
    return { kind: 'flat', type: 'flat', floor, dropMin, label: 'Flat' + (floor ? `, floor ${floor}` : ''),
      why: floor == null ? 'flat, floor unknown' : floor >= 4 && floor <= 5 ? 'flat on floor 4-5: often no lift' : floor >= 6 ? 'high floor: these always had a lift in the data' : 'flat' };
  }
  const first = a.split(',')[0].trim();
  if (BIZ.test(a) || (a.includes(',') && !/\d/.test(first) && /^[A-Z]/.test(first) && /\d/.test(a)))
    return { kind: 'office', type: 'business', floor: 0, dropMin: AB?.drop.business ?? 5.6, label: 'Office / shop', why: 'business name in the address' };
  if (/^\d+[a-z]?\s+\S/i.test(a)) return { kind: 'house', type: 'house', floor: 0, dropMin: AB?.drop.house ?? 3.4, label: 'House', why: 'number + street' };
  return { kind: 'unknown', type: 'unknown', floor: null, dropMin: AB?.all ?? 4.7, label: 'Not clear', why: 'no house or flat number: typical stop time used' };
}
// drop time for a parcel whose type is already known (the demo data)
export function dropFor(type, floor, AB) {
  if (!AB) return 4.7;
  if (type && AB.drop[type] != null) return AB.drop[type];
  return AB.all;
}
