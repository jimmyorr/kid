// The online room before its game starts, and the sheet where the host changes the game.

import { t } from '../i18n';
import { displayName, localizeMapName } from '../i18n/format';
import { MAPS } from '../maps';
import { ROOM_NOT_FOUND_MESSAGE, type RoomView, type SeatView } from '../mp/protocol';
import { esc } from './html';
import { localizeMpError } from './mpErrors';
import { isApp } from './native';
import { advancedSwitch, botLevels, customPlayerName, mapPicker, mapSilhouetteSvg, nameInput, personOrBot, playerCount, renderMasthead } from './setupView';
import type { UI } from './state';

const away = (s: SeatView) => s.kind === 'human' && s.claimed && !s.connected;
const here = (s: SeatView) => s.kind === 'bot' || (s.claimed && s.connected);

/** Every seat is taken by a bot or by someone connected, so the host's button starts the game instead of inviting. */
export const everyoneHere = (room: RoomView) => room.canStart && room.seats.every(here);

/** The host has the Change sheet open. */
export const changeOpen = (ui: UI) => !!ui.showChange && !ui.state && ui.mp?.room?.mySeat === 0;

const roomMap = (ui: UI) => MAPS.find((m) => m.id === (ui.mp?.room?.mapId ?? ui.setup.mapId)) ?? MAPS[0];

/** The line under the room code: what's going on, or what to do. Trouble comes first. */
function hint(ui: UI): { text: string; tone?: 'warn' | 'ok' } {
  const { room, status, error } = ui.mp!;
  if (error) return { text: error, tone: 'warn' };
  if (status === 'offline') return { text: t('Offline — waiting for connection…'), tone: 'warn' };
  if (!room) return { text: t('Joining room…') };
  if (status !== 'connected') return { text: status === 'reconnecting' ? t('Reconnecting…') : t('Connecting…'), tone: 'warn' };
  if (room.mySeat === null) return { text: t('Room is full — you are spectating.') };
  const gone = room.seats.find((s, i) => i !== room.mySeat && away(s));
  if (gone && room.mySeat === 0) return { text: t('{name} is away. Resend the link, or tap Change to use a bot.', { name: displayName(gone.name) }), tone: 'warn' };
  if (gone) return { text: t('{name} lost connection. The link brings them back.', { name: displayName(gone.name) }), tone: 'warn' };
  if (everyoneHere(room)) return { text: t('Everyone’s here'), tone: 'ok' };
  return room.mySeat === 0 ? { text: t('Send the link, or read out this code') } : { text: t('You’re in'), tone: 'ok' };
}

/** "Bot, Hard", or just "Hard" when the name already says it is a bot. */
function botLabel(seat: SeatView): string {
  const level = botLevels().find((l) => l.id === (seat.level ?? 'normal'))!.label;
  return /^Bot \d+$/.test(seat.name) ? level : `${t('Bot')}, ${level}`;
}

function seatRow(ui: UI, room: RoomView, seat: SeatView, i: number): string {
  const who = (text: string, dot = '') => `<span class="seat-who">${dot && `<span class="mp-dot ${dot}"></span>`}${esc(text)}</span>`;
  if (i === room.mySeat) {
    const mine = customPlayerName(ui.setup.name);
    return `<div class="player-row${mine ? '' : ' no-name'}">${nameInput('name="name"', mine, t('Enter your name'), t('Your name'))}${who(t('You'))}</div>`;
  }
  const open = seat.kind === 'human' && !seat.claimed;
  const name = `<span class="seat-name">${esc(displayName(seat.name))}</span>`;
  const status =
    seat.kind === 'bot'
      ? who(botLabel(seat))
      : open
        ? who(t('Waiting to join'), 'open')
        : away(seat)
          ? who(t('Away'), 'reconnecting')
          : who(i === 0 ? t('Host') : t('Here'), 'connected');
  return `<div class="player-row${open ? ' open' : ''}">${name}${status}</div>`;
}

/** The host's next step, or what a guest is waiting for. It sits where the setup screen has Start game. */
function mainAction(ui: UI): string {
  const { room, status, copied, holdUntil = 0 } = ui.mp!;
  if (!room) {
    if (ui.mp!.error === localizeMpError(ROOM_NOT_FOUND_MESSAGE)) return `<button data-act="mp-retry" class="primary setup-start">${esc(t('Try another code'))}</button>`;
    return `<button data-act="mp-leave" class="setup-start">${esc(t('Cancel'))}</button>`;
  }
  const ready = everyoneHere(room);
  if (room.mySeat !== 0) {
    const text = ready || room.mySeat === null || away(room.seats[0]) ? t('Waiting for {name} to start', { name: displayName(room.seats[0].name) }) : t('Waiting for 1 more player');
    return `<div class="lobby-wait" role="status">${esc(text)}</div>`;
  }
  // The button has just changed its job: a tap meant for the old one must not do the new one.
  const held = performance.now() < holdUntil;
  const cls = `primary setup-start${held ? ' held' : ''}`;
  if (ready) return `<button data-act="mp-start" class="${cls}" ${held || status !== 'connected' ? 'disabled' : ''}>${esc(t('Start game'))}</button>`;
  const share = isApp() ? t('Share invite link') : t('Copy invite link');
  return `<button data-act="mp-copy" class="${cls} mp-copy" ${held ? 'disabled' : ''}>${esc(copied ? t('Copied!') : share)}</button>`;
}

export function renderLobby(ui: UI): string {
  const { conn, room } = ui.mp!;
  const map = roomMap(ui);
  const isHost = room?.mySeat === 0;
  const h = hint(ui);
  const caption = room && !isHost ? t('{name}’s room', { name: displayName(room.seats[0].name) }) : t('Room code');
  return `
  <main class="setup solo lobby">
    ${renderMasthead(map, false)}
    <section class="setup-card room-code">
      <span class="room-cap">${esc(caption)}</span>
      <b class="room-id${conn.code.length > 6 ? ' long' : ''}">${esc(conn.code)}</b>
      <span class="room-hint ${h.tone ?? ''}" role="status">${esc(h.text)}</span>
    </section>
    <div class="card-slot">${
      room
        ? `<section class="setup-card">
        <div class="room-game">
          ${mapSilhouetteSvg(map)}
          <div><h2>${esc(localizeMapName(map))}</h2><span>${esc(t('{n} players', { n: room.seats.length }))}</span><span>${esc(room.advanced ? t('Advanced on') : t('Advanced off'))}</span></div>
          ${isHost ? `<button data-act="mp-change">${esc(t('Change'))}</button>` : ''}
        </div>
        ${room.seats.map((s, i) => seatRow(ui, room, s, i)).join('')}
      </section>`
        : ''
    }</div>
    <div class="setup-foot">
      ${mainAction(ui)}
      <div class="setup-links">
        <button data-act="rules">${esc(t('Rules'))}</button>
        ${room ? `<button data-act="mp-leave">${esc(t('Leave room'))}</button>` : ''}
      </div>
    </div>
  </main>`;
}

/** The host's Change sheet: the setup screen's choices, applied to the room as they are tapped. */
export function renderChange(ui: UI): string {
  const room = ui.mp!.room!;
  const seats = room.seats
    .map((seat, i) => {
      const name = `<span class="seat-name">${esc(displayName(seat.name))}</span>`;
      const status = (text: string, dot = '') => `<span class="seat-who">${dot && `<span class="mp-dot ${dot}"></span>`}${esc(text)}</span>`;
      if (i === 0) return `<div class="player-row">${name}${status(t('You'))}</div>`;
      // A player who has gone would hold up the game, so a bot can take over.
      if (away(seat))
        return `<div class="player-row seat-away">${name}${status(t('Away'), 'reconnecting')}<button data-act="mp-seat" data-n="${i}" data-v="bot">${esc(t('Use a bot'))}</button></div>`;
      if (seat.kind === 'human' && here(seat)) return `<div class="player-row">${name}${status(t('Here'), 'connected')}</div>`;
      // Seat 2 is a person otherwise.
      if (i === 1 && seat.kind === 'human') return `<div class="player-row">${name}${status(t('Joins by invite'))}</div>`;
      return `<div class="player-row">${name}${personOrBot(t('Seat {n} type', { n: i + 1 }), 'mp-seat', i, seat.kind === 'bot' ? (seat.level ?? 'normal') : 'human', t('Joins by invite'))}</div>`;
    })
    .join('');
  return `<div class="overlay" data-act="backdrop"><div class="end change-modal" role="dialog" aria-modal="true" aria-labelledby="change-t">
    <div class="faction-hairline" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="rules-head"><h2 id="change-t">${esc(t('Change game'))}</h2><button data-act="change-close" class="ghost" aria-label="${esc(t('Done'))}">✕</button></div>
    <div class="setup solo change-body">
      ${mapPicker('mp-map', room.mapId)}
      <div class="card-slot"><div class="change-rows">
        ${advancedSwitch('mp-advanced', !!room.advanced)}
        <div class="player-row you-row"><span>${esc(t('Players'))}</span>${playerCount('mp-count', room.seats.length)}</div>
        ${seats}
      </div></div>
      <button data-act="change-close" class="primary setup-start">${esc(t('Done'))}</button>
    </div>
  </div></div>`;
}
