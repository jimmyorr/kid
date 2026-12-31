# King of Cowneck

King of Cowneck is a browser game of shifting loyalties for 2–3 players against bots or humans. The rules are an
original implementation of a classic eight-region area-influence design. Maps are
pluggable data — led by Cowneck (Port Washington), alongside Long Island (traced from the art in
[jimmyorr/kid-li](https://github.com/jimmyorr/kid-li)), Manhattan, Jersey, Britain, Japan, Ireland, Italy, and Iberia.

## Running it

```sh
npm install
npm run dev      # http://localhost:5173
npm test         # unit tests
npm run e2e      # browser tests (first time: npx playwright install chromium)
npm run build    # static site in dist/ (works from any path, e.g. GitHub Pages)
```

Bot-vs-bot tournaments, useful when tuning bots:

```sh
npm run sim -- 40 normal easy          # games, level A, level B
npm run sim -- 16 hard normal 1500     # last arg: Hard's thinking time in ms
```

Levels are `easy`, `normal`, `hard`, plus `random` and `passive` for testing.

## How it's organized

| Path | What it is |
|---|---|
| `src/engine/` | Rules engine. Pure functions over a `GameState`, with no DOM. `legalMoves` and `applyMove` are the whole API. |
| `src/maps/` | Map data. Each map lists its regions (name, SVG shape), borders, a home region for each faction, and the off-board space where unrest piles up. Credit every data source in `public/credits.html`, and use only data that allows redistribution (not GADM). |
| `src/terms.ts` | All player-facing vocabulary (card names, piece names, title) in one place. |
| `src/bots/` | Bots. Easy and Normal are one-step greedy players over a board evaluation. Hard is a Monte Carlo tree search. Bots run in a Web Worker. |
| `src/ui/` | Plain TypeScript and SVG front end. No framework. `app.ts` handles input and game flow, `state.ts` defines the UI state, `selection.ts` decides what can be tapped, and the `*View.ts`, `panels.ts` and `dialogs.ts` files draw it. |
| `e2e/` | Browser tests (Playwright), including online rooms run against the real room code in memory. |

### Adding a map

Write a `MapDef` in `src/maps/<name>.ts` and add it to `MAPS` in `src/maps/index.ts`.
The factions (Red, Blue and Yellow) are the same on every map and live in
`src/maps/factions.ts`: a map only picks their homes, with
`factionsWithHomes([redHome, blueHome, yellowHome])`.

Region colors come from a palette in `src/maps/palettes.ts`: Vintage (the default), plus
Pastel, Bold (lightened) and Accessible, all from
[jimmyorr/counters](https://github.com/jimmyorr/counters). The in-app picker is hidden for
now (`SHOW_PALETTE_SETTING` in `src/ui/dialogs.ts`), so everyone sees Vintage. Each home always takes the
palette's color in its faction's family, and a map's `otherRegions` lists its other
five regions in the order they take the remaining colors (roughly green, purple,
warm, then two more), so pick that order to keep look-alike colors apart.
`validateMap` (run by the tests) checks that borders name real regions, that the map
is connected, and that each of the three factions has its own home region.

## Multiplayer (Cloudflare Durable Objects)

Pass & Play works locally out of the box (pick **Pass & play** on the start screen). Online rooms across devices go through the Cloudflare Worker in `worker/`, which keeps each room in a Durable Object. The site connects to the production Worker URL baked into `src/mp/client.ts`; to point a build at your own Worker, set `VITE_MP_URL=https://kid-mp.<your-subdomain>.workers.dev` when you run `npm run build`.

Deploy the Worker by hand with:

```sh
cd worker && npx wrangler deploy
```

Or let CI do it: `.github/workflows/deploy-worker.yml` deploys the Worker automatically once a `CLOUDFLARE_API_TOKEN` repository secret is set (add `CLOUDFLARE_ACCOUNT_ID` too if the token can see more than one account).

## iOS app (Capacitor)

`ios/` wraps the built site as an iPhone and iPad app, so solo games work with no connection. `src/ui/native.ts` holds what differs inside the app.

```sh
npm run ios        # build, copy into the app, open Xcode (needs a Mac)
```

To ship, run the **Release** workflow on `main` (`.github/workflows/release.yml`). It tests, bumps the version, tags it and uploads to TestFlight; pick **Submit for store review** to send it to Apple as well. If `RELEASE_NOTES.md` has no `## x.y.z` entry for the new version, Gemini writes one. One-time setup, on a Mac with the GitHub CLI signed in: `bash scripts/setup-release-secrets.sh`.

## Analytics

`src/ui/analytics.ts` counts games started and finished, online rooms, setting changes and rules opens. The website sends them to Google Analytics, only from its live address. The app sends the same events through Firebase Analytics, set up by `ios/App/App/GoogleService-Info.plist` (Firebase project `king-of-cowneck`). Names and room codes are never sent, and the app is built without Apple's advertising ID.

## Status

Playable with 2 or 3 players (bots, local Pass & Play, or online rooms via Cloudflare Durable Objects), 9 maps, cartographic SVG rendering + Schematic mode, synthesized Web Audio SFX, offline PWA support, and URL anchor prepopulation (e.g. `#manhattan`, `#japan&bots=hard,hard`).

The **Advanced** setup toggle (`#advanced=on`) plays the 2nd-edition advanced game: each player swaps their 3 Rally cards for 3 of 12 secret Advanced cards (`src/engine/advanced.ts`). Bots never see rival hands: they plan against a random guess of the unseen cards. Online rooms offer it too, though every client still receives every hand ([#15](https://github.com/jimmyorr/king/issues/15)).
