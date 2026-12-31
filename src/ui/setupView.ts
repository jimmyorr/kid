// The setup screen and the online lobby.

import { BOT_LEVELS } from '../bots/bots';
import type { GameState, MapDef } from '../engine/types';
import { t } from '../i18n';
import { displayName, localizeMapName, mapTitle } from '../i18n/format';
import { MAPS } from '../maps';
import { isBrowserOnline } from '../mp/client';
import { normalizeRoomCode } from '../mp/protocol';
import { isApp, WEB_URL } from './native';
import { esc, ICONS, seg, settingsButton } from './html';
import { opponents, type Mode, type OpponentKind } from './setupUrl';
import { setupMode, type UI } from './state';
import { unfinishedGame } from './storage';

/** Treats empty or the generic solo default "You" as unset so multiplayer seats become Player 1/2/3 instead of You vs You. */
export function customPlayerName(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  return !trimmed || trimmed.toLowerCase() === 'you' ? '' : trimmed;
}

const silhouettes = new Map<string, string>();

/** Lightweight cartographic silhouette of a map, tightly cropped to its landmass bounds. Built once per map. */
function mapSilhouetteSvg(map: MapDef): string {
  const cached = silhouettes.get(map.id);
  if (cached) return cached;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const polys = map.regions
    .map((r) =>
      r.shape
        .map((p) => {
          for (const pt of p.trim().split(/\s+/)) {
            const [x, y] = pt.split(',').map(Number);
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
          }
          return `<polygon points="${p}"/>`;
        })
        .join(''),
    )
    .join('');
  const pad = Math.max(x1 - x0, y1 - y0) * 0.04;
  const vb = Number.isFinite(x0)
    ? `${(x0 - pad).toFixed(1)} ${(y0 - pad).toFixed(1)} ${(x1 - x0 + 2 * pad).toFixed(1)} ${(y1 - y0 + 2 * pad).toFixed(1)}`
    : map.viewBox;
  const svg = `<svg class="atlas-sil-svg" viewBox="${vb}" preserveAspectRatio="xMidYMid meet" aria-hidden="true"><g>${polys}</g></svg>`;
  silhouettes.set(map.id, svg);
  return svg;
}

/**
 * Splits the localized "King of {map}" title around the map name, so the small eyebrow text can sit before the name
 * ("King of" Cowneck, "Roi d’" Irlande) or after it (Cowneck "Kralı" in Turkish).
 */
export function titleParts(map: MapDef): { before: string; name: string; after: string } {
  const name = localizeMapName(map);
  const full = mapTitle(map);
  const at = full.indexOf(name);
  if (at < 0) return { before: '', name: full, after: '' };
  return { before: full.slice(0, at).trim(), name, after: full.slice(at + name.length).trim() };
}

/** Masthead with the app icon, used on the Setup and Lobby screens, keeping the map silhouette clear of the Settings button. */
function renderMasthead(map: MapDef, silhouette = true): string {
  const tp = titleParts(map);
  const eyebrow = (text: string) => (text ? `<span class="atlas-eyebrow" aria-hidden="true">${esc(text)}</span>` : '');
  return `<div class="atlas-hero">
    <div class="atlas-hero-main">
      <div class="atlas-brand">
        <img class="atlas-icon" src="favicon.svg" alt="" width="44" height="44">
        <div class="atlas-titles">
          ${eyebrow(tp.before)}
          <h1 aria-label="${esc(mapTitle(map))}">${esc(tp.name)}</h1>
          ${eyebrow(tp.after)}
        </div>
      </div>
      ${silhouette ? `<div class="atlas-sil" aria-hidden="true">${mapSilhouetteSvg(map)}</div>` : ''}
      ${settingsButton()}
    </div>
    <div class="faction-hairline" aria-hidden="true"><i></i><i></i><i></i></div>
  </div>`;
}

const botLevels = () => BOT_LEVELS.map((o) => ({ id: o.id, label: t(o.label) }));

function mapPicker(act: string, selectedId: string): string {
  return seg(
    t('Map'),
    act,
    0,
    MAPS.map((m) => ({ id: m.id, label: localizeMapName(m), art: mapSilhouetteSvg(m) })),
    selectedId,
    MAPS.length > 3 ? 'map-grid' : '',
  );
}

/** The lobby's map, with Advanced on its heading line. Only the host can change them. */
function lobbyGame(map: MapDef, advanced: boolean, isHost: boolean): string {
  const onOff = [
    { id: 'off', label: t('Off') },
    { id: 'on', label: t('On') },
  ];
  const adv = isHost
    ? seg(t('Advanced'), 'mp-advanced', 0, onOff, advanced ? 'on' : 'off', 'seg-compact seg-count')
    : `<span class="muted">${esc(t('On'))}</span>`;
  return `<div class="field">
      <div class="field-head">
        <span class="section-lbl">${esc(t('Map'))}</span>
        ${isHost || advanced ? `<div class="adv-row" title="${esc(advancedHint())}"><span class="opp-lbl">${esc(t('Advanced'))}</span>${adv}</div>` : ''}
      </div>
      ${isHost ? mapPicker('mp-map', map.id) : `<span class="lobby-map">${esc(localizeMapName(map))}</span>`}
    </div>`;
}

const advancedHint = () => t('Each player swaps their 3 Rally cards for 3 secret Advanced cards.');

/** Longest room code normalizeRoomCode (src/mp/protocol.ts) accepts. */
const ROOM_CODE_MAX = 12;

/** A name you can tap and type over. It looks like a label until it has focus. */
const nameInput = (attrs: string, value: string, fallback: string, label: string) =>
  `<input ${attrs} class="name-edit" value="${esc(value)}" placeholder="${esc(fallback)}" aria-label="${esc(label)}" maxlength="20" autocomplete="off" autocapitalize="words" spellcheck="false" enterkeyhint="done">`;

/** The 2P / 3P switch. Its values count the opponents. */
const playerCount = (act: string, players: number) =>
  seg(t('Players'), act, 0, [{ id: '1', label: t('2P') }, { id: '2', label: t('3P') }], String(players - 1), 'seg-compact seg-count');

/** Picks a person or a bot for a seat, then the bot's level on a line below. */
function personOrBot(label: string, act: string, n: number, kind: OpponentKind, person: string): string {
  const isBot = kind !== 'human';
  const who = [{ id: 'human', label: person }, { id: 'bot', label: t('Bot') }];
  return `${seg(label, act, n, who, isBot ? 'bot' : 'human', 'seg-full seg-opp')}${isBot ? seg(t('Bot'), act, n, botLevels(), kind, 'seg-full seg-opp seg-level') : ''}`;
}

/** The rows for seats 2 and 3. Each one says who fills the seat. */
function opponentRows(ui: UI, mode: Mode): string {
  const person = mode === 'online' ? t('Joins by invite') : t('Human');
  return opponents(ui.setup, mode)
    .map(({ kind }, i) => {
      const nameLabel = t('Opponent {n} name', { n: i + 1 });
      const typeLabel = t('Opponent {n} type', { n: i + 1 });
      if (mode === 'solo') {
        const name = nameInput(`name="bot-name" data-n="${i}"`, ui.setup.botNames?.[i] ?? '', t('Bot {n}', { n: i + 1 }), nameLabel);
        return `<div class="player-row">${name}${seg(typeLabel, 'set-bot', i, botLevels(), kind, 'seg-full seg-opp')}</div>`;
      }
      const isBot = kind !== 'human';
      const fallback = isBot ? t('Bot {n}', { n: 1 }) : t('Player {n}', { n: i + 2 });
      // Online, people pick their own names.
      const name =
        mode === 'online' && !isBot
          ? `<span>${esc(fallback)}</span>`
          : nameInput(`name="guest-name" data-n="${i}"`, ui.setup.guestNames?.[i] ?? '', fallback, nameLabel);
      // Seat 2 is always a person.
      if (i === 0) return `<div class="player-row">${name}<span class="seat-who">${esc(person)}</span></div>`;
      return `<div class="player-row">${name}${personOrBot(typeLabel, 'set-third', i, kind, person)}</div>`;
    })
    .join('');
}

/** Start a room with the choices on the setup screen, or join one by its code. Both fit in Start game's place. */
function onlineActions(ui: UI): string {
  const online = isBrowserOnline();
  const row =
    ui.joinOpen || ui.joinCode
      ? `<div class="mp-join"><button data-act="mp-join-close" class="ghost mp-join-back" title="${esc(t('Cancel'))}" aria-label="${esc(t('Cancel'))}">${ICONS.back}</button><input name="join-code" value="${esc(ui.joinCode)}" placeholder="${esc(t('Room code'))}" maxlength="${ROOM_CODE_MAX}" autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false" enterkeyhint="go" aria-label="${esc(t('Room code'))}" ${online ? '' : 'disabled'}><button data-act="mp-join" class="primary" ${online && normalizeRoomCode(ui.joinCode) ? '' : 'disabled'}>${esc(t('Join'))}</button></div>`
      : `<div class="mp-go"><button data-act="mp-create" class="primary setup-start" ${ui.mpBusy || !online ? 'disabled' : ''}>${esc(ui.mpBusy ? t('Creating room…') : t('Create room'))}</button><button data-act="mp-join-open" class="setup-start" ${online ? '' : 'disabled'}>${esc(t('Join by code'))}</button></div>`;
  const note = !online
    ? `<div class="mp-offline">${esc(t('Offline — local and bot games still work.'))}</div>`
    : ui.mpError
      ? `<div class="mp-err" role="alert">${esc(ui.mpError)}</div>`
      : '';
  return note + row;
}

/** The game the player left, ready to pick up again. */
const resumeBar = (s: GameState) => `<div class="resume-bar">
      <div class="resume-info"><b>${esc(t('Game in progress'))}</b><span>${esc([localizeMapName(s.map), ...s.players.map((p) => displayName(p.name))].join(' · '))}</span></div>
      <button data-act="resume" class="primary">${esc(t('Resume'))}</button>
    </div>`;

export function renderSetup(ui: UI): string {
  const st = ui.setup;
  const map = MAPS.find((m) => m.id === st.mapId) ?? MAPS[0];
  const mode = setupMode(ui);
  const unfinished = unfinishedGame();
  const modeOpts: { id: Mode; label: string }[] = [
    { id: 'solo', label: t('Solo') },
    { id: 'pnp', label: t('Pass & play') },
    { id: 'online', label: t('Online') },
  ];
  const me = { solo: t('You'), pnp: t('Player {n}', { n: 1 }), online: t('Your name') }[mode];
  return `
  <main class="setup solo">
    ${renderMasthead(map, false)}
    ${unfinished ? resumeBar(unfinished) : ''}
    ${mapPicker('set-map', map.id)}
    <div class="card-slot"><section class="setup-card">
      ${seg(t('Game mode'), 'set-mode', 0, modeOpts, mode, 'seg-full seg-mode')}
      <button type="button" role="switch" aria-checked="${!!st.advanced}" class="switch" data-act="set-advanced" data-n="0" data-v="${st.advanced ? 'off' : 'on'}" title="${esc(advancedHint())}"><span>${esc(t('Advanced'))}</span><i aria-hidden="true"></i></button>
      <div class="player-row you-row">${nameInput('name="name"', customPlayerName(st.name), me, t('Your name'))}${playerCount('set-count', st.bots.length + 1)}</div>
      ${opponentRows(ui, mode)}
    </section></div>
    <div class="setup-foot">
      ${mode === 'online' ? onlineActions(ui) : `<button data-act="start" class="${unfinished ? '' : 'primary '}setup-start">${esc(t('Start game'))}</button>`}
      <div class="setup-links">
        <button data-act="tutorial">${esc(t('Tutorial'))}</button>
        <button data-act="rules">${esc(t('Rules'))}</button>
        <a href="${WEB_URL}privacy.html" target="_blank" rel="noopener">${esc(t('Privacy'))}</a>
      </div>
    </div>
  </main>`;
}

export function renderLobby(ui: UI): string {
  const mp = ui.mp!;
  const room = mp.room;
  const map = MAPS.find((m) => m.id === (room?.mapId ?? ui.setup.mapId)) ?? MAPS[0];
  const isHost = room?.mySeat === 0;
  const statusLabel =
    mp.status === 'connected'
      ? t('Connected')
      : mp.status === 'offline'
        ? t('Offline')
        : mp.status === 'reconnecting'
          ? t('Reconnecting…')
          : t('Connecting…');
  const mySeatName =
    room && room.mySeat !== null ? displayName(room.seats[room.mySeat]?.name ?? `Player ${room.mySeat + 1}`) : t('Player');
  return `
  <main class="setup lobby">
    ${renderMasthead(map)}
    <div class="mp-meta">
      <span class="mp-code">${esc(t('Room {code}', { code: mp.conn.code }))}</span>
      <button data-act="mp-copy" class="ghost mp-copy"><span class="mp-copy-labels"><span${mp.copied ? ' class="off"' : ''}>${esc(isApp() ? t('Share invite link') : t('Copy invite link'))}</span><span${mp.copied ? '' : ' class="off"'}>${esc(t('Copied!'))}</span></span></button>
      <span class="mp-status"><span class="mp-dot ${mp.status}"></span><span class="muted">${esc(statusLabel)}</span></span>
    </div>
    ${mp.error ? `<div class="mp-err">${esc(mp.error)}</div>` : ''}
    ${
      !room
        ? `<p class="muted">${esc(mp.status === 'offline' ? t('Offline — waiting for connection…') : t('Joining room…'))}</p>
      <div class="setup-actions lobby-actions"><button data-act="mp-leave" class="ghost setup-cta">${esc(t('Leave room'))}</button><button data-act="rules" class="ghost setup-rules">${esc(t('Rules'))}</button></div>`
        : `
      ${
        room.mySeat !== null
          ? `<label class="field"><span class="section-lbl">${esc(t('Your name'))}</span><input name="name" value="${esc(customPlayerName(ui.setup.name))}" placeholder="${esc(mySeatName)}" maxlength="20" autocomplete="off" autocapitalize="words" spellcheck="false" enterkeyhint="done"></label>`
          : `<p class="muted">${esc(t('Room is full — you are spectating.'))}</p>`
      }
      ${lobbyGame(map, !!room.advanced, isHost)}
      <div${isHost ? ' class="card-slot"' : ''}><section class="setup-card">
        <h2 class="section-lbl">${esc(t('Seats'))}</h2>
        ${room.seats
          .map((seat, i) => {
            const you = room.mySeat === i ? ` <span class="muted">${esc(t('(you)'))}</span>` : '';
            const isBot = seat.kind === 'bot';
            const joined = !isBot && seat.claimed; // Bots count as claimed.
            const dot = joined ? `<span class="mp-dot ${seat.connected ? 'connected' : 'reconnecting'}"></span>` : '';
            const name = `<span class="seat-name"><b>${esc(displayName(seat.name))}</b>${you}</span>`;
            // The host's own row has the player count, as on the setup screen.
            if (isHost && i === 0) return `<div class="player-row you-row">${name}${playerCount('mp-count', room.seats.length)}</div>`;
            const here = joined && seat.connected;
            // As on the setup screen, only seat 3 offers a bot. Seat 2 does too if its player has gone and would hold up the others.
            const canPick = isHost && i > 0 && !here && (i > 1 || isBot || joined || (room.seats[2]?.kind === 'human' && room.seats[2].claimed));
            if (canPick) {
              const person = joined ? t('Human') : t('Joins by invite');
              return `<div class="player-row">${name}${personOrBot(t('Seat {n} type', { n: i + 1 }), 'mp-seat', i, isBot ? (seat.level ?? 'normal') : 'human', person)}</div>`;
            }
            const status = isBot ? (/^Bot\b/i.test(seat.name) ? '' : t('Bot')) : !joined ? t('Waiting for player…') : seat.connected ? t('Online') : t('Away');
            return `<div class="player-row">${name}<span class="seat-who">${dot}${esc(status)}</span></div>`;
          })
          .join('')}
      </section></div>
      <div class="setup-actions lobby-actions">
        ${isHost ? `<button data-act="mp-start" class="primary setup-cta" ${room.canStart ? '' : 'disabled'}>${esc(room.canStart ? t('Start game') : t('Waiting for players…'))}</button>` : `<span class="muted lobby-wait" role="status">${esc(t('Waiting for host to start…'))}</span>`}
        <button data-act="rules" class="ghost setup-rules">${esc(t('Rules'))}</button>
      </div>
      <button data-act="mp-leave" class="ghost lobby-leave">${esc(t('Leave room'))}</button>`
    }
  </main>`;
}
