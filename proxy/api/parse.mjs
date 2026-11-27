// Vercel entry: POST /api/parse (and the CORS preflight). The work is in ../lib/parse.mjs.
import { handle } from '../lib/parse.mjs';
export const POST = handle;
export const OPTIONS = handle;
