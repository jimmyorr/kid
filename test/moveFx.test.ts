import { describe, expect, it } from 'vitest';
import { applyMove, createGame, legalMoves } from '../src/engine/game';
import { longIsland } from '../src/maps/longIsland';
import { FX_FLIGHT_MS, arcPath, buildMoveFx, fxSequenceMs, renderMoveFxSvg } from '../src/ui/moveFx';

const PLAYERS = [
  { name: 'You', bot: null },
  { name: 'Bot 1', bot: 'normal' as const },
];

describe('moveFx', () => {
  it('builds staggered flying swap arcs and deltas for shift (Swap 1-for-1)', () => {
    const before = createGame(longIsland, { players: PLAYERS, seed: 42 });
    const shift = legalMoves(before).find((m) => m.kind === 'shift' && m.a && m.b);
    expect(shift).toBeDefined();
    const after = applyMove(before, shift!);
    const fx = buildMoveFx(before, after, shift!, 1000);

    expect(fx.moveKind).toBe('shift');
    expect(fx.cardKind).toBe('shift');
    expect(fx.arcs).toHaveLength(2);
    expect(fx.arcs[0].from).toBe(shift!.kind === 'shift' ? shift!.a!.region : -1);
    expect(fx.arcs[0].to).toBe(shift!.kind === 'shift' ? shift!.b!.region : -1);
    expect(fx.arcs[0].delayMs).toBe(0);
    expect(fx.arcs[1].from).toBe(fx.arcs[0].to);
    expect(fx.arcs[1].to).toBe(fx.arcs[0].from);
    expect(fx.arcs[1].delayMs).toBeGreaterThan(0);
    expect(fx.deltas.length).toBeGreaterThan(0);

    const centers: [number, number][] = longIsland.regions.map((r) => [r.label.x, r.label.y]);
    const svg = renderMoveFxSvg(fx, after, centers, 11, 1, 100);
    expect(svg).toContain('fx-arc');
    expect(svg).toContain('fx-flyer');
    expect(svg).toContain('--x0:');
    expect(svg).toContain('--x4:');
    expect(svg).toContain('fx-delta');
  });

  it('builds a court-bound negative delta for summon even if the region faction drops to 0', () => {
    const start = createGame(longIsland, { players: PLAYERS, seed: 7 });
    const cardMove = legalMoves(start).find((m) => m.kind === 'rally' && m.region !== null)!;
    const beforeSummon = applyMove(start, cardMove);
    const summon = legalMoves(beforeSummon).find((m) => m.kind === 'summon' && m.pick !== null)!;
    const afterSummon = applyMove(beforeSummon, summon);

    const fx = buildMoveFx(beforeSummon, afterSummon, summon, 2000);
    expect(fx.moveKind).toBe('summon');
    expect(fx.deltas).toHaveLength(1);
    expect(fx.deltas[0].delta).toBe(-1);
    expect(fx.deltas[0].toCourt).toBe(true);
    expect(fx.badgeFaction).toBe(summon.kind === 'summon' ? summon.pick!.faction : -1);

    const centers: [number, number][] = longIsland.regions.map((r) => [r.label.x, r.label.y]);
    const svg = renderMoveFxSvg(fx, afterSummon, centers, 11, 1, 0);
    expect(svg).toContain('-1↑');
  });

  it('records swapped and sealed slots for bargain (Swap order)', () => {
    const before = createGame(longIsland, { players: PLAYERS, seed: 11 });
    const bargain = legalMoves(before).find((m) => m.kind === 'bargain' && m.slots !== null && m.seal !== null)!;
    const after = applyMove(before, bargain);
    const fx = buildMoveFx(before, after, bargain, 3000);

    expect(fx.cardKind).toBe('bargain');
    expect(fx.swappedSlots).toEqual(bargain.kind === 'bargain' ? bargain.slots : undefined);
    expect(fx.sealedSlot).toBe(bargain.kind === 'bargain' ? bargain.seal : undefined);
  });

  it('launches staggered single-token supply drops for rally (Place 2)', () => {
    const before = createGame(longIsland, { players: PLAYERS, seed: 42 });
    const rally = legalMoves(before).find((m) => m.kind === 'rally' && m.region !== null)!;
    const after = applyMove(before, rally);
    const fx = buildMoveFx(before, after, rally, 4000);

    expect(fx.arcs).toHaveLength(2);
    expect(fx.arcs.every((a) => a.fromSupply && a.count === 1)).toBe(true);
    expect(fx.arcs[0].delayMs).toBe(0);
    expect(fx.arcs[1].delayMs).toBeGreaterThan(0);
    expect(fx.arcs[1].hideTrail).toBe(true);
    expect(fx.deltas[0].delta).toBe(2);
    expect(fx.deltas[0].delayMs).toBeGreaterThan(fx.arcs[1].delayMs);

    const centers: [number, number][] = longIsland.regions.map((r) => [r.label.x, r.label.y]);
    const supplyPts: [number, number][] = [[740, 360], [770, 360], [800, 360]];
    const svg = renderMoveFxSvg(fx, after, centers, 11, 1, 50, supplyPts);
    expect(svg.match(/class="fx-arc"/g)).toHaveLength(1);
    expect(svg.match(/class="fx-flyer"/g)).toHaveLength(2);
    expect(svg).toContain(`--x0:${supplyPts[fx.arcs[0].faction][0].toFixed(1)}px;`);
    expect(svg).toContain('+2');
  });

  it('preserves badgeFaction for no-effect rally plays when supply is empty', () => {
    const before = createGame(longIsland, { players: PLAYERS, seed: 42 });
    before.supply[2] = 0;
    const yellowCard = before.players[before.current].hand.findIndex((c) => c.kind === 'rally' && c.faction === 2);
    expect(yellowCard).toBeGreaterThanOrEqual(0);
    const noEffectRally = { kind: 'rally' as const, card: yellowCard, region: null };
    const after = applyMove(before, noEffectRally);
    const fx = buildMoveFx(before, after, noEffectRally, 4100);

    expect(fx.cardKind).toBe('rally');
    expect(fx.badgeFaction).toBe(2);
    expect(fx.arcs).toHaveLength(0);
  });

  it('launches three sequentially staggered supply arcs for gather (Place 3)', () => {
    const before = createGame(longIsland, { players: PLAYERS, seed: 42 });
    const gather = legalMoves(before).find((m) => m.kind === 'gather' && m.regions.every((r) => r !== null))!;
    const after = applyMove(before, gather);
    const fx = buildMoveFx(before, after, gather, 5000);

    expect(fx.arcs).toHaveLength(3);
    expect(fx.arcs.every((a) => a.fromSupply)).toBe(true);
    expect(fx.arcs.map((a) => a.faction)).toEqual([0, 1, 2]);
    expect(fx.arcs[0].delayMs).toBe(0);
    expect(fx.arcs[1].delayMs).toBeGreaterThan(fx.arcs[0].delayMs);
    expect(fx.arcs[2].delayMs).toBeGreaterThan(fx.arcs[1].delayMs);
    expect(fxSequenceMs(fx)).toBe(fx.arcs[2].delayMs + FX_FLIGHT_MS);

    const centers: [number, number][] = longIsland.regions.map((r) => [r.label.x, r.label.y]);
    const supplyPts: [number, number][] = [[740, 360], [770, 360], [800, 360]];
    const svg = renderMoveFxSvg(fx, after, centers, 11, 1, 50, supplyPts);
    expect(svg.match(/class="fx-arc"/g)).toHaveLength(3);
    expect(svg.match(/class="fx-flyer"/g)).toHaveLength(3);
  });

  it('builds opposite-bowing quadratic curves for opposite travel directions', () => {
    const ab = arcPath(100, 100, 300, 100, 1);
    const ba = arcPath(300, 100, 100, 100, 1);
    expect(ab).not.toBe(ba);
    expect(ab).toContain('Q200.0,148.0');
    expect(ba).toContain('Q200.0,52.0');
  });
});
