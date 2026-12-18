// /sets: every set with prices (from the daily snapshot data/sets.json), newest first, grouped by series.
import { esc, asset, page, cta } from '../_lib/site.js';

export async function onRequestGet(ctx) {
  const snap = await asset(ctx, '/data/sets.json');
  const sets = ((snap && snap.sets) || []).slice().sort((a, b) => String(b.releaseDate || '').localeCompare(String(a.releaseDate || '')));
  const groups = new Map();
  for (const st of sets) { const k = st.series || 'Other'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(st); }
  const body = `<h1>All Pokémon TCG sets</h1><p class="sub">${sets.length} sets, newest first. Open a set to see every card in it and what the most valuable ones are worth.</p>
${cta()}
${[...groups].map(([g, list]) => `<h2>${esc(g)}</h2><div class="sets">${list.map(st => `<a href="/sets/${esc(encodeURIComponent(st.id))}"><span>${esc(st.name)}</span><small>${esc([String(st.releaseDate || '').slice(0, 4), st.total && st.total + ' cards'].filter(Boolean).join(' · '))}</small></a>`).join('')}</div>`).join('')}`;
  return page({ title: 'All Pokémon TCG sets — card lists & prices | Cardside', desc: `Card lists and prices for ${sets.length} Pokémon TCG sets, from Base Set to the newest releases.`, path: '/sets', body,
    crumbs: [['Cardside', '/'], ['All sets', '/sets']] });
}
