// The setup screen and the online lobby.

import type { MapDef } from '../engine/types';
import { t } from '../i18n';
import { displayName, localizeMapName, mapTitle } from '../i18n/format';
import { MAPS } from '../maps';
import { isBrowserOnline } from '../mp/client';
import { normalizeRoomCode } from '../mp/protocol';
import { crownCrestSvg, esc, seg, settingsButton } from './html';
import { OPPONENT_KINDS } from './setupUrl';
import type { UI } from './state';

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

/** Royal Atlas masthead used on the Setup and Lobby screens, keeping the map silhouette clear of the Settings button. */
function renderMasthead(map: MapDef): string {
  const tp = titleParts(map);
  const eyebrow = (text: string) => (text ? `<span class="atlas-eyebrow" aria-hidden="true">${esc(text)}</span>` : '');
  return `<div class="atlas-hero">
    <div class="atlas-hero-main">
      <div class="atlas-brand">
        ${crownCrestSvg(36)}
        <div class="atlas-titles">
          ${eyebrow(tp.before)}
          <h1 aria-label="${esc(mapTitle(map))}">${esc(tp.name)}</h1>
          ${eyebrow(tp.after)}
        </div>
      </div>
      <div class="atlas-sil" aria-hidden="true">${mapSilhouetteSvg(map)}</div>
      ${settingsButton()}
    </div>
    <div class="atlas-ornament" aria-hidden="true"><span></span><i>◆</i><span></span></div>
    <div class="faction-hairline" aria-hidden="true"><i></i><i></i><i></i></div>
  </div>`;
}

const localizedOpponents = () => OPPONENT_KINDS.map((o) => ({ id: o.id, label: t(o.label) }));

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

/** The game itself: the map, with the Advanced switch on its heading line. A null action shows that part read-only. */
function gameField(map: MapDef, advanced: boolean, mapAct: string | null, advancedAct: string | null): string {
  const onOff = [
    { id: 'off', label: t('Off') },
    { id: 'on', label: t('On') },
  ];
  const adv = advancedAct
    ? seg(t('Advanced'), advancedAct, 0, onOff, advanced ? 'on' : 'off', 'seg-compact seg-count')
    : `<span class="muted">${esc(t('On'))}</span>`;
  return `<div class="field">
      <div class="field-head">
        <span class="section-lbl">${esc(t('Map'))}</span>
        ${advancedAct || advanced ? `<div class="adv-row" title="${esc(t('Each player swaps their 3 Rally cards for 3 secret Advanced cards.'))}"><span class="opp-lbl">${esc(t('Advanced'))}</span>${adv}</div>` : ''}
      </div>
      ${mapAct ? mapPicker(mapAct, map.id) : `<span class="lobby-map">${esc(localizeMapName(map))}</span>`}
    </div>`;
}

/** Longest room code normalizeRoomCode (src/mp/protocol.ts) accepts. */
const ROOM_CODE_MAX = 12;

export function renderSetup(ui: UI): string {
  const st = ui.setup;
  const map = MAPS.find((m) => m.id === st.mapId) ?? MAPS[0];
  const oppOpts = localizedOpponents();
  const online = isBrowserOnline();
  const countOpts = [
    { id: '1', label: t('2P') },
    { id: '2', label: t('3P') },
  ];
  const namesDrawer = ui.namesOpen
    ? `<div class="names-drawer" style="--cols:${st.bots.length + 1}">
        <input name="name" value="${esc(customPlayerName(st.name))}" placeholder="${esc(t('You'))}" aria-label="${esc(t('Your name'))}" maxlength="20" autocomplete="off" autocapitalize="words" spellcheck="false" enterkeyhint="done">
        ${st.bots
          .map((b, i) => {
            const fallback = b === 'human' ? t('Player {n}', { n: i + 2 }) : t('Bot {n}', { n: i + 1 });
            return `<input name="bot-name" data-n="${i}" value="${esc(st.botNames?.[i] ?? '')}" placeholder="${esc(fallback)}" aria-label="${esc(t('Opponent {n} name', { n: i + 1 }))}" maxlength="20" autocomplete="off" autocapitalize="words" spellcheck="false" enterkeyhint="done">`;
          })
          .join('')}
      </div>`
    : '';
  return `
  <main class="setup">
    ${renderMasthead(map)}
    <p class="lede">${esc(t('Three factions. Eight regions. Shifting loyalties.'))}</p>
    ${gameField(map, !!st.advanced, 'set-map', 'set-advanced')}
    <section class="setup-card opp-card">
      <div class="opp-head">
        <h2 class="section-lbl">${esc(t('Opponents'))}</h2>
        <div class="opp-head-right">
          <button type="button" data-act="toggle-names" class="ghost names-btn${ui.namesOpen ? ' on' : ''}" aria-expanded="${!!ui.namesOpen}">✎ ${esc(t('Names'))}</button>
          ${seg(t('Players'), 'set-count', 0, countOpts, String(st.bots.length), 'seg-compact seg-count')}
        </div>
      </div>
      ${st.bots
        .map((b, i) => {
          const fallback = b === 'human' ? t('Player {n}', { n: i + 2 }) : t('Bot {n}', { n: i + 1 });
          const lbl = st.botNames?.[i]?.trim() || fallback;
          return `<div class="opp-row"><span class="opp-lbl" title="${esc(lbl)}">${esc(lbl)}</span>${seg(t('Opponent {n} type', { n: i + 1 }), 'set-bot', i, oppOpts, b, 'seg-full seg-opp')}</div>`;
        })
        .join('')}
      ${namesDrawer}
    </section>
    <div class="setup-actions">
      <button data-act="start" class="primary setup-cta">${esc(t('Start game'))}</button>
      <button data-act="tutorial" class="ghost setup-rules">${esc(t('Tutorial'))}</button>
      <button data-act="rules" class="ghost setup-rules">${esc(t('Rules'))}</button>
    </div>
    <section class="setup-card mp-box">
      <div class="mp-head">
        <h2 class="section-lbl">${esc(t('Online multiplayer'))}</h2>
        <span class="mp-note">${esc(t('Uses the choices above'))}</span>
      </div>
      <div class="mp-row">
        <button data-act="mp-create" class="ghost mp-create" ${ui.mpBusy || !online ? 'disabled' : ''}>${esc(ui.mpBusy ? t('Creating room…') : t('Create room'))}</button>
        <div class="mp-join"><input name="join-code" value="${esc(ui.joinCode)}" placeholder="${esc(t('Room code'))}" maxlength="${ROOM_CODE_MAX}" autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false" enterkeyhint="go" aria-label="${esc(t('Room code'))}" ${online ? '' : 'disabled'}><button data-act="mp-join" class="ghost" ${online && normalizeRoomCode(ui.joinCode) ? '' : 'disabled'}>${esc(t('Join'))}</button></div>
      </div>
      ${!online ? `<div class="mp-offline">${esc(t('Offline — local and bot games still work.'))}</div>` : ''}
      ${ui.mpError ? `<div class="mp-err">${esc(ui.mpError)}</div>` : ''}
    </section>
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
  const oppOpts = localizedOpponents();
  return `
  <main class="setup lobby">
    ${renderMasthead(map)}
    <div class="mp-meta">
      <span class="mp-code">${esc(t('Room {code}', { code: mp.conn.code }))}</span>
      <button data-act="mp-copy" class="ghost mp-copy"><span class="mp-copy-labels"><span${mp.copied ? ' class="off"' : ''}>${esc(t('Copy invite link'))}</span><span${mp.copied ? '' : ' class="off"'}>${esc(t('Copied!'))}</span></span></button>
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
      ${isHost ? gameField(map, !!room.advanced, 'mp-map', 'mp-advanced') : gameField(map, !!room.advanced, null, null)}
      <section class="setup-card">
        <h2 class="section-lbl">${esc(t('Seats'))}</h2>
        ${room.seats
          .map((seat, i) => {
            const you = room.mySeat === i ? ` <span class="muted">${esc(t('(you)'))}</span>` : '';
            const stateTag =
              seat.kind === 'bot'
                ? /^Bot\b/i.test(seat.name)
                  ? ''
                  : `<span class="muted">${esc(t('Bot'))}</span>`
                : seat.claimed
                  ? `<span class="mp-dot ${seat.connected ? 'connected' : 'reconnecting'}"></span><span class="muted">${esc(seat.connected ? t('Online') : t('Away'))}</span>`
                  : `<span class="muted">${esc(t('Waiting for player…'))}</span>`;
            const seatControl =
              isHost && i > 0
                ? seg(t('Seat {n} type', { n: i + 1 }), 'mp-seat', i, oppOpts, seat.kind === 'bot' ? (seat.level ?? 'normal') : 'human', 'seg-full seg-opp')
                : '';
            return `<div class="seat-row"><div class="seat-info"><b>${esc(displayName(seat.name))}</b>${you}${stateTag ? ` ${stateTag}` : ''}</div>${seatControl}</div>`;
          })
          .join('')}
        ${
          isHost
            ? `<div class="row">
            ${room.seats.length < 3 ? `<button data-act="mp-add-seat" class="ghost">${esc(t('+ Add 3rd seat'))}</button>` : ''}
            ${room.seats.length > 2 ? `<button data-act="mp-remove-seat" class="ghost">${esc(t('− Remove 3rd seat'))}</button>` : ''}
          </div>`
            : ''
        }
      </section>
      <div class="setup-actions lobby-actions">
        ${isHost ? `<button data-act="mp-start" class="primary setup-cta" ${room.canStart ? '' : 'disabled'}>${esc(room.canStart ? t('Start game') : t('Waiting for players…'))}</button>` : `<span class="muted lobby-wait" role="status">${esc(t('Waiting for host to start…'))}</span>`}
        <button data-act="rules" class="ghost setup-rules">${esc(t('Rules'))}</button>
      </div>
      <button data-act="mp-leave" class="ghost lobby-leave">${esc(t('Leave room'))}</button>`
    }
  </main>`;
}
