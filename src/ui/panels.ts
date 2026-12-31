// The panels around the board: order bar, unrest, players, log and result.

import { nextSlot, UNREST_LIMIT } from '../engine/game';
import type { GameState } from '../engine/types';
import { joinList, t } from '../i18n';
import { displayName, formatEndExplanation, formatLogEvent, localizeFaction, localizeOffshore } from '../i18n/format';
import { paletteById, regionColors } from '../maps/palettes';
import { lastBoardWidth } from './boardLayout';
import { flashAttrs } from './highlights';
import { cardIcon, crownCrestSvg, esc, factionDot } from './html';
import type { Lead } from './leads';
import { PORTRAIT } from './media';
import type { MoveFx } from './moveFx';
import { renderWinGraph } from './replay';
import { shownOrder, stagedSupplyUsed } from './selection';
import type { Clickables, UI } from './state';
import { isPassAndPlay, viewerSeat } from './turn';
import type { TutorialFocus } from './tutorial';

/** Compact floating callout on the map showing what a bot or remote opponent just did. */
export function renderMoveBanner(s: GameState, fx: MoveFx | null, stepInfo?: { index: number; total: number }): string {
  if (!fx || fx.own) return '';
  let badge = '';
  if (fx.cardKind) {
    badge = cardIcon(s, { kind: fx.cardKind, faction: fx.badgeFaction });
  } else if (fx.moveKind === 'summon' && fx.badgeFaction !== undefined) {
    const f = s.map.factions[fx.badgeFaction];
    badge = `<span class="mb-dot" style="background:${f.color}" aria-hidden="true"></span>`;
  } else if (fx.moveKind === 'pass') {
    badge = '<span class="mb-pass" aria-hidden="true">⏭</span>';
  }
  const stepTag = stepInfo ? `<span class="mb-step">${stepInfo.index + 1}/${stepInfo.total}</span>` : '';
  const detail = fx.detail ? `<span class="mb-detail">· ${esc(fx.detail)}</span>` : '';
  return `<div class="move-banner" role="status" aria-live="polite">${stepTag}${badge}<span class="mb-text"><b>${esc(fx.actorName)}</b> ${esc(fx.headline)} ${detail}</span></div>`;
}

/** Portrait phone docked Supply pill anchored at the bottom of the map frame. */
function renderBoardSupplyPill(ui: UI, s: GameState, fx: MoveFx | null, stacked = false): string {
  const fxAge = fx ? Math.max(0, performance.now() - fx.at) : 0;
  let twoDigit = false;
  const dots = [0, 1, 2]
    .map((f) => {
      const n = Math.max(0, s.supply[f] - stagedSupplyUsed(ui, f));
      if (n >= 10) twoDigit = true;
      const fa = flashAttrs(ui, `sup:${f}`);
      const fxArc = fx?.arcs.find((a) => a.fromSupply && a.faction === f);
      const empty = n === 0 ? ' empty' : '';
      const delayStyle = fxArc ? `--fd:${Math.round(fxArc.delayMs - fxAge)}ms;` : fa.style;
      return factionDot(s, f, n, `small${empty} ${fxArc ? 'flash' : fa.cls}`, {
        style: delayStyle,
        title: t('{faction} supply: {n}', { faction: localizeFaction(s, f), n }),
      });
    })
    .join('');
  const tight = !stacked && lastBoardWidth > 0 && (lastBoardWidth < 152 || (twoDigit && lastBoardWidth < 176));
  return `<div class="board-supply${tight ? ' compact' : ''}" aria-label="${esc(t('Follower supply'))}"><span class="bs-lbl">${esc(t('Supply'))}</span>${dots}</div>`;
}

/** Portrait board overlay HUD: bottom Supply pill (side-by-side) or Unrest+Supply bar (stacked). */
export function renderBoardHud(ui: UI, viewUi: UI, s: GameState, fx: MoveFx | null, stacked: boolean, tutFocus?: TutorialFocus | null): string {
  const supply = renderBoardSupplyPill(ui, s, fx, stacked);
  if (!stacked) return supply;
  return `<div class="board-hud">${renderTrack(viewUi, tutFocus)}${supply}</div>`;
}

/** Renders the player cards list (shared by full renderGame and in-place patchReplayView). */
export function renderPlayersInner(
  ui: UI,
  s: GameState,
  seat: number | null,
  scrubbing: boolean,
  playingCatchup: boolean,
  fx: MoveFx | null,
  leads: Lead[][],
  tutFocus?: TutorialFocus | null,
): string {
  // Upright phones: tag each player who has passed since the last card was played, as they'd say at the table.
  const n = s.players.length;
  const passedNow = new Set<number>(
    PORTRAIT.matches && !s.end ? Array.from({ length: s.consecutivePasses }, (_, k) => (s.current - 1 - k + 2 * n) % n) : [],
  );
  return s.players
    .map((p, i) => {
      const seatInfo = ui.mp?.room?.seats[i];
      const connDot =
        seatInfo && seatInfo.kind === 'human'
          ? `<span class="mp-dot ${seatInfo.connected ? 'connected' : 'reconnecting'}" title="${esc(seatInfo.connected ? t('Online') : t('Away'))}"></span>`
          : '';
      const spin = i === s.current && !s.end && !scrubbing && !playingCatchup && (ui.thinking || (ui.mp && p.bot)) ? ' <span class="spinner" aria-hidden="true"></span>' : '';
      const active = playingCatchup ? fx?.actor === i : i === s.current && !s.end;
      const nCards = p.hand.length;
      const nSets = Math.min(...p.court);
      const cardTxt = nCards === 1 ? t('1 card') : t('{n} cards', { n: nCards });
      const setTxt = nSets === 1 ? t('1 set') : t('{n} sets', { n: nSets });
      const passTag = PORTRAIT.matches && passedNow.has(i) ? `<span class="pass-tag">${esc(t('Passed'))}</span>` : '';
      const courtFocus = Boolean(tutFocus?.court && i === 0);
      return `<div class="player ${active ? 'active' : ''}${courtFocus ? ' tut-focus' : ''}" ${leadTitle(s, leads[i])}>${leadStripe(s, leads[i])}
        <div class="phead"><div class="pname">${connDot}${esc(displayName(p.name))}${ui.mp && seat === i ? ` <span class="muted">${esc(t('(you)'))}</span>` : ''}${spin}</div>${passTag}</div>
        <div class="court"><span class="court-lbl">${esc(t('court'))}:</span> ${[0, 1, 2]
          .map((f) => {
            const fa = flashAttrs(ui, `p:${i}:${f}`);
            const fxCourt = playingCatchup && fx?.moveKind === 'summon' && fx.actor === i && fx.badgeFaction === f;
            return factionDot(s, f, p.court[f], fxCourt ? 'flash' : fa.cls, { style: fxCourt ? '' : fa.style });
          })
          .join('')}</div>
        <div class="muted pmeta">${esc(cardTxt)} · ${esc(setTxt)}</div>
      </div>`;
    })
    .join('');
}

/** The unrest track shown on phones, where the board leaves the offshore label off. Uses a short fixed label so it never truncates. */
export function renderTrack(ui: UI, tutFocus?: TutorialFocus | null): string {
  const s = ui.state!;
  const label = t('Unrest');
  const slots = Array.from({ length: UNREST_LIMIT }, (_, i) => {
    const fa = flashAttrs(ui, `u:${i}`);
    return `<i class="${i < s.unrest ? 'on' : ''} ${fa.cls}" ${fa.style ? `style="${fa.style}"` : ''}>✕</i>`;
  }).join('');
  return `<div class="track${tutFocus?.track ? ' tut-focus' : ''}" title="${esc(t('{offshore} invades at {limit} unrest', { offshore: localizeOffshore(s.map), limit: UNREST_LIMIT }))}" aria-label="${esc(t('Unrest {n} of {limit}', { n: s.unrest, limit: UNREST_LIMIT }))}"><span class="track-name">${esc(label)}</span><span class="track-slots">${slots}</span></div>`;
}

/** The game log. On portrait phones it shows only the latest moves until tapped. */
export function renderLog(ui: UI): string {
  const s = ui.state!;
  const endLines = s.end ? formatEndExplanation(s) : undefined;
  const entries = s.events && s.events.length === s.log.length ? s.events.map((ev) => formatLogEvent(s, ev, endLines)) : s.log;
  // Collapsed: what happened since your last move (at most two lines), or else the last line.
  const from = Math.max(Math.min(ui.logSeen, entries.length - 1), entries.length - 2);
  const lines = entries
    .map((l, i) => `<div class="${i >= ui.logSeen && !s.end ? 'new' : ''} ${i >= from ? 'latest' : ''}">${esc(l)}</div>`)
    .join('');
  const toggle = PORTRAIT.matches ? ` data-act="log" role="button" tabindex="0" aria-expanded="${!!ui.logOpen}"` : '';
  // The wrapper keeps the log's place on phones, where the open log spreads up over the board.
  return `<div class="log-wrap"><div class="log ${PORTRAIT.matches && ui.logOpen ? 'open' : ''}"${toggle} aria-label="${esc(t('Game log'))}">${lines}</div></div>`;
}

/** Colored stripe on a player panel: one segment per faction they lead in court, dashed when tied. */
function leadStripe(s: GameState, leads: Lead[]): string {
  if (!leads.length) return '';
  return `<span class="lead-stripe" aria-hidden="true">${leads
    .map(({ faction, tied }) => {
      const c = s.map.factions[faction].color;
      return `<i style="background:${tied ? `repeating-linear-gradient(${c} 0 7px, var(--panel) 7px 11px)` : c}"></i>`;
    })
    .join('')}</span>`;
}

function leadTitle(s: GameState, leads: Lead[]): string {
  if (!leads.length) return '';
  const parts = leads.map(({ faction, tied }) =>
    tied ? t('{faction} (tied)', { faction: localizeFaction(s, faction) }) : localizeFaction(s, faction),
  );
  return `title="${esc(t('Wins if {factions} ends on top', { factions: parts.join(t(' or ')) }))}"`;
}

export function renderOrder(ui: UI, cl: Clickables, tutFocus?: TutorialFocus | null): string {
  const s = ui.state!;
  const next = s.end ? -1 : nextSlot(s);
  const sel = ui.sel?.kind === 'bargain' ? ui.sel.slots : [];
  const previewing = sel.length === 2;
  const shown = shownOrder(ui);
  const fills = regionColors(s.map, paletteById(ui.setup.palette));
  return `<nav class="order" aria-label="${esc(t('Order regions are decided'))}">${s.order
    .map((o, i) => {
      const ri = shown[i];
      const r = s.map.regions[ri];
      const mk = s.regions[ri].marker;
      let status = '';
      let statusText = '';
      if (o.resolved) {
        status = mk === 'unrest' ? `<span class="unrest-mark" title="${esc(t('unrest'))}">✕</span>` : factionDot(s, mk as number, undefined, 'small');
        statusText = mk === 'unrest' ? `, ${t('unrest')}` : `, ${t('{faction} control', { faction: localizeFaction(s, mk as number) })}`;
      }
      // During Rally / Place 3 an upcoming slot can stand in for its region on the map. Only the map regions light
      // up then, though: lighting all eight slots too made it unclear where to tap. Slots light up only when the
      // order itself is being picked (Swap order).
      const pickRegion = !o.resolved && cl.regions.has(ri);
      const clickable = cl.slots.has(i) || pickRegion;
      const lit = cl.slots.has(i);
      const fa = flashAttrs(ui, `s:${i}`);
      const fxSlot =
        ui.activeFx &&
        (ui.activeFx.swappedSlots?.includes(i) || ui.activeFx.sealedSlot === i);
      const cls = ['slot', o.resolved ? 'done' : '', i === next ? 'next' : '', lit ? 'clickable' : '', sel.includes(i) ? 'picked' : '', previewing && sel.includes(i) ? 'preview' : '', fxSlot ? 'flash' : fa.cls, tutFocus?.slot === i ? 'tut-focus' : ''].join(' ');
      const sealed = o.sealed && !o.resolved;
      const label = `#${i + 1} ${r.name}${sealed ? `, ${t('sealed')}` : ''}${statusText}${i === next ? `, ${t('next')}` : ''}`;
      return `<button class="${cls}" ${!fxSlot && fa.style ? `style="${fa.style}"` : ''} data-act="slot" data-n="${i}" title="${esc(r.name)}" aria-label="${esc(label)}" ${clickable ? '' : 'aria-disabled="true"'}>
        <span class="slot-top"><span class="num">${i + 1}</span><span class="swatch" style="background:${fills[ri]}"></span><span class="slot-end">${sealed ? `<span class="seal" title="${esc(t('sealed'))}">🔒</span>` : ''}${status}</span></span>
        <span class="rname">${esc(r.name)}</span></button>`;
    })
    .join('')}</nav>`;
}

export function renderEnd(ui: UI): string {
  const s = ui.state!;
  const end = s.end!;
  const w = end.winners;
  const seat = viewerSeat(ui);
  const soloMe = !isPassAndPlay(s) && seat !== null;
  const names = w.map((i) => (soloMe && i === seat ? t('You') : displayName(s.players[i].name)));
  let explanation = formatEndExplanation(s);
  // In a three-player game a forfeit has no single winner, so the forfeit itself is the headline.
  const forfeited = end.kind === 'forfeit' && w.length > 1 ? explanation[0].replace(/[.。]$/, '') : '';
  if (forfeited) explanation = [];
  const title = forfeited
    ? forfeited
    : w.length > 1
      ? t('{players} share the win', { players: joinList(names) })
      : (soloMe && w[0] === seat) || s.players[w[0]].name === 'You'
        ? t('You win!')
        : t('{player} wins', { player: displayName(s.players[w[0]].name) });
  const actions = ui.mp
    ? `<div class="row">${seat !== null ? `<button data-act="mp-rematch" class="primary">${esc(t('Rematch'))}</button>` : ''}<button data-act="mp-leave" class="ghost">${esc(t('Leave room'))}</button></div>`
    : ui.dailyDate
      ? `<div class="row"><button data-act="daily-share" class="primary">${esc(ui.dailyCopied ? t('Copied!') : t('Share result'))}</button><button data-act="daily-start" class="ghost">${esc(t('Replay daily'))}</button><button data-act="menu" class="ghost">${esc(t('Menu'))}</button></div>`
      : `<div class="row"><button data-act="start" class="primary">${esc(t('Play again'))}</button><button data-act="menu" class="ghost">${esc(t('Change setup'))}</button></div>`;
  const cursor = ui.replayAt ?? Math.max(0, ui.timeline.length - 1);
  // Only the headline is a live region: the rest re-renders while scrubbing the replay and shouldn't be announced.
  return `<section class="result">
    <div class="faction-hairline result-hairline" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="result-head" role="status">${crownCrestSvg(28)}<h2>${esc(title)}</h2></div>
    ${explanation.map((l) => `<p>${esc(l)}</p>`).join('')}
    ${ui.timeline.length > 1 ? renderWinGraph(ui.timeline, cursor, esc) : ''}
    ${actions}
  </section>`;
}
