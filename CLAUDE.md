# CLAUDE.md — Cardside

Context for Claude Code sessions working on this repo. Read this first.

## What this is
**Cardside — Value Finding Card Scanner.** A Pokémon card scanner web app: point the phone camera at a card, it reads the card and shows the market price. Live at **https://cardside.app**.

- Static PWA: `index.html`, `style.css`, `app.js`, `sw.js`, `manifest.webmanifest`, icons. **No build step, no account.** The app works with only these files.
- **The Worker** (`worker/index.js`, routed only for the paths in `assets.run_worker_first` in `wrangler.jsonc`, free tier; handlers in `worker/` keep the Pages-style `onRequestGet` shape) adds server pieces the static app can't do: the search-engine pages `/cards/<TCGdex id>`, `/sets`, `/sets/<id>` and `/sitemap.xml` (rendered from TCGdex + `data/`, reusing `app.js` helpers; `robots.txt` points at the sitemap), `/api/ebay` (live eBay listings via the Browse API) and `/api/alerts` (price-drop push alerts). Each server piece answers `{ configured: false }` and the app hides it until its settings exist. Settings are Secrets on the Worker (Cloudflare → Workers & Pages → cardside-app → Settings → Variables and Secrets; plain variables set there are wiped by the next deploy, Secrets are kept), never in the repo: `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET` (eBay production keyset); `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `ALERTS_RUN_TOKEN` and a KV namespace bound as `ALERTS`, which must be listed (with its id) under `kv_namespaces` in `wrangler.jsonc` (alerts). `.assetsignore` keeps `worker/`, `scripts/`, `tests/` etc. out of the public files. Test locally with `wrangler dev` (a temporary config copy with a KV binding) and a git-ignored `.dev.vars`; `wrangler deploy --dry-run` checks the build. A Worker request may make only 50 outside requests, so `/api/alerts/run` works in small batches (cursor). The eBay Browse API allows about 5,000 calls a day: answers are edge-cached for an hour, and the card web pages don't call it.
- The app opens `/?card=<TCGdex id>` on that card, `/?set=<id>` on that set and `/?view=wishlist` on the wish list (links from the web pages and alert notifications).
- Hosted on **Cloudflare Workers** (Worker `cardside-app`, static assets + a small Worker, config in `wrangler.jsonc`); Workers Builds runs `wrangler deploy` on every push to `main`. It is NOT a Pages project: a `functions/` folder breaks the build. `version.txt` is a deploy marker: check `https://cardside.app/version.txt` to confirm a deploy went live. `_headers` sets security headers and `no-cache` on `sw.js`.
- The owner (burnsidexg3) mostly works from a phone and is not a developer: explain changes in plain words, and send screenshots when the look changes.

## How it works
- **Camera + reading:** live camera with a card-shaped guide box. Auto-snapshot once the card lines up and is sharp, straighten the card, then read the number/name with **Tesseract.js** (loaded from a CDN, runs on the phone). If the number can't be read, guess from the name and show tappable matches.
- **Picture matching:** `data/art/index.bin` + `meta.json` is an artwork index built by `scripts/build-index.js` (meta rows: `[ptcgId or "tcgdex:<id>", name, number, setId, tcgdexId]`; new sets come from TCGdex once pokemontcg.io is gone; a picture match fetches the card from TCGdex by `tcgdexId`); `app.js` compares the photo against it and combines art + name + number clues. It loads when the camera opens. A number read is trusted on one read only if the matched card is among the artwork's top 40 look-alikes (`artConfirm`); a misread number lands there ~0.2% of the time vs ~99% for the right card (simulated).
- **Prices:** TCGdex is the main source (TCGplayer USD + Cardmarket EUR, updated daily). pokemontcg.io is optional: it moved to the paid Scrydex and keys stop on 1 March 2027 (`PTCG_END`), its prices were weeks stale, so `mergeCards` keeps the fresher price, `lookup` waits at most `PTCG_GRACE` for it once TCGdex has the card, and `ptcgGet` rests it after failures. Saved cards known only by a pokemontcg.io id are found on TCGdex by name + number on refresh. Region (US/EU) picked from browser language, switchable in Settings.
- **Top 10 / Explore:** `data/top/` and `data/sets.json`, built daily from TCGdex by `scripts/build-top.js` (set ids are TCGdex ids; cards without a TCGdex picture borrow one from the artwork index, matched via `scripts/set-ids.js` and `scripts/ptcg-sets.json`). `/data` is cached network-first.
- **Storage (localStorage, all on the device):**
  - `card-scanner-collection-v1`: the collection (condition, quantity, `graded`, `prevPrice`/`prevChecked` for the "since last update" change)
  - `card-scanner-recent`: recent scans (duplicates removed by ref id or name + number + language)
  - `card-scanner-wants`: the wish list (called "want list" in early code: ids and the key keep "want"; refs, name, number, total, setName, `addPrice`/`addCurrency` when added, latest `price`, `checked`); prices re-checked once a day and when the list opens
  - `card-scanner-binder`: binder-mode stack waiting to be added (`{ card, p, how, at }`)
  - `card-scanner-theme` (dark/light/auto), `card-scanner-region` (us/eu), `cs_scanlog` (scan log in Settings), plus short-lived price/set caches
  - **Never rename these keys** without a migration: people's saved collections live there.
- **UI (v2 design):** tabs Home / Explore / Collection / Settings, with the scan button in the middle of the tab bar; Camera and Result are full screens. Dark by default. Home has the scan hero at the top, then collection value with change, most valuable card + Top 10, and recent scans. Collection links to **Set progress** (`ownedBySet`: saved cards placed in TCGdex sets by id or set name; a set page lists every card with owned / missing and a wish-list heart), **All Sets** in Explore (`renderAllSets` from data/sets.json; opens the same set page via `openSetView(id, 'allsets')`, cards sorted by `byCardNumber`), the **Wish list** (price change since added; home tile when one got cheaper) and **Scan a stack** (binder mode: `binderAdd` in `present()`, the same card isn't added again until the box has been empty). The result screen asks "Which one is yours?" with each printing's price, and `priceCheck` shows a "Check sold prices on eBay" nudge (affiliate, `customid=soldcheck`) when the price may be off.

## GitHub Actions (they push to `main` too)
- `refresh-top.yml`: daily, commits "Refresh top cards data".
- `build-art-index.yml`: weekly, rebuilds the artwork index and runs `scripts/art-selftest.js`.
- `embed-experiment.yml`: manual-only accuracy experiment (AI image embeddings). Not part of the app.
- `price-alerts.yml`: daily, calls `/api/alerts/run` with the `ALERTS_RUN_TOKEN` repository secret (does nothing without it).

## Rules for every change
1. **Before pushing, always** `git fetch origin main && git rebase origin/main`. The bots and other sessions push often, so a push without this gets rejected.
2. **Bump `VERSION` in `sw.js`** (e.g. `v34` → `v35`) on every release that changes app files, or phones keep the old cached version. Bump `APP_VERSION` at the top of `app.js` to match (shown at the bottom of Settings; a test checks they match). Add any new app file to the shell list in `sw.js`.
3. **Run the tests:** `node --test tests/app.test.js` (run the file directly: `node --test tests/` gives a false failure). All must pass.
4. Check the real flow in a headless browser when the UI or scanning changes (Playwright + Chrome, serve with `python3 -m http.server 8765`, fake camera via Chrome flags, mock the price APIs and the Tesseract CDN).
5. Keep it free: the app itself stays static; server pieces only in the small Worker on the free tier, no paid APIs, no keys or secrets in the repo.
6. Keep the README in sync with user-facing changes.

## Design
The design canvas lives in the owner's Claude artifacts ("v2 · Modern" page = current design; "v1 · Ruby & black" = older). Logo is "Scan Frame" (the app icons). Name: **Cardside**, subtitle **Value Finding Card Scanner**.

## Open / next
- **Affiliate links (built, IDs pending):** fill `AFFILIATE.ebayCampid` (eBay Partner Network, 10 digits) and `AFFILIATE.tcgplayerImpact` (Impact tracking link `https://tcgplayer.pxf.io/c/<pub>/<ad>/<campaign>`) in `app.js`. `affiliateUrl(url, from)` adds the tracking and tags the screen (`customid` / `subId1`). TCGplayer links go straight to `tcgplayer.com/product/<id>` using TCGdex's product IDs. The disclosure above the links (`#affNote`) only shows once an ID is set. Amazon Associates (US): `AFFILIATE.amazonTag` = `cardsideamazo-20`, used for card-care links (`careQuery`: sleeves + toploaders, or magnetic holders for cards $50+) on the result screen and binder pages on the stack screen, US region only; Amazon requires the sentence "As an Amazon Associate I earn from qualifying purchases." on the site (home footer, `#affNote`, stack screen, privacy page): keep it. Privacy page: `privacy.html`.
- Ads were discussed as a later step.
