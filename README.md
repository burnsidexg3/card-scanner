# Cardside

**Value Finding Card Scanner**

Scan a Pokémon card with your phone's camera and see its current market price.

- Live camera with a card-shaped guide box. Scanning starts automatically once the card's number and name are readable.
- Text is read on your phone with Tesseract.js, which is free and keeps your photos private.
- Prices come from two free sources, pokemontcg.io and TCGdex, which cover TCGplayer (USD) and Cardmarket (EUR). If one source is down or has no price for a card, the other fills in. The app also links to TCGplayer, eBay sold listings, PriceCharting and Cardmarket so you can check recent sales.
- Prices are shown for your region only. It's picked from your browser language (Europe: Cardmarket in EUR; everywhere else: TCGplayer in USD), and you can switch it at the top of the home screen.
- Cards with several printings (for example Base Set Unlimited and Shadowless) show each printing's own price.
- Your collection is saved in your phone's browser. Set each card's condition and quantity (value is an estimate: Near Mint price × a condition factor × quantity), download it as a **CSV** for a spreadsheet, and use **Copy backup** now and then to keep a copy.
- After the first visit the app opens offline (prices still need a connection).
- You can add it to your home screen, and it opens like an app.
- Night mode follows your phone's light/dark setting. Tap the moon (or sun) button at the top to choose one yourself; it's remembered.

There's no server, no account and no API key. It's a plain static website.

## Put it online for free

The camera only works on a secure (https) site. All three options below are free and give you one.

### Option A: Netlify Drop (easiest, needs a computer)
1. Unzip `card-scanner.zip`.
2. Go to https://app.netlify.com/drop.
3. Drag the unzipped `card-scanner` folder onto the page.
4. You'll get a link like `https://something-random.netlify.app`. Create a free account to keep it permanently, and rename it under *Site settings → Change site name*.

### Option B: GitHub Pages (works from a phone)
1. Create a free account at https://github.com and make a new **public** repository, for example `card-scanner`.
2. Tap **Add file → Upload files** and upload every file from the unzipped folder: `index.html`, `app.js`, `style.css`, `manifest.webmanifest` and the three `.png` icons. On an iPhone, open the zip in the Files app to unzip it first.
3. In the repo, go to **Settings → Pages**. Under *Branch* choose `main` and `/ (root)`, then save.
4. After a minute or two, the site is live at `https://YOUR-USERNAME.github.io/card-scanner/`.

### Option C: Cloudflare Pages
Go to https://pages.cloudflare.com, then *Create a project → Direct upload*, and upload the folder.

## Install it on your phone
- **iPhone (Safari):** open the link, tap Share, then **Add to Home Screen**.
- **Android (Chrome):** open the link, tap ⋮, then **Add to Home screen** or **Install app**.

Allow camera access the first time you scan.

## Scanning tips
- Use good, even light. Tilt the card slightly if there's glare, or turn on the flashlight button (Android Chrome).
- Fill the guide box with the card. The small number at the bottom (like `199/165`) has to be sharp.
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
- pokemontcg.io allows about 1,000 lookups a day per network without a key, which is plenty for personal use.
- Japanese and other non-English cards aren't scanned yet.
- Prices are estimates. Check recent sales before buying or selling.

## Tests

The text-parsing, price-merging and collection helpers have unit tests. With Node 18 or newer installed:

```
node --test tests/app.test.js
```
