// The Cloudflare Worker in front of the static site (wrangler.jsonc: assets.run_worker_first lists the paths that come here).
// Those paths go to their handlers; anything else is served from the static files, exactly as before.
import * as setsIndex from './sets/index.js';
import * as setPage from './sets/[id].js';
import * as cardPage from './cards/[id].js';
import * as sitemap from './sitemap.xml.js';
import * as ebay from './api/ebay.js';
import * as graded from './api/graded.js';
import * as backup from './api/backup.js';
import * as alerts from './api/alerts/index.js';
import * as alertMsg from './api/alerts/msg.js';
import * as alertRun from './api/alerts/run.js';
import * as alertTest from './api/alerts/test.js';
import * as csp from './api/csp.js';
import { limiter } from './_lib/limit.js';

// [path pattern, module]; ":id" matches one path segment.
const ROUTES = [
  ['/sets', setsIndex], ['/sets/', setsIndex], ['/sets/:id', setPage], ['/cards/:id', cardPage], ['/sitemap.xml', sitemap],
  ['/api/ebay', ebay], ['/api/graded', graded], ['/api/backup', backup], ['/api/alerts', alerts], ['/api/alerts/msg', alertMsg], ['/api/alerts/run', alertRun], ['/api/alerts/test', alertTest], ['/api/csp', csp]
];
export function match(pathname) {
  for (const [pat, mod] of ROUTES) {
    const a = pat.split('/'), b = pathname.split('/');
    if (a.length !== b.length) continue;
    const params = {};
    if (a.every((s, i) => s.startsWith(':') ? (b[i] !== '' && (params[s.slice(1)] = decodeURIComponent(b[i]), true)) : s === b[i])) return { mod, params };
  }
  return null;
}

// Security headers for the Worker's own pages and answers (the static files get theirs from _headers).
export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Strict-Transport-Security': 'max-age=31536000',
  'Content-Security-Policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'"
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), m = match(url.pathname);
    if (!m) return env.ASSETS.fetch(request);
    const method = request.method === 'HEAD' ? 'Get' : request.method[0] + request.method.slice(1).toLowerCase();
    const handler = m.mod['onRequest' + method];
    if (!handler) return new Response('Method not allowed', { status: 405 });
    const res = await handler({ request, env, params: m.params, waitUntil: p => ctx.waitUntil(p), limit: limiter(env, request) });
    const out = new Response(request.method === 'HEAD' ? null : res.body, res);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
    return out;
  }
};
