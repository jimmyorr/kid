# King of Cowneck

King of Cowneck (repo: `kid`) is a browser game of shifting loyalties for 2–3 players against bots or humans. The rules are an
original implementation of a classic eight-region area-influence design. Maps are
pluggable data — led by Cowneck (Port Washington), alongside Long Island (traced from the art in
[jimmyorr/kid-li](https://github.com/jimmyorr/kid-li)), Manhattan, New Jersey, Great Britain, Japan, Ireland, Italy, and The Castle (an invented map).

## Running it

```sh
npm install
npm run dev      # http://localhost:5173
npm test         # rules engine tests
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
| `src/maps/` | Map data. Each map lists its regions (name, SVG shape), borders, a home region for each faction, and the off-board space where unrest piles up. |
| `src/terms.ts` | All player-facing vocabulary (card names, piece names, title) in one place. |
| `src/bots/` | Bots. Easy and Normal are one-step greedy players over a board evaluation. Hard is a Monte Carlo tree search. Bots run in a Web Worker. |
| `src/ui/` | Plain TypeScript and SVG front end. No framework. |

### Adding a map

Write a `MapDef` in `src/maps/<name>.ts` and add it to `MAPS` in `src/maps/index.ts`.
The factions (Red, Blue and Yellow) are the same on every map and live in
`src/maps/factions.ts`: a map only picks their homes, with
`factionsWithHomes([redHome, blueHome, yellowHome])`.

Region colors come from the palette picked on the setup screen (`src/maps/palettes.ts`:
Pastel (the default), Bold (lightened), Vintage and Accessible, from
[jimmyorr/counters](https://github.com/jimmyorr/counters)). Each home always takes the
palette's color in its faction's family, and a map's `otherRegions` lists its other
five regions in the order they take the remaining colors (roughly green, purple,
warm, then two more), so pick that order to keep look-alike colors apart.
`validateMap` (run by the tests) checks that borders name real regions, that the map
is connected, and that each of the three factions has its own home region.

## Multiplayer (Cloudflare Durable Objects)

Pass & Play works locally out of the box (set any opponent to **Human**). For online rooms across devices, deploy the Cloudflare Worker in `worker/`:

```sh
cd worker && npx wrangler deploy
```

Then either build the static site with `VITE_MP_URL=https://kid-mp.<your-subdomain>.workers.dev` or paste the deployed Worker URL in **Settings → Multiplayer server**.

## Status

Playable with 2 or 3 players (bots, local Pass & Play, or online rooms via Cloudflare Durable Objects), 9 maps, cartographic SVG rendering + Schematic mode, synthesized Web Audio SFX, offline PWA support, and URL anchor prepopulation (e.g. `#manhattan`, `#japan&bots=hard,hard`).
