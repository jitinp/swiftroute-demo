// How well the text rules guess the property type, scored against customers.csv (which
// records each address's real type). Known addresses skip the rules, so the book is left out.
// Run from app/:  node test/address_class_test.mjs
import fs from 'node:fs';
import { classifyAddress, parseCSV } from '../js/rules.js';
const AB = JSON.parse(fs.readFileSync(new URL('../data/address_book.json', import.meta.url)));
const rules = { ...AB, book: {} };
const rows = parseCSV(fs.readFileSync(new URL('../../data/customers.csv', import.meta.url), 'utf8'));
const truthKind = t => t === 'house' ? 'house' : t === 'business' ? 'office' : 'flat';
const m = {}; let ok = 0, n = 0, unk = 0, mae = 0;
const dropTruth = t => AB.drop[t];
for (const r of rows) {
  if (!r.address_line) continue;
  const c = classifyAddress(r.address_line, r.postcode, rules);
  const t = truthKind(r.property_type);
  n++; if (c.kind === 'unknown') { unk++; continue; }
  if (c.kind === t) ok++;
  (m[t] ||= {})[c.kind] = ((m[t] ||= {})[c.kind] || 0) + 1;
  mae += Math.abs(c.dropMin - dropTruth(r.property_type));
}
console.log(`addresses ${n}; text rules classify ${n - unk} (${(100 * (n - unk) / n).toFixed(1)}%), ${unk} "not clear" (street only)`);
console.log(`correct kind where classified: ${(100 * ok / (n - unk)).toFixed(1)}%   mean drop-time error ${(mae / (n - unk)).toFixed(2)} min`);
console.log('truth -> guessed', JSON.stringify(m));
