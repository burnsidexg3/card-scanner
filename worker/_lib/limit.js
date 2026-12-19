// Per-visitor speed limits (wrangler.jsonc "ratelimits"; counted per Cloudflare location). ctx.limit('WRITE_LIMIT') → true if
// this visitor may go on. Without the binding (local tests) everything is allowed.
export function limiter(env, request) {
  const who = request.headers.get('CF-Connecting-IP') || 'unknown';
  return async name => { const b = env[name]; if (!b) return true; try { return (await b.limit({ key: name + ':' + who })).success; } catch (e) { return true; } };
}
export const tooMany = () => new Response(JSON.stringify({ error: 'Too many requests. Wait a minute and try again.' }),
  { status: 429, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Retry-After': '60' } });
