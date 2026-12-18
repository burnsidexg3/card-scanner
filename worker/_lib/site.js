// Shared bits for the server-rendered pages (served by the Worker in worker/index.js). These pages exist so search engines can find
// Cardside: every set and card gets a real page with its price and buy links. They reuse the app's own helpers from app.js,
// so prices and links match what the app shows.
import A from '../../app.js';

export { A };
export const SITE = 'https://cardside.app';
export const TCGDEX = 'https://api.tcgdex.net/v2/en';

export const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = (n, cur = 'USD') => typeof n === 'number' && isFinite(n) ? n.toLocaleString('en-US', { style: 'currency', currency: cur }) : '';
export const validId = id => typeof id === 'string' && /^[A-Za-z0-9.\-]{1,60}$/.test(id);

// TCGdex, cached at Cloudflare's edge for 6 hours (prices update about daily).
export async function tcgdex(path) {
  const r = await fetch(TCGDEX + path, { cf: { cacheTtl: 21600, cacheEverything: true } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('TCGdex ' + r.status);
  return r.json();
}
// One of the site's own static files (data/sets.json, data/top/…).
export async function asset(ctx, path) {
  try { const r = await ctx.env.ASSETS.fetch(new URL(path, ctx.request.url)); return r.ok ? r.json() : null; } catch (e) { return null; }
}

const CSS = `:root{--bg:#0A0A0B;--surface:#141416;--surface2:#1C1C1F;--line:#26262B;--ink:#F5F5F7;--muted:#A1A1AA;--dim:#8B8B94;--ruby:#9B111E;--ruby-fill:#E5183B;--ruby-text:#FF5470;--up:#34D399;color-scheme:dark}
@media (prefers-color-scheme:light){:root{--bg:#F6F6F7;--surface:#fff;--surface2:#F0F0F2;--line:#E4E4E7;--ink:#0A0A0B;--muted:#52525B;--dim:#63636B;--ruby-text:#C8102E;--up:#047857;color-scheme:light}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
a{color:inherit}main{max-width:960px;margin:0 auto;padding:0 16px 48px}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;max-width:960px;margin:0 auto;padding:14px 16px}
.brand{display:flex;align-items:center;gap:8px;font-weight:700;font-size:18px;text-decoration:none}.brand img{width:28px;height:28px;border-radius:8px}
.top nav a{font-size:14px;color:var(--muted);text-decoration:none;margin-left:14px}
.crumbs{font-size:13px;color:var(--dim);margin:4px 0 10px}.crumbs a{color:var(--muted)}
h1{font-size:clamp(24px,6vw,34px);line-height:1.15;margin:6px 0 6px;letter-spacing:-.02em}h2{font-size:19px;margin:28px 0 10px}
.sub{color:var(--muted);margin:0 0 12px}
.cta{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;margin:18px 0;padding:16px;border-radius:18px;background:var(--ruby);color:#fff}
.cta b{font-size:16px}.cta span{opacity:.85;font-size:14px;flex:1 1 220px}.cta a{background:#fff;color:#0A0A0B;font-weight:700;text-decoration:none;padding:10px 16px;border-radius:999px;white-space:nowrap}
.card{display:grid;grid-template-columns:minmax(0,260px) 1fr;gap:24px;align-items:start}@media (max-width:640px){.card{grid-template-columns:1fr}.card .pic{max-width:300px;margin:0 auto}}
.pic img,.pic .ph{width:100%;aspect-ratio:63/88;border-radius:14px;display:block;background:var(--surface2);object-fit:cover;box-shadow:0 18px 40px rgba(0,0,0,.35)}
.big{font-size:40px;font-weight:700;letter-spacing:-.02em;margin:4px 0 0}.lbl{color:var(--muted);font-size:13px}
table{width:100%;border-collapse:collapse;font-size:14px;margin-top:8px}th,td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--line)}th{color:var(--muted);font-weight:500}td.n{text-align:right;white-space:nowrap}
.pills{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}.pills a{padding:9px 14px;border-radius:999px;background:var(--surface2);border:1px solid var(--line);text-decoration:none;font-weight:600;font-size:14px}
.note{font-size:12px;color:var(--dim)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:12px}
.tile{display:block;padding:10px;border-radius:16px;background:var(--surface);border:1px solid var(--line);text-decoration:none}
.tile img,.tile .ph{width:100%;aspect-ratio:63/88;border-radius:8px;display:block;background:var(--surface2);object-fit:contain}
.tile b{display:block;font-size:14px;margin-top:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tile span{font-size:13px;color:var(--muted)}.tile .v{color:var(--ink);font-weight:700}
.list{columns:2 260px;column-gap:24px;font-size:14px;padding:0;list-style:none}.list li{break-inside:avoid;padding:5px 0;border-bottom:1px solid var(--line)}.list a{text-decoration:none}.list .no{color:var(--dim);display:inline-block;min-width:52px}
.sets a{display:flex;justify-content:space-between;gap:10px;padding:10px 12px;margin-top:6px;border-radius:12px;background:var(--surface);border:1px solid var(--line);text-decoration:none}.sets small{color:var(--dim)}
.hchart{display:block;max-width:640px}.hchart .hl{fill:none;stroke:var(--up);stroke-width:2.5;stroke-linejoin:round}.hchart.down .hl{stroke:#F87171}.hchart .ha{fill:var(--up);opacity:.12}.hchart.down .ha{fill:#F87171}.hchart .ht{fill:var(--dim);font-size:11px}
footer{max-width:960px;margin:0 auto;padding:24px 16px 40px;font-size:12px;color:var(--dim)}`;

// A whole page. `crumbs`: [[label, href], …] for the breadcrumb trail and its structured data.
export function page({ title, desc, path, body, crumbs = [], status = 200, image = '' }) {
  const url = SITE + path;
  const ld = crumbs.length ? `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: crumbs.map(([n, h], i) => ({ '@type': 'ListItem', position: i + 1, name: n, item: SITE + h })) }).replace(/</g, '\\u003c')}</script>` : '';
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}"><link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="website"><meta name="twitter:card" content="summary_large_image"><meta property="og:site_name" content="Cardside"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${esc(url)}">${image ? `<meta property="og:image" content="${esc(image)}">` : ''}
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="theme-color" content="#141416">
<style>${CSS}</style>${ld}</head><body>
<header class="top"><a class="brand" href="/"><img src="/icon-192.png" alt="">Cardside</a><nav><a href="/sets">All sets</a><a href="/">Scan a card</a></nav></header>
<main>${crumbs.length > 1 ? `<div class="crumbs">${crumbs.slice(0, -1).map(([n, h]) => `<a href="${esc(h)}">${esc(n)}</a>`).join(' › ')}</div>` : ''}${body}</main>
<footer>Prices from TCGdex (TCGplayer and Cardmarket), updated daily; they’re estimates for ungraded cards. Some shop links are affiliate links: Cardside may earn a small commission at no extra cost to you. As an Amazon Associate I earn from qualifying purchases. Not affiliated with Nintendo, The Pokémon Company or any marketplace. <a href="/privacy.html">Privacy</a></footer>
</body></html>`;
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': status === 200 ? 'public, max-age=3600, s-maxage=21600' : 'public, max-age=300' } });
}

export const cta = (text = 'Scan your cards free', sub = 'Point your phone at any Pokémon card and see what it’s worth. No sign-up, nothing to install.', href = '/') =>
  `<div class="cta"><b>${esc(text)}</b><span>${esc(sub)}</span><a href="${esc(href)}">Open Cardside</a></div>`;

export const notFound = (what = 'page') => page({ title: 'Not found — Cardside', desc: 'This page doesn’t exist.', path: '/', status: 404,
  body: `<h1>We couldn’t find that ${esc(what)}</h1><p class="sub">It may have moved. Try <a href="/sets">all sets</a>, or scan the card in the app.</p>${cta()}` });
