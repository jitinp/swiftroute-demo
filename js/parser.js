// Rule-based parser for driver free text (WhatsApp / SMS / voice-note transcript).
// No AI, no network, no tokens: a list of regex rules written against the real
// wording in data/driver_messages.csv. Runs the same in the browser and in Node.
//
// parseDriverMessage(text) -> { events: [ {type, ...} ], matched: [ruleIds ] }
// Event types:
//   delivered        {delivery_id}
//   round_complete   {delivered, cards_left}
//   failed           {delivery_id, reason}   reason: no_answer | address_not_found |
//                                            access_denied | reschedule_requested |
//                                            payment_problem | refused | damaged
//   late             {minutes|null, cause, stops_left}
//   vehicle          {problem, minutes|null, stops_left}
//   help_request     {area, stops_left}       (asks for drops to be reassigned)
//   cash_drop        {amount_gbp}
//   parcel_problem   {detail}
//   admin            {kind}                   kind: payslip | illness | timesheet | expenses | other
//   info             {kind}                   ack, shift start/end, lunch, weather
//   unknown          {}

const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

function num(s) {
  if (s == null) return null;
  const n = parseInt(s, 10);
  if (!isNaN(n)) return n;
  return WORDNUM[String(s).toLowerCase()] ?? null;
}

function deliveryId(t) {
  const m = t.match(/\bDL-(\d{4,})\b/i);
  if (m) return 'DL-' + m[1];
  const o = t.match(/\bORD-(\d{4,})\b/i);
  if (o) return 'ORD-' + o[1];
  return null; // includes "dl-unknown": the driver didn't know the ID
}

// "an hour", "hour and a half", "20 mins", "30 40 mins" (take the upper), "45 min"
function minutes(t) {
  if (/hour and a half|1\.5 ?h(ou)?rs?|90 ?min/i.test(t)) return 90;
  const range = t.match(/(\d+)(?:\s*(?:-|to|or)\s*|\s+)(\d+)\s*min/i);
  if (range && +range[2] > +range[1]) return +range[2];
  const m = t.match(/(\d+)\s*(?:mins?|minutes?|m\b)/i);
  if (m) return +m[1];
  const h = t.match(/(\d+|an?|one|two)\s*(?:hours?|hrs?)\b/i);
  if (h) return (/^an?$/i.test(h[1]) ? 1 : num(h[1]) || 1) * 60;
  return null;
}

// "22 drops left", "14 outstanding", "19 to go", "5 still on the van", "22 left"
function stopsLeft(t) {
  const m = t.match(/(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:drops?\s*)?(?:left|outstanding|to go|still on (?:the )?(?:van|board)|remaining)/i)
    || t.match(/(\d+)\s*drops?\s*still/i) || t.match(/late for the last (\d+)/i);
  return m ? num(m[1]) : null;
}

const AREAS = ['city centre', 'trafford park', 'chapel allerton', 'selly oak', 'stockport', 'salford', 'oldham',
  'didsbury', 'chorlton', 'headingley', 'morley', 'pudsey', 'garforth', 'digbeth', 'handsworth', 'erdington',
  'solihull', 'barlow moor', 'arena', 'docks'];
function area(t) {
  const l = t.toLowerCase();
  return AREAS.find(a => l.includes(a)) || null;
}

// Each rule: id, test regex, build(text) -> event or array of events.
// Order matters: the first rules are the most specific.
const RULES = [
  // ---- failed attempts (per stop) ----
  { id: 'fail.no_answer', re: /\b(no answer|nobody in|not in|no one in|no-one in|not home|nobody home|no reply at door)\b/i,
    build: t => ({ type: 'failed', reason: 'no_answer', delivery_id: deliveryId(t), count: num((t.match(/\b(\d+|two|three|four|five)\s+not in\b/i) || [])[1]) || 1 }) },
  { id: 'fail.address', re: /(can'?t|cannot|couldn'?t|can not) find (the )?(address|house|building|flat)|postcode takes me|wrong postcode|address (doesn'?t|does not) exist/i,
    build: t => ({ type: 'failed', reason: 'address_not_found', delivery_id: deliveryId(t) }) },
  { id: 'fail.access', re: /gates? (locked|shut)|no intercom|can'?t get (on site|in)|no access|locked out|buzzer (broken|not working)/i,
    build: t => ({ type: 'failed', reason: 'access_denied', delivery_id: deliveryId(t) }) },
  { id: 'fail.reschedule', re: /want(s)? it (tomorrow|another day|monday|tuesday|wednesday|thursday|friday|saturday|later)|instead,? not today|rearrange|reschedul/i,
    build: t => ({ type: 'failed', reason: 'reschedule_requested', delivery_id: deliveryId(t) }) },
  { id: 'fail.payment', re: /only has card|reader (isn'?t|is not|not|won'?t) (connecting|working)|card machine|no cash|can'?t pay|cod (problem|issue)/i,
    build: t => ({ type: 'failed', reason: 'payment_problem', delivery_id: deliveryId(t) }) },
  { id: 'fail.refused', re: /refused|didn'?t want it|won'?t accept|rejected the parcel/i,
    build: t => ({ type: 'failed', reason: 'refused', delivery_id: deliveryId(t) }) },

  // ---- parcel condition ----
  { id: 'parcel.damaged', re: /soaked|damaged|wet through|crushed|leaking|broken (box|parcel)/i,
    build: t => ({ type: 'parcel_problem', detail: 'damaged', count: num((t.match(/\b(\d+|two|three|four)\s+parcels?/i) || [])[1]) }) },

  // ---- delivered ----
  { id: 'done.round', re: /all done|finished (my|the) round|round (done|complete)/i,
    build: t => ({ type: 'round_complete', delivered: num((t.match(/(\d+)\s*delivered/i) || [])[1]),
      cards_left: num((t.match(/(\d+|one|two|three)\s+cards?\s+left/i) || [])[1]) }) },
  { id: 'done.delivered', re: /\b(delivered|dropped off|left with (neighbou?r|reception)|signed for|in safe place)\b/i,
    when: t => !!deliveryId(t),
    build: t => ({ type: 'delivered', delivery_id: deliveryId(t) }) },

  // ---- vehicle ----
  { id: 'vehicle', re: /clutch|won'?t start|puncture|flat tyre|broken down|breakdown|battery (dead|again|gone)|engine|warning light|overheat|garage/i,
    build: t => ({ type: 'vehicle', problem: (t.match(/clutch|won'?t start|puncture|flat tyre|battery|engine|warning light|overheat/i) || ['breakdown'])[0].toLowerCase(),
      minutes: minutes(t), stops_left: stopsLeft(t), area: area(t) }) },

  // ---- cash ----
  { id: 'cash', re: /(quid|£\s?\d+|cash).*(on me|drop|hub|in before|up to)|cash is up to/i,
    build: t => ({ type: 'cash_drop', amount_gbp: num((t.match(/£?\s?(\d{2,4})\s*(?:quid|pounds)?/i) || [])[1]), stops_left: stopsLeft(t) }) },

  // ---- admin / HR (not a delivery matter) ----
  { id: 'admin.payslip', re: /payslip|pay slip|wages|holiday (request|pay)|p45|p60/i, build: () => ({ type: 'admin', kind: 'payslip' }) },
  { id: 'admin.illness', re: /feverish|temperature|feeling (rough|ill|sick|unwell)|not feeling (great|well)|\bsick\b|migraine|doctor|walk[- ]in centre|hospital/i,
    build: t => {
      const ev = [{ type: 'admin', kind: /walk[- ]in|started at/i.test(t) ? 'timesheet' : 'illness' }];
      if (/take (the|some|a few)|finish after|pick up|someone can/i.test(t)) ev.push({ type: 'help_request', area: area(t), stops_left: stopsLeft(t) ?? num((t.match(/next (\d+)/i) || [])[1]) });
      return ev;
    } },
  { id: 'admin.expenses', re: /receipt|diesel in|fuel(led)? (up)?|petrol in|charged (the van|up)/i, build: () => ({ type: 'admin', kind: 'expenses' }) },
  { id: 'admin.timesheet', re: /started at \d+ not \d+|clock(ed)? (in|out) (late|early)|overtime/i, build: () => ({ type: 'admin', kind: 'timesheet' }) },

  // ---- help / reassignment ----
  { id: 'help', re: /can (anyone|someone) (pick up|take|grab|do)|need (help|a hand)|won'?t finish|take some (of my )?drops/i,
    build: t => ({ type: 'help_request', area: area(t), stops_left: stopsLeft(t), until: (t.match(/before (\d{1,2})/i) || [])[1] || null }) },

  // ---- running late / delay ----
  { id: 'late', re: /running (about )?(an? )?(hour|\d+|late|behind)|behind|gridlock|stuck|sat here|late for|no chance of finishing|hour down|crawling|diverted|going to be slow|chaos|slip road|road ?works|accident|traffic|isn'?t going to work/i,
    build: t => ({ type: 'late', minutes: minutes(t), stops_left: stopsLeft(t),
      cause: /rain|water|flood/i.test(t) ? 'weather' : /accident|diverted|slip road|roadworks|road works|gridlock|traffic|chaos|arena/i.test(t) ? 'traffic' : /flats/i.test(t) ? 'workload' : 'other',
      area: area(t) }) },
  { id: 'late.weather', re: /heavy rain|surface water|flood|snow|ice on|fog/i,
    build: t => ({ type: 'late', minutes: minutes(t), cause: 'weather', area: area(t), stops_left: stopsLeft(t) }) },
  { id: 'parcel.space', re: /no room on the shelf|still in the back|left on the van|missort|wrong cage/i,
    build: () => ({ type: 'parcel_problem', detail: 'loading' }) },

  // ---- informational ----
  { id: 'info.ack', re: /^\s*(ok|okay|k|ta|cheers|thanks|thx|ok thanks|will do|on it|yep|yes|no worries|👍)[\s.!]*$/i, build: () => ({ type: 'info', kind: 'ack' }) },
  { id: 'info.start', re: /loaded and heading out|heading out|leaving (the )?hub|on the road/i, build: () => ({ type: 'info', kind: 'shift_start' }) },
  { id: 'info.end', re: /back at (the )?hub|cages emptied|heading back/i, build: () => ({ type: 'info', kind: 'shift_end' }) },
  { id: 'info.break', re: /lunch|break|parked up|toilet stop/i, build: t => ({ type: 'info', kind: 'break', minutes: minutes(t) }) },
  { id: 'info.signal', re: /no signal|lost signal|sending these now/i, build: () => ({ type: 'info', kind: 'signal' }) },
];

export function parseDriverMessage(text) {
  const t = String(text || '').trim();
  const events = [];
  const matched = [];
  const seen = new Set();
  for (const r of RULES) {
    if (!r.re.test(t)) continue;
    if (r.when && !r.when(t)) continue;
    const out = [].concat(r.build(t));
    for (const e of out) {
      const key = e.type + ':' + (e.reason || e.kind || '');
      if (seen.has(key)) continue;
      // a 'late' from the weather rule is redundant if the generic late rule fired
      if (e.type === 'late' && [...seen].some(k => k.startsWith('late'))) continue;
      seen.add(key);
      events.push(e);
    }
    matched.push(r.id);
  }
  // signal-only lines usually carry a payload ("three not in"): keep info only if nothing else matched
  // a breakdown already implies lateness: keep one card, not two
  const hasVehicle = events.some(e => e.type === 'vehicle');
  const real = events.filter(e => e.type !== 'info' && !(hasVehicle && e.type === 'late'));
  const final = real.length ? real : events;
  if (!final.length) final.push({ type: 'unknown' });
  // a message with stop counts gives us "stops left" even if the event didn't capture it
  const sl = stopsLeft(t);
  if (sl != null) for (const e of final) if (e.stops_left == null && 'stops_left' in e) e.stops_left = sl;
  return { events: final, matched };
}

// Which pile does an event go to on the dispatcher board?
export function pileFor(e) {
  if (e.type === 'admin') return 'admin';
  if (e.type === 'info') return 'log';
  if (e.type === 'unknown') return 'review';
  if (e.type === 'delivered' || e.type === 'round_complete') return 'log';
  return 'action';
}

export const FAILURE_LABEL = {
  no_answer: 'No answer / not in', address_not_found: 'Address not found', access_denied: 'Access denied',
  reschedule_requested: 'Reschedule requested', payment_problem: 'COD / card reader problem', refused: 'Refused',
  damaged: 'Parcel damaged', customer_not_in: 'No answer / not in', no_answer_on_phone: 'No answer / not in',
  refused_delivery: 'Refused', cod_payment_unavailable: 'COD / card reader problem',
};

// ---------------------------------------------------------------------------
// Customer message auto-reply (wording from data/customer_enquiries.csv).
// Returns { intent, ref, needs_human, reply_kind }. The UI fills in status text.
export function parseCustomerMessage(text) {
  const t = String(text || '');
  const ref = (t.match(/\b(ORD-\d{4,}|DL-\d{4,})\b/i) || [])[1]?.toUpperCase() || null;
  const I = (intent, needs_human = false) => ({ intent, ref, needs_human });
  if (/next door|neighbou?r/i.test(t)) return I('leave_with_neighbour');
  if (/where is|any update|is it (actually )?coming|today or tomorrow|out for delivery since|when will|eta|has it been sent/i.test(t)) return I('where_is_my_parcel');
  if (/cancel/i.test(t)) return I('cancel', true);
  if (/work address|deliver to .* instead|change (the )?address/i.test(t)) return I('change_address', true);
  if (/attempted but i was in|nobody has turned up|second time|didn'?t knock|never came/i.test(t)) return I('complaint_missed', true);
  if (/asked me for cash|paid on the website|charged twice/i.test(t)) return I('payment_dispute', true);
  if (/vat invoice|invoice|receipt/i.test(t)) return I('invoice', true);
  if (/wrong item|send it back|return/i.test(t)) return I('return', true);
  if (/^\s*(hello|hi|hey)\b.*(anyone|there)?\??\s*$/i.test(t)) return I('greeting');
  return I('other', true);
}
