// /cards/<TCGdex id>, e.g. /cards/sv01-245: one card's prices (every printing), where to buy it, and a link into the app.
import { A, esc, money, validId, tcgdex, asset, page, cta, notFound } from '../_lib/site.js';

export async function onRequestGet(ctx) {
  const id = ctx.params.id;
  if (!validId(id)) return notFound('card');
  let raw;
  try { raw = await tcgdex(`/cards/${encodeURIComponent(id)}`); } catch (e) { return new Response('The price service is busy. Try again in a moment.', { status: 503, headers: { 'Retry-After': '60' } }); }
  if (!raw || !raw.name) return notFound('card');
  const c = A.fromTcgdex(raw, 'en');
  if (!c.image) {   // no TCGdex picture: borrow the artwork index's (Scrydex-hosted) one
    const pic = A.borrowedArt(await asset(ctx, '/data/art/meta.json'), id);
    if (pic) { c.image = pic.image; c.thumb = pic.thumb; }
  }
  const setId = A.tcgdexSetId(id), num = `${c.number}${c.total ? '/' + c.total : ''}`;
  const vars = (c.tcg && c.tcg.variants) || [], cms = A.cmList(c).filter(x => x.trend || x.avg);
  const top = vars[0], cm0 = cms[0];
  const headline = top ? money(top.best) : cm0 ? money(cm0.trend || cm0.avg, 'EUR') : '';
  const updated = String((top && c.tcg.updated) || (cm0 && cm0.updated) || '').slice(0, 10).replace(/\//g, '-');

  const usRows = vars.map(v => `<tr><td>${esc(v.name)}</td><td class="n">${esc(money(v.market) || '—')}</td><td class="n">${esc(money(v.low) || '—')}</td><td class="n">${esc(money(v.high) || '—')}</td></tr>`).join('');
  const euRows = cms.map(v => `<tr><td>${esc(v.name || 'Standard')}</td><td class="n">${esc(money(v.trend, 'EUR') || '—')}</td><td class="n">${esc(money(v.avg30, 'EUR') || '—')}</td><td class="n">${esc(money(v.low, 'EUR') || '—')}</td></tr>`).join('');
  const links = [
    ['TCGplayer', A.affiliateUrl(A.tcgplayerUrl(c, top && top.key), 'web')],
    ['eBay', A.affiliateUrl(A.ebayUrl(c), 'web')],
    ['eBay sold prices', A.affiliateUrl(A.ebayUrl(c, true), 'web')],
    ['Cardmarket', `https://www.cardmarket.com/en/Pokemon/Products/Search?searchString=${encodeURIComponent(c.name)}`]
  ].map(([n, u]) => `<a href="${esc(u)}" rel="nofollow sponsored noopener" target="_blank">${esc(n)} ↗</a>`).join('');
  // Price history (data/hist/<set>.json): the last year, in US dollars when TCGplayer lists the card, else euros.
  const hist = await asset(ctx, `/data/hist/${encodeURIComponent(setId)}.json`), hreg = top ? 'us' : 'eu', hcur = top ? 'USD' : 'EUR';
  const hpts = A.histSeries(hist, id, hreg, 365), hch = A.histChange(hpts);
  const histHtml = hpts.length > 1
    ? `<h2>${esc(c.name)} price history</h2>${A.histSvg(hpts, { w: 640, h: 180, cur: hcur })}<p class="note">${hch.diff >= 0 ? 'Up' : 'Down'} ${esc(money(Math.abs(hch.diff), hcur))} (${Math.abs(hch.pct)}%) since ${esc(hch.since)}. ${top ? 'TCGplayer market price' : 'Cardmarket trend'}, main printing.</p>`
    : hpts.length ? `<p class="note">Cardside started tracking this card’s price on ${esc(hpts[0].date)}; the price-history chart fills in day by day.</p>` : '';
  const care = A.affiliateUrl(A.amazonUrl(A.careQuery(top && top.best)), 'web');

  const title = `${c.name} ${num} ${c.setName} — price & value | Cardside`;
  const desc = headline
    ? `${c.name} (${c.setName} ${num}) is worth about ${headline}${top ? ' (TCGplayer market price)' : ' (Cardmarket trend)'}${updated ? ', updated ' + updated : ''}. Prices for every printing and where to buy it.`
    : `${c.name} (${c.setName} ${num}): prices, printings and where to buy it.`;
  const body = `<div class="card"><div class="pic">${c.image ? `<img src="${esc(c.image)}" alt="${esc(c.name + ' ' + num + ' ' + c.setName)}" width="245" height="342">` : '<span class="ph"></span>'}</div>
<div><h1>${esc(c.name)}</h1><p class="sub">${esc([c.setName, '#' + num, c.rarity, c.artist && 'Illus. ' + c.artist].filter(Boolean).join(' · '))}</p>
${headline ? `<div class="lbl">${top ? 'TCGplayer market price · ' + esc(top.name) : 'Cardmarket price trend' + (cm0.name ? ' · ' + esc(cm0.name) : '')}</div><div class="big">${esc(headline)}</div>${updated ? `<div class="note">Updated ${esc(updated)}. Prices are for ungraded cards.</div>` : ''}` : '<p class="sub">No market price yet for this card.</p>'}
<h2>Where to buy</h2><div class="pills">${links}</div>
<p class="note">Keep it safe: <a href="${esc(care)}" rel="nofollow sponsored noopener" target="_blank">${top && top.best >= 50 ? 'magnetic card holders' : 'penny sleeves & toploaders'} on Amazon ↗</a></p>
${cta('Got this card?', 'Scan it with Cardside to check its value, track your collection and see what you’re missing from ' + c.setName + '.', `/?card=${encodeURIComponent(id)}`)}
</div></div>
${usRows ? `<h2>TCGplayer prices (US)</h2><table><thead><tr><th>Printing</th><th class="n">Market</th><th class="n">Lowest listing</th><th class="n">Highest listing</th></tr></thead><tbody>${usRows}</tbody></table>` : ''}
${euRows ? `<h2>Cardmarket prices (Europe)</h2><table><thead><tr><th>Printing</th><th class="n">Trend</th><th class="n">30-day average</th><th class="n">Lowest listing</th></tr></thead><tbody>${euRows}</tbody></table>` : ''}
${histHtml}
<h2>More from ${esc(c.setName)}</h2><p><a href="/sets/${esc(encodeURIComponent(setId))}">See every card in ${esc(c.setName)} and the most valuable ones →</a></p>`;
  return page({ title, desc, path: `/cards/${encodeURIComponent(id)}`, body, image: c.image,
    crumbs: [['Cardside', '/'], ['All sets', '/sets'], [c.setName, `/sets/${encodeURIComponent(setId)}`], [c.name, `/cards/${encodeURIComponent(id)}`]] });
}
