// Parser hit-rate report. Run: node test/parser_test.mjs   (from app/)
// 1. Coverage on every message in ../data/driver_messages.csv: share that map to a known
//    event type (anything but 'unknown'). Messages with no labels, so this is coverage, not accuracy.
// 2. Accuracy on a hand-labelled gold set (test/gold.json): 'seen' wordings and 'heldout' paraphrases.
// Writes data/parser_report.json, which the app's Parser tab displays.
import fs from 'node:fs';
import { parseDriverMessage, parseCustomerMessage } from '../js/parser.js';
import { checkAddress } from '../js/rules.js';

const here = new URL('.', import.meta.url).pathname;
const csvPath = here + '../../data/driver_messages.csv';

function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; } else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [h, ...rest] = rows; return rest.filter(r => r.length === h.length).map(r => Object.fromEntries(h.map((k, i) => [k, r[i]])));
}

const label = e => e.type + (e.reason ? ':' + e.reason : e.kind && ['admin', 'info'].includes(e.type) ? ':' + e.kind : e.detail ? ':' + e.detail : '');
const msgs = parseCSV(fs.readFileSync(csvPath, 'utf8'));
const byType = {}; const unknown = new Map(); let hit = 0;
const families = new Map();
for (const m of msgs) {
  const r = parseDriverMessage(m.raw_text);
  const l = label(r.events[0]);
  byType[l] = (byType[l] || 0) + 1;
  const fam = m.raw_text.toLowerCase().replace(/dl-\w+|ord-\d+/g, '<id>').replace(/\d+/g, '<n>').trim();
  if (!families.has(fam)) families.set(fam, l !== 'unknown');
  if (l === 'unknown') unknown.set(m.raw_text, (unknown.get(m.raw_text) || 0) + 1); else hit++;
}
const famHit = [...families.values()].filter(Boolean).length;

const gold = JSON.parse(fs.readFileSync(here + 'gold.json', 'utf8'));
function score(set) {
  const misses = [];
  let ok = 0;
  for (const [text, want] of set) {
    const got = label(parseDriverMessage(text).events[0]);
    if (got === want) ok++; else misses.push({ text, want, got });
  }
  return { n: set.length, correct: ok, pct: +(100 * ok / set.length).toFixed(1), misses };
}
const seen = score(gold.seen), held = score(gold.heldout);

// 3. Customer messages: share of each intent over every message in customer_enquiries.csv
//    (feeds the impact panel's "where is my parcel" share).
const enq = parseCSV(fs.readFileSync(here + '../../data/customer_enquiries.csv', 'utf8'));
const intents = {}; let auto = 0;
for (const q of enq) { const r = parseCustomerMessage(q.raw_text); intents[r.intent] = (intents[r.intent] || 0) + 1; if (!r.needs_human) auto++; }
const wismo = (intents.where_is_my_parcel || 0) / enq.length;

// 4. Address check rule vs the data's own address_quality label on every customer address.
const day = JSON.parse(fs.readFileSync(here + '../data/day.json', 'utf8'));
const known = new Set(day.known_postcodes);
const cust = parseCSV(fs.readFileSync(here + '../../data/customers.csv', 'utf8'));
const nOf = q => cust.filter(c => c.address_quality === q).length;
function rule(book) {
  const conf = {};
  for (const c of cust) {
    const r = checkAddress({ address: c.address_line, postcode: c.postcode, city: c.city }, day, book);
    const got = r.ok ? (r.quality === 'good' ? 'ok' : 'flag') : 'reject';
    const k = c.address_quality + '->' + got; conf[k] = (conf[k] || 0) + 1;
  }
  return { confusion: conf,
    vague_flagged_pct: +(100 * (conf['vague->flag'] || 0) / nOf('vague')).toFixed(1),
    wrong_postcode_flagged_pct: +(100 * ((conf['wrong_postcode->flag'] || 0) + (conf['wrong_postcode->reject'] || 0)) / nOf('wrong_postcode')).toFixed(1),
    good_false_flag_pct: +(100 * ((conf['good->flag'] || 0) + (conf['good->reject'] || 0)) / nOf('good')).toFixed(1) };
}
const addr = { text_only: rule(null), with_address_book: rule(known),
  note: 'The address book stands in for a Royal Mail postcode lookup: it holds every real postcode in customers.csv, so on this data it catches made-up postcodes perfectly; a real lookup would be close. The text-only rule (postcode format, district in our area and in the stated city, house/flat number present) cannot see a vague address that has a house number.' };

const report = {
  customer_intents: { messages: enq.length, auto_answerable: auto, where_is_my_parcel_share: +wismo.toFixed(3),
    by_intent: Object.fromEntries(Object.entries(intents).sort((a, b) => b[1] - a[1])) },
  address_rule: addr,
  generated: new Date().toISOString(),
  coverage: { messages: msgs.length, classified: hit, pct: +(100 * hit / msgs.length).toFixed(1) },
  families: { distinct: families.size, classified: famHit, pct: +(100 * famHit / families.size).toFixed(1) },
  by_type: Object.fromEntries(Object.entries(byType).sort((a, b) => b[1] - a[1])),
  gold_seen: seen, gold_heldout: held,
  unknown_examples: [...unknown.entries()].slice(0, 20),
};
fs.writeFileSync(here + '../data/parser_report.json', JSON.stringify(report, null, 1));

console.log(`Coverage: ${hit}/${msgs.length} messages (${report.coverage.pct}%) mapped to a known event type`);
console.log(`Wording families: ${famHit}/${families.size} (${report.families.pct}%)`);
console.log(`Gold 'seen' accuracy:    ${seen.correct}/${seen.n} (${seen.pct}%)`);
console.log(`Gold 'heldout' accuracy: ${held.correct}/${held.n} (${held.pct}%)`);
console.log('By type:', report.by_type);
console.log(`Customer messages: ${enq.length}, where-is-my-parcel ${(wismo * 100).toFixed(1)}%, auto-answerable ${auto}`, intents);
console.log('Address rule:', addr);
for (const m of [...seen.misses, ...held.misses]) console.log('  MISS', JSON.stringify(m));
if (unknown.size) console.log('Unknown examples:', report.unknown_examples.slice(0, 10));
