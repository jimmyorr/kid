// Picking a move: what can be tapped next, and the prompt that says so.

import { isSwapKind } from '../engine/advanced';
import { hasPlayable, isNoEffect, mimicSources, movesForCard, regionName, summonMoves, topDiscard } from '../engine/game';
import type { Move, OpsMove, Pick } from '../engine/types';
import { joinList, t } from '../i18n';
import { displayName, localizeCard, localizeFaction } from '../i18n/format';
import { factionDot } from './html';
import type { Clickables, Sel, Tok, UI } from './state';
import { canAct, isPassAndPlay, viewerSeat } from './turn';
import { tutorialFilterTargets, tutorialPrompt } from './tutorial';

export const tokKey = (x: Tok) => (x.k === 'region' ? `r${x.r}` : x.k === 'chip' ? `c${x.r}.${x.f}` : `f${x.fs.join('')}`);

/** The tap sequences that pick an ops move. Runs of followers taken from one region can be tapped in any order. */
function opsPaths(m: OpsMove): Tok[][] {
  const swap = isSwapKind(m.kind);
  const toks: Tok[] = [];
  const ops = m.ops;
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i];
    if (o.t === 'add') {
      const fs = [o.f];
      while (ops[i + 1]?.t === 'add' && ops[i + 1].r === o.r) fs.push(ops[++i].f);
      toks.push({ k: 'region', r: o.r, role: 'place' }, { k: 'facs', fs });
    } else if (o.t === 'del') toks.push({ k: 'chip', r: o.r, f: o.f, role: 'remove' });
    else if (swap) toks.push({ k: 'chip', r: o.r, f: o.f, role: o.r === ops[0].r ? 'swapA' : 'swapB' });
    else {
      toks.push({ k: 'chip', r: o.r, f: o.f, role: 'move' });
      // Both followers of an Exodus go to the same place: ask for the destination once, after the last one.
      if (ops[i + 1]?.t !== 'mv') toks.push({ k: 'region', r: o.to, role: 'dest' });
    }
  }
  // Two chips in a row from the same region: either order.
  let paths: Tok[][] = [toks];
  for (let i = 0; i + 1 < toks.length; i++) {
    const a = toks[i];
    const b = toks[i + 1];
    if (a.k === 'chip' && b.k === 'chip' && a.r === b.r && a.f !== b.f)
      paths = paths.flatMap((p) => [p, [...p.slice(0, i), p[i + 1], p[i], ...p.slice(i + 2)]]);
  }
  return paths;
}

/** Moves for the selected card, or for the card Mimic is copying (as that card's own moves). */
export function cands(ui: UI, sel: Sel): Move[] {
  const s = ui.state!;
  const all = movesForCard(s, sel.card);
  if (sel.copyFrom === undefined) return all;
  return all.flatMap((m) => (m.kind === 'mimic' && m.from === sel.copyFrom && m.move ? [m.move] : []));
}

/** Ops moves matching the taps so far, each with the tap sequence that reaches it. */
export function opsMatches(ui: UI, sel: Extract<Sel, { kind: 'ops' }>): { move: OpsMove; path: Tok[] }[] {
  const pre = sel.path.map(tokKey);
  const out: { move: OpsMove; path: Tok[] }[] = [];
  for (const m of cands(ui, sel)) {
    if (!('ops' in m) || !m.ops.length) continue;
    for (const path of opsPaths(m)) if (pre.every((k, i) => path[i] && tokKey(path[i]) === k)) out.push({ move: m, path });
  }
  return out;
}

export const chipKey = (p: Pick) => `${p.region}:${p.faction}`;
const samePick = (a: Pick | null, b: Pick | null) => !!a && !!b && a.region === b.region && a.faction === b.faction;

/** Region in each order slot, with a pending Swap order previewed once both slots are picked. */
export function shownOrder(ui: UI): number[] {
  const s = ui.state!;
  const regions = s.order.map((o) => o.region);
  if (ui.sel?.kind === 'bargain' && ui.sel.slots.length === 2) {
    const [a, b] = ui.sel.slots;
    [regions[a], regions[b]] = [regions[b], regions[a]];
  }
  return regions;
}

export function clickables(ui: UI): Clickables {
  const s = ui.state!;
  const c: Clickables = { regions: new Set(), chips: new Set(), slots: new Set(), prompt: '' };
  if (s.end) return c;
  if (ui.tutorial) {
    const tTargets = tutorialFilterTargets(ui.tutorial, s, ui.sel);
    return { ...tTargets, prompt: tutorialPrompt(ui.tutorial, s, ui.sel) };
  }
  const seat = viewerSeat(ui);
  if (!canAct(ui) || seat === null) {
    const cur = s.players[s.current];
    const curName = displayName(cur.name);
    if (ui.mp && ui.mp.status !== 'connected') {
      c.prompt = ui.mp.status === 'offline' ? t('Offline — waiting for connection…') : t('Reconnecting to room…');
    } else if (ui.mp && seat === null) {
      c.prompt = t("Spectating — {player}'s turn.", { player: curName });
    } else if (ui.mp && seat === s.current) {
      c.prompt = t('Sending move…');
    } else {
      c.prompt = cur.bot ? t('{player} is thinking…', { player: curName }) : t('Waiting for {player}…', { player: curName });
    }
    return c;
  }
  const passPlay = !ui.mp && isPassAndPlay(s);
  const rawWho = s.players[seat].name;
  const who = displayName(rawWho);
  const selfTurn = !passPlay || rawWho === 'You';
  if (s.phase === 'summon') {
    for (const m of summonMoves(s)) if (m.kind === 'summon' && m.pick) c.chips.add(chipKey(m.pick));
    c.prompt = selfTurn
      ? t('Pick any follower on the board to join your court.')
      : t('{player}: pick any follower on the board to join your court.', { player: who });
    return c;
  }
  const sel = ui.sel;
  if (!sel) {
    c.prompt = hasPlayable(s.players[seat])
      ? selfTurn
        ? t('Your turn: play a card or pass.')
        : t("{player}'s turn: play a card or pass.", { player: who })
      : selfTurn
        ? t('You have no cards left, so you can only pass.')
        : t('{player} has no cards left and can only pass.', { player: who });
    return c;
  }
  const cand = cands(ui, sel);
  const only = cand.length === 1 ? cand[0] : null;
  const noEffect = only && isNoEffect(only);
  if (noEffect) {
    const card = s.players[seat].hand[sel.card];
    if (sel.copyFrom !== undefined) {
      // A copied card with no target: play the Mimic itself with no effect showing what it copied.
      const mm = movesForCard(s, sel.card).find((m) => m.kind === 'mimic' && m.from === sel.copyFrom);
      c.prompt = t('This card has no legal target right now. You can still play it (and still take a follower).');
      if (mm) c.confirm = { label: t('Play with no effect'), move: mm };
      return c;
    }
    const emptyNote =
      card?.kind === 'rally' && card.faction !== undefined && s.supply[card.faction] === 0
        ? `${t('No {factions} left in supply.', { factions: localizeFaction(s, card.faction) })} `
        : card?.kind === 'gather' && s.supply.every((n) => n === 0)
          ? `${t('No {factions} left in supply.', { factions: joinList([0, 1, 2].map((k) => localizeFaction(s, k))) })} `
          : '';
    c.prompt = emptyNote + t('This card has no legal target right now. You can still play it (and still take a follower).');
    c.confirm = { label: t('Play with no effect'), move: only };
    return c;
  }
  if (sel.copyFrom !== undefined) {
    const from = s.players[sel.copyFrom];
    const top = topDiscard(from);
    if (top) c.prompt = `${t('Copying {card} from {player}.', { card: localizeCard(s, top), player: displayName(from.name) })} `;
  }
  const pre = c.prompt;
  switch (sel.kind) {
    case 'mimic': {
      ui.pickOptions = mimicSources(s).map((x) => ({ k: 'player', p: x.from }));
      c.choices = mimicSources(s).map((x, i) => ({
        label: t('{card} from {player}', { card: localizeCard(s, x.card), player: displayName(s.players[x.from].name) }),
        act: 'pick',
        n: i,
      }));
      c.prompt = t('Pick whose last card to copy.');
      break;
    }
    case 'ops': {
      const ms = opsMatches(ui, sel);
      const n = sel.path.length;
      const next = new Map<string, Tok>();
      for (const x of ms) if (x.path.length > n) next.set(tokKey(x.path[n]), x.path[n]);
      const toks = [...next.values()];
      const first = toks[0];
      ui.pickOptions = [];
      for (const x of toks) {
        if (x.k === 'region') c.regions.add(x.r);
        else if (x.k === 'chip') c.chips.add(chipKey({ region: x.r, faction: x.f }));
        else {
          ui.pickOptions.push(x);
          const counts = [0, 1, 2].map((f) => x.fs.filter((g) => g === f).length);
          (c.choices ??= []).push({
            label: [0, 1, 2]
              .filter((f) => counts[f])
              .map((f) => `+${counts[f]} ${localizeFaction(s, f)}`)
              .join(' '),
            // One follower circle per follower added, like the board and supply.
            html: `<span class="choice-dots" aria-hidden="true">+${x.fs.map((f) => factionDot(s, f, undefined, 'choice-dot')).join('')}</span>`,
            act: 'pick',
            n: ui.pickOptions.length - 1,
          });
        }
      }
      const card = s.players[seat].hand[sel.card];
      const copied = sel.copyFrom !== undefined ? topDiscard(s.players[sel.copyFrom]) : null;
      const cf = (copied ?? card)?.faction ?? 0;
      c.prompt =
        pre +
        (!first
          ? ''
          : first.k === 'facs'
            ? t('Pick which followers to add to {region}.', {
                region: regionName(s, [...sel.path].reverse().find((x): x is Extract<Tok, { k: 'region' }> => x.k === 'region')?.r ?? 0),
              })
            : first.k === 'region'
              ? first.role === 'dest'
                ? t('Pick a bordering region to move them into.')
                : t('Pick a highlighted region.')
              : first.role === 'remove'
                ? toks.every((x) => x.k === 'chip' && x.f === first.f)
                  ? t('Pick a {faction} follower to remove.', { faction: localizeFaction(s, first.f) })
                  : t('Pick a follower to remove.')
                : first.role === 'move'
                  ? t('Pick a follower to move.')
                  : first.role === 'swapA'
                    ? t('Pick a {faction} follower to swap away.', { faction: localizeFaction(s, cf) })
                    : t('Pick a follower to swap with.'));
      break;
    }
    case 'rally': {
      for (const m of cand) if (m.kind === 'rally' && m.region !== null) c.regions.add(m.region);
      const rf = s.players[seat].hand[sel.card]?.faction;
      c.prompt =
        rf !== undefined && s.supply[rf] === 1
          ? t('Pick a highlighted region for the last {faction} follower in supply.', { faction: localizeFaction(s, rf) })
          : t('Pick a highlighted region for the 2 new followers.');
      break;
    }
    case 'gather': {
      const f = sel.regions.length;
      for (const m of cand) if (m.kind === 'gather' && m.regions[f] !== null) c.regions.add(m.regions[f]!);
      const out = [0, 1, 2].filter((k) => s.supply[k] === 0);
      const base = t('Pick a region for the {faction} follower.', { faction: localizeFaction(s, f) });
      c.prompt = out.length
        ? `${base} ${t('No {factions} left in supply.', { factions: joinList(out.map((k) => localizeFaction(s, k))) })}`
        : base;
      break;
    }
    case 'bargain': {
      if (sel.slots.length < 2) {
        for (const m of cand) if (m.kind === 'bargain' && m.slots) m.slots.forEach((x) => !sel.slots.includes(x) && c.slots.add(x));
        // Clicking the already-picked region un-picks it.
        sel.slots.forEach((x) => c.slots.add(x));
        c.prompt = sel.slots.length
          ? t('Pick the second region to swap with.')
          : t('Pick two upcoming regions on the map or order bar to swap.');
      } else {
        // The order bar now previews the swap, so each slot shows the region that will end up there.
        const shown = shownOrder(ui);
        sel.slots.forEach((x) => c.slots.add(x));
        c.choices = [...sel.slots]
          .sort((a, b) => a - b)
          .map((x) => ({ label: t('Seal {region} (#{n})', { region: regionName(s, shown[x]), n: x + 1 }), act: 'slot', n: x }));
        c.prompt = t('Swap previewed above. Pick which region to seal (it can’t be swapped again).');
      }
      // The map's regions can be tapped too, standing for their boxes in the order bar.
      const shown = shownOrder(ui);
      for (const x of c.slots) c.regions.add(shown[x]);
      break;
    }
    case 'shift': {
      for (const m of cand) {
        if (m.kind !== 'shift' || !m.a || !m.b) continue;
        if (!sel.a) c.chips.add(chipKey(m.a)), c.chips.add(chipKey(m.b));
        else if (samePick(m.a, sel.a)) c.chips.add(chipKey(m.b));
        else if (samePick(m.b, sel.a)) c.chips.add(chipKey(m.a));
      }
      c.prompt = sel.a ? t('Pick a follower in another region to swap with.') : t('Pick the first follower to swap.');
      break;
    }
    case 'scheme': {
      for (const m of cand) {
        if (m.kind !== 'scheme' || !m.a || m.region === null) continue;
        if (!sel.a) {
          c.chips.add(chipKey(m.a));
          continue;
        }
        if (!samePick(m.a, sel.a) || (sel.region !== null && m.region !== sel.region)) continue;
        const rest = [...m.b];
        if (!sel.b.every((x) => (rest.includes(x) ? (rest.splice(rest.indexOf(x), 1), true) : false))) continue;
        for (const x of rest) c.chips.add(chipKey({ region: m.region, faction: x }));
      }
      c.prompt = !sel.a
        ? t('Pick the single follower to swap away.')
        : sel.b.length
          ? t('Pick the second follower from that region.')
          : t('Pick a follower in a bordering region (you’ll take two if it has two or more).');
      break;
    }
  }
  if (pre && !c.prompt.startsWith(pre)) c.prompt = pre + c.prompt;
  return c;
}

/** Pending +1 placement on (region, faction) during a multi-step Place 3 selection. */
export function stagedGatherDelta(ui: UI, region: number, faction: number): number {
  return ui.sel?.kind === 'gather' && ui.sel.regions[faction] === region ? 1 : 0;
}

/** Pending -1 supply debit for `faction` during a multi-step Place 3 selection. */
export function stagedSupplyUsed(ui: UI, faction: number): number {
  return ui.sel?.kind === 'gather' && ui.sel.regions[faction] !== undefined && ui.sel.regions[faction] !== null ? 1 : 0;
}
