// Optional AI fallback for driver messages. The rules in parser.js run first, offline and free;
// a message only goes to the AI (Claude Haiku 5.5, through the proxy) when the rules return
// "unknown" and the phone is online. If the AI is off, slow or unreachable, the message stays
// "unknown" and goes to a person, exactly as before.
import { AI_URL } from './config.js?v=19';

export const aiOn = () => !!AI_URL;
const cache = new Map();

export async function aiParse(text, { timeoutMs = 8000 } = {}) {
  if (!AI_URL) throw new Error('AI is off: set AI_URL in js/config.js');
  const key = text.trim();
  if (cache.has(key)) return cache.get(key);
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(AI_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: key }), signal: ctl.signal });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `AI proxy ${res.status}`);
    const out = { events: (body.events || []).map(e => ({ ...e, ai: true })), ms: body.ms, usage: body.usage, model: body.model };
    cache.set(key, out);
    return out;
  } finally { clearTimeout(timer); }
}
