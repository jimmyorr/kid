import { UNREST_LIMIT, factionStandings } from '../engine/game';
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
}

function best(ids: number[], score: (i: number) => number): number[] {
  const top = Math.max(...ids.map(score));
  return ids.filter((i) => score(i) === top);
}

/** Formats the game-over explanation in the viewer's active language directly from structured state. */
export function formatEndExplanation(s: GameState): string[] {
  const end = s.end;
  if (!end) return [];
  const all = s.players.map((_, i) => i);
  if (end.kind === 'invasion') {
    const sets = s.players.map((p) => Math.min(...p.court));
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
  const lines = [
    crownLine,
    ...s.players.map((p) =>
      hasSecond
        ? t('{player}: {n1} {f1}, {n2} {f2}.', {
            player: displayName(p.name),
            n1: p.court[top],
            f1: topName,
            n2: p.court[second],
            f2: secondName,
          })
        : t('{player}: {n1} {f1}.', { player: displayName(p.name), n1: p.court[top], f1: topName }),
    ),
  ];
  let winners = best(all, (i) => s.players[i].court[top]);
  if (winners.length > 1) {
    const tiedTop = winners;
    if (hasSecond) winners = best(tiedTop, (i) => s.players[i].court[second]);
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
      winners = best(tiedBoth, (i) => -s.players[i].emptiedSeq);
      if (winners.length === 1) {
        const a = { f1: topName, f2: secondName, winner: displayName(s.players[winners[0]].name) };
        const you = isYou(s, winners[0]);
        lines.push(
          hasSecond
            ? you
              ? t('Tied on {f1} and {f2}; you played all cards first.', a)
              : t('Tied on {f1} and {f2}; {winner} played all cards first.', a)
            : you
              ? t('Tied on {f1}; you played all cards first.', a)
              : t('Tied on {f1}; {winner} played all cards first.', a),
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
