// Netlify entry: same URL as on Vercel, /api/parse. The work is in ../../lib/parse.mjs.
import { handle } from '../../lib/parse.mjs';
export default handle;
export const config = { path: '/api/parse' };
