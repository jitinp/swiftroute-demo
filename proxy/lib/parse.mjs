// SwiftRoute AI proxy: one driver message in, the same events the in-app rules produce out.
//
// Why a proxy: the app is a static site (GitHub Pages), so anything in its JavaScript is public.
// The Anthropic API key lives only here, as an environment variable on Vercel or Netlify.
//
// Guard rails, so a leaked URL can't run up a bill:
//   - only origins in ALLOWED_ORIGINS get an answer (browser CORS; also checked server-side)
//   - one message, at most 500 characters; at most 400 output tokens
//   - a small per-instance rate limit (best effort; also set a monthly spend limit in the Console)
//   - cheapest model, thinking off, low effort
//
// Env: ANTHROPIC_API_KEY (secret), ALLOWED_ORIGINS (comma list, e.g. https://jitinp.github.io)
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

const MODEL = 'claude-haiku-5-5'; // the cheapest current model: $0.10 / $0.50 per million tokens
const MAX_CHARS = 500;
const PER_MINUTE = 30;

const Event = z.object({
  type: z.enum(['failed', 'delivered', 'late', 'vehicle', 'help_request', 'parcel_problem', 'cash_drop',
    'round_complete', 'admin', 'info', 'unknown']),
  reason: z.enum(['no_answer', 'address_not_found', 'access_denied', 'reschedule_requested', 'payment_problem', 'refused']).nullable(),
  delivery_id: z.string().nullable(),
  minutes: z.number().int().nullable(),
  stops_left: z.number().int().nullable(),
  count: z.number().int().nullable(),
  cause: z.enum(['traffic', 'weather', 'roadworks', 'incident', 'loading', 'other']).nullable(),
  area: z.string().nullable(),
  problem: z.string().nullable(),
  detail: z.string().nullable(),
  kind: z.enum(['payslip', 'holiday', 'expenses', 'timesheet', 'ack', 'shift_start', 'shift_end', 'break', 'signal']).nullable(),
  amount_gbp: z.number().nullable(),
});
const Result = z.object({ events: z.array(Event) });

const SYSTEM = `You read one text from a UK parcel delivery driver to the office and turn it into events.
Event types:
- failed: a drop failed. reason: no_answer (not in, no answer), address_not_found, access_denied (gate, buzzer, no access), reschedule_requested (customer wants another day), payment_problem (cash on delivery or card reader), refused. count when several failed ("3 not in").
- delivered: a drop is done. round_complete: the whole round is done (count = delivered).
- late: running behind. minutes, cause, area (district or road), stops_left.
- vehicle: van problem (problem: clutch, puncture, battery, won't start...). minutes if they say how long.
- help_request: asks for drops to be taken off them. parcel_problem: damaged parcels (detail: damaged) or loading issues (detail: loading).
- cash_drop: dropping cash at the hub (amount_gbp). admin: payslip, holiday, expenses, timesheet. info: ack, shift_start, shift_end, break, signal.
- unknown: none of these fit.
delivery_id: copy any id like DL-123456 exactly, else null. Use null for every field that doesn't apply.
Usually one event; several only if the text clearly reports several things. Never invent numbers.`;

const hits = new Map(); // ip -> [timestamps], per warm instance only
function limited(ip) {
  const now = Date.now(), recent = (hits.get(ip) || []).filter(t => now - t < 60_000);
  recent.push(now); hits.set(ip, recent);
  return recent.length > PER_MINUTE;
}

let client; // created on first use; reads ANTHROPIC_API_KEY from the environment

export async function handle(request) {
  const allowed = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const origin = request.headers.get('origin') || '';
  const ok = allowed.includes(origin);
  const cors = ok ? { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' } : {};
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors } });

  if (request.method === 'OPTIONS') return new Response(null, { status: ok ? 204 : 403, headers: cors });
  if (request.method !== 'POST') return reply(405, { error: 'POST only' });
  if (!ok) return reply(403, { error: 'origin not allowed' });
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
  if (limited(ip)) return reply(429, { error: 'too many requests, try again in a minute' });

  let text;
  try { text = String((await request.json()).text || '').trim(); } catch { return reply(400, { error: 'send JSON {"text": "..."}' }); }
  if (!text) return reply(400, { error: 'empty message' });
  if (text.length > MAX_CHARS) return reply(413, { error: `message over ${MAX_CHARS} characters` });

  const started = Date.now();
  try {
    client ??= new Anthropic();
    const response = await client.messages.parse({
      model: MODEL,
      max_tokens: 400,
      thinking: { type: 'disabled' },
      output_config: { effort: 'low', format: zodOutputFormat(Result) },
      system: SYSTEM,
      messages: [{ role: 'user', content: text }],
    });
    if (response.stop_reason === 'refusal' || !response.parsed_output) {
      return reply(200, { events: [{ type: 'unknown' }], model: MODEL, note: response.stop_reason });
    }
    // drop the nulls so the events look exactly like the rule-based parser's
    const events = response.parsed_output.events.map(e => Object.fromEntries(Object.entries(e).filter(([, v]) => v != null)));
    return reply(200, {
      events: events.length ? events : [{ type: 'unknown' }],
      model: MODEL, ms: Date.now() - started,
      usage: { input_tokens: response.usage.input_tokens, output_tokens: response.usage.output_tokens },
    });
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return reply(429, { error: 'AI is busy, try again shortly' });
    if (err instanceof Anthropic.AuthenticationError) return reply(500, { error: 'proxy has no valid API key' });
    if (err instanceof Anthropic.APIConnectionError) return reply(502, { error: 'could not reach the AI service' });
    if (err instanceof Anthropic.APIError) return reply(502, { error: `AI error ${err.status ?? ''}`.trim() });
    console.error('proxy error', err); return reply(500, { error: 'proxy error' });
  }
}
