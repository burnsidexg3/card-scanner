// eBay Browse API: live listings for a card, with your eBay Partner Network campaign on every link.
// Needs EBAY_CLIENT_ID and EBAY_CLIENT_SECRET (a production keyset from developer.ebay.com) in the Cloudflare Pages settings;
// without them the endpoint answers { configured: false } and the app shows nothing extra.

export const EBAY_CAMPID = '5339285323';
const CARD_CATEGORY = '183454';   // eBay category: CCG Individual Cards
const GRADED = /\b(psa|bgs|cgc|sgc|beckett|graded|gem mint 10|slab)\b/i;
const JUNK = /\b(lot|bundle|proxy|custom|replica|orica|digital|code card|online)\b/i;

// Keep listings that are this card (its number is in the title) and match graded / ungraded; cheapest first.
// `json` is a Browse API item_summary/search response; `num` the card's number ("245" or "TG05").
export function shapeListings(json, { num = '', graded = false } = {}) {
  const bare = String(num).replace(/^0+(?=\d)/, '').toUpperCase();
  const hasNum = t => !bare || new RegExp(`(^|[^0-9A-Z])0*${bare.replace(/[^0-9A-Z]/g, '')}([^0-9]|$)`, 'i').test(t);
  const items = ((json && json.itemSummaries) || [])
    .filter(it => it && it.title && it.price && it.price.value)
    .filter(it => hasNum(it.title) && !JUNK.test(it.title) && GRADED.test(it.title) === !!graded)
    .map(it => ({
      title: it.title, price: +it.price.value, currency: it.price.currency || 'USD',
      image: (it.image && it.image.imageUrl) || (it.thumbnailImages && it.thumbnailImages[0] && it.thumbnailImages[0].imageUrl) || '',
      url: it.itemAffiliateWebUrl || it.itemWebUrl || '', shipping: shipCost(it)
    }))
    .filter(it => /^https:\/\//.test(it.url) && isFinite(it.price))
    .sort((a, b) => (a.price + (a.shipping || 0)) - (b.price + (b.shipping || 0)));
  return { count: items.length, from: items.length ? items[0].price : null, currency: items.length ? items[0].currency : 'USD', items: items.slice(0, 3) };
}
function shipCost(it) {
  const o = it.shippingOptions && it.shippingOptions[0], c = o && o.shippingCost;
  return c && c.value != null ? +c.value : null;
}

// App token (client credentials), kept until shortly before it expires.
let tok = null;
export async function appToken(env, f = fetch) {
  if (tok && tok.until > Date.now()) return tok.value;
  const r = await f('https://api.ebay.com/identity/v1/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + btoa(`${env.EBAY_CLIENT_ID}:${env.EBAY_CLIENT_SECRET}`) },
    body: 'grant_type=client_credentials&scope=' + encodeURIComponent('https://api.ebay.com/oauth/api_scope')
  });
  if (!r.ok) throw new Error('eBay token ' + r.status);
  const j = await r.json();
  tok = { value: j.access_token, until: Date.now() + Math.max(60, (j.expires_in || 7200) - 300) * 1000 };
  return tok.value;
}

export async function searchEbay(env, q, opts = {}, f = fetch) {
  const token = await appToken(env, f);
  const url = `https://api.ebay.com/buy/browse/v1/item_summary/search?q=${encodeURIComponent(q)}&category_ids=${CARD_CATEGORY}&limit=50&filter=${encodeURIComponent('buyingOptions:{FIXED_PRICE},itemLocationCountry:US')}`;
  const r = await f(url, { headers: { Authorization: 'Bearer ' + token, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US',
    'X-EBAY-C-ENDUSERCTX': `affiliateCampaignId=${EBAY_CAMPID},affiliateReferenceId=app` } });
  if (!r.ok) throw new Error('eBay search ' + r.status);
  return shapeListings(await r.json(), opts);
}

// Graded copies: group listings for this card by grader and grade ("PSA 10", "CGC 9.5" …), cheapest of each, best grades first.
const GRADERS = ['PSA', 'CGC', 'BGS', 'SGC'];
const GRADE_RE = /\b(PSA|CGC|BGS|SGC|BECKETT)\b[^0-9]{0,24}?\b(10|9\.5|9|8\.5|8|7\.5|7|6|5|4|3|2|1)\b/i;
export function gradedGroups(json, { num = '' } = {}) {
  const bare = String(num).replace(/^0+(?=\d)/, '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  const hasNum = t => !bare || new RegExp(`(^|[^0-9A-Z])0*${bare}([^0-9]|$)`, 'i').test(t);
  const groups = new Map();
  for (const it of (json && json.itemSummaries) || []) {
    if (!it || !it.title || !it.price || !it.price.value || !hasNum(it.title) || JUNK.test(it.title)) continue;
    const m = GRADE_RE.exec(it.title); if (!m) continue;
    const grader = m[1].toUpperCase() === 'BECKETT' ? 'BGS' : m[1].toUpperCase(), grade = m[2], label = `${grader} ${grade}`;
    const url = it.itemAffiliateWebUrl || it.itemWebUrl || '', price = +it.price.value;
    if (!/^https:\/\//.test(url) || !isFinite(price)) continue;
    const g = groups.get(label) || { label, grader, grade: +grade, count: 0, from: Infinity, url: '', currency: it.price.currency || 'USD' };
    g.count++; if (price < g.from) { g.from = price; g.url = url; }
    groups.set(label, g);
  }
  return [...groups.values()].sort((a, b) => b.grade - a.grade || GRADERS.indexOf(a.grader) - GRADERS.indexOf(b.grader)).slice(0, 4)
    .map(({ label, count, from, url, currency }) => ({ label, count, from, url, currency }));
}

export async function searchGraded(env, q, opts = {}, f = fetch) {
  const token = await appToken(env, f);
  const query = `${q} (PSA, CGC, BGS, SGC)`;
  const url = `https://api.ebay.com/buy/browse/v1/item_summary/search?q=${encodeURIComponent(query)}&category_ids=${CARD_CATEGORY}&limit=100&filter=${encodeURIComponent('buyingOptions:{FIXED_PRICE},itemLocationCountry:US')}`;
  const r = await f(url, { headers: { Authorization: 'Bearer ' + token, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US',
    'X-EBAY-C-ENDUSERCTX': `affiliateCampaignId=${EBAY_CAMPID},affiliateReferenceId=graded` } });
  if (!r.ok) throw new Error('eBay search ' + r.status);
  return gradedGroups(await r.json(), opts);
}
