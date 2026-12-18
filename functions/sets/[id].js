// /sets/<TCGdex set id>, e.g. /sets/sv01: the set's most valuable cards (from the daily snapshot) and every card in number order.
import { A, esc, money, validId, tcgdex, asset, page, cta, notFound } from '../_lib/site.js';

export async function onRequestGet(ctx) {
  const id = ctx.params.id;
  if (!validId(id)) return notFound('set');
  let set;
  try { set = await tcgdex(`/sets/${encodeURIComponent(id)}`); } catch (e) { return new Response('The price service is busy. Try again in a moment.', { status: 503, headers: { 'Retry-After': '60' } }); }
  if (!set || !set.cards) return notFound('set');
  const snap = await asset(ctx, `/data/top/${encodeURIComponent(id)}.json`);
  const cc = set.cardCount || {}, year = String(set.releaseDate || '').slice(0, 4), series = set.serie && set.serie.name;
  const top = snap && snap.cards ? (snap.us || []).map(i => snap.cards[i]).filter(Boolean).slice(0, 12) : [];
  const priceOf = c => { const v = c.tcg && c.tcg.variants && c.tcg.variants[0]; return v ? money(v.best) : ''; };
  const cardId = c => (c.refs || []).find(r => r.src === 'tcgdex');
  const tiles = top.map(c => { const r = cardId(c); return r ? `<a class="tile" href="/cards/${esc(encodeURIComponent(r.id))}">${c.thumb ? `<img src="${esc(c.thumb)}" alt="${esc(c.name)}" loading="lazy" width="245" height="342">` : '<span class="ph"></span>'}<b>${esc(c.name)}</b><span>#${esc(c.number)} · <span class="v">${esc(priceOf(c))}</span></span></a>` : ''; }).join('');
  const cards = set.cards.slice().sort((a, b) => A.byCardNumber(a.localId, b.localId));
  const list = cards.map(c => `<li><a href="/cards/${esc(encodeURIComponent(c.id))}"><span class="no">#${esc(c.localId)}</span>${esc(c.name)}</a></li>`).join('');
  const most = top[0] ? `${top[0].name} (${priceOf(top[0])})` : '';
  const title = `${set.name} card list & prices${year ? ' (' + year + ')' : ''} | Cardside`;
  const desc = `All ${cards.length} cards in Pokémon TCG ${set.name}${series ? ' (' + series + ')' : ''} with prices${most ? '. Most valuable: ' + most : ''}. See what each card is worth and where to buy it.`;
  const body = `<h1>${esc(set.name)}</h1><p class="sub">${esc([series, year && 'Released ' + set.releaseDate, cards.length + ' cards' + (cc.official && cc.official !== cards.length ? ` (${cc.official} + ${cards.length - cc.official} secret)` : '')].filter(Boolean).join(' · '))}</p>
${cta('Check your ' + set.name + ' cards', 'Scan them with Cardside to see what they’re worth and which ones you’re missing. Free, no sign-up.', `/?set=${encodeURIComponent(id)}`)}
${tiles ? `<h2>Most valuable ${esc(set.name)} cards</h2><div class="grid">${tiles}</div><p class="note">TCGplayer market prices for ungraded cards${snap.updated ? ', updated ' + esc(String(snap.updated).slice(0, 10)) : ''}.</p>` : ''}
<h2>${esc(set.name)} card list</h2><ul class="list">${list}</ul>`;
  return page({ title, desc, path: `/sets/${encodeURIComponent(id)}`, body, image: top[0] && top[0].image,
    crumbs: [['Cardside', '/'], ['All sets', '/sets'], [set.name, `/sets/${encodeURIComponent(id)}`]] });
}
