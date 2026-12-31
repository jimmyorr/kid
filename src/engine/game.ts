import { TERMS } from '../terms';
import { ADVANCED_DECK, ADVANCED_HAND_SIZE, applyOps, isOpsKind, isPlayable, opsMoves, scoringCourt, wildcardFaction, wildcardHolder } from './advanced';
import { makeRng, shuffle } from './rng';
import type {
  Card,
  CardMove,
  Counts,
  GameEnd,
  GameOptions,
  GameState,
  LogEvent,
  MapDef,
  Move,
  Op,
  OpsMove,
  Pick,
  PlayerState,
  SwapRecord,
} from './types';

export const FOLLOWERS_PER_FACTION = 18;
export const FOLLOWERS_REMOVED_2P = 2;
export const START_PER_REGION = 4;
export const HOME_START = 2;
export const START_COURT = 2;
export const UNREST_LIMIT = 3;

// ---------------------------------------------------------------- map checks

export function validateMap(map: MapDef): string[] {
  const errors: string[] = [];
  const ids = new Set(map.regions.map((r) => r.id));
  if (ids.size !== map.regions.length) errors.push('duplicate region ids');
  if (map.factions.length !== 3) errors.push('a map needs exactly 3 factions');
  for (const [a, b] of map.borders) {
    if (!ids.has(a) || !ids.has(b)) errors.push(`border ${a}-${b} names an unknown region`);
    if (a === b) errors.push(`region ${a} borders itself`);
  }
  for (const { between: [a, b] } of map.seaLanes ?? [])
    if (!map.borders.some(([x, y]) => (x === a && y === b) || (x === b && y === a))) errors.push(`sea lane ${a}-${b} is not a border`);
  const homes = new Set<string>();
  for (const f of map.factions) {
    if (!ids.has(f.home)) errors.push(`faction ${f.id} has unknown home ${f.home}`);
    if (homes.has(f.home)) errors.push(`two factions share home ${f.home}`);
    homes.add(f.home);
  }
  const others = map.regions.filter((r) => !homes.has(r.id)).map((r) => r.id);
  if (others.length > 5) errors.push('palettes color at most 5 non-home regions');
  if (map.otherRegions.length !== others.length || new Set(map.otherRegions).size !== others.length || others.some((id) => !map.otherRegions.includes(id)))
    errors.push('otherRegions must list every non-home region exactly once');
  // Connectivity check.
  if (map.regions.length) {
    const adj = buildAdjacency(map);
    const seen = new Set([0]);
    const stack = [0];
    while (stack.length) for (const n of adj[stack.pop()!]) if (!seen.has(n)) seen.add(n), stack.push(n);
    if (seen.size !== map.regions.length) errors.push('map is not connected');
  }
  return errors;
}

export function buildAdjacency(map: MapDef): number[][] {
  const index = new Map(map.regions.map((r, i) => [r.id, i]));
  const adj: number[][] = map.regions.map(() => []);
  for (const [a, b] of map.borders) {
    const i = index.get(a)!;
    const j = index.get(b)!;
    if (!adj[i].includes(j)) adj[i].push(j);
    if (!adj[j].includes(i)) adj[j].push(i);
  }
  return adj;
}

// ---------------------------------------------------------------- setup

/** The Advanced variant's hand: the base hand without its Rally cards, plus the dealt Advanced cards. */
export function advancedHand(dealt: Card[]): Card[] {
  return [...startingHand().filter((c) => c.kind !== 'rally'), ...dealt];
}

export function startingHand(): Card[] {
  return [
    { kind: 'rally', faction: 0 },
    { kind: 'rally', faction: 1 },
    { kind: 'rally', faction: 2 },
    { kind: 'gather' },
    { kind: 'gather' },
    { kind: 'bargain' },
    { kind: 'shift' },
    { kind: 'scheme' },
  ];
}

function drawRandom(supply: Counts, rng: () => number): number {
  const total = supply[0] + supply[1] + supply[2];
  let x = Math.floor(rng() * total);
  for (let f = 0; f < 3; f++) {
    if (x < supply[f]) return f;
    x -= supply[f];
  }
  throw new Error('supply empty');
}

export function createGame(map: MapDef, opts: GameOptions): GameState {
  const errors = validateMap(map);
  if (errors.length) throw new Error(`Bad map ${map.id}: ${errors.join('; ')}`);
  const n = opts.players.length;
  if (n < 2 || n > 3) throw new Error('2 or 3 players supported');
  const rng = makeRng(opts.seed ?? Math.floor(Math.random() * 2 ** 32));
  const per = FOLLOWERS_PER_FACTION - (n === 2 ? FOLLOWERS_REMOVED_2P : 0);
  const supply: Counts = [per, per, per];
  const regions = map.regions.map(() => ({ followers: [0, 0, 0] as Counts, marker: null }));
  const regionIndex = new Map(map.regions.map((r, i) => [r.id, i]));

  map.factions.forEach((f, fi) => {
    const r = regionIndex.get(f.home)!;
    regions[r].followers[fi] += HOME_START;
    supply[fi] -= HOME_START;
  });
  for (const region of regions) {
    while (region.followers[0] + region.followers[1] + region.followers[2] < START_PER_REGION) {
      const f = drawRandom(supply, rng);
      supply[f]--;
      region.followers[f]++;
    }
  }
  const deck = opts.advanced ? shuffle(ADVANCED_DECK.map((c) => ({ ...c })), rng) : [];
  const players: PlayerState[] = opts.players.map((p, pi) => {
    const court: Counts = [0, 0, 0];
    for (let i = 0; i < START_COURT; i++) {
      const f = drawRandom(supply, rng);
      supply[f]--;
      court[f]++;
    }
    return {
      name: p.name,
      bot: p.bot,
      hand: opts.advanced ? advancedHand(deck.slice(pi * ADVANCED_HAND_SIZE, (pi + 1) * ADVANCED_HAND_SIZE)) : startingHand(),
      court,
      lastPlayedSeq: -1,
      played: [],
    };
  });
  const order = shuffle(
    map.regions.map((_, i) => i),
    rng,
  ).map((region) => ({ region, resolved: false, sealed: false }));
  const start = opts.startPlayer ?? Math.floor(rng() * n);
  const state: GameState = {
    map,
    adj: buildAdjacency(map),
    regions,
    supply,
    order,
    unrest: 0,
    players,
    current: start,
    phase: 'act',
    consecutivePasses: 0,
    seq: 0,
    lastSwap: null,
    showdowns: [],
    end: null,
    log: [`First turn: ${players[start].name}.`],
    events: [{ kind: 'start', player: start }],
  };
  if (opts.advanced) state.advanced = true;
  return state;
}

// ---------------------------------------------------------------- helpers

export function cloneState(s: GameState, keepLog = true): GameState {
  return {
    map: s.map,
    adj: s.adj,
    regions: s.regions.map((r) => ({ followers: [...r.followers] as Counts, marker: r.marker })),
    supply: [...s.supply] as Counts,
    order: s.order.map((o) => ({ ...o })),
    unrest: s.unrest,
    players: s.players.map((p) => ({ ...p, hand: p.hand.slice(), court: [...p.court] as Counts, ...(p.played ? { played: p.played.slice() } : {}) })),
    current: s.current,
    phase: s.phase,
    consecutivePasses: s.consecutivePasses,
    seq: s.seq,
    lastSwap: s.lastSwap,
    showdowns: s.showdowns.slice(),
    end: s.end,
    log: keepLog ? s.log.slice() : [],
    events: keepLog ? (s.events ? s.events.slice() : undefined) : [],
    ...(s.advanced ? { advanced: true } : {}),
  };
}

export const isOpen = (s: GameState, r: number) => s.regions[r].marker === null;
export const total = (c: Counts) => c[0] + c[1] + c[2];
export const regionName = (s: GameState, r: number) => s.map.regions[r].name;
export const factionName = (s: GameState, f: number) => s.map.factions[f].name;

// Log grammar: a player named "You" (the default human name) reads in the second person.
const isYou = (name: string) => name === 'You';
/** The verb form for a player: `verb('You', 'plays', 'play')` is "play", otherwise "plays". */
export const verb = (name: string, third: string, base: string) => (isYou(name) ? base : third);
/** "your" for You, "their" for everyone else. */
export const poss = (name: string) => (isYou(name) ? 'your' : 'their');

export function cardLabel(s: GameState, c: Card): string {
  return c.kind === 'rally' ? TERMS.cards.rally(factionName(s, c.faction!)) : TERMS.cards[c.kind];
}

/** Whether a player still holds a card they can play (Wildcard never counts). */
export const hasPlayable = (p: PlayerState) => p.hand.some(isPlayable);

/** The card on top of a player's discard pile, or null. */
export const topDiscard = (p: PlayerState): Card | null => p.played?.[p.played.length - 1] ?? null;

/** Index of the next unresolved slot in the showdown order, or -1. */
export function nextSlot(s: GameState): number {
  return s.order.findIndex((o) => !o.resolved);
}

/** Open regions a rally for faction f may target. */
export function rallyTargets(s: GameState, f: number): number[] {
  const home = s.map.regions.findIndex((r) => r.id === s.map.factions[f].home);
  const anchors = new Set<number>();
  s.regions.forEach((r, i) => r.marker === f && anchors.add(i));
  if (isOpen(s, home)) anchors.add(home);
  const out: number[] = [];
  for (let r = 0; r < s.regions.length; r++) {
    if (!isOpen(s, r)) continue;
    if (s.adj[r].some((n) => anchors.has(n))) out.push(r);
  }
  return out;
}

function swapKey(sides: { region: number; out: number[] }[]): string {
  return sides
    .map((x) => `${x.region}:${[...x.out].sort().join('')}`)
    .sort()
    .join('|');
}

/** Would this swap exactly reverse another player's swap that was the last action? */
function undoesLastSwap(s: GameState, rec: SwapRecord): boolean {
  const last = s.lastSwap;
  if (!last || last.player === rec.player) return false;
  const reversed = swapKey([
    { region: last.aRegion, out: last.bOut },
    { region: last.bRegion, out: last.aOut },
  ]);
  return swapKey([
    { region: rec.aRegion, out: rec.aOut },
    { region: rec.bRegion, out: rec.bOut },
  ]) === reversed;
}

// ---------------------------------------------------------------- move generation

/** Distinct playable hand indices (one per distinct card). */
function distinctCards(p: PlayerState): number[] {
  const seen = new Set<string>();
  const out: number[] = [];
  p.hand.forEach((c, i) => {
    if (!isPlayable(c)) return;
    const k = `${c.kind}${c.faction ?? ''}`;
    if (!seen.has(k)) seen.add(k), out.push(i);
  });
  return out;
}

/** Other players whose top discard Mimic can copy, with that card. */
export function mimicSources(s: GameState): { from: number; card: Card }[] {
  const out: { from: number; card: Card }[] = [];
  s.players.forEach((p, i) => {
    const top = topDiscard(p);
    if (i !== s.current && top && top.kind !== 'mimic' && isPlayable(top)) out.push({ from: i, card: top });
  });
  return out;
}

export function movesForCard(s: GameState, card: number): Move[] {
  const c = s.players[s.current].hand[card];
  if (!c || !isPlayable(c)) return [];
  if (c.kind === 'mimic') {
    const out: Move[] = [];
    for (const src of mimicSources(s))
      for (const m of movesForSpec(s, card, src.card)) out.push({ kind: 'mimic', card, from: src.from, move: m });
    if (!out.length) out.push({ kind: 'mimic', card, from: null, move: null });
    return out;
  }
  return movesForSpec(s, card, c);
}

/** Moves for playing card `c` from hand slot `card` (`c` differs from the hand card when Mimic copies it). */
function movesForSpec(s: GameState, card: number, c: Card): CardMove[] {
  const R = s.regions.length;
  const out: CardMove[] = [];
  if (isOpsKind(c.kind)) return opsMoves(s, card, c);
  switch (c.kind) {
    case 'rally': {
      const f = c.faction!;
      const targets = s.supply[f] > 0 ? rallyTargets(s, f) : [];
      for (const r of targets) out.push({ kind: 'rally', card, region: r });
      if (!out.length) out.push({ kind: 'rally', card, region: null });
      break;
    }
    case 'gather': {
      const open = [...Array(R).keys()].filter((r) => isOpen(s, r));
      const opts = [0, 1, 2].map((f) => (s.supply[f] > 0 && open.length ? open : [null]));
      for (const a of opts[0]) for (const b of opts[1]) for (const d of opts[2]) out.push({ kind: 'gather', card, regions: [a, b, d] });
      break;
    }
    case 'bargain': {
      const free = s.order.map((o, i) => (!o.resolved && !o.sealed ? i : -1)).filter((i) => i >= 0);
      for (let i = 0; i < free.length; i++)
        for (let j = i + 1; j < free.length; j++)
          for (const seal of [free[i], free[j]]) out.push({ kind: 'bargain', card, slots: [free[i], free[j]], seal });
      if (!out.length) out.push({ kind: 'bargain', card, slots: null, seal: null });
      break;
    }
    case 'shift': {
      for (let ra = 0; ra < R; ra++) {
        if (!isOpen(s, ra)) continue;
        for (let rb = ra + 1; rb < R; rb++) {
          if (!isOpen(s, rb)) continue;
          for (let fa = 0; fa < 3; fa++) {
            if (!s.regions[ra].followers[fa]) continue;
            for (let fb = 0; fb < 3; fb++) {
              if (!s.regions[rb].followers[fb]) continue;
              if (fa === fb) continue;
              const rec = { player: s.current, aRegion: ra, aOut: [fa], bRegion: rb, bOut: [fb] };
              if (undoesLastSwap(s, rec)) continue;
              out.push({ kind: 'shift', card, a: { region: ra, faction: fa }, b: { region: rb, faction: fb } });
            }
          }
        }
      }
      // Only same-faction (no-op) swaps possible, or nothing at all: the card still gets played.
      if (!out.length) out.push({ kind: 'shift', card, a: null, b: null });
      break;
    }
    case 'scheme': {
      // Full 1-for-2 swap if any bordering open pair allows it; only fall back to 1-for-1 otherwise.
      for (const nb of [2, 1]) {
        for (let ra = 0; ra < R; ra++) {
          if (!isOpen(s, ra)) continue;
          for (const rb of s.adj[ra]) {
            if (!isOpen(s, rb)) continue;
            const fb = s.regions[rb].followers;
            const n = total(fb);
            if (nb === 2 ? n < 2 : n !== 1) continue;
            const pairs: number[][] = [];
            if (nb === 2) {
              for (let x = 0; x < 3; x++)
                for (let y = x; y < 3; y++) {
                  if (x === y ? fb[x] >= 2 : fb[x] >= 1 && fb[y] >= 1) pairs.push([x, y]);
                }
            } else {
              for (let x = 0; x < 3; x++) if (fb[x]) pairs.push([x]);
            }
            for (let fa = 0; fa < 3; fa++) {
              if (!s.regions[ra].followers[fa]) continue;
              for (const b of pairs) {
                // 1-for-1 of the same faction changes nothing. (1-for-2 of the same faction is a real
                // +1/-1 shift between the regions, so it stays legal.)
                if (b.length === 1 && b[0] === fa) continue;
                const rec = { player: s.current, aRegion: ra, aOut: [fa], bRegion: rb, bOut: b };
                if (undoesLastSwap(s, rec)) continue;
                out.push({ kind: 'scheme', card, a: { region: ra, faction: fa }, region: rb, b });
              }
            }
          }
        }
        if (out.length) break;
      }
      if (!out.length) out.push({ kind: 'scheme', card, a: null, region: null, b: [] });
      break;
    }
  }
  return out;
}

export function legalMoves(s: GameState): Move[] {
  if (s.phase === 'over') return [];
  if (s.phase === 'summon') return summonMoves(s);
  const out: Move[] = [{ kind: 'pass' }];
  for (const card of distinctCards(s.players[s.current])) out.push(...movesForCard(s, card));
  return out;
}

export function summonMoves(s: GameState): Move[] {
  const out: Move[] = [];
  s.regions.forEach((r, region) => {
    if (r.marker !== null) return;
    for (let faction = 0; faction < 3; faction++) if (r.followers[faction]) out.push({ kind: 'summon', pick: { region, faction } });
  });
  if (!out.length) out.push({ kind: 'summon', pick: null });
  return out;
}

/** Checks a move against the generated legal set. Safe to call with untrusted, malformed input. */
export function isLegal(s: GameState, m: Move): boolean {
  return findLegalMove(s, m) !== null;
}

/**
 * Returns the engine-generated legal move matching `m` (compared canonically: property order,
 * swap side order and follower order don't matter), or null if `m` is malformed or illegal.
 * Never throws. Callers handling untrusted input should apply the returned move rather than `m`,
 * so stray extra properties never reach the game state.
 */
export function findLegalMove(s: GameState, m: unknown): Move | null {
  try {
    if (!isWellFormedMove(m)) return null;
    const key = moveKey(m);
    return legalMovesFor(s, m).find((x) => moveKey(x) === key) ?? null;
  } catch {
    return null;
  }
}

/** Whether a move has no effect on the board (the card is still played, and a follower still summoned). */
export function isNoEffect(m: Move): boolean {
  switch (m.kind) {
    case 'rally':
      return m.region === null;
    case 'gather':
      return m.regions.every((r) => r === null);
    case 'bargain':
      return !m.slots;
    case 'shift':
    case 'scheme':
      return !m.a;
    case 'mimic':
      return !m.move || isNoEffect(m.move);
    case 'pass':
    case 'summon':
      return false;
    default:
      return !m.ops.length;
  }
}

function legalMovesFor(s: GameState, m: Move): Move[] {
  if (s.phase === 'over') return [];
  if (s.phase === 'summon') return summonMoves(s);
  if (m.kind === 'pass') return [{ kind: 'pass' }];
  if (m.kind === 'summon') return [];
  const hand = s.players[s.current]?.hand ?? [];
  if (!(Number.isInteger(m.card) && m.card >= 0 && m.card < hand.length)) return [];
  return movesForCard(s, m.card);
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isInt = (x: unknown): x is number => Number.isInteger(x);
const isIntOrNull = (x: unknown) => x === null || isInt(x);
const isPick = (x: unknown) => isObj(x) && isInt(x.region) && isInt(x.faction);
const isPickOrNull = (x: unknown) => x === null || isPick(x);
const isOp = (x: unknown) =>
  isObj(x) && isInt(x.r) && isInt(x.f) && (x.t === 'add' || x.t === 'del' || (x.t === 'mv' && isInt(x.to)));

/** Structural validation of an untrusted move (types only; legality is checked against the generated set). */
export function isWellFormedMove(m: unknown): m is Move {
  if (!isObj(m) || typeof m.kind !== 'string') return false;
  switch (m.kind) {
    case 'pass':
      return true;
    case 'summon':
      return isPickOrNull(m.pick);
  }
  if (!isInt(m.card)) return false;
  switch (m.kind) {
    case 'rally':
      return isIntOrNull(m.region);
    case 'gather':
      return Array.isArray(m.regions) && m.regions.length <= 3 && m.regions.every(isIntOrNull);
    case 'bargain':
      return (m.slots === null || (Array.isArray(m.slots) && m.slots.length === 2 && m.slots.every(isInt))) && isIntOrNull(m.seal);
    case 'shift':
      return isPickOrNull(m.a) && isPickOrNull(m.b);
    case 'scheme':
      return isPickOrNull(m.a) && isIntOrNull(m.region) && Array.isArray(m.b) && m.b.length <= 2 && m.b.every(isInt);
    case 'mimic':
      return isIntOrNull(m.from) && (m.move === null || (isObj(m.move) && m.move.kind !== 'mimic' && m.move.card === m.card && isWellFormedMove(m.move)));
    default:
      return isOpsKind(m.kind) && Array.isArray(m.ops) && m.ops.length <= 8 && m.ops.every(isOp);
  }
}

const opKey = (o: Op) => `${o.t}${o.r}.${o.f}${o.t === 'mv' ? `>${o.to}` : ''}`;

/** Canonical string for a well-formed move: equal keys mean the same move. */
function moveKey(m: Move): string {
  const n = (x: number | null) => (x === null ? '-' : String(x));
  const pk = (p: Pick | null) => (p ? `${p.region}.${p.faction}` : '-');
  switch (m.kind) {
    case 'pass':
      return 'pass';
    case 'summon':
      return `summon|${pk(m.pick)}`;
    case 'rally':
      return `rally|${m.card}|${n(m.region)}`;
    case 'gather':
      return `gather|${m.card}|${m.regions.map(n).join(',')}`;
    case 'bargain':
      return `bargain|${m.card}|${m.slots ? [...m.slots].sort((x, y) => x - y).join(',') : '-'}|${n(m.seal)}`;
    case 'shift': {
      const swap = m.a && m.b && m.a.region > m.b.region;
      return `shift|${m.card}|${pk(swap ? m.b : m.a)}|${pk(swap ? m.a : m.b)}`;
    }
    case 'scheme':
      return `scheme|${m.card}|${pk(m.a)}|${n(m.region)}|${[...m.b].sort((x, y) => x - y).join(',')}`;
    case 'mimic':
      return `mimic|${m.card}|${n(m.from)}|${m.move ? moveKey(m.move) : '-'}`;
    default:
      return `${m.kind}|${m.card}|${m.ops.map(opKey).join(',')}`;
  }
}

// ---------------------------------------------------------------- applying moves

export interface ApplyOptions {
  /** Skip legality checks (bots/simulations that only generate legal moves). */
  trusted?: boolean;
  /** Skip writing log lines. */
  quiet?: boolean;
}

/** Returns a new state with the move applied. */
export function applyMove(s0: GameState, m: Move, opt: ApplyOptions = {}): GameState {
  if (!opt.trusted && !isLegal(s0, m)) throw new Error(`Illegal move: ${JSON.stringify(m)}`);
  const s = cloneState(s0, !opt.quiet);
  const log = (line: string, ev?: LogEvent) => {
    if (opt.quiet) return;
    s.log.push(line);
    if (ev && s.events) s.events.push(ev);
  };
  const p = s.players[s.current];

  if (m.kind === 'summon') {
    if (m.pick) {
      s.regions[m.pick.region].followers[m.pick.faction]--;
      p.court[m.pick.faction]++;
      log(
        `${p.name} ${verb(p.name, 'brings', 'bring')} a ${factionName(s, m.pick.faction)} ${TERMS.follower} from ${regionName(s, m.pick.region)} to ${poss(p.name)} ${TERMS.court}.`,
        { kind: 'summon', player: s.current, faction: m.pick.faction, region: m.pick.region },
      );
    }
    s.phase = 'act';
    s.current = (s.current + 1) % s.players.length;
    return s;
  }

  if (m.kind === 'pass') {
    log(`${p.name} ${verb(p.name, 'passes', 'pass')}.`, { kind: 'pass', player: s.current });
    s.consecutivePasses++;
    if (s.consecutivePasses >= s.players.length) {
      s.consecutivePasses = 0;
      resolveShowdown(s, log);
    }
    if (!s.end) s.current = (s.current + 1) % s.players.length;
    return s;
  }

  // A card play.
  const card = p.hand[m.card];
  p.hand.splice(m.card, 1);
  (p.played ??= []).push(card);
  s.seq++;
  p.lastPlayedSeq = s.seq;
  s.consecutivePasses = 0;
  let swap: SwapRecord | null = null;
  if (m.kind === 'mimic') {
    const copied = m.from !== null ? topDiscard(s0.players[m.from]) : null;
    if (!m.move || !copied || m.from === null) {
      log(`${p.name} ${verb(p.name, 'plays', 'play')} ${cardLabel(s0, card)}, with no effect.`, { kind: 'no_effect', player: s.current, card });
    } else {
      log(
        `${p.name} ${verb(p.name, 'plays', 'play')} ${cardLabel(s0, card)}, copying ${cardLabel(s0, copied)} from ${s.players[m.from].name}.`,
        { kind: 'mimic', player: s.current, from: m.from, copied },
      );
      swap = applyEffect(s, s0, copied, m.move, log);
    }
  } else swap = applyEffect(s, s0, card, m, log);
  s.lastSwap = swap;
  s.phase = 'summon';
  // Nothing on the board to summon: skip straight on.
  const first = summonMoves(s)[0];
  if (first.kind === 'summon' && first.pick === null) {
    s.phase = 'act';
    s.current = (s.current + 1) % s.players.length;
  }
  return s;
}

type Logger = (line: string, ev?: LogEvent) => void;

/** Resolves a card's effect (`card` is the copied card when Mimic plays it). Returns the swap made, if any. */
function applyEffect(s: GameState, s0: GameState, card: Card, m: CardMove, log: Logger): SwapRecord | null {
  const p = s.players[s.current];
  const label = cardLabel(s0, card);
  let swap: SwapRecord | null = null;
  if (m.kind !== 'rally' && m.kind !== 'gather' && m.kind !== 'bargain' && m.kind !== 'shift' && m.kind !== 'scheme') {
    applyOpsMove(s, card, m, label, log);
    return null;
  }
  switch (m.kind) {
    case 'rally': {
      const f = card.faction!;
      if (m.region === null) {
        log(`${p.name} ${verb(p.name, 'plays', 'play')} ${label}, with no effect.`, { kind: 'no_effect', player: s.current, card });
        break;
      }
      const n = Math.min(2, s.supply[f]);
      s.supply[f] -= n;
      s.regions[m.region].followers[f] += n;
      log(
        `${p.name} ${verb(p.name, 'plays', 'play')} ${label}: ${n} ${factionName(s, f)} into ${regionName(s, m.region)}.`,
        { kind: 'rally', player: s.current, faction: f, count: n, region: m.region },
      );
      break;
    }
    case 'gather': {
      const parts: string[] = [];
      const placements: { faction: number; region: number }[] = [];
      m.regions.forEach((r, f) => {
        if (r === null || s.supply[f] <= 0) return;
        s.supply[f]--;
        s.regions[r].followers[f]++;
        parts.push(`${factionName(s, f)} into ${regionName(s, r)}`);
        placements.push({ faction: f, region: r });
      });
      log(
        `${p.name} ${verb(p.name, 'plays', 'play')} ${label}: ${parts.join(', ') || 'no effect'}.`,
        placements.length ? { kind: 'gather', player: s.current, placements } : { kind: 'no_effect', player: s.current, card },
      );
      break;
    }
    case 'bargain': {
      if (!m.slots) {
        log(`${p.name} ${verb(p.name, 'plays', 'play')} ${label}, with no effect.`, { kind: 'no_effect', player: s.current, card });
        break;
      }
      const [i, j] = m.slots;
      const a = s.order[i].region;
      s.order[i].region = s.order[j].region;
      s.order[j].region = a;
      s.order[m.seal!].sealed = true;
      log(
        `${p.name} ${verb(p.name, 'plays', 'play')} ${label}: ${regionName(s, s.order[i].region)} moves to #${i + 1} and ${regionName(s, s.order[j].region)} moves to #${j + 1}; ${regionName(s, s.order[m.seal!].region)} (#${m.seal! + 1}) is sealed.`,
        {
          kind: 'bargain',
          player: s.current,
          slots: [i, j],
          regions: [s.order[i].region, s.order[j].region],
          sealSlot: m.seal!,
          sealRegion: s.order[m.seal!].region,
        },
      );
      break;
    }
    case 'shift': {
      if (!m.a || !m.b) {
        log(`${p.name} ${verb(p.name, 'plays', 'play')} ${label}, with no effect.`, { kind: 'no_effect', player: s.current, card });
        break;
      }
      moveFollower(s, m.a.region, m.b.region, m.a.faction);
      moveFollower(s, m.b.region, m.a.region, m.b.faction);
      swap = { player: s.current, aRegion: m.a.region, aOut: [m.a.faction], bRegion: m.b.region, bOut: [m.b.faction] };
      log(
        `${p.name} ${verb(p.name, 'plays', 'play')} ${label}: a ${factionName(s, m.a.faction)} in ${regionName(s, m.a.region)} swaps with a ${factionName(s, m.b.faction)} in ${regionName(s, m.b.region)}.`,
        { kind: 'shift', player: s.current, a: m.a, b: m.b },
      );
      break;
    }
    case 'scheme': {
      if (!m.a || m.region === null) {
        log(`${p.name} ${verb(p.name, 'plays', 'play')} ${label}, with no effect.`, { kind: 'no_effect', player: s.current, card });
        break;
      }
      moveFollower(s, m.a.region, m.region, m.a.faction);
      for (const f of m.b) moveFollower(s, m.region, m.a.region, f);
      swap = { player: s.current, aRegion: m.a.region, aOut: [m.a.faction], bRegion: m.region, bOut: [...m.b] };
      log(
        `${p.name} ${verb(p.name, 'plays', 'play')} ${label}: a ${factionName(s, m.a.faction)} in ${regionName(s, m.a.region)} swaps with ${m.b
          .map((f) => factionName(s, f))
          .join(' + ')} in ${regionName(s, m.region)}.`,
        { kind: 'scheme', player: s.current, a: m.a, region: m.region, b: [...m.b] },
      );
      break;
    }
  }
  return swap;
}

function applyOpsMove(s: GameState, card: Card, m: OpsMove, label: string, log: Logger) {
  const p = s.players[s.current];
  if (!m.ops.length) {
    log(`${p.name} ${verb(p.name, 'plays', 'play')} ${label}, with no effect.`, { kind: 'no_effect', player: s.current, card });
    return;
  }
  applyOps(s, m.ops);
  log(`${p.name} ${verb(p.name, 'plays', 'play')} ${label}: ${describeOps(s, m.ops)}.`, { kind: 'ops', player: s.current, card, ops: m.ops.map((o) => ({ ...o })) });
}

/** Groups runs of identical ops: "2 Red into Gold Coast, 1 Blue out of Gold Coast". */
export function groupOps(ops: Op[]): { op: Op; n: number }[] {
  const out: { op: Op; n: number }[] = [];
  for (const o of ops) {
    const last = out[out.length - 1];
    if (last && last.op.t === o.t && last.op.r === o.r && last.op.f === o.f && (o.t !== 'mv' || (last.op.t === 'mv' && last.op.to === o.to))) last.n++;
    else out.push({ op: o, n: 1 });
  }
  return out;
}

function describeOps(s: GameState, ops: Op[]): string {
  return groupOps(ops)
    .map(({ op, n }) =>
      op.t === 'add'
        ? `${n} ${factionName(s, op.f)} into ${regionName(s, op.r)}`
        : op.t === 'del'
          ? `${n} ${factionName(s, op.f)} out of ${regionName(s, op.r)}`
          : `${n} ${factionName(s, op.f)} from ${regionName(s, op.r)} to ${regionName(s, op.to)}`,
    )
    .join(', ');
}

function moveFollower(s: GameState, from: number, to: number, f: number) {
  s.regions[from].followers[f]--;
  s.regions[to].followers[f]++;
}

/** Who would take a region if it were decided right now: a faction index, or 'unrest' on a tie or an empty region. */
export function projectedControl(s: GameState, r: number): number | 'unrest' {
  const fc = s.regions[r].followers;
  const max = Math.max(...fc);
  const leaders = [0, 1, 2].filter((f) => fc[f] === max);
  return max > 0 && leaders.length === 1 ? leaders[0] : 'unrest';
}

function resolveShowdown(s: GameState, log: (l: string, ev?: LogEvent) => void) {
  const slot = nextSlot(s);
  if (slot < 0) return;
  const r = s.order[slot].region;
  const region = s.regions[r];
  const fc = region.followers;
  const winner = projectedControl(s, r);
  if (winner !== 'unrest') {
    region.marker = winner;
    s.showdowns.push({ region: r, winner });
    log(`${regionName(s, r)} falls to ${factionName(s, winner)}.`, { kind: 'showdown_win', region: r, faction: winner });
  } else {
    region.marker = 'unrest';
    s.unrest++;
    s.showdowns.push({ region: r, winner: null });
    log(`${regionName(s, r)}: no clear winner, ${TERMS.unrest} (${s.unrest}/${UNREST_LIMIT}).`, { kind: 'showdown_unrest', region: r, unrest: s.unrest });
  }
  for (let f = 0; f < 3; f++) s.supply[f] += fc[f];
  region.followers = [0, 0, 0];
  s.order[slot].resolved = true;
  s.lastSwap = null;

  if (s.unrest >= UNREST_LIMIT) finish(s, invasionResult(s), log);
  else if (nextSlot(s) < 0) finish(s, crowningResult(s), log);
}

function finish(s: GameState, end: GameEnd, log: (l: string, ev?: LogEvent) => void) {
  s.end = end;
  s.phase = 'over';
  end.explanation.forEach((line, index) => log(line, { kind: 'end_line', index }));
}

/** Ends the game now, with `player` losing it whatever the position. */
export function forfeitGame(s: GameState, player: number): GameState {
  if (s.end) throw new Error('The game is already over.');
  const line = `${s.players[player].name} forfeited.`;
  const winners = s.players.map((_, i) => i).filter((i) => i !== player);
  return {
    ...s,
    phase: 'over',
    end: { kind: 'forfeit', forfeitedBy: player, winners, explanation: [line] },
    log: [...s.log, line],
    ...(s.events ? { events: [...s.events, { kind: 'end_line' as const, index: 0 }] } : {}),
  };
}

/** Keeps the players with the best `score` (higher is better). */
function best(ids: number[], score: (i: number) => number): number[] {
  const top = Math.max(...ids.map(score));
  return ids.filter((i) => score(i) === top);
}

const joinAnd = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0]);
const nameList = (s: GameState, ids: number[]) => joinAnd(ids.map((i) => s.players[i].name));

/** "Bot 1 reveals the Wildcard as Red." when someone holds it at a crowning. */
function wildcardLine(s: GameState, kind: 'invasion' | 'crowning', top: number): string[] {
  const h = wildcardHolder(s);
  const f = wildcardFaction(s, kind, top);
  if (h < 0 || f < 0) return [];
  const name = s.players[h].name;
  return [`${name} ${verb(name, 'reveals', 'reveal')} ${TERMS.cards.wildcard} as ${factionName(s, f)}.`];
}

export function invasionResult(s: GameState): GameEnd {
  const sets = s.players.map((_, i) => Math.min(...scoringCourt(s, i, 'invasion', 0)));
  const all = s.players.map((_, i) => i);
  const tied = best(all, (i) => sets[i]);
  const explanation = [
    `${TERMS.invasion[0].toUpperCase()}${TERMS.invasion.slice(1)}! ${UNREST_LIMIT} ${TERMS.unrest} markers reached ${s.map.offshore.name}.`,
    ...s.players.map((p, i) => `${p.name}: ${sets[i]} complete set${sets[i] === 1 ? '' : 's'}.`),
  ];
  let winners = tied;
  if (tied.length > 1) {
    const tiedOn = `Tied on ${sets[tied[0]]} set${sets[tied[0]] === 1 ? '' : 's'}`;
    winners = best(tied, (i) => s.players[i].lastPlayedSeq);
    explanation.push(
      winners.length === 1 ? `${tiedOn}; ${s.players[winners[0]].name} played a card most recently.` : `${tiedOn} with no tie-break left: a shared win.`,
    );
  }
  return { kind: 'invasion', winners, explanation };
}

export interface FactionStandings {
  ranking: number[];
  count: number[];
  lastWin: number[];
}

/** Faction standings by regions controlled; ties go to the most recent showdown winner. */
export function factionStandings(s: GameState): FactionStandings {
  const count = [0, 0, 0];
  const lastWin = [-1, -1, -1];
  s.showdowns.forEach((sd, i) => {
    if (sd.winner !== null) count[sd.winner]++, (lastWin[sd.winner] = i);
  });
  const ranking = [0, 1, 2].sort((a, b) => count[b] - count[a] || lastWin[b] - lastWin[a]);
  return { ranking, count, lastWin };
}

/** Faction ranking by regions controlled; ties go to the most recent showdown winner. */
export function factionRanking(s: GameState): number[] {
  return factionStandings(s).ranking;
}

export function crowningResult(s: GameState): GameEnd {
  const { ranking, count, lastWin } = factionStandings(s);
  const [top, second, third] = ranking;
  const all = s.players.map((_, i) => i);
  const tiedTopFactions = ranking.filter((f) => count[f] === count[top]);
  const topSlot = lastWin[top];
  const crownLine =
    tiedTopFactions.length > 1 && count[top] > 0 && topSlot >= 0
      ? `${TERMS.crowning[0].toUpperCase()}${TERMS.crowning.slice(1)}! ${joinAnd(tiedTopFactions.map((f) => factionName(s, f)))} tied at ${count[top]} region${count[top] === 1 ? '' : 's'}; ${factionName(s, top)} is strongest for winning a region more recently (#${topSlot + 1} ${regionName(s, s.showdowns[topSlot].region)}).`
      : `${TERMS.crowning[0].toUpperCase()}${TERMS.crowning.slice(1)}! Every region is decided. ${factionName(s, top)} is the strongest faction.`;
  // With a single faction holding every won region, the other two are tied at 0 and their order is
  // arbitrary: there is no real 2nd-strongest faction, so its tie-break is skipped.
  const hasSecond = count[second] > 0;
  const court = s.players.map((_, i) => scoringCourt(s, i, 'crowning', top));
  const explanation = [
    crownLine,
    ...wildcardLine(s, 'crowning', top),
    ...s.players.map((p, i) =>
      hasSecond
        ? `${p.name}: ${court[i][top]} ${factionName(s, top)}, ${court[i][second]} ${factionName(s, second)}.`
        : `${p.name}: ${court[i][top]} ${factionName(s, top)}.`,
    ),
  ];
  // Most of the strongest faction, then most of the second, then the Wildcard's holder, then whoever stopped playing cards first.
  let winners = best(all, (i) => court[i][top]);
  if (winners.length > 1) {
    const tiedTop = winners;
    if (hasSecond) winners = best(tiedTop, (i) => court[i][second]);
    if (winners.length === 1) {
      const secondSlot = lastWin[second];
      const secondTie =
        count[second] === count[third] && count[second] > 0 && secondSlot >= 0
          ? ` (2nd strongest over ${factionName(s, third)} via #${secondSlot + 1} ${regionName(s, s.showdowns[secondSlot].region)})`
          : '';
      explanation.push(
        `${nameList(s, tiedTop)} tied on ${factionName(s, top)}; ${s.players[winners[0]].name} ${verb(s.players[winners[0]].name, 'has', 'have')} the most ${factionName(s, second)}${secondTie}.`,
      );
    } else {
      const tiedBoth = winners;
      const holder = wildcardHolder(s);
      const tiedOn = hasSecond ? `Tied on ${factionName(s, top)} and ${factionName(s, second)}` : `Tied on ${factionName(s, top)}`;
      if (tiedBoth.includes(holder)) {
        winners = [holder];
        explanation.push(`${tiedOn}; ${s.players[holder].name} ${verb(s.players[holder].name, 'holds', 'hold')} ${TERMS.cards.wildcard}, which wins ties.`);
        return { kind: 'crowning', winners, ranking, explanation };
      }
      winners = best(tiedBoth, (i) => -s.players[i].lastPlayedSeq);
      if (winners.length === 1) explanation.push(`${tiedOn}; ${s.players[winners[0]].name} stopped playing cards first.`);
      else explanation.push(`${tiedOn} with no tie-break left: a shared win.`);
    }
  }
  return { kind: 'crowning', winners, ranking, explanation };
}

/** Whether two moves are the same move (canonical comparison; malformed moves never match). */
export function sameMove(a: Move, b: Move): boolean {
  return isWellFormedMove(a) && isWellFormedMove(b) && moveKey(a) === moveKey(b);
}

export type { Pick };
