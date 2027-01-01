# Cardside

**Value Finding Card Scanner**

Scan a Pokémon card with your phone's camera and see its current market price.

- Live camera with a card-shaped guide box. Scanning starts automatically once the card's number and name are readable.
- Text is read on your phone with Tesseract.js, which is free and keeps your photos private.
- Prices come from TCGdex (free, no key, updated daily), which covers TCGplayer (USD) and Cardmarket (EUR). pokemontcg.io is used as an extra source until it shuts down on 1 March 2027; when both have a price, the fresher one is shown, and the app never waits long for pokemontcg.io. Under “Looking to buy this card?” the app links to that card for sale on TCGplayer and eBay (US) or Cardmarket and eBay (Europe). In the US, a “Keep it safe” link suggests sleeves and toploaders (or magnetic holders for cards worth $50+) on Amazon. eBay, TCGplayer and Amazon links can carry affiliate tracking (see `AFFILIATE` at the top of the pure helpers in `app.js`); while the IDs are blank the links stay plain. `privacy.html` (served at `/privacy`) explains data use and the affiliate links.
- Prices are shown for your region only. It's picked from your browser language (Europe: Cardmarket in EUR; everywhere else: TCGplayer in USD), and you can switch it at the top of the home screen.
- Free, no sign-up, nothing to install. It's paid for by small affiliate commissions on the shop links.
- Cards with several printings (for example holo and reverse holo) ask “Which one is yours?” and show each printing's own price, with tips for telling them apart.
- When a listed price may not match real sales (no market price yet, an old price, or listings far from the market price on cards worth $5+), a “Check sold prices on eBay” link appears.
- **Set progress:** see how much of each set you own (“You own 34 of 198”), every card in a set with the missing ones marked, and add missing cards to your wish list.
- **All Sets** (Explore): every set grouped by series, newest first, with a search box; open one to see all its cards in number order, with the ones you own ticked.
- **Price history:** a chart of each card's price (1 month to all time) on its price page and web page. Cardside saves every card's price once a day since 18 December 2026, so the charts grow over time.
- **Share:** share a card (its web page shows a picture preview) or a picture of your collection's value and top cards.
- **Graded prices:** “Graded copies on eBay: PSA 10 from $…” for each card (needs the eBay keys below).
- **Backup code:** save your collection and wish list online under a code like MAPLE-ORBIT-RIVER-COMET-4271 and restore them on any phone (Settings → Backup code). It backs up again automatically, at most once a day, after changes. Only the phone that made a backup can change it (it keeps a private write key); other phones can restore from the code.
- **Wish list:** cards you're after, with buy links and how much each price has changed since you added it. Home tells you when one got cheaper.
- **Scan a stack (binder mode):** keep the camera open and scan card after card; each one is added to a running list with a total, then add them all to your collection at once.
- Scan tips while you scan: glare, low light, and a busy background.
- Cards in Japanese, Korean, Chinese, French, German, Spanish, Italian and Portuguese are supported (pick the language in the scanner, or leave it on auto).
- Your collection is saved in your phone's browser. Set each card's condition and quantity (value is an estimate: Near Mint price × a condition factor × quantity), download it as a **CSV** for a spreadsheet, and use **Copy backup** now and then to keep a copy.
- After the first visit the app opens offline (prices still need a connection).
- You can add it to your home screen, and it opens like an app.
- Four tabs — Home, Explore, Collection and Settings — with the scan button in the middle of the tab bar.
- Dark by default; choose Light or Auto (follow the phone) in Settings.
- Home shows your collection value and how it changed since your last price update (tap refresh in Collection), your most valuable card and recent scans. The big Scan button always comes first; below it Home also shows wish-list cards that got cheaper (with how much), the set you're closest to finishing, and a reminder to back up once you have 5+ cards and no backup.
- The price page shows which way the price is heading (“▲ 4.7% this week”) right under the big price, and each saved card in Collection shows its change since the last price update.
- The scan log lives in Settings → Troubleshooting.
- Going back from a card returns you to the same spot in the list you opened it from (a set, Top 10, your collection, the wish list).

The app is a plain static website with no account. A few optional extras run in a small Cloudflare Worker (in `worker/`, config in `wrangler.jsonc`, free tier):

- **Card and set pages for search engines:** `/cards/<id>` (e.g. /cards/base1-4), `/sets`, `/sets/<id>`, plus `/sitemap.xml`. Each has the price, buy links and a button that opens the card in the app.
- **Live eBay listings** on a card's price page (“On eBay now: 12 listings from $4.25”). Needs an eBay developer keyset: add `EBAY_CLIENT_ID` and `EBAY_CLIENT_SECRET` as Secrets in Cloudflare → Workers & Pages → cardside-app → Settings → Variables and Secrets.
- **Price-drop alerts** for the wish list. Needs `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `ALERTS_RUN_TOKEN` as Secrets on the Worker, a KV namespace bound as `ALERTS` (its id goes in `wrangler.jsonc`), and the same `ALERTS_RUN_TOKEN` as a GitHub repository secret (the daily `price-alerts.yml` job uses it). On iPhone, alerts need Cardside added to the Home Screen.

Until their settings are added, the eBay and alert extras stay hidden. No keys are kept in this repository.

## Put it online

The camera only works on a secure (https) site. The live site is https://cardside.app, hosted on Cloudflare Workers (the Worker is called `cardside-app`). There's no build step.

### Cloudflare Workers (what cardside.app uses)
1. In the Cloudflare dashboard, go to **Workers & Pages → Create → Import a repository** and choose this repository. Workers Builds runs `npx wrangler deploy`, which reads `wrangler.jsonc`: the repo's files are the website, and `worker/index.js` answers only the card/set pages, sitemap, eBay listings and alerts. Every push to `main` redeploys automatically (check `/version.txt` on the live site to confirm a deploy).
2. In the Worker, open **Settings → Domains & Routes** and add `cardside.app` as a custom domain.
3. `_headers` sets the security headers and makes the service worker re-check on every visit. `.assetsignore` keeps the code folders (`worker/`, `scripts/`, `tests/`) out of the public site.
4. Don't add a `functions/` folder: that's how Cloudflare *Pages* runs server code, and it makes this Workers build fail.

### Other free hosts
The app itself is plain static files, so Netlify, GitHub Pages or any other static host can serve it too (without the Worker extras).

## Install it on your phone
- **iPhone (Safari):** open the link, tap Share, then **Add to Home Screen**.
- **Android (Chrome):** open the link, tap ⋮, then **Add to Home screen** or **Install app**.

Allow camera access the first time you scan.

## Scanning tips
- Use good, even light. Tilt the card slightly if there's glare, or turn on the flashlight button (Android Chrome).
- Fill the guide box with the card. The small number at the bottom (like `199/165`) has to be sharp.
- Every number read is checked against the card's artwork, so a blurry misread can't pick the wrong card. Cards the artwork can't check (energy cards, some promos) are checked against the name instead. A name that's clearly misread (glare, foil) is ignored rather than allowed to block a clear picture match, and a scan waits a few seconds for the picture index if it's still loading. If the artwork agrees, one read is enough; otherwise it waits for a second matching read. The camera also tells you when there's glare or it's too dark, and on a busy or card-coloured background it takes the picture once the card is held still, even if an edge can't be seen.
- Tap **Read now** if the live scan is slow to pick up a card. It tries every reading method on the current picture. Add `?debug` to the address to see what the camera is reading.
- Dark, light and shiny cards: the camera tries several ways of reading the number, including looking for it anywhere in the box.
- Graded slabs (PSA, BGS, CGC, SGC): fit the slab in the box. The camera reads the label for the grade, number and name, and the result notes that prices shown are for ungraded cards.
- Other languages: if no English card matches, it searches Japanese, French, German, Spanish, Italian, Portuguese, Korean and Chinese cards. You can also pick a language when typing a card in.
- If a card won't scan, for example a Japanese card, an energy card or a badly worn one, use **Or type it in** on the home screen.

## Change things
- `app.js`: all the logic. The pure functions at the top (`parseNumber`, `nameWords`, …) handle reading the card text.
- `style.css`: colors and layout. The brand colors are `--red` and `--sun` at the top.
- To test on a computer, run `python3 -m http.server` in the folder and open http://localhost:8000. Browsers allow the camera on `localhost`.

## Known limits
- Prices update about daily. They're for ungraded cards only.
- Japanese and other non-English cards aren't scanned yet.
- Prices are estimates. Check recent sales before buying or selling.

## Tests

The text-parsing, price-merging and collection helpers have unit tests. With Node 18 or newer installed:

```
node --test tests/app.test.js
```
