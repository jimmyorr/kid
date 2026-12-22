import { ADVANCED_DECK, isAdvancedKind } from '../engine/advanced';
import { applyMove, cloneState, legalMoves, summonMoves } from '../engine/game';
import { shuffle } from '../engine/rng';
import type { BotLevel, GameState, Move, Pick } from '../engine/types';
import { utilities, valueFor } from './eval';

const QUIET = { trusted: true, quiet: true };

function score(s: GameState, player: number, hold = 0): number {
  return valueFor(s, player) + hold * s.players[player].hand.length;
}

/**
 * Fast zero-allocation best summon evaluation on a freshly cloned post-act state.
 * Temporarily applies each candidate summon in place and restores it so greedy
 * lookahead and PUCT expansion avoid cloning the state ~18x per act move.
 */
function bestSummonFast(after: GameState, player: number, hold = 0): { pick: Pick | null; value: number } {
  let best = -Infinity;
  let bestPick: Pick | null = null;
  const court = after.players[player].court;
  for (let r = 0; r < after.regions.length; r++) {
    const reg = after.regions[r];
    if (reg.marker !== null) continue;
    for (let f = 0; f < 3; f++) {
      if (!reg.followers[f]) continue;
      reg.followers[f]--;
      court[f]++;
      const v = score(after, player, hold);
      reg.followers[f]++;
      court[f]--;
      if (v > best) {
        best = v;
        bestPick = { region: r, faction: f };
      }
    }
  }
  return bestPick ? { pick: bestPick, value: best } : { pick: null, value: score(after, player, hold) };
}

/** Every legal move with a one-step lookahead score (act moves include the best follow-up summon). */
export function scoredMoves(s: GameState, hold = 0): { move: Move; value: number }[] {
  const me = s.current;
  if (s.phase === 'summon') return summonMoves(s).map((m) => ({ move: m, value: score(applyMove(s, m, QUIET), me, hold) }));
  return legalMoves(s).map((m) => {
    const after = applyMove(s, m, QUIET);
    const value = after.phase === 'summon' && after.current === me ? bestSummonFast(after, me, hold).value : score(after, me, hold);
    return { move: m, value };
  });
}

export function greedyMove(s: GameState, noise = 0, hold = 0, rng = Math.random): Move {
  let best: Move = { kind: 'pass' };
  let bestValue = -Infinity;
  for (const x of scoredMoves(s, hold)) {
    const v = x.value + noise * (rng() - 0.5);
    if (v > bestValue) (bestValue = v), (best = x.move);
  }
  return best;
}

// ---------------------------------------------------------------- Atomic-turn PUCT search

interface PuctEdge {
  /** Move to play if this edge is chosen at the root. */
  move: Move;
  /** Complete post-turn state (phase === 'act' or 'over') so leaf eval never sees half-turns. */
  nextState: GameState;
  prior: number;
  child: PuctNode | null;
}

interface PuctNode {
  state: GameState;
  edges: PuctEdge[] | null;
  visits: number;
  /** Total utility per player. */
  reward: number[];
}

function newPuctNode(state: GameState): PuctNode {
  return { state, edges: null, visits: 0, reward: state.players.map(() => 0) };
}

function softmax(xs: number[], temp: number): number[] {
  const m = Math.max(...xs);
  const e = xs.map((x) => Math.exp((x - m) / temp));
  const z = e.reduce((a, b) => a + b, 0);
  return e.map((x) => x / z);
}

const ROOT_BRANCH = 12;
const INNER_BRANCH = 7;
const C_PUCT = 0.85;
const MAX_ITERS = 8000;

function expandPuct(node: PuctNode, maxBranch: number): PuctEdge[] {
  const s = node.state;
  if (s.phase === 'over') return [];
  const me = s.current;

  if (s.phase === 'summon') {
    const scored = summonMoves(s).map((m) => {
      const next = applyMove(s, m, QUIET);
      return { move: m, nextState: next, value: valueFor(next, me) };
    });
    scored.sort((a, b) => b.value - a.value);
    const top = scored.slice(0, maxBranch);
    const priors = softmax(
      top.map((x) => x.value),
      0.15,
    );
    return top.map((x, i) => ({ move: x.move, nextState: x.nextState, prior: priors[i], child: null }));
  }

  // Bundle each card play with its best follow-up summon so every tree edge is a full turn.
  const scored: { move: Move; after: GameState; pick: Pick | null; hasSummon: boolean; value: number; kindKey: string }[] = [];
  for (const m of legalMoves(s)) {
    const after = applyMove(s, m, QUIET);
    let pick: Pick | null = null;
    let hasSummon = false;
    let value: number;
    if (after.phase === 'summon' && after.current === me) {
      const bs = bestSummonFast(after, me);
      pick = bs.pick;
      hasSummon = true;
      value = bs.value;
    } else {
      value = valueFor(after, me);
    }
    const kindKey =
      m.kind === 'rally' ? `rally-${s.players[me].hand[m.card]?.faction}` : m.kind === 'mimic' ? `mimic-${m.from}-${m.move?.kind}` : m.kind;
    scored.push({ move: m, after, pick, hasSummon, value, kindKey });
  }
  scored.sort((a, b) => b.value - a.value);

  // Keep the top overall moves plus at least the best move of each distinct card kind and pass.
  const chosen: typeof scored = [];
  const seen = new Set<string>();
  for (const x of scored) {
    if (chosen.length < maxBranch) {
      chosen.push(x);
      seen.add(x.kindKey);
    } else if (!seen.has(x.kindKey)) {
      seen.add(x.kindKey);
      chosen.push(x);
    }
  }
  const priors = softmax(
    chosen.map((x) => x.value),
    0.18,
  );
  return chosen.map((x, i) => ({
    move: x.move,
    nextState: x.hasSummon ? applyMove(x.after, { kind: 'summon', pick: x.pick }, QUIET) : x.after,
    prior: priors[i],
    child: null,
  }));
}

/**
 * Tree search for the Hard bot. Stops at `budgetMs` or `maxIters` simulated turns, whichever comes first.
 * Deployed Cloudflare Workers freeze the clock while code runs, so there only `maxIters` can stop the search.
 */
export function mctsMove(root: GameState, budgetMs: number, maxIters = MAX_ITERS): Move {
  const start = Date.now();
  const tree = newPuctNode(root);
  tree.edges = expandPuct(tree, ROOT_BRANCH);
  if (tree.edges.length <= 1) return tree.edges[0]?.move ?? { kind: 'pass' };

  let iterations = 0;
  while ((Date.now() - start < budgetMs && iterations < maxIters) || iterations < 8) {
    iterations++;
    const path: PuctNode[] = [tree];
    let node = tree;
    let expandedLeaf: PuctNode | null = null;

    while (!node.state.end) {
      if (!node.edges) node.edges = expandPuct(node, INNER_BRANCH);
      if (!node.edges.length) break;

      const mover = node.state.current;
      const sqrtN = Math.sqrt(node.visits + 1);
      const fpu = node.visits > 0 ? node.reward[mover] / node.visits - 0.05 : 1 / node.state.players.length;

      let bestScore = -Infinity;
      let bestEdge = node.edges[0];
      for (const e of node.edges) {
        const q = e.child && e.child.visits > 0 ? e.child.reward[mover] / e.child.visits : fpu;
        const n = e.child ? e.child.visits : 0;
        const sc = q + C_PUCT * e.prior * (sqrtN / (1 + n));
        if (sc > bestScore) {
          bestScore = sc;
          bestEdge = e;
        }
      }

      if (!bestEdge.child) {
        const child = newPuctNode(bestEdge.nextState);
        bestEdge.child = child;
        path.push(child);
        expandedLeaf = child;
        break;
      }
      node = bestEdge.child;
      path.push(node);
    }

    const leaf = expandedLeaf ?? node;
    const r = utilities(leaf.state);
    for (const n of path) {
      n.visits++;
      for (let i = 0; i < r.length; i++) n.reward[i] += r[i];
    }
  }

  let bestEdge = tree.edges[0];
  let bestVisits = -1;
  for (const e of tree.edges) {
    const v = e.child?.visits ?? 0;
    if (v > bestVisits) (bestVisits = v), (bestEdge = e);
  }
  return bestEdge.move;
}

export const EASY = { noise: 0.28, hold: -0.06 };
export const NORMAL = { noise: 0.03 };

export const BOT_LEVELS: { id: BotLevel; label: string }[] = [
  { id: 'easy', label: 'Easy' },
  { id: 'normal', label: 'Normal' },
  { id: 'hard', label: 'Hard' },
];

/**
 * In the Advanced variant other players' Advanced cards are secret. Bots must not peek, so they
 * plan against a guess: each rival's unknown cards are redrawn from the cards this bot hasn't
 * seen (not in its own hand and not yet played by anyone).
 */
export function determinize(s: GameState, rng = Math.random): GameState {
  if (!s.advanced) return s;
  const me = s.current;
  const seen = [...s.players[me].hand, ...s.players.flatMap((p) => p.played ?? [])].filter((c) => isAdvancedKind(c.kind));
  const pool = ADVANCED_DECK.filter((c) => !seen.some((x) => x.kind === c.kind));
  shuffle(pool, rng);
  const out = cloneState(s, false);
  out.players.forEach((p, i) => {
    if (i === me) return;
    p.hand = p.hand.map((c) => (isAdvancedKind(c.kind) ? { ...(pool.pop() ?? c) } : c));
  });
  return out;
}

export function chooseMove(s0: GameState, level: BotLevel): Move {
  // Moves only reference the bot's own hand, so a move chosen on the guessed state is legal in the real one.
  const s = determinize(s0);
  switch (level) {
    case 'easy':
      return greedyMove(s, EASY.noise, EASY.hold);
    case 'normal':
      return greedyMove(s, NORMAL.noise);
    case 'hard':
      return mctsMove(s, 750);
  }
}
