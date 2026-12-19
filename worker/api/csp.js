// POST /api/csp: browsers send a report here when something on the page breaks the content security policy (see _headers,
// report-only for now). The report goes to the Worker's logs (Cloudflare → Workers → cardside-app → Logs); nothing is stored.
export async function onRequestPost({ request, limit }) {
  if (limit && !(await limit('WRITE_LIMIT'))) return new Response(null, { status: 204 });
  const text = (await request.text()).slice(0, 4000);
  try {
    const r = JSON.parse(text)['csp-report'] || {};
    console.log('CSP report', JSON.stringify({ blocked: r['blocked-uri'], directive: r['violated-directive'] || r['effective-directive'], page: r['document-uri'], source: r['source-file'], line: r['line-number'] }));
  } catch (e) { console.log('CSP report (unreadable)', text.slice(0, 300)); }
  return new Response(null, { status: 204 });
}
