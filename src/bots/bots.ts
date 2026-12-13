import { applyMove, legalMoves, movesForCard, summonMoves } from '../engine/game';
import type { BotLevel, GameState, Move } from '../engine/types';
import { utilities, valueFor } from './eval';

const QUIET = { trusted: true, quiet: true };

/**
 * Worth of holding one unplayed card. Cards are a limited resource, so this stops
 * bots burning them early; 0.3 tested best in bot-vs-bot games.
 */
const CARD_HOLD_VALUE = 0.3;

function score(s: GameState, player: number, hold = CARD_HOLD_VALUE): number {
  return valueFor(s, player) + hold * s.players[player].hand.length;
}

function bestSummon(s: GameState, player: number, hold: number): { move: Move; value: number } {
  let best: { move: Move; value: number } | null = null;
  for (const m of summonMoves(s)) {
    const v = score(applyMove(s, m, QUIET), player, hold);
    if (!best || v > best.value) best = { move: m, value: v };
  }
  return best!;
}

/** Every legal move with a one-step lookahead score (act moves include the best follow-up summon). */
export function scoredMoves(s: GameState, hold = CARD_HOLD_VALUE): { move: Move; value: number }[] {
  const me = s.current;
  if (s.phase === 'summon') return summonMoves(s).map((m) => ({ move: m, value: score(applyMove(s, m, QUIET), me, hold) }));
  return legalMoves(s).map((m) => {
    const after = applyMove(s, m, QUIET);
    const value = after.phase === 'summon' && after.current === me ? bestSummon(after, me, hold).value : score(after, me, hold);
    return { move: m, value };
  });
}

/** Cheap ranking without the summon lookahead, for pruning search. */
function quickScored(s: GameState): { move: Move; value: number }[] {
  const me = s.current;
  return legalMoves(s).map((m) => ({ move: m, value: score(applyMove(s, m, QUIET), me) }));
}

export function greedyMove(s: GameState, noise = 0, hold = CARD_HOLD_VALUE, rng = Math.random): Move {
  let best: Move = { kind: 'pass' };
  let bestValue = -Infinity;
  for (const x of scoredMoves(s, hold)) {
    const v = x.value + noise * (rng() - 0.5);
    if (v > bestValue) (bestValue = v), (best = x.move);
  }
  return best;
}

// ---------------------------------------------------------------- Monte Carlo tree search

interface Node {
  state: GameState;
  moves: Move[] | null;
  children: (Node | null)[];
  visits: number;
  /** Total reward per player. */
  reward: number[];
}

function newNode(state: GameState): Node {
  return { state, moves: null, children: [], visits: 0, reward: state.players.map(() => 0) };
}

const TOP_ACT = 10;
const TOP_SUMMON = 8;

function candidateMoves(s: GameState): Move[] {
  if (s.phase === 'over') return [];
  const ranked = quickScored(s).sort((a, b) => b.value - a.value);
  const keep = ranked.slice(0, s.phase === 'summon' ? TOP_SUMMON : TOP_ACT).map((x) => x.move);
  if (s.phase === 'act' && !keep.some((m) => m.kind === 'pass')) keep.push({ kind: 'pass' });
  return keep;
}

function randomMove(s: GameState, rng: () => number): Move {
  if (s.phase === 'summon') {
    const ms = summonMoves(s);
    return ms[Math.floor(rng() * ms.length)];
  }
  const hand = s.players[s.current].hand;
  if (!hand.length || rng() < 0.35) return { kind: 'pass' };
  const ms = movesForCard(s, Math.floor(rng() * hand.length));
  return ms[Math.floor(rng() * ms.length)];
}

const ROLLOUT_DEPTH = 12;
const ROLLOUT_SAMPLES = 6;

/** Rollout policy: best of a few random moves by the greedy score (always considering a pass). */
function rolloutMove(s: GameState, rng: () => number): Move {
  const me = s.current;
  const options: Move[] = s.phase === 'act' ? [{ kind: 'pass' }] : [];
  for (let i = 0; i < ROLLOUT_SAMPLES; i++) options.push(randomMove(s, rng));
  let best = options[0];
  let bestValue = -Infinity;
  for (const m of options) {
    const v = score(applyMove(s, m, QUIET), me);
    if (v > bestValue) (bestValue = v), (best = m);
  }
  return best;
}

function rollout(s: GameState, rng: () => number): number[] {
  let st = s;
  for (let i = 0; i < ROLLOUT_DEPTH && !st.end; i++) st = applyMove(st, rolloutMove(st, rng), QUIET);
  return utilities(st);
}

export function mctsMove(root: GameState, budgetMs: number, rng = Math.random): Move {
  const start = Date.now();
  const tree = newNode(root);
  tree.moves = candidateMoves(root);
  if (tree.moves.length === 1) return tree.moves[0];
  tree.children = tree.moves.map(() => null);
  const C = 0.7;
  let iterations = 0;
  while (Date.now() - start < budgetMs || iterations < 30) {
    iterations++;
    const path: Node[] = [tree];
    let node = tree;
    // Select / expand.
    while (!node.state.end) {
      if (!node.moves) {
        node.moves = candidateMoves(node.state);
        node.children = node.moves.map(() => null);
      }
      const unvisited = node.children.findIndex((c) => c === null);
      if (unvisited >= 0) {
        const child = newNode(applyMove(node.state, node.moves[unvisited], QUIET));
        node.children[unvisited] = child;
        path.push(child);
        node = child;
        break;
      }
      const mover = node.state.current;
      let best = -Infinity;
      let pick = node.children[0]!;
      for (const c of node.children) {
        const v = c!.reward[mover] / c!.visits + C * Math.sqrt(Math.log(node.visits) / c!.visits);
        if (v > best) (best = v), (pick = c!);
      }
      node = pick;
      path.push(node);
    }
    const r = rollout(node.state, rng);
    for (const n of path) {
      n.visits++;
      for (let i = 0; i < r.length; i++) n.reward[i] += r[i];
    }
  }
  let bestIdx = 0;
  tree.children.forEach((c, i) => {
    if (c && c.visits > (tree.children[bestIdx]?.visits ?? -1)) bestIdx = i;
  });
  return tree.moves[bestIdx];
}

export const EASY = { noise: 0.3, hold: 0.05 };
export const NORMAL = { noise: 0.04 };

export const BOT_LEVELS: { id: BotLevel; label: string }[] = [
  { id: 'easy', label: 'Easy' },
  { id: 'normal', label: 'Normal' },
  { id: 'hard', label: 'Hard' },
];

export function chooseMove(s: GameState, level: BotLevel): Move {
  switch (level) {
    case 'easy':
      return greedyMove(s, EASY.noise, EASY.hold);
    case 'normal':
      return greedyMove(s, NORMAL.noise);
    case 'hard':
      return mctsMove(s, 1500);
  }
}
