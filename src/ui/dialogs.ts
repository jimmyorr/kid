// The game menu, settings, rules and leave-game dialogs.

import { ADVANCED_DECK } from '../engine/advanced';
import { UNREST_LIMIT } from '../engine/game';
import type { GameState, MapDef } from '../engine/types';
import { LANGUAGE_OPTIONS, browserLanguage, getLangChoice, t, type LangChoice } from '../i18n';
import { displayName, localizeCard, localizeCardHelp, localizeOffshore } from '../i18n/format';
import { MAPS } from '../maps';
import { PALETTES, paletteById, regionColors, type Palette } from '../maps/palettes';
import { schematicOn } from './boardView';
import { esc, seg } from './html';
import { changeOpen, renderChange } from './lobbyView';
import { isApp, WEB_URL } from './native';
import { THEMES } from './setupUrl';
import type { UI } from './state';
import { forfeitSeat, isPassAndPlay } from './turn';

export const SHOW_PALETTE_SETTING = false;
const localizedThemes = () => THEMES.map((o) => ({ id: o.id, label: t(o.label) }));

/** From package.json, filled in by vite.config.ts. */
declare const __APP_VERSION__: string;

/** Settings dialog: language (its own sub-page), theme, schematic, sound, version, and map colors when SHOW_PALETTE_SETTING is on. */
function renderSettings(ui: UI): string {
  const map = ui.state?.map ?? MAPS.find((m) => m.id === ui.setup.mapId) ?? MAPS[0];
  const current = paletteById(ui.setup.palette).id;
  const langChoice = getLangChoice();
  const autoLang = browserLanguage();
  const autoName = LANGUAGE_OPTIONS.find((o) => o.id === autoLang)?.label ?? 'English';
  const langLabel = (id: LangChoice) =>
    id === 'auto' ? `${t('Auto')} (${autoName})` : (LANGUAGE_OPTIONS.find((o) => o.id === id)?.label ?? 'English');
  if (ui.settingsPage === 'language') {
    return `<div class="overlay" data-act="backdrop"><div class="end settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-t">
      <div class="faction-hairline" aria-hidden="true"><i></i><i></i><i></i></div>
      <div class="rules-head settings-head">
        <div class="settings-head-left">
          <button type="button" data-act="settings-back" class="ghost settings-back" aria-label="${esc(t('Back to settings'))}">‹</button>
          <h2 id="settings-t">${esc(t('Language'))}</h2>
        </div>
        <button data-act="settings-close" class="ghost" aria-label="${esc(t('Close settings'))}">✕</button>
      </div>
      <div class="settings-body">
        <div class="seg pal-list lang-list" role="radiogroup" aria-label="${esc(t('Language'))}">${LANGUAGE_OPTIONS.map((o) => {
          const on = o.id === langChoice;
          return `<button type="button" role="radio" aria-checked="${on}" tabindex="${on ? 0 : -1}" class="palette-opt lang-opt ${on ? 'on' : ''}" data-act="set-lang" data-n="0" data-v="${o.id}"><span class="lang-name">${esc(langLabel(o.id))}</span><span class="lang-check" aria-hidden="true">${on ? '✓' : ''}</span></button>`;
        }).join('')}</div>
      </div>
    </div></div>`;
  }
  const offOn = [
    { id: 'off', label: t('Off') },
    { id: 'on', label: t('On') },
  ];
  // The iOS app gets switches, as in iOS Settings.
  const toggle = (label: string, hint: string, act: string, on: boolean) =>
    isApp()
      ? `<button type="button" role="switch" aria-checked="${on}" class="switch setting-row" data-act="${act}" data-n="0" data-v="${on ? 'off' : 'on'}"><span>${esc(label)}</span><i aria-hidden="true"></i></button>`
      : `<div class="setting-row" title="${esc(hint)}"><span>${esc(label)}</span>${seg(label, act, 0, offOn, on ? 'on' : 'off', 'seg-compact')}</div>`;
  const strip = (p: Palette) => `<span class="pal-strip">${regionColors(map, p).map((c) => `<i style="background:${c}"></i>`).join('')}</span>`;
  return `<div class="overlay" data-act="backdrop"><div class="end settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-t">
    <div class="faction-hairline" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="rules-head settings-head"><h2 id="settings-t">${esc(t('Settings'))}</h2><button data-act="settings-close" class="ghost" aria-label="${esc(t('Close settings'))}">✕</button></div>
    <div class="settings-body">
      <button type="button" class="setting-nav" data-act="settings-lang"><span>${esc(t('Language'))}</span><span class="setting-nav-val">${esc(langLabel(langChoice))}<i aria-hidden="true">›</i></span></button>
      <div class="field"><span>${esc(t('Theme'))}</span>${seg(t('Theme'), 'set-theme', 0, localizedThemes(), ui.setup.theme ?? 'system', 'seg-full')}</div>
      <div class="setting-toggles">
        ${toggle(t('Schematic'), t('Draw every region as an equal tile, with lines for borders'), 'set-schematic', schematicOn(ui))}
        ${toggle(t('Sound'), t('Play subtle tabletop sound effects on moves and showdowns'), 'set-sound', ui.setup.sound !== false)}
      </div>
      ${
        SHOW_PALETTE_SETTING
          ? `<div class="field"><span>${esc(t('Map colors'))}</span><div class="seg pal-list" role="radiogroup" aria-label="${esc(t('Map colors'))}">${PALETTES.map((p) => {
              const on = p.id === current;
              return `<button type="button" role="radio" aria-checked="${on}" tabindex="${on ? 0 : -1}" class="palette-opt ${on ? 'on' : ''}" data-act="set-palette" data-n="0" data-v="${p.id}"><span class="pal-name">${esc(t(p.label))}</span> ${strip(p)}</button>`;
            }).join('')}</div></div>`
          : ''
      }
      <a class="setting-nav" href="${WEB_URL}privacy.html" target="_blank" rel="noopener"><span>${esc(t('Privacy policy'))}</span><span class="setting-nav-val"><i aria-hidden="true">›</i></span></a>
      <a class="setting-nav" href="${WEB_URL}credits.html" target="_blank" rel="noopener"><span>${esc(t('Map credits'))}</span><span class="setting-nav-val"><i aria-hidden="true">›</i></span></a>
      <p class="app-version">King of Cowneck v${__APP_VERSION__}</p>
    </div>
  </div></div>`;
}

function rulesHtml(map: MapDef, advanced = false): string {
  const f = map.factions;
  const factionList = f
    .map((x) => {
      const home = map.regions.find((r) => r.id === x.home)!.name;
      return `<b class="fname fname-${x.id}">${esc(t(x.name))}</b> (${esc(t('home: {region}', { region: home }))})`;
    })
    .join(t(', '));
  const hand = t('Everyone holds the same 8 cards: 3 Rally (one per faction), 2 {place}, and one each of {swapOrder}, {swap11} and {swap12}.', {
    place: t('Place 3'),
    swapOrder: t('Swap order'),
    swap11: t('Swap 1-for-1'),
    swap12: t('Swap 1-for-2'),
  });
  return `
  <p>${t('{n} regions are decided one at a time, in the order shown on the order bar. Three factions compete: {factions}.', { n: map.regions.length, factions: factionList })} ${esc(t('On the map, ◆ marks each faction’s home region.'))}</p>
  <p>${esc(t('On your turn, either play a card and then take any follower from the board into your court, or pass. Everyone has the same 8 cards and each card is used once.'))}</p>
  <p>${esc(t("When every player passes in a row, the next region in the order is decided: the faction with the most followers there takes control. A tie (or an empty region) adds an unrest marker instead. Either way the region's followers go back to the supply and the region is closed."))} ${esc(t('Passing doesn’t lock you out: if anyone plays a card, the pass count starts over and you’ll get another turn.'))}</p>
  <p><b>${esc(t('Game end.'))}</b> ${esc(t('Once the last region is decided, the faction controlling the most regions is strongest, and whoever has the most of that faction in their court wins.'))}</p>
  <p><b>${esc(t('Early end.'))}</b> ${esc(t('If {limit} unrest markers pile up first, {offshore} invades and the game ends at once: whoever has the most complete sets (one of each faction) in their court wins.', { limit: UNREST_LIMIT, offshore: localizeOffshore(map) }))}</p>
  <p><b>${esc(t('Ties.'))}</b></p>
  <ul>
    <li><b>${esc(t('Deciding a region:'))}</b> ${esc(t('a tie for the most followers, or an empty region, adds unrest instead of control.'))}</li>
    <li><b>${esc(t('Strongest faction:'))}</b> ${esc(t('if two factions control the same number of regions, the one that won a region most recently is stronger.'))}</li>
    <li><b>${esc(t('Winner, last region decided:'))}</b> ${esc(t('most of the strongest faction. If tied, most of the second-strongest faction. If still tied, whoever stopped playing cards first. If still tied, the tied players share the win.'))}</li>
    <li><b>${esc(t('Winner, invasion:'))}</b> ${esc(t('most complete sets. If tied, whoever played a card most recently. If still tied, the tied players share the win.'))}</li>
  </ul>
  <p>${esc(t("The colored stripe on a player's panel marks each faction they hold the most of in their court (dashed: tied with someone)."))}</p>
  <p><b>${esc(t('Cards.'))}</b> ${esc(hand)}</p>
  <ul>
    <li><b>${esc(t('Rally {faction}', { faction: 'X' }))}</b>: ${esc(t("Put 2 {faction} followers into an open region that borders a region {faction} controls, or borders {faction}'s home while the home is still open.", { faction: 'X' }))}</li>
    <li><b>${esc(t('Place 3'))}</b>: ${esc(t('Put one follower of each faction from the supply into any open regions.'))}</li>
    <li><b>${esc(t('Swap order'))}</b>: ${esc(t('Swap two upcoming regions in the order, and seal one of them so it can’t be swapped again.'))}</li>
    <li><b>${esc(t('Swap 1-for-1'))}</b>: ${esc(t('Swap one follower in a region with one follower in another region.'))}</li>
    <li><b>${esc(t('Swap 1-for-2'))}</b>: ${esc(t('Swap one follower in a region with two followers in a bordering region.'))} ${esc(t('If no bordering regions allow a 1-for-2 swap, swap 1-for-1 instead.'))}</li>
  </ul>
  <p>${esc(t('A card with no effect (no valid target, or an empty supply) can still be played, and you still take a follower into your court.'))}</p>
  <p>${esc(t("You can't immediately undo another player's swap with an exact reverse swap."))}</p>${advanced ? advancedRulesHtml(map) : ''}`;
}

function advancedRulesHtml(map: MapDef): string {
  const view = { map } as GameState;
  return `
  <p><b>${esc(t('Advanced.'))}</b> ${esc(t('Each player sets aside their 3 Rally cards and is dealt 3 secret Advanced cards from 12. The rest stay out of the game, unseen.'))}</p>
  <ul>${ADVANCED_DECK.map((c) => `<li><b>${esc(localizeCard(view, c))}</b>: ${esc(localizeCardHelp(view, c))}</li>`).join('')}</ul>`;
}

/** The menu in a game: rules and settings, with leaving and forfeiting below. */
function renderMenu(ui: UI): string {
  const leave = ui.mp ? t('Leave room') : ui.tutorial ? t('Exit') : t('Leave game');
  const canResume = !ui.mp && !ui.tutorial && !ui.state!.end;
  return `<div class="overlay" data-act="backdrop"><div class="end menu-modal" role="dialog" aria-modal="true" aria-labelledby="menu-t">
    <div class="faction-hairline" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="rules-head"><h2 id="menu-t">${esc(t('Menu'))}</h2><button data-act="menu-close" class="ghost" aria-label="${esc(t('Close menu'))}">✕</button></div>
    <div class="menu-body">
      <div class="menu-group">
        <button type="button" data-act="rules">${esc(t('Rules'))}</button>
        <button type="button" data-act="settings">${esc(t('Settings'))}</button>
      </div>
      <div class="menu-group">
        <button type="button" data-act="menu"><span>${esc(leave)}</span>${canResume ? `<small>${esc(t('You can resume it later'))}</small>` : ''}</button>
        ${forfeitSeat(ui) === null ? '' : `<button type="button" data-act="forfeit" class="danger"><span>${esc(t('Forfeit game'))}</span><small>${esc(t('Counts as a loss'))}</small></button>`}
      </div>
    </div>
  </div></div>`;
}

/** Renders all active modal overlays at root level (outside `.game`'s grid/overflow stacking context). */
export function renderModals(ui: UI): string {
  const s = ui.state;
  const parts: string[] = [];
  if (ui.showRules) {
    const lobbyMap = ui.mp?.room ? MAPS.find((m) => m.id === ui.mp!.room!.mapId) : undefined;
    const rulesMap = s?.map ?? lobbyMap ?? MAPS.find((m) => m.id === ui.setup.mapId) ?? MAPS[0];
    const tutBtn = !ui.mp && !ui.tutorial
      ? `<div class="rules-tut"><button type="button" data-act="tutorial" class="primary">${esc(t('Try interactive tutorial'))}</button></div>`
      : '';
    parts.push(`<div class="overlay" data-act="backdrop"><div class="end rules-modal" role="dialog" aria-modal="true" aria-labelledby="rules-t">
      <div class="faction-hairline" aria-hidden="true"><i></i><i></i><i></i></div>
      <div class="rules-head"><h2 id="rules-t">${esc(t('How to play'))}</h2><button data-act="rules-close" class="ghost" aria-label="${esc(t('Close rules'))}">✕</button></div>
      <div class="rules-body" tabindex="0">${tutBtn}${rulesHtml(rulesMap, !!(s ? s.advanced : ui.mp?.room ? ui.mp.room.advanced : ui.setup.advanced))}</div>
    </div></div>`);
  }
  if (ui.confirm === 'leave' && s && ui.mp) {
    parts.push(`<div class="overlay" data-act="backdrop"><div class="end leave-modal" role="alertdialog" aria-modal="true" aria-labelledby="leave-t">
      <div class="faction-hairline" aria-hidden="true"><i></i><i></i><i></i></div>
      <div class="leave-body">
        <h2 id="leave-t">${esc(t('Leave this room?'))}</h2>
        <p>${esc(t('You can rejoin later with the same room link.'))}</p>
        <div class="row"><button data-act="leave-no" class="primary">${esc(t('Keep playing'))}</button><button data-act="leave-yes" class="ghost">${esc(t('Leave room'))}</button></div>
      </div>
    </div></div>`);
  }
  const quitter = ui.confirm === 'forfeit' ? forfeitSeat(ui) : null;
  if (s && quitter !== null) {
    const title = isPassAndPlay(s) ? t('{player}, forfeit this game?', { player: displayName(s.players[quitter].name) }) : t('Forfeit this game?');
    parts.push(`<div class="overlay" data-act="backdrop"><div class="end leave-modal" role="alertdialog" aria-modal="true" aria-labelledby="leave-t">
      <div class="faction-hairline" aria-hidden="true"><i></i><i></i><i></i></div>
      <div class="leave-body">
        <h2 id="leave-t">${esc(title)}</h2>
        <p>${esc(t('The game ends now and counts as a loss.'))}</p>
        <div class="row"><button data-act="leave-no" class="primary">${esc(t('Keep playing'))}</button><button data-act="forfeit-yes" class="ghost danger">${esc(t('Forfeit'))}</button></div>
      </div>
    </div></div>`);
  }
  if (ui.showMenu && s) parts.push(renderMenu(ui));
  if (changeOpen(ui)) parts.push(renderChange(ui));
  if (ui.showSettings) parts.push(renderSettings(ui));
  return parts.join('');
}
