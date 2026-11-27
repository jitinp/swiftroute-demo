# AI proxy for the driver message parser

The app's rules read driver texts offline and for free. Only a text the rules can't read goes to
the AI, and only when the phone is online. That call goes through this proxy so the Anthropic
API key never appears in the website. It runs on Claude Haiku 5.5 (`claude-haiku-5-5`), the
cheapest current Claude model ($0.10 per million input tokens, $0.50 per million output). One
message is about 700 tokens in and 40 out, so roughly **$0.0001 a message**, or about 1p per
hundred messages.

## Keeping the key safe

- The key is an environment variable on Vercel or Netlify. It is not in the repo, the website, or `js/config.js`.
- `ALLOWED_ORIGINS` lists the sites that may call the proxy (your GitHub Pages address). Others get 403.
- One message per call, at most 500 characters and 400 output tokens; about 30 calls a minute per caller.
- Also set a **monthly spend limit** for the key in the Claude Console (Settings → Limits). That's the hard cap if the URL is ever abused.

## Deploy on Vercel

1. Import the GitHub repo at vercel.com/new and set **Root Directory** to `proxy`. Framework: Other.
2. Under Settings → Environment Variables, add:
   - `ANTHROPIC_API_KEY`: your key from console.anthropic.com (mark it Sensitive);
   - `ALLOWED_ORIGINS`: e.g. `https://jitinp.github.io` (the origin only, no path).
3. Deploy. The endpoint is `https://<project>.vercel.app/api/parse`.

## Deploy on Netlify

1. Add a new site from the GitHub repo, with **Base directory** `proxy`. There's no build command; functions come from `netlify.toml`.
2. Under Site configuration → Environment variables, add `ANTHROPIC_API_KEY` (secret) and `ALLOWED_ORIGINS`, as above.
3. Deploy. The endpoint is `https://<site>.netlify.app/api/parse`.

## Switch it on in the app

Put the endpoint in `js/config.js`:

```js
export const AI_URL = 'https://<project>.vercel.app/api/parse';
```

Then push. The Parser screen shows "AI fallback on", and its **Ask AI** button compares the AI's
reading with the rules'. On the driver screen, a text the rules mark "unknown" is sent to the AI.
If the AI answers, the event is labelled "read by AI". If it's off, slow (over 8 s) or
unreachable, the text goes to a person, as before.

## Test from a terminal

```bash
curl -s https://<project>.vercel.app/api/parse -H 'Origin: https://jitinp.github.io' -H 'Content-Type: application/json' -d '{"text":"can i book holiday for next friday"}'
```

## Files

- `lib/parse.mjs`: the handler (origin check, limits, the Claude call with structured output, error mapping).
- `api/parse.mjs`: the Vercel entry.
- `netlify/functions/parse.mjs` and `netlify.toml`: the Netlify entry.
