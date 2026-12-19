// Bot-vs-bot tournament: npm run sim -- <games> <levelA> <levelB> [hardMs]
// Set ADV=1 to play the Advanced variant (bots plan against guessed rival hands).
import { applyMove, createGame } from '../src/engine/game';
import type { BotLevel } from '../src/engine/types';
import { EASY, NORMAL, determinize, greedyMove, mctsMove } from '../src/bots/bots';
import { legalMoves } from '../src/engine/game';
import { longIsland } from '../src/maps/longIsland';

const advanced = process.env.ADV === '1';
const [games = '20', a = 'normal', b = 'easy', ms = '200'] = process.argv.slice(2);
const pick = (lvl: string) => (s: Parameters<typeof greedyMove>[0]) =>
  lvl === 'passive'
    ? (Math.random() < 0.4 && s.phase === 'act' ? ({ kind: 'pass' } as const) : (() => { const m = legalMoves(s); return m[Math.floor(Math.random() * m.length)]; })())
    : lvl === 'random'
    ? (() => {
        const m = legalMoves(s);
        return m[Math.floor(Math.random() * m.length)];
      })()
    : lvl === 'hard'
      ? mctsMove(s, Number(ms))
      : lvl === 'easy'
        ? greedyMove(s, EASY.noise, EASY.hold)
        : greedyMove(s, NORMAL.noise);
const wins = [0, 0];
const ends: Record<string, number> = {};
let moveTime = [0, 0], moves = [0, 0];
for (let g = 0; g < Number(games); g++) {
  const swap = g % 2; // alternate seats
  const levels = swap ? [b, a] : [a, b];
  let s = createGame(longIsland, { players: levels.map((l, i) => ({ name: `${l}${i}`, bot: l as BotLevel })), seed: 1000 + g, startPlayer: 0, advanced });
  while (!s.end) {
    const who = s.current;
    const t = Date.now();
    const m = pick(levels[who])(determinize(s));
    const side = (who + swap) % 2; moveTime[side] += Date.now() - t; moves[side]++;
    s = applyMove(s, m, { trusted: true, quiet: true });
  }
  for (const w of s.end.winners) wins[(w + swap) % 2] += 1 / s.end.winners.length;
  ends[s.end.kind] = (ends[s.end.kind] ?? 0) + 1;
}
console.log(`${a}: ${wins[0]}  ${b}: ${wins[1]}  ends:`, ends, 'avg ms/move', moveTime.map((t, i) => Math.round(t / moves[i])));
