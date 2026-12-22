// The game screen: puts the board, panels, prompt and hand together.

import { isPlayable } from '../engine/advanced';
import type { Card, GameState } from '../engine/types';
import { t } from '../i18n';
import {
  displayName,
  localizeCard,
  localizeCardHelp,
  localizeCardShort,
  localizeFaction,
  localizeMapShortName,
  mapTitle,
} from '../i18n/format';
import { isStackedPortrait, lastBoardWidth } from './boardLayout';
import { renderMap } from './boardView';
import { ICONS, cardIcon, crownCrestSvg, esc, settingsButton } from './html';
import { courtLeads } from './leads';
import { PORTRAIT, ROTATE_NOTICE, WIDE } from './media';
import {
  renderBoardHud,
  renderEnd,
  renderLog,
  renderMoveBanner,
  renderOrder,
  renderPlayersInner,
  renderStandings,
  renderTrack,
} from './panels';
import { clickables } from './selection';
import { titleParts } from './setupView';
import type { Clickables, UI } from './state';
import { autoPassKey, autoPassLeft, canAct, isPassAndPlay, viewerSeat } from './turn';
import { TUTORIAL_TOTAL_STEPS, tutorialAllowsCard, tutorialAllowsPass, tutorialFocus, tutorialStepNumber } from './tutorial';

function cardShort(s: GameState, c: Card): string {
  return localizeCardShort(s, c);
}

function cardHelp(s: GameState, c: Card): string {
  return localizeCardHelp(s, c);
}

/** Visual placement step indicator in the prompt bar (e.g. ✓ Red → +1 Blue → ✕ Yellow for Place 3). */
function renderPromptSteps(ui: UI, s: GameState): string {
  const sel = ui.sel;
  if (!sel) return '';
  if (sel.kind === 'gather') {
    const active = sel.regions.length;
    const pips = [0, 1, 2]
      .map((f) => {
        const fd = s.map.factions[f];
        const empty = s.supply[f] === 0 || (f < active && sel.regions[f] === null);
        const placed = !empty && f < active && sel.regions[f] !== null;
        const cur = !empty && f === active;
        const cls = ['ps-dot', placed ? 'done' : '', empty ? 'skip' : '', cur ? 'active' : ''].filter(Boolean).join(' ');
        const glyph = placed ? '✓' : empty ? '✕' : cur ? '+1' : '';
        return `<span class="${cls}" style="--fc:${fd.color};--fi:${fd.ink}">${glyph}</span>`;
      })
      .join('');
    return `<span class="place-steps" aria-hidden="true">${pips}</span>`;
  }
  if (sel.kind === 'rally') {
    const seat = viewerSeat(ui);
    const card = seat !== null ? s.players[seat].hand[sel.card] : null;
    if (card?.kind === 'rally' && card.faction !== undefined && s.supply[card.faction] > 0) {
      const fd = s.map.factions[card.faction];
      const count = Math.min(2, s.supply[card.faction]);
      return `<span class="place-steps" aria-hidden="true"><span class="ps-dot active" style="--fc:${fd.color};--fi:${fd.ink}">+${count}</span></span>`;
    }
  }
  return '';
}

/** Escapes prompt text and styles localized faction names with the same bold color treatment used in Help. */
function formatPlacementPrompt(s: GameState, text: string): string {
  const byName = new Map<string, string>();
  const patterns: string[] = [];
  for (let f = 0; f < s.map.factions.length; f++) {
    const name = esc(localizeFaction(s, f));
    if (!name || byName.has(name)) continue;
    byName.set(name, s.map.factions[f].id);
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const isCjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(name);
    patterns.push(isCjk ? escaped : `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`);
  }
  if (!patterns.length) return esc(text);
  const re = new RegExp(patterns.join('|'), 'gu');
  return esc(text).replace(re, (m) => `<b class="fname fname-${byName.get(m)}">${m}</b>`);
}

export function renderGame(ui: UI): string {
  const live = ui.state!;
  const scrubbing = !!live.end && ui.replayAt !== null && ui.timeline[ui.replayAt] !== undefined;
  const playingCatchup = !live.end && ui.catchupAt !== null && ui.catchup[ui.catchupAt] !== undefined;
  const s = scrubbing ? ui.timeline[ui.replayAt!] : playingCatchup ? ui.catchup[ui.catchupAt!].state : live;
  const fx = scrubbing ? null : playingCatchup ? ui.catchup[ui.catchupAt!].fx : ui.sel ? null : ui.activeFx;
  const viewUi = scrubbing || playingCatchup ? { ...ui, state: s, activeFx: fx } : { ...ui, activeFx: fx };
  const leads = courtLeads(s.players.map((p) => p.court));
  const emptyCl: Clickables = { regions: new Set<number>(), chips: new Set<string>(), slots: new Set<number>(), prompt: '' };
  const cl = scrubbing || playingCatchup ? emptyCl : clickables(ui);
  const seat = viewerSeat(ui);
  const me = seat !== null ? s.players[seat] : null;
  const myTurn = !scrubbing && !playingCatchup && canAct(ui);
  const passPlay = !ui.mp && isPassAndPlay(s);
  const selCard = ui.sel?.card;
  const portrait = PORTRAIT.matches;
  const stacked = isStackedPortrait(s.map);
  const mpBadge = ui.mp
    ? `<button data-act="mp-copy" class="ghost mp-pill" title="${esc(t('Copy room invite link'))}"><span class="mp-dot ${ui.mp.status}"></span>${esc(ui.mp.copied ? t('Copied!') : ui.mp.conn.code)}</button>`
    : ui.tutorial
      ? `<span class="daily-badge tut-badge">${esc(t('Tutorial'))}</span>`
      : ui.dailyDate
        ? `<span class="daily-badge" title="${esc(t('Daily Challenge {date}', { date: ui.dailyDate }))}">${esc(t('Daily'))}</span>`
        : '';
  const tut = ui.tutorial;
  const tutDone = tut?.step === 'done';
  const tutFocus = tut && !scrubbing && !playingCatchup ? tutorialFocus(tut, s, Boolean(ui.sel)) : null;
  const fullTitle = mapTitle(s.map);
  const tp = titleParts(s.map);
  const mapDisplay = tp.name;
  const shortMap = localizeMapShortName(s.map);
  // An elided eyebrow ("Roi d’") runs straight into the name in the one-line short title.
  const shortGap = /['’]$/.test(tp.before) ? '' : ' ';
  const handTitle = !me
    ? t('Spectating')
    : passPlay && me.name !== 'You'
      ? t("{player}'s cards", { player: displayName(me.name) })
      : t('Your cards');
  // The end screen explains the result itself, so the last move's banner would only cover the board. On upright
  // phones the map fills the board, so the banner would cover region names: there it only shows while replaying
  // opponent moves, and a pass shows as a tag on the player's panel instead (renderPlayersInner).
  const banner = live.end || (portrait && !playingCatchup) ? '' : renderMoveBanner(s, fx, playingCatchup ? { index: ui.catchupAt!, total: ui.catchup.length } : undefined);
  const boardHud = portrait ? renderBoardHud(ui, viewUi, s, fx, stacked, Boolean(ui.setup.hints) && !live.end, tutFocus) : '';
  const promptText = playingCatchup
    ? t('Replaying opponent moves ({n}/{total})', { n: ui.catchupAt! + 1, total: ui.catchup.length })
    : cl.prompt;
  const promptHtml =
    !playingCatchup && (tut || ui.sel?.kind === 'gather' || ui.sel?.kind === 'rally')
      ? formatPlacementPrompt(s, promptText)
      : esc(promptText);
  const tutBar = tut
    ? `<div class="tut-bar"><span class="tut-step">${esc(
        tutDone
          ? t('Tutorial complete')
          : t('Tutorial · {step}/{total}', { step: tutorialStepNumber(tut.step), total: TUTORIAL_TOTAL_STEPS }),
      )}</span><button type="button" data-act="tut-exit" class="ghost tut-exit">${esc(t('Exit'))}</button></div>`
    : '';
  const portraitHintsSheet =
    portrait && ui.setup.hints && ui.hintsOpen && !live.end
      ? `<div class="hints-sheet">${renderStandings(ui)}<button type="button" class="ghost hints-close" data-act="hints-toggle" aria-label="${esc(t('Close hints'))}">▴</button></div>`
      : '';
  return `
  <div class="game${stacked ? ' p-stack' : ''}" ${!stacked && lastBoardWidth ? `style="--bw:${lastBoardWidth}px"` : ''}>
    <header>
      <div class="hdr-title">
        ${crownCrestSvg(portrait ? 22 : 26)}
        <h1 class="hdr-brand" title="${esc(fullTitle)}" aria-label="${esc(fullTitle)}">
          <span class="title-full">${tp.before ? `<span class="hdr-eyebrow">${esc(tp.before)}</span>` : ''}<span class="hdr-map">${esc(mapDisplay)}</span>${tp.after ? `<span class="hdr-eyebrow">${esc(tp.after)}</span>` : ''}</span>
          <span class="title-short" aria-hidden="true">${tp.before ? `<span class="hdr-eyebrow-sm">${esc(tp.before)}</span>${shortGap}` : ''}<span class="hdr-map-sm" data-full="${esc(mapDisplay)}" data-short="${esc(shortMap)}">${esc(mapDisplay)}</span>${tp.after ? ` <span class="hdr-eyebrow-sm">${esc(tp.after)}</span>` : ''}</span>
        </h1>
        ${mpBadge}
      </div>
      <div class="hdr-actions">
        ${ui.mp || tut ? '' : `<button data-act="undo" class="ghost" ${ui.history.length && !live.end ? '' : 'disabled'} title="${esc(t('Take back your last action'))}" aria-label="${esc(t('Undo'))}">${ICONS.undo}<span class="lbl">${esc(t('Undo'))}</span></button>`}
        <button data-act="rules" class="ghost" title="${esc(t('How to play'))}" aria-label="${esc(t('Help'))}">${ICONS.help}<span class="lbl">${esc(t('Help'))}</span></button>
        <button data-act="menu" class="ghost" title="${esc(ui.mp ? t('Leave room') : tut ? t('Exit') : t('New game'))}" aria-label="${esc(ui.mp ? t('Leave room') : tut ? t('Exit') : t('New game'))}">${ICONS.newGame}<span class="lbl">${esc(ui.mp ? t('Leave') : tut ? t('Exit') : t('New game'))}</span></button>
        ${settingsButton()}
      </div>
    </header>
    ${renderOrder(viewUi, cl, tutFocus)}
    ${stacked ? '' : renderTrack(viewUi, tutFocus)}
    <section class="board">${renderMap(viewUi, cl)}${banner}${boardHud}</section>
    <section class="status">
      <div class="players">
        ${renderPlayersInner(ui, s, seat, scrubbing, playingCatchup, fx, leads, portrait && !stacked, !!live.end, tutFocus)}
      </div>
      ${WIDE.matches ? '' : renderLog(viewUi)}
      ${portraitHintsSheet}
    </section>
    <aside class="side">
      ${
        live.end
          ? renderEnd(ui)
          : `<div class="prompt ${myTurn || tutDone ? 'mine' : ''}${tut ? ' tut-prompt' : ''}">
        ${tutBar}
        <div class="prompt-text" aria-live="polite">${playingCatchup || cl.confirm || tutDone ? '' : renderPromptSteps(ui, s)}<span>${promptHtml}</span></div>
        ${ui.mp?.error ? `<div class="mp-err">${esc(ui.mp.error)}</div>` : ''}
        <div class="row${cl.choices?.length ? ' seal-row' : ''}">
          ${
            playingCatchup
              ? `<button data-act="catchup-step" data-n="-1" class="ghost" ${ui.catchupAt! <= 0 ? 'disabled' : ''} aria-label="${esc(t('Previous move'))}">◀</button><button data-act="catchup-step" data-n="1" class="ghost" ${ui.catchupAt! >= ui.catchup.length - 1 ? 'disabled' : ''} aria-label="${esc(t('Next move'))}">▶</button><button data-act="catchup-stop" class="primary">${esc(t('Done'))}</button>`
              : tutDone
                ? tut?.resume
                  ? `<button data-act="tut-exit" class="primary">${esc(t('Keep playing'))}</button>`
                  : `<button data-act="tut-continue" class="primary">${esc(t('Keep playing'))}</button><button data-act="tut-menu" class="ghost">${esc(t('New game'))}</button>`
                : `${(cl.choices ?? []).map((ch) => `<button data-act="${ch.act}" data-n="${ch.n}" class="primary"${ch.html ? ` aria-label="${esc(ch.label)}"` : ''}>${ch.html ?? esc(ch.label)}</button>`).join('')}${cl.confirm ? `<button data-act="confirm" class="primary">${esc(cl.confirm.label)}</button>` : ''}${ui.sel ? `<button data-act="cancel" class="ghost">${esc(t('Cancel'))}</button>` : ''}${!tut && myTurn && !ui.sel && ui.catchup.length > 0 ? `<button data-act="catchup-play" class="ghost replay-btn" title="${esc(t('Replay opponent moves since your last turn'))}">↺ ${esc(t('Replay'))}${ui.catchup.length > 1 ? ` (${ui.catchup.length})` : ''}</button>` : ''}${myTurn && s.phase === 'act' && !ui.sel && (!tut || tutorialAllowsPass(tut, s)) ? `<button data-act="pass" class="primary${tutFocus?.pass ? ' tut-focus' : ''}">${esc(t('Pass'))}${autoPassKey(ui) ? ` <span class="pass-count">${autoPassLeft(ui)}</span>` : ''}</button>` : ''}`
          }
        </div>
      </div>
      ${!portrait && ui.setup.hints ? renderStandings(ui) : ''}
      <div class="hand">
        <h2>${esc(handTitle)}</h2>
        ${
          me
            ? `<div class="cards">
          ${me.hand
            .map((c, i) => {
              const fd = c.faction !== undefined ? s.map.factions[c.faction] : null;
              const usable = myTurn && s.phase === 'act' && isPlayable(c) && (!tut || tutorialAllowsCard(tut, s, i));
              const cardFocus = Boolean(
                tutFocus?.cardKind && c.kind === tutFocus.cardKind && (c.kind !== 'rally' || c.faction === 0),
              );
              const emptySupply =
                (c.kind === 'rally' && s.supply[c.faction!] === 0) ||
                (c.kind === 'gather' && s.supply.every((n) => n === 0));
              // aria-disabled rather than disabled, so a long press can still show the card's text on an opponent's turn.
              return `<button class="card ${selCard === i ? 'selected' : ''} ${emptySupply ? 'supply-empty' : ''}${cardFocus ? ' tut-focus' : ''}" data-act="card" data-n="${i}" ${usable ? '' : 'aria-disabled="true"'} title="${esc(cardHelp(s, c))}" data-help="${esc(cardHelp(s, c))}" ${fd ? `style="--fc:${fd.color}"` : ''}>
                <span class="card-head"><span class="card-name">${esc(localizeCard(s, c)).replace(/-/g, '\u2011')}</span>${cardIcon(s, c, true)}</span><span class="card-help">${esc(cardShort(s, c))}</span></button>`;
            })
            .join('') ||
            // On your turn the prompt already says you have no cards left.
            (myTurn && s.phase === 'act' ? '' : `<p class="muted">${esc(t('No cards left.'))}</p>`)}
        </div>`
            : `<p class="muted">${esc(t('You are watching this game live.'))}</p>`
        }
      </div>`
      }
      ${WIDE.matches ? renderLog(viewUi) : ''}
    </aside>
  </div>`;
}

/** Covers the app when a phone is held sideways (shown by CSS only, see .rotate-notice). */
export function renderRotateNotice(): string {
  const active = ROTATE_NOTICE.matches;
  const phone = `<svg viewBox="0 0 48 48" width="56" height="56" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="15" y="5" width="18" height="34" rx="3.5"/><path d="M21.5 34h5"/><path d="M8 26a16 16 0 0 0 9 14"/><path d="M13 41.5l4-1.5-1.5-4"/></svg>`;
  return `<div class="rotate-notice"${active ? ' role="status"' : ' aria-hidden="true"'}>${phone}<p>${esc(t('Turn your phone upright'))}</p></div>`;
}
