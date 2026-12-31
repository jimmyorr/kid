import { scoringCourt, wildcardFaction, wildcardHolder } from '../engine/advanced';
import { UNREST_LIMIT, factionStandings, groupOps } from '../engine/game';
import type { Card, GameState, LogEvent, MapDef } from '../engine/types';
import { joinList, t } from './index';

/** Whether seat `pi` is the solo player, shown as "You", whose sentences need their own verb form ("You play", not "You plays"). */
function isYou(s: GameState, pi: number): boolean {
  return s.players[pi]?.name === 'You';
}

/** Localizes default seat names ("You", "Bot 1", "Player 2") while keeping custom names untouched. */
export function displayName(name: string): string {
  if (name === 'You') return t('You');
  // Bots are named by seat only; games saved before 2026-12-18 still carry the level ("Bot 2 (Normal)").
  const bot = /^Bot (\d+)(?: \((?:Easy|Normal|Hard)\))?$/.exec(name);
  if (bot) return t('Bot {n}', { n: bot[1] });
  const pl = /^Player (\d+)$/.exec(name);
  if (pl) return t('Player {n}', { n: pl[1] });
  return name;
}

export function mapTitle(map: MapDef): string {
  const title = t('King of {map}', { map: localizeMapName(map) });
  return title.replace(/^Roi de ([AEIOUYÀÂÄÉÈÊËÎÏÔÖÙÛÜaeiouyàâäéèêëîïôöùûü])/, 'Roi d’$1');
}

export function localizeMapName(map: MapDef): string {
  return t(map.name);
}

export function localizeMapShortName(map: MapDef): string {
  return t(map.shortName ?? map.name);
}

export function localizeOffshore(map: MapDef): string {
  return t(map.offshore.name);
}

export function localizeFaction(s: GameState, f: number): string {
  return t(s.map.factions[f].name);
}

export function localizeCard(s: GameState, c: Card): string {
  switch (c.kind) {
    case 'rally':
      return t('Rally {faction}', { faction: localizeFaction(s, c.faction!) });
    case 'gather':
      return t('Place 3');
    case 'bargain':
      return t('Swap order');
    case 'shift':
      return t('Swap 1-for-1');
    case 'scheme':
      return t('Swap 1-for-2');
    case 'mimic':
      return t('Mimic');
    case 'exodus':
      return t('Exodus');
    case 'wildcard':
      return t('Wildcard');
    case 'underdog':
      return t('Underdog');
    case 'raid':
      return t('Raid');
    case 'recruit':
      return t('Recruit');
    case 'backlash':
      return t('Backlash');
    case 'exchange':
      return t('Exchange');
    case 'purge':
      return t('Purge');
    case 'turncoat':
      return t('Turncoat');
    case 'sweep':
      return t('Sweep');
    case 'bribe':
      return t('Bribe');
  }
}

export function localizeCardShort(s: GameState, c: Card): string {
  switch (c.kind) {
    case 'rally':
      return t("Add 2 {faction} next to {faction}'s home or regions.", { faction: localizeFaction(s, c.faction!) });
    case 'gather':
      return t('Add 1 of each faction anywhere.');
    case 'bargain':
      return t('Swap two regions in the order, seal one.');
    case 'shift':
      return t('Swap 1 follower for 1 elsewhere.');
    case 'scheme':
      return t('Swap 1 follower for 2 next door.');
  }
  const a = { faction: localizeFaction(s, c.faction ?? 0) };
  switch (c.kind) {
    case 'mimic':
      return t("Copy another player's last card.");
    case 'exodus':
      return t('Move 2 followers into a bordering region.');
    case 'wildcard':
      return t('Never played. Counts as 1 follower at a crowning.');
    case 'underdog':
      return t('Add 2 of the faction with the most left in supply.');
    case 'raid':
      return t('Add 2 {faction} anywhere, then remove 1 there.', a);
    case 'recruit':
    case 'purge':
      return t("Next to {faction}'s land: remove 1 {faction}, add any 2.", a);
    case 'backlash':
      return t("Next to {faction}'s land: add 2 of the other factions.", a);
    case 'exchange':
      return t('Swap 2 {faction} for 2 others next door.', a);
    case 'turncoat':
      return t('Swap 1 {faction} for 1 other anywhere.', a);
    case 'sweep':
      return t("Next to {faction}'s land: remove 1 {faction} and 1 more, add any 1.", a);
    case 'bribe':
      return t('Swap 1 {faction} for 2 others anywhere.', a);
  }
}

export function localizeCardHelp(s: GameState, c: Card): string {
  switch (c.kind) {
    case 'rally':
      return t("Put 2 {faction} followers into an open region that borders a region {faction} controls, or borders {faction}'s home while the home is still open.", {
        faction: localizeFaction(s, c.faction!),
      });
    case 'gather':
      return t('Put one follower of each faction from the supply into any open regions.');
    case 'bargain':
      return t('Swap two upcoming regions in the order, and seal one of them so it can’t be swapped again.');
    case 'shift':
      return t('Swap one follower in a region with one follower in another region.');
    case 'scheme':
      return t('Swap one follower in a region with two followers in a bordering region.');
  }
  const a = { faction: localizeFaction(s, c.faction ?? 0) };
  switch (c.kind) {
    case 'mimic':
      return t('Play a copy of the card on top of another player’s discard pile (the last card they played).');
    case 'exodus':
      return t('Move 2 followers from one region into one bordering region. If no region can give 2, move 1.');
    case 'wildcard':
      return t('Can’t be played. At a crowning it counts as one follower of the strongest faction and wins any tie left after the second-strongest faction (does not count in an invasion).');
    case 'underdog':
      return t('Put 2 followers of the faction with the most followers left in the supply into any open region. If factions are tied, pick one.');
    case 'raid':
      return t('Put 2 {faction} followers from the supply into any open region, then return 1 follower from that region to the supply (it can be one you just placed).', a);
    case 'recruit':
    case 'purge':
      return t('In an open region that borders a region {faction} controls, or {faction}’s home while it is open: return 1 {faction} follower to the supply, then put any 2 followers from the supply there. If no such region has {faction}, just add the 2.', a);
    case 'backlash':
      return t('Put 2 followers of the other factions into an open region that borders a region {faction} controls, or {faction}’s home while it is open.', a);
    case 'exchange':
      return t('Swap 2 {faction} followers in a region with 2 followers of other factions in a bordering region. If that can’t be done, swap as many as you can.', a);
    case 'turncoat':
      return t('Swap 1 {faction} follower in a region with 1 follower of another faction in any other region.', a);
    case 'sweep':
      return t('In an open region that borders a region {faction} controls, or {faction}’s home while it is open: return 1 {faction} follower and then 1 more follower to the supply, then put any 1 follower from the supply there.', a);
    case 'bribe':
      return t('Swap 1 {faction} follower in a region with 2 followers of other factions in any other region (1 if no region has 2).', a);
  }
}

function best(ids: number[], score: (i: number) => number): number[] {
  const top = Math.max(...ids.map(score));
  return ids.filter((i) => score(i) === top);
}

/** Formats the game-over explanation in the viewer's active language directly from structured state. */
export function formatEndExplanation(s: GameState): string[] {
  const end = s.end;
  if (!end) return [];
  if (end.kind === 'forfeit') {
    const by = end.forfeitedBy ?? s.current;
    return [isYou(s, by) ? t('You forfeited.') : t('{player} forfeited.', { player: displayName(s.players[by].name) })];
  }
  const all = s.players.map((_, i) => i);
  const wildLine = (kind: 'invasion' | 'crowning', top: number): string[] => {
    const h = wildcardHolder(s);
    const f = wildcardFaction(s, kind, top);
    if (h < 0 || f < 0) return [];
    const a = { player: displayName(s.players[h].name), card: t('Wildcard'), faction: localizeFaction(s, f) };
    return [isYou(s, h) ? t('You reveal {card} as {faction}.', a) : t('{player} reveals {card} as {faction}.', a)];
  };
  if (end.kind === 'invasion') {
    const sets = s.players.map((_, i) => Math.min(...scoringCourt(s, i, 'invasion', 0)));
    const tied = best(all, (i) => sets[i]);
    const lines = [
      t('Invasion! {limit} unrest markers reached {offshore}.', {
        limit: UNREST_LIMIT,
        offshore: localizeOffshore(s.map),
      }),
      ...s.players.map((p, i) =>
        sets[i] === 1
          ? t('{player}: 1 complete set.', { player: displayName(p.name) })
          : t('{player}: {n} complete sets.', { player: displayName(p.name), n: sets[i] }),
      ),
    ];
    if (tied.length > 1) {
      const n = sets[tied[0]];
      const winners = best(tied, (i) => s.players[i].lastPlayedSeq);
      if (winners.length === 1) {
        const a = { n, player: displayName(s.players[winners[0]].name) };
        lines.push(
          isYou(s, winners[0])
            ? t('Tied on {n} sets; you played a card most recently.', a)
            : t('Tied on {n} sets; {player} played a card most recently.', a),
        );
      } else {
        lines.push(t('Tied on {n} sets with no tie-break left: a shared win.', { n }));
      }
    }
    return lines;
  }

  const st = factionStandings(s);
  const ranking = end.ranking ?? st.ranking;
  const [top, second, third] = ranking;
  const topName = localizeFaction(s, top);
  const secondName = localizeFaction(s, second);
  const tiedTopFactions = ranking.filter((f) => st.count[f] === st.count[top]);
  const topSlot = st.lastWin[top];
  const crownLine =
    tiedTopFactions.length > 1 && st.count[top] > 0 && topSlot >= 0
      ? t('Crowning! {factions} tied at {n} regions; {faction} is strongest for winning a region more recently (#{slot} {region}).', {
          factions: joinList(tiedTopFactions.map((f) => localizeFaction(s, f))),
          n: st.count[top],
          faction: topName,
          slot: topSlot + 1,
          region: s.map.regions[s.showdowns[topSlot].region]?.name ?? '',
        })
      : t('Crowning! Every region is decided. {faction} is the strongest faction.', { faction: topName });
  // No real 2nd-strongest faction when it holds 0 regions (its order vs. the 3rd is arbitrary): skip that tie-break.
  const hasSecond = st.count[second] > 0;
  const court = s.players.map((_, i) => scoringCourt(s, i, 'crowning', top));
  const lines = [
    crownLine,
    ...wildLine('crowning', top),
    ...s.players.map((p, i) =>
      hasSecond
        ? t('{player}: {n1} {f1}, {n2} {f2}.', {
            player: displayName(p.name),
            n1: court[i][top],
            f1: topName,
            n2: court[i][second],
            f2: secondName,
          })
        : t('{player}: {n1} {f1}.', { player: displayName(p.name), n1: court[i][top], f1: topName }),
    ),
  ];
  let winners = best(all, (i) => court[i][top]);
  if (winners.length > 1) {
    const tiedTop = winners;
    if (hasSecond) winners = best(tiedTop, (i) => court[i][second]);
    if (winners.length === 1) {
      const secondSlot = st.lastWin[second];
      const tiedSecond = st.count[second] === st.count[third] && st.count[second] > 0 && secondSlot >= 0;
      const you = isYou(s, winners[0]);
      const a = {
        players: joinList(tiedTop.map((i) => displayName(s.players[i].name))),
        f1: topName,
        winner: displayName(s.players[winners[0]].name),
        f2: secondName,
        f3: localizeFaction(s, third),
        slot: secondSlot + 1,
        region: tiedSecond ? (s.map.regions[s.showdowns[secondSlot].region]?.name ?? '') : '',
      };
      lines.push(
        tiedSecond
          ? you
            ? t('{players} tied on {f1}; you have the most {f2} (2nd strongest over {f3} via #{slot} {region}).', a)
            : t('{players} tied on {f1}; {winner} has the most {f2} (2nd strongest over {f3} via #{slot} {region}).', a)
          : you
            ? t('{players} tied on {f1}; you have the most {f2}.', a)
            : t('{players} tied on {f1}; {winner} has the most {f2}.', a),
      );
    } else {
      const tiedBoth = winners;
      const holder = wildcardHolder(s);
      if (tiedBoth.includes(holder)) {
        const a = { f1: topName, f2: secondName, winner: displayName(s.players[holder].name), card: t('Wildcard') };
        const you = isYou(s, holder);
        lines.push(
          hasSecond
            ? you
              ? t('Tied on {f1} and {f2}; you hold {card}, which wins ties.', a)
              : t('Tied on {f1} and {f2}; {winner} holds {card}, which wins ties.', a)
            : you
              ? t('Tied on {f1}; you hold {card}, which wins ties.', a)
              : t('Tied on {f1}; {winner} holds {card}, which wins ties.', a),
        );
        return lines;
      }
      winners = best(tiedBoth, (i) => -s.players[i].lastPlayedSeq);
      if (winners.length === 1) {
        const a = { f1: topName, f2: secondName, winner: displayName(s.players[winners[0]].name) };
        const you = isYou(s, winners[0]);
        lines.push(
          hasSecond
            ? you
              ? t('Tied on {f1} and {f2}; you stopped playing cards first.', a)
              : t('Tied on {f1} and {f2}; {winner} stopped playing cards first.', a)
            : you
              ? t('Tied on {f1}; you stopped playing cards first.', a)
              : t('Tied on {f1}; {winner} stopped playing cards first.', a),
        );
      } else {
        lines.push(
          hasSecond
            ? t('Tied on {f1} and {f2} with no tie-break left: a shared win.', { f1: topName, f2: secondName })
            : t('Tied on {f1} with no tie-break left: a shared win.', { f1: topName }),
        );
      }
    }
  }
  return lines;
}

/** Formats a single structured LogEvent in the active language. */
export function formatLogEvent(s: GameState, ev: LogEvent, endLines?: string[]): string {
  const rName = (r: number) => s.map.regions[r]?.name ?? '';
  const fName = (f: number) => localizeFaction(s, f);
  const pName = (pi: number) => displayName(s.players[pi]?.name ?? '');
  const you = 'player' in ev && isYou(s, ev.player);
  switch (ev.kind) {
    case 'start':
      return t('First turn: {player}.', { player: pName(ev.player) });
    case 'pass':
      return you ? t('You pass.') : t('{player} passes.', { player: pName(ev.player) });
    case 'summon': {
      const a = { player: pName(ev.player), faction: fName(ev.faction), region: rName(ev.region) };
      return you
        ? t('You bring a {faction} follower from {region} to court.', a)
        : t('{player} brings a {faction} follower from {region} to court.', a);
    }
    case 'no_effect': {
      const a = { player: pName(ev.player), card: localizeCard(s, ev.card) };
      return you ? t('You play {card}, with no effect.', a) : t('{player} plays {card}, with no effect.', a);
    }
    case 'rally': {
      const a = {
        player: pName(ev.player),
        card: localizeCard(s, { kind: 'rally', faction: ev.faction }),
        n: ev.count,
        faction: fName(ev.faction),
        region: rName(ev.region),
      };
      return you
        ? t('You play {card}: {n} {faction} into {region}.', a)
        : t('{player} plays {card}: {n} {faction} into {region}.', a);
    }
    case 'gather': {
      const parts = ev.placements.map((pl) =>
        t('{faction} into {region}', { faction: fName(pl.faction), region: rName(pl.region) }),
      );
      const a = { player: pName(ev.player), card: localizeCard(s, { kind: 'gather' }), details: parts.join(t(', ')) };
      return you ? t('You play {card}: {details}.', a) : t('{player} plays {card}: {details}.', a);
    }
    case 'bargain': {
      const a = {
        player: pName(ev.player),
        card: localizeCard(s, { kind: 'bargain' }),
        r1: rName(ev.regions[0]),
        s1: ev.slots[0] + 1,
        r2: rName(ev.regions[1]),
        s2: ev.slots[1] + 1,
        sealR: rName(ev.sealRegion),
        sealS: ev.sealSlot + 1,
      };
      return you
        ? t('You play {card}: {r1} moves to #{s1} and {r2} moves to #{s2}; {sealR} (#{sealS}) is sealed.', a)
        : t('{player} plays {card}: {r1} moves to #{s1} and {r2} moves to #{s2}; {sealR} (#{sealS}) is sealed.', a);
    }
    case 'shift':
    case 'scheme': {
      const a = {
        player: pName(ev.player),
        card: localizeCard(s, { kind: ev.kind }),
        f1: fName(ev.a.faction),
        r1: rName(ev.a.region),
        f2: ev.kind === 'shift' ? fName(ev.b.faction) : ev.b.map((f) => fName(f)).join(' + '),
        r2: rName(ev.kind === 'shift' ? ev.b.region : ev.region),
      };
      return you
        ? t('You play {card}: {f1} in {r1} swaps with {f2} in {r2}.', a)
        : t('{player} plays {card}: {f1} in {r1} swaps with {f2} in {r2}.', a);
    }
    case 'ops': {
      const parts = groupOps(ev.ops).map(({ op, n }) =>
        op.t === 'add'
          ? t('{n} {faction} into {region}', { n, faction: fName(op.f), region: rName(op.r) })
          : op.t === 'del'
            ? t('{n} {faction} out of {region}', { n, faction: fName(op.f), region: rName(op.r) })
            : t('{n} {faction} from {r1} to {r2}', { n, faction: fName(op.f), r1: rName(op.r), r2: rName(op.to) }),
      );
      const a = { player: pName(ev.player), card: localizeCard(s, ev.card), details: parts.join(t(', ')) };
      return you ? t('You play {card}: {details}.', a) : t('{player} plays {card}: {details}.', a);
    }
    case 'mimic': {
      const a = { player: pName(ev.player), card: t('Mimic'), copied: localizeCard(s, ev.copied), other: pName(ev.from) };
      return you ? t('You play {card}, copying {copied} from {other}.', a) : t('{player} plays {card}, copying {copied} from {other}.', a);
    }
    case 'showdown_win':
      return t('{region} falls to {faction}.', { region: rName(ev.region), faction: fName(ev.faction) });
    case 'showdown_unrest':
      return t('{region}: no clear winner, unrest ({n}/{limit}).', {
        region: rName(ev.region),
        n: ev.unrest,
        limit: UNREST_LIMIT,
      });
    case 'end_line': {
      const lines = endLines ?? formatEndExplanation(s);
      return lines[ev.index] ?? s.end?.explanation[ev.index] ?? '';
    }
  }
}
