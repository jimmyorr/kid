import { chooseMove } from '../bots/bots';
import { isOpsKind, isPlayable } from '../engine/advanced';
import {
  applyMove,
  createGame,
  forfeitGame,
  hasPlayable,
  isNoEffect,
  mimicSources,
  movesForCard,
  sameMove,
  summonMoves,
  topDiscard,
  total,
} from '../engine/game';
import type { Card, CardMove, GameState, Move, Pick } from '../engine/types';
import { setLanguageChoice, t, type LangChoice } from '../i18n';
import { mapTitle } from '../i18n/format';
import { MAPS } from '../maps';
import { createOnlineRoom, defaultServerUrl, isBrowserOnline, normalizeServerUrl, RoomConnection } from '../mp/client';
import { deserializeState, normalizeRoomCode, type SeatConfig } from '../mp/protocol';
import { trackGameEnd, trackGameStart, trackMultiplayer, trackRulesOpen, trackSetting } from './analytics';
import { fitBoard, isStackedPortrait } from './boardLayout';
import { decorateLabels, renderMap } from './boardView';
import { dailyShareText, dailySpec, recordDailyResult, todayKey } from './daily';
import { SHOW_PALETTE_SETTING, renderModals } from './dialogs';
import { renderGame, renderRotateNotice } from './gameView';
import { FLASH_MS, noteChanges } from './highlights';
import { esc } from './html';
import { courtLeads } from './leads';
import { initLongPress } from './longPress';
import { isSmallPhone, PORTRAIT, ROTATE_NOTICE, SMALL_PHONE, typingIn, WIDE } from './media';
import { buildMoveFx, fxSequenceMs } from './moveFx';
import { localizeMpError } from './mpErrors';
import { renderBoardHud, renderLog, renderOrder, renderPlayersInner, renderTrack } from './panels';
import { renderWinGraphParts } from './replay';
import { cands, chipKey, clickables, opsMatches, shownOrder, tokKey } from './selection';
import { animateSheet, isApp, shareInApp, syncStatusBar, tapHaptic, WEB_URL } from './native';
import { opponents, parseRoomLink, parseSetupUrl, stripSetupUrl, withSetupUrl, type Mode, type OpponentKind, type Setup, type Theme } from './setupUrl';
import { changeOpen, everyoneHere, renderLobby } from './lobbyView';
import { customPlayerName, renderSetup } from './setupView';
import { cueForTransition, playCue } from './sound';
import type { Clickables, OnlineState, PendingBot, Sel, Tok, UI } from './state';
import { onlineSetupOpen } from './state';
import { load, saveGame, saveSetup } from './storage';
import { AUTO_PASS_MS, autoPassKey, autoPassLeft, canAct, forfeitSeat, isPassAndPlay, viewerSeat } from './turn';
import { createTutorialState, tutorialAdvance, tutorialAllowsCard, tutorialAllowsPass, tutorialBotMove } from './tutorial';
import { applyZoom, initZoom, resetZoom } from './zoom';

const BOT_ACT_AFTER_HUMAN_MS = 650;
const BOT_ACT_AFTER_BOT_MS = 1050;
const BOT_SUMMON_DELAY_MS = 1150;
const FX_LINGER_MS = 2800;
const OWN_FX_LINGER_MS = 1400;
const CATCHUP_STEP_MS = 1400;

/** After this many worker crashes or stalls, bots stay on the main thread for the rest of the session. */
const MAX_WORKER_FAILURES = 3;

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

/** Sets data-theme on <html> to the theme actually in effect (index.html does the same before first paint). */
function applyTheme(theme: Theme | undefined) {
  const dark = theme === 'dark' || (theme !== 'light' && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#12181c' : '#fbf8f1');
  syncStatusBar(dark);
}

// ---------------------------------------------------------------- seat & online helpers

function effectiveServerUrl(ui: UI): string {
  return normalizeServerUrl(ui.devServer ?? '') || defaultServerUrl();
}

/** Invite links only ever carry the room code: the server always comes from the build (or a local dev override). */
function inviteUrl(code: string): string {
  const base = isApp() ? WEB_URL : `${location.origin}${location.pathname}`;
  return `${base}?${new URLSearchParams({ room: code }).toString()}`;
}

function setRoomQueryUrl(code: string | null) {
  try {
    if (!code) {
      const q = new URLSearchParams(location.search);
      q.delete('room');
      const qs = q.toString();
      history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : ''));
      return;
    }
    const url = new URL(inviteUrl(code));
    history.replaceState(null, '', url.pathname + url.search);
  } catch {
    /* history API unavailable */
  }
}

function closeOnline(ui: UI) {
  if (!ui.mp) return;
  if (ui.mp.pendingTimer !== undefined) {
    clearTimeout(ui.mp.pendingTimer);
    ui.mp.pendingTimer = undefined;
  }
  ui.mp.conn.close();
  ui.mp = null;
  ui.showChange = false;
}

function closeChange(ui: UI) {
  ui.showChange = false;
  render(ui);
  ui.root.querySelector<HTMLElement>('[data-act="mp-change"]')?.focus({ preventScroll: true });
}

/** Puts focus back on what opened a dialog. In a game that is the menu button. */
function focusOpener(ui: UI, act: 'rules' | 'settings') {
  (ui.root.querySelector(`[data-act="open-menu"], [data-act="${act}"]`) as HTMLElement | null)?.focus();
}

function leaveOnlineRoom(ui: UI) {
  // Leaving the lobby frees the seat for someone else. The host's seat, and seats in a started game, can be rejoined.
  const room = ui.mp?.room;
  if (ui.mp && room && !room.state && room.mySeat) ui.mp.conn.leaveSeat();
  closeOnline(ui);
  // Go back to the unfinished local game this room interrupted, unless the player had already left it.
  openSavedGame(ui, load().left);
  ui.joinCode = '';
  ui.joinOpen = false;
  ui.mpError = null;
  setRoomQueryUrl(null);
  render(ui);
  maybeBot(ui);
}

/** Puts the unfinished local game on the board, or shows the setup screen when there is none or `skip` is set. */
function openSavedGame(ui: UI, skip = false) {
  const saved = load();
  const resumed = !skip && saved.state && !saved.state.end ? saved.state : null;
  ui.state = resumed;
  ui.dailyDate = resumed ? saved.dailyDate : null;
  ui.history = [];
  ui.timeline = resumed ? [resumed] : [];
  ui.logSeen = resumed?.log.length ?? 0;
  ui.flash.clear();
  resetCatchup(ui);
  ui.replayAt = null;
  ui.sel = null;
  ui.confirm = null;
  ui.showMenu = false;
  ui.showRules = false;
  ui.logOpen = false;
  cancelBot(ui);
}

/** How long the lobby's main button ignores taps after changing between Share and Start. */
const HOLD_MS = 700;

function connectOnlineRoom(ui: UI, code: string) {
  ui.tutorial = null;
  const server = effectiveServerUrl(ui);
  if (!server) {
    ui.mpError = t('Multiplayer server is unavailable.');
    render(ui);
    return;
  }
  const normalized = normalizeRoomCode(code);
  if (!normalized) {
    ui.mpError = t('Enter a valid room code.');
    render(ui);
    return;
  }
  closeOnline(ui);
  ui.mpError = null;
  ui.state = null;
  ui.timeline = [];
  ui.replayAt = null;
  ui.sel = null;
  ui.history = [];
  ui.flash.clear();
  resetCatchup(ui);
  ui.logSeen = 0;
  cancelBot(ui);
  const playerName = customPlayerName(ui.setup.name);
  const online: OnlineState = {
    conn: null!,
    room: null,
    status: isBrowserOnline() ? 'connecting' : 'offline',
    error: null,
    pendingSeq: null,
  };
  const clearPendingMove = () => {
    online.pendingSeq = null;
    if (online.pendingTimer !== undefined) {
      clearTimeout(online.pendingTimer);
      online.pendingTimer = undefined;
    }
  };
  ui.mp = online;
  online.conn = new RoomConnection(server, normalized, playerName, {
    onStatus: (status) => {
      if (ui.mp !== online) return;
      online.status = status;
      if (status !== 'connected') clearPendingMove();
      render(ui);
    },
    onError: (message) => {
      if (ui.mp !== online) return;
      online.error = localizeMpError(message);
      clearPendingMove();
      render(ui);
    },
    onRoom: (room) => {
      if (ui.mp !== online) return;
      const prevRoom = online.room;
      const before = ui.state;
      online.room = room;
      online.error = null;
      if (prevRoom && !room.state && everyoneHere(prevRoom) !== everyoneHere(room)) {
        online.holdUntil = performance.now() + HOLD_MS;
        window.setTimeout(() => {
          if (ui.mp === online && !ui.state) render(ui);
        }, HOLD_MS + 20);
      }
      clearPendingMove();
      if (room.state) {
        const nextState = deserializeState(room.state);
        if (nextState) {
          if (!before || (before.end && !nextState.end)) {
            resetZoom(ui.root);
            ui.autoSchematic = isSmallPhone();
            ui.autoPassPausedKey = undefined;
            ui.logSeen = 0;
            ui.flash.clear();
            resetCatchup(ui);
            ui.timeline = [nextState];
            ui.replayAt = null;
            if (!nextState.end) trackGameStart(nextState, 'online');
          } else if (prevRoom && prevRoom.seq !== room.seq) {
            ui.timeline.push(nextState);
            if (!before.end && nextState.end) trackGameEnd(nextState, 'online', room.mySeat);
            // After a reconnect several moves may have landed at once: lastMove no longer follows from `before`, so
            // animating it would fly the wrong pieces. Just flash what changed.
            const missedMoves = room.seq - prevRoom.seq > 1;
            if (missedMoves) {
              resetCatchup(ui);
              noteChanges(ui, before, nextState, false);
            } else if (room.lastMove) {
              const byMe = room.mySeat !== null && before.current === room.mySeat;
              playCue(cueForTransition(before, nextState, room.lastMove, room.mySeat ?? -1), ui.setup.sound !== false);
              noteChanges(ui, before, nextState, byMe);
              if (byMe) {
                ui.logSeen = nextState.log.length;
                recordOwnMove(ui, before, nextState, room.lastMove);
              } else {
                recordOpponentMove(ui, before, nextState, room.lastMove, nextState.current === room.mySeat || !!nextState.end);
              }
            }
          }
          ui.state = nextState;
          if (prevRoom && prevRoom.seq !== room.seq) ui.sel = null;
        }
      } else {
        ui.state = null;
        ui.timeline = [];
        ui.replayAt = null;
        ui.sel = null;
        resetCatchup(ui);
      }
      render(ui);
    },
  });
  setRoomQueryUrl(online.conn.code);
  render(ui);
}

async function createAndJoinOnlineRoom(ui: UI) {
  const server = effectiveServerUrl(ui);
  if (!server) {
    ui.mpError = t('Multiplayer server is unavailable.');
    render(ui);
    return;
  }
  ui.mpBusy = true;
  ui.mpError = null;
  ui.setup.mode = 'online'; // It may have been showing only for that error.
  render(ui);
  try {
    const seats: SeatConfig[] = [
      { kind: 'human', name: customPlayerName(ui.setup.name) || 'Player 1' },
      // People bring their own names, so only a bot's name is passed on.
      ...opponents(ui.setup, 'online').map(({ kind, name }): SeatConfig => (kind === 'human' ? { kind } : { kind: 'bot', level: kind, ...(name ? { name } : {}) })),
    ];
    const code = await createOnlineRoom(server, { mapId: ui.setup.mapId, seats, ...(ui.setup.advanced ? { advanced: true } : {}) });
    ui.mpBusy = false;
    // Switching to another mode calls the room off, even if a game has started since.
    if (onlineSetupOpen(ui)) connectOnlineRoom(ui, code);
  } catch (err) {
    ui.mpBusy = false;
    if (!onlineSetupOpen(ui)) return;
    ui.mpError = err instanceof Error ? localizeMpError(err.message) : t('Could not reach multiplayer server.');
    render(ui);
  }
}

// ---------------------------------------------------------------- app

/** Spawns the bot Web Worker, or returns null when workers are unavailable or have failed too often. */
function createBotWorker(ui: UI): Worker | null {
  if (typeof Worker === 'undefined' || ui.workerFailures >= MAX_WORKER_FAILURES) return null;
  let worker: Worker;
  try {
    worker = new Worker(new URL('../bots/worker.ts', import.meta.url), { type: 'module' });
  } catch {
    ui.workerFailures++;
    return null;
  }
  worker.onmessage = (e: MessageEvent<{ id: number; move: Move }>) => {
    const pending = ui.pendingBot;
    if (worker !== ui.worker || !pending || pending.id !== e.data.id) return;
    commitBotMove(ui, pending, e.data.move);
  };
  worker.onerror = (ev) => {
    ev.preventDefault();
    if (worker === ui.worker) handleWorkerFailure(ui);
  };
  worker.onmessageerror = () => {
    if (worker === ui.worker) handleWorkerFailure(ui);
  };
  return worker;
}

/** Terminates the bot worker; the next bot turn spawns a fresh one. */
function dropWorker(ui: UI) {
  if (!ui.worker) return;
  try {
    ui.worker.terminate();
  } catch {
    /* ignore */
  }
  ui.worker = null;
}

function handleWorkerFailure(ui: UI) {
  ui.workerFailures++;
  dropWorker(ui);
  const pending = ui.pendingBot;
  if (pending && isBotRequestLive(ui, pending)) runBotOnMainThread(ui, pending);
}

function clearBotWatchdog(ui: UI) {
  if (ui.botWatchdog !== undefined) {
    clearTimeout(ui.botWatchdog);
    ui.botWatchdog = undefined;
  }
}

function clearBotTimers(ui: UI) {
  clearBotWatchdog(ui);
  if (ui.botTimer !== undefined) {
    clearTimeout(ui.botTimer);
    ui.botTimer = undefined;
  }
}

/** Abandons any bot move in flight: its worker reply or timer will find a newer requestId and do nothing. */
function cancelBot(ui: UI) {
  ui.requestId++;
  ui.thinking = false;
  ui.pendingBot = null;
  clearBotTimers(ui);
}

/** A bot answer only counts while it's still the current request about the exact board the bot was shown. */
function isBotRequestLive(ui: UI, pending: PendingBot): boolean {
  return pending.id === ui.requestId && ui.pendingBot === pending && ui.thinking && ui.state === pending.state && !ui.mp;
}

function commitBotMove(ui: UI, pending: PendingBot, move: Move) {
  if (!isBotRequestLive(ui, pending)) return;
  clearBotTimers(ui);
  ui.thinking = false;
  ui.pendingBot = null;
  commit(ui, move);
}

function runBotOnMainThread(ui: UI, pending: PendingBot) {
  if (pending.onMainThread) return;
  pending.onMainThread = true;
  clearBotTimers(ui);
  ui.botTimer = window.setTimeout(() => {
    ui.botTimer = undefined;
    if (!isBotRequestLive(ui, pending)) return;
    const { state, level } = pending;
    let move: Move;
    try {
      move = chooseMove(state, level);
    } catch {
      move = state.phase === 'summon' ? summonMoves(state)[0] : { kind: 'pass' };
    }
    commitBotMove(ui, pending, move);
  }, 0);
}

export function startApp(root: HTMLElement) {
  const saved = load();
  const roomLink = parseRoomLink(location.hash, location.search, isApp() ? '' : location.hostname);
  const fromUrl = parseSetupUrl(location.hash, location.search);
  // A setup link, a room link and a game the player left all open on another screen first. A finished game is done with.
  const opened = fromUrl || roomLink || saved.left || saved.state?.end ? null : saved.state;
  const baseSetup: Setup = saved.setup ?? { mapId: MAPS[0].id, name: '', bots: ['normal', 'normal'] };
  const mergedSetup = withSetupUrl({ ...baseSetup, ...(!SHOW_PALETTE_SETTING ? { palette: undefined } : {}) }, fromUrl);
  const ui: UI = {
    root,
    state: opened,
    sel: null,
    setup: mergedSetup,
    thinking: false,
    requestId: 0,
    worker: null,
    workerFailures: 0,
    pendingBot: null,
    devServer: roomLink?.server,
    history: [],
    timeline: opened ? [opened] : [],
    replayAt: null,
    mp: null,
    joinCode: roomLink?.room ?? '',
    mpError: null,
    dailyDate: opened ? saved.dailyDate : null,
    flash: new Map(),
    activeFx: null,
    catchup: [],
    catchupAt: null,
    logSeen: opened?.log.length ?? 0,
    autoSchematic: isSmallPhone(),
    tutorial: null,
  };
  ui.worker = createBotWorker(ui);
  // If iOS Safari/PWA suspends a Web Worker while backgrounded or in PiP, recover cleanly on return. The suspended
  // worker is dropped (not counted as a failure); runBotOnMainThread runs at most once per request, and a late
  // worker reply is ignored, so this can't play the bot's move twice.
  document.addEventListener('visibilitychange', () => {
    syncAutoPass(ui);
    if (document.visibilityState !== 'visible') return;
    const pending = ui.pendingBot;
    if (pending && isBotRequestLive(ui, pending) && !pending.onMainThread && Date.now() - pending.startedAt > 5000) {
      dropWorker(ui);
      runBotOnMainThread(ui, pending);
    }
  });
  applyTheme(ui.setup.theme);
  darkQuery.addEventListener('change', () => applyTheme(ui.setup.theme));
  window.addEventListener('online', () => {
    if (ui.mpError) ui.mpError = null;
    render(ui);
  });
  window.addEventListener('offline', () => {
    render(ui);
  });
  window.addEventListener('hashchange', () => {
    const rl = parseRoomLink(location.hash, location.search, isApp() ? '' : location.hostname);
    if (rl) {
      if (rl.server) ui.devServer = rl.server;
      connectOnlineRoom(ui, rl.room);
      return;
    }
    if (location.hash.replace(/^[#/?]+/, '').toLowerCase() === 'daily') {
      ui.confirm = null;
      ui.showRules = false;
      ui.showSettings = false;
      ui.showMenu = false;
      startDaily(ui);
      return;
    }
    const next = parseSetupUrl(location.hash);
    if (!next) return;
    closeOnline(ui);
    ui.tutorial = null;
    ui.setup = withSetupUrl(ui.setup, next);
    ui.state = null;
    ui.timeline = [];
    ui.replayAt = null;
    ui.dailyDate = null;
    ui.sel = null;
    ui.confirm = null;
    ui.showRules = false;
    ui.showSettings = false;
    ui.showMenu = false;
    ui.settingsPage = 'main';
    ui.logOpen = false;
    resetCatchup(ui);
    cancelBot(ui);
    applyTheme(ui.setup.theme);
    render(ui);
  });
  initZoom(root);
  root.addEventListener('click', (e) => onClick(ui, e));
  root.addEventListener('input', (e) => onChange(ui, e));
  root.addEventListener('change', (e) => onChange(ui, e));
  // On document, not root: Escape and the dialogs' Tab focus trap must work even when focus sits outside the app.
  document.addEventListener('keydown', (e) => onKey(ui, e));
  let settleTimers: number[] = [];
  let settleRaf = 0;
  const syncViewportLayout = (forceRender: boolean) => {
    if (ui.state && PORTRAIT.matches && !ui.state.end && !scrollLocked && (window.scrollX || window.scrollY)) {
      window.scrollTo(0, 0);
    }
    const orientationChanged =
      PORTRAIT.matches !== lastRenderedPortrait ||
      ROTATE_NOTICE.matches !== lastRenderedRotateBlocked ||
      WIDE.matches !== lastRenderedWide;
    if (orientationChanged) {
      ui.autoSchematic = SMALL_PHONE.matches;
      if (!PORTRAIT.matches) {
        ui.logOpen = false;
      }
    }
    if (forceRender || orientationChanged || fitBoard(ui.root)) {
      render(ui);
    } else {
      fitHeaderTitle(ui.root);
    }
    // The keyboard just opened: keep the field above it.
    if (!ui.state) typingIn()?.scrollIntoView({ block: 'nearest' });
  };
  const scheduleOrientationSettle = () => {
    if (settleRaf) cancelAnimationFrame(settleRaf);
    for (const id of settleTimers) clearTimeout(id);
    settleTimers = [];
    // iOS Safari / standalone PWAs fire orientation & matchMedia events mid-animation, before
    // 100dvh and env(safe-area-inset-*) settle; re-sync once the transition finishes.
    settleRaf = requestAnimationFrame(() => {
      settleRaf = 0;
      syncViewportLayout(true);
    });
    settleTimers.push(window.setTimeout(() => syncViewportLayout(true), 150));
    settleTimers.push(window.setTimeout(() => syncViewportLayout(false), 350));
  };
  SMALL_PHONE.addEventListener('change', () => {
    // The keyboard opening also gets here, and drawing the screen again would close it.
    if (typingIn()) return;
    if (ui.setup.schematic === undefined && !ui.state) {
      ui.autoSchematic = SMALL_PHONE.matches;
      render(ui);
    }
  });
  PORTRAIT.addEventListener('change', () => {
    syncViewportLayout(true);
    scheduleOrientationSettle();
  });
  ROTATE_NOTICE.addEventListener('change', () => {
    syncViewportLayout(true);
    scheduleOrientationSettle();
  });
  WIDE.addEventListener('change', () => syncViewportLayout(true));
  window.addEventListener('orientationchange', scheduleOrientationSettle);
  screen.orientation?.addEventListener?.('change', scheduleOrientationSettle);
  window.addEventListener('resize', () => syncViewportLayout(false));
  window.visualViewport?.addEventListener('resize', () => syncViewportLayout(false));
  initLongPress(root);
  if (roomLink) {
    connectOnlineRoom(ui, roomLink.room);
    return;
  }
  if (location.hash.replace(/^[#/?]+/, '').toLowerCase() === 'daily') {
    startDaily(ui);
    return;
  }
  render(ui);
  maybeBot(ui);
}

export function newGame(ui: UI) {
  closeOnline(ui);
  ui.tutorial = null;
  const map = MAPS.find((m) => m.id === ui.setup.mapId) ?? MAPS[0];
  // Play again after a local game, with Online picked since: seat the same kind of game.
  const mode = ui.setup.mode !== 'online' ? ui.setup.mode : ui.state && isPassAndPlay(ui.state) ? 'pnp' : 'solo';
  const others = opponents(ui.setup, mode);
  const anyOtherHuman = others.some((o) => o.kind === 'human');
  const players = [
    { name: anyOtherHuman ? customPlayerName(ui.setup.name) || 'Player 1' : ui.setup.name.trim() || 'You', bot: null },
    ...others.map(({ kind, name }, i) => ({
      name: name || (kind === 'human' ? `Player ${i + 2}` : `Bot ${anyOtherHuman ? 1 : i + 1}`),
      bot: kind === 'human' ? null : kind,
    })),
  ];
  ui.state = createGame(map, { players, advanced: !!ui.setup.advanced });
  ui.autoSchematic = isSmallPhone();
  ui.autoPassPausedKey = undefined;
  ui.timeline = [ui.state];
  ui.replayAt = null;
  ui.dailyDate = null;
  ui.dailyCopied = false;
  ui.sel = null;
  ui.history = [];
  ui.flash.clear();
  resetCatchup(ui);
  ui.logSeen = 0;
  ui.logOpen = false;
  cancelBot(ui);
  resetZoom(ui.root);
  try {
    const clean = stripSetupUrl(location.pathname, location.search, location.hash);
    if (clean !== location.pathname + location.search + location.hash) history.replaceState(null, '', clean);
  } catch {
    /* history API unavailable */
  }
  saveSetup(ui);
  saveGame(ui);
  trackGameStart(ui.state, 'local');
  render(ui);
  maybeBot(ui);
}

function startDaily(ui: UI) {
  closeOnline(ui);
  ui.tutorial = null;
  const spec = dailySpec(todayKey());
  const players = [
    { name: ui.setup.name.trim() || 'You', bot: null },
    ...spec.bots.map((b, i) => ({
      name: (ui.setup.botNames?.[i] ?? '').trim() || `Bot ${i + 1}`,
      bot: b,
    })),
  ];
  ui.state = createGame(spec.map, { players, seed: spec.seed, startPlayer: spec.startPlayer });
  ui.autoSchematic = isSmallPhone();
  ui.autoPassPausedKey = undefined;
  ui.timeline = [ui.state];
  ui.replayAt = null;
  ui.dailyDate = spec.dateKey;
  ui.dailyCopied = false;
  ui.sel = null;
  ui.history = [];
  ui.flash.clear();
  resetCatchup(ui);
  ui.logSeen = 0;
  ui.logOpen = false;
  cancelBot(ui);
  resetZoom(ui.root);
  try {
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  } catch {
    /* history API unavailable */
  }
  saveGame(ui);
  trackGameStart(ui.state, 'local');
  render(ui);
  maybeBot(ui);
}

/** Gives up the local game: it ends now and counts as a loss. */
function forfeit(ui: UI) {
  const seat = forfeitSeat(ui);
  ui.confirm = null;
  if (seat === null) return render(ui);
  cancelBot(ui);
  resetCatchup(ui);
  ui.state = forfeitGame(ui.state!, seat);
  ui.timeline.push(ui.state);
  ui.history = [];
  ui.replayAt = null;
  ui.sel = null;
  ui.flash.clear();
  ui.logOpen = false;
  ui.logSeen = ui.state.log.length;
  if (ui.dailyDate) recordDailyResult(ui.dailyDate, false);
  trackGameEnd(ui.state, 'local', seat);
  playCue('loss', ui.setup.sound !== false);
  saveGame(ui);
  render(ui);
}

function startTutorial(ui: UI) {
  if (ui.mp) return;
  const resume =
    ui.state && !ui.state.end && !ui.tutorial
      ? {
          state: ui.state,
          history: ui.history.slice(),
          timeline: ui.timeline.slice(),
          dailyDate: ui.dailyDate,
          logSeen: ui.logSeen,
        }
      : ui.tutorial?.resume;
  const map = ui.state?.map ?? MAPS.find((m) => m.id === ui.setup.mapId) ?? MAPS[0];
  ui.showRules = false;
  ui.confirm = null;
  ui.state = createTutorialState(map);
  ui.autoSchematic = isSmallPhone();
  ui.autoPassPausedKey = undefined;
  ui.timeline = [ui.state];
  ui.replayAt = null;
  ui.dailyDate = null;
  ui.dailyCopied = false;
  ui.sel = null;
  ui.history = [];
  ui.flash.clear();
  resetCatchup(ui);
  ui.logSeen = 0;
  ui.logOpen = false;
  ui.tutorial = { step: 'rally', ...(resume ? { resume } : {}) };
  cancelBot(ui);
  resetZoom(ui.root);
  render(ui);
}

function exitTutorial(ui: UI, mode: 'exit' | 'continue' | 'menu') {
  const tut = ui.tutorial;
  if (!tut) return;
  cancelBot(ui);
  resetCatchup(ui);
  ui.sel = null;
  ui.flash.clear();
  ui.logOpen = false;
  if (mode === 'continue') {
    ui.tutorial = null;
    saveGame(ui);
    render(ui);
    maybeBot(ui);
    return;
  }
  if (mode === 'exit' && tut.resume) {
    const r = tut.resume;
    ui.tutorial = null;
    ui.state = r.state;
    ui.history = r.history;
    ui.timeline = r.timeline;
    ui.dailyDate = r.dailyDate;
    ui.logSeen = r.logSeen;
    ui.replayAt = null;
    render(ui);
    maybeBot(ui);
    return;
  }
  ui.tutorial = null;
  ui.state = null;
  ui.history = [];
  ui.timeline = [];
  ui.replayAt = null;
  ui.dailyDate = null;
  render(ui);
}

function clearActiveFx(ui: UI) {
  clearTimeout(ui.fxTimer);
  ui.fxTimer = undefined;
  ui.activeFx = null;
}

function stopCatchup(ui: UI, rerender = false) {
  clearTimeout(ui.catchupTimer);
  ui.catchupTimer = undefined;
  ui.catchupAt = null;
  if (rerender) render(ui);
}

function resetCatchup(ui: UI) {
  stopCatchup(ui);
  clearActiveFx(ui);
  ui.catchup = [];
}

function recordOpponentMove(ui: UI, before: GameState, after: GameState, move: Move, autoFade: boolean) {
  stopCatchup(ui);
  const fx = buildMoveFx(before, after, move, performance.now());
  ui.catchup.push({ state: after, fx });
  if (ui.catchup.length > 12) ui.catchup.shift();
  clearTimeout(ui.fxTimer);
  ui.activeFx = fx;
  if (autoFade) {
    const id = fx.id;
    const linger = Math.max(FX_LINGER_MS, fxSequenceMs(fx) + 1800);
    ui.fxTimer = window.setTimeout(() => {
      if (ui.activeFx?.id === id) {
        ui.activeFx = null;
        render(ui);
      }
    }, linger);
  }
}

function recordOwnMove(ui: UI, before: GameState, after: GameState, move: Move) {
  resetCatchup(ui);
  if (move.kind === 'pass') return;
  const fx = buildMoveFx(before, after, move, performance.now());
  fx.own = true;
  if (fx.arcs.length === 0 && fx.deltas.length === 0) return;
  ui.activeFx = fx;
  const id = fx.id;
  const linger = Math.max(OWN_FX_LINGER_MS, fxSequenceMs(fx) + 850);
  ui.fxTimer = window.setTimeout(() => {
    if (ui.activeFx?.id === id) {
      ui.activeFx = null;
      render(ui);
    }
  }, linger);
}

function scheduleCatchupNext(ui: UI) {
  clearTimeout(ui.catchupTimer);
  ui.catchupTimer = window.setTimeout(() => {
    if (ui.catchupAt === null) return;
    if (ui.catchupAt + 1 < ui.catchup.length) {
      stepCatchup(ui, ui.catchupAt + 1, true);
    } else {
      stopCatchup(ui, true);
    }
  }, CATCHUP_STEP_MS);
}

function stepCatchup(ui: UI, index: number, autoAdvance: boolean) {
  if (!ui.catchup.length) return stopCatchup(ui, true);
  clearActiveFx(ui);
  const clamped = Math.max(0, Math.min(ui.catchup.length - 1, index));
  ui.catchupAt = clamped;
  // Refresh timestamp so the step's SVG flight animation plays fresh from 0s.
  ui.catchup[clamped].fx = { ...ui.catchup[clamped].fx, at: performance.now() };
  render(ui);
  if (autoAdvance) scheduleCatchupNext(ui);
  else {
    clearTimeout(ui.catchupTimer);
    ui.catchupTimer = undefined;
  }
}

function commit(ui: UI, move0: Move, opts?: { auto?: boolean }) {
  if (!ui.state) return;
  let move = move0;
  // A card picked through Mimic is played as the Mimic move that copies it.
  const copyFrom = ui.sel?.copyFrom;
  if (copyFrom !== undefined && move.kind !== 'pass' && move.kind !== 'summon' && move.kind !== 'mimic') {
    const inner = move as CardMove;
    const wrapped = movesForCard(ui.state, inner.card).find(
      (m) => m.kind === 'mimic' && m.from === copyFrom && m.move && sameMove(m.move, inner),
    );
    if (!wrapped) return;
    move = wrapped;
  }
  ui.autoPassPausedKey = undefined;
  if (ui.mp) {
    const online = ui.mp;
    if (online.status !== 'connected') {
      online.error = t('Connection lost — reconnecting…');
      render(ui);
      return;
    }
    if (online.pendingTimer !== undefined) {
      clearTimeout(online.pendingTimer);
      online.pendingTimer = undefined;
    }
    const seq = online.room?.seq ?? null;
    ui.sel = null;
    stopCatchup(ui);
    clearActiveFx(ui);
    if (!online.conn.send({ type: 'move', move })) {
      online.pendingSeq = null;
      online.error = t('Connection lost — reconnecting…');
      render(ui);
      return;
    }
    online.pendingSeq = seq;
    // Probe a half-open socket if the server hasn't acknowledged the move, and never lock the turn forever.
    online.pendingTimer = window.setTimeout(() => {
      if (ui.mp !== online || online.pendingSeq !== seq) return;
      online.conn.checkAlive(3000);
      online.pendingTimer = window.setTimeout(() => {
        if (ui.mp !== online || online.pendingSeq !== seq) return;
        online.pendingTimer = undefined;
        online.pendingSeq = null;
        render(ui);
      }, 4000);
    }, 6000);
    render(ui);
    return;
  }
  const before = ui.state;
  const byHuman = before.players[before.current].bot === null;
  if (byHuman && move.kind !== 'summon' && !opts?.auto) ui.history.push(before);
  ui.state = applyMove(before, move);
  if (ui.tutorial) ui.tutorial.step = tutorialAdvance(ui.tutorial, before, move);
  ui.timeline.push(ui.state);
  ui.replayAt = null;
  if (!before.end && ui.state.end) {
    if (ui.dailyDate) recordDailyResult(ui.dailyDate, ui.state.end.winners.includes(0));
    trackGameEnd(ui.state, 'local', viewerSeat(ui));
    if (ui.confirm === 'forfeit') ui.confirm = null;
  }
  playCue(cueForTransition(before, ui.state, move, viewerSeat(ui) ?? 0), ui.setup.sound !== false);
  noteChanges(ui, before, ui.state, byHuman);
  // Everything up to and including a human move counts as seen; bot moves after it show as new.
  if (byHuman) {
    ui.logSeen = ui.state.log.length;
    recordOwnMove(ui, before, ui.state, move);
  } else {
    const nextIsHuman = !!ui.state.end || ui.state.players[ui.state.current].bot === null;
    recordOpponentMove(ui, before, ui.state, move, nextIsHuman);
  }
  ui.sel = null;
  saveGame(ui);
  render(ui);
  maybeBot(ui, byHuman);
}

// ---------------------------------------------------------------- change highlights

function maybeBot(ui: UI, afterHuman = false) {
  const s = ui.state;
  if (!s || s.end || ui.mp || ui.thinking) return;
  const level = s.players[s.current].bot;
  if (!level) return;
  if (ui.tutorial) {
    const tutMove = tutorialBotMove(ui.tutorial, s);
    if (!tutMove) return;
    clearBotTimers(ui);
    ui.thinking = true;
    const id = ++ui.requestId;
    const pending: PendingBot = { id, state: s, level, startedAt: Date.now() };
    ui.pendingBot = pending;
    render(ui);
    const seqMs = ui.activeFx ? fxSequenceMs(ui.activeFx) : 0;
    const delay = Math.max(BOT_ACT_AFTER_HUMAN_MS, seqMs > 0 ? seqMs + 280 : 0);
    ui.botTimer = window.setTimeout(() => {
      ui.botTimer = undefined;
      if (!isBotRequestLive(ui, pending)) return;
      commitBotMove(ui, pending, tutMove);
    }, delay);
    return;
  }
  clearBotTimers(ui);
  ui.thinking = true;
  const id = ++ui.requestId;
  const pending: PendingBot = { id, state: s, level, startedAt: Date.now() };
  ui.pendingBot = pending;
  render(ui);
  // Give the previous move's staggered piece flight a full beat to land before the next bot action fires.
  const base = s.phase === 'summon' ? BOT_SUMMON_DELAY_MS : afterHuman ? BOT_ACT_AFTER_HUMAN_MS : BOT_ACT_AFTER_BOT_MS;
  const seqMs = ui.activeFx ? fxSequenceMs(ui.activeFx) : 0;
  const delay = Math.max(base, seqMs > 0 ? seqMs + 280 : 0);
  ui.botWatchdog = window.setTimeout(() => {
    ui.botWatchdog = undefined;
    if (!isBotRequestLive(ui, pending) || pending.onMainThread) return;
    // The worker seems stuck: drop it (a fresh one is spawned on the next bot turn) and finish this move here.
    ui.workerFailures++;
    dropWorker(ui);
    runBotOnMainThread(ui, pending);
  }, delay + 8000);
  ui.botTimer = window.setTimeout(() => {
    ui.botTimer = undefined;
    if (!isBotRequestLive(ui, pending) || pending.onMainThread) return;
    if (!ui.worker) ui.worker = createBotWorker(ui);
    if (ui.worker) {
      try {
        ui.worker.postMessage({ id, state: s, level });
        return;
      } catch {
        handleWorkerFailure(ui);
        return;
      }
    }
    runBotOnMainThread(ui, pending);
  }, delay);
}

// ---------------------------------------------------------------- selection logic

/** Takes every tap that has only one option, and plays the move once it's fully picked. */
function advanceOps(ui: UI, tapped = false) {
  const sel = ui.sel as Extract<Sel, { kind: 'ops' }>;
  for (;;) {
    const ms = opsMatches(ui, sel);
    if (!ms.length) {
      sel.path = [];
      break;
    }
    const n = sel.path.length;
    if (ms.every((x) => x.path.length === n)) return commit(ui, ms[0].move);
    const next = new Map<string, Tok>();
    for (const x of ms) if (x.path.length > n) next.set(tokKey(x.path[n]), x.path[n]);
    if (next.size !== 1 || ms.some((x) => x.path.length === n)) break;
    // Choosing the card alone never plays it: leave the last pick to the player even when it's the only one.
    if (!tapped && ms.every((x) => x.path.length === n + 1)) break;
    const only = [...next.values()][0];
    sel.path.push(only);
    // Flash what got picked for you, so a region or follower with no alternative is still visible.
    if (only.k === 'region') ui.flash.set(`r:${only.r}`, performance.now());
    else if (only.k === 'chip') ui.flash.set(`c:${only.r}:${only.f}`, performance.now());
  }
  if (tapped) playCue('piece', ui.setup.sound !== false);
  render(ui);
}

/** Starts picking card `card` as `c` (the hand card, or the card Mimic copies from `copyFrom`). */
function startSel(ui: UI, card: number, c: Card, copyFrom?: number) {
  const base = copyFrom === undefined ? {} : { copyFrom };
  if (isOpsKind(c.kind)) {
    ui.sel = { kind: 'ops', card, path: [], ...base };
    advanceOps(ui);
    return;
  }
  switch (c.kind) {
    case 'rally':
      ui.sel = { kind: 'rally', card, ...base };
      break;
    case 'gather':
      ui.sel = { kind: 'gather', card, regions: [], ...base };
      advanceGather(ui);
      return;
    case 'bargain':
      ui.sel = { kind: 'bargain', card, slots: [], ...base };
      break;
    case 'shift':
      ui.sel = { kind: 'shift', card, a: null, ...base };
      break;
    case 'scheme':
      ui.sel = { kind: 'scheme', card, a: null, region: null, b: [], ...base };
      break;
    case 'mimic': {
      const sources = mimicSources(ui.state!);
      ui.sel = { kind: 'mimic', card };
      if (sources.length === 1) return startSel(ui, card, sources[0].card, sources[0].from);
      break;
    }
  }
  render(ui);
}

function cardStart(ui: UI, card: number) {
  const seat = viewerSeat(ui);
  if (seat === null) return;
  stopCatchup(ui);
  clearActiveFx(ui);
  const c = ui.state!.players[seat].hand[card];
  if (!c || !isPlayable(c)) return;
  startSel(ui, card, c);
}

/** Skips factions that can't be placed, and commits once all three are decided. */
function advanceGather(ui: UI, tapped = false) {
  const sel = ui.sel as Extract<Sel, { kind: 'gather' }>;
  const cand = cands(ui, sel);
  // Nothing to place: wait for the "Play with no effect" button, like every other card.
  if (cand.every(isNoEffect)) return render(ui);
  while (sel.regions.length < 3) {
    const f = sel.regions.length;
    if (cand.some((m) => m.kind === 'gather' && m.regions[f] !== null)) break;
    sel.regions.push(null);
  }
  if (sel.regions.length === 3) {
    commit(ui, { kind: 'gather', card: sel.card, regions: sel.regions });
    return;
  }
  if (tapped) playCue('piece', ui.setup.sound !== false);
  render(ui);
}

function onRegion(ui: UI, r: number) {
  const sel = ui.sel;
  if (!sel) return;
  // Swap order: tapping a region on the map picks its box in the order bar.
  if (sel.kind === 'bargain') return onSlot(ui, shownOrder(ui).indexOf(r));
  if (sel.kind === 'ops') {
    const tok = opsMatches(ui, sel)
      .map((x) => x.path[sel.path.length])
      .find((x) => x?.k === 'region' && x.r === r);
    if (!tok) return;
    sel.path.push(tok);
    ui.flash.set(`r:${r}`, performance.now());
    return advanceOps(ui, true);
  }
  if (sel.kind === 'rally') {
    ui.flash.set(`r:${r}`, performance.now());
    commit(ui, { kind: 'rally', card: sel.card, region: r });
  } else if (sel.kind === 'gather') {
    const f = sel.regions.length;
    sel.regions.push(r);
    const now = performance.now();
    ui.flash.set(`r:${r}`, now);
    ui.flash.set(`c:${r}:${f}`, now);
    ui.flash.set(`sup:${f}`, now);
    advanceGather(ui, true);
  }
}

function onChip(ui: UI, pick: Pick) {
  const s = ui.state!;
  if (s.phase === 'summon') return commit(ui, { kind: 'summon', pick });
  const sel = ui.sel;
  if (!sel) return;
  if (sel.kind === 'ops') {
    const tok = opsMatches(ui, sel)
      .map((x) => x.path[sel.path.length])
      .find((x) => x?.k === 'chip' && x.r === pick.region && x.f === pick.faction);
    if (!tok) return;
    sel.path.push(tok);
    ui.flash.set(`c:${pick.region}:${pick.faction}`, performance.now());
    return advanceOps(ui, true);
  }
  if (sel.kind === 'shift') {
    if (!sel.a) {
      sel.a = pick;
      ui.flash.set(`c:${pick.region}:${pick.faction}`, performance.now());
      playCue('piece', ui.setup.sound !== false);
      render(ui);
    } else commit(ui, { kind: 'shift', card: sel.card, a: sel.a, b: pick });
  } else if (sel.kind === 'scheme') {
    if (!sel.a) sel.a = pick;
    else {
      sel.region = pick.region;
      sel.b.push(pick.faction);
      const need = total(s.regions[pick.region].followers) >= 2 ? 2 : 1;
      if (sel.b.length >= need) return commit(ui, { kind: 'scheme', card: sel.card, a: sel.a, region: sel.region, b: [...sel.b].sort() });
    }
    ui.flash.set(`c:${pick.region}:${pick.faction}`, performance.now());
    playCue('piece', ui.setup.sound !== false);
    render(ui);
  }
}

function onSlot(ui: UI, slot: number) {
  const sel = ui.sel;
  if (!sel || sel.kind !== 'bargain') return;
  if (sel.slots.length < 2) {
    if (sel.slots.includes(slot)) sel.slots = sel.slots.filter((x) => x !== slot);
    else sel.slots.push(slot);
    playCue('piece', ui.setup.sound !== false);
    render(ui);
  } else {
    // The order bar shows the swap applied, so the clicked slot is the position to seal.
    const [a, b] = sel.slots;
    commit(ui, { kind: 'bargain', card: sel.card, slots: a < b ? [a, b] : [b, a], seal: slot });
  }
}

function onClick(ui: UI, e: Event) {
  const el = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
  if (!el) return;
  const act = el.dataset.act!;
  const n = Number(el.dataset.n);
  const s = ui.state;
  if (el.matches('button:not([aria-disabled="true"]), .clickable')) tapHaptic();
  if (act === 'start') return newGame(ui);
  if (act === 'daily-start') return startDaily(ui);
  if (act === 'daily-share' && ui.state && ui.dailyDate) {
    const spec = dailySpec(ui.dailyDate);
    if (isApp()) return shareInApp({ text: dailyShareText(spec, ui.state, 0) });
    void navigator.clipboard?.writeText(dailyShareText(spec, ui.state, 0)).catch(() => {});
    ui.dailyCopied = true;
    render(ui);
    window.setTimeout(() => {
      ui.dailyCopied = false;
      render(ui);
    }, 1500);
    return;
  }
  if (act === 'mp-create') {
    if (!ui.mpBusy && isBrowserOnline()) {
      trackMultiplayer('create', ui.setup.mapId);
      void createAndJoinOnlineRoom(ui);
    }
    return;
  }
  if (act === 'mp-join-open' || act === 'mp-join-close') {
    ui.joinOpen = act === 'mp-join-open';
    ui.joinCode = '';
    ui.mpError = null;
    ui.setup.mode = 'online'; // It may have been showing only for that error.
    render(ui);
    // Focus has to follow the tap directly for iOS to open the keyboard.
    ui.root.querySelector<HTMLElement>(ui.joinOpen ? 'input[name="join-code"]' : '[data-act="mp-join-open"]')?.focus();
    return;
  }
  if (act === 'mp-join') {
    if (!isBrowserOnline()) return;
    const code = normalizeRoomCode(ui.joinCode);
    if (!code) {
      ui.mpError = t('Enter a room code (e.g. ABCD).');
      return render(ui);
    }
    trackMultiplayer('join');
    connectOnlineRoom(ui, code);
    return;
  }
  if (act === 'mp-leave') return leaveOnlineRoom(ui);
  if (act === 'mp-retry' && ui.mp) {
    // Back to the code box with the code that failed, ready to correct.
    const { code } = ui.mp.conn;
    closeOnline(ui);
    openSavedGame(ui, true);
    ui.setup.mode = 'online';
    ui.joinOpen = true;
    ui.joinCode = code;
    ui.mpError = null;
    setRoomQueryUrl(null);
    render(ui);
    ui.root.querySelector<HTMLInputElement>('input[name="join-code"]')?.select();
    return;
  }
  if (act === 'mp-change') {
    ui.showChange = true;
    render(ui);
    ui.root.querySelector<HTMLElement>('.change-modal [role="radio"][aria-checked="true"]')?.focus({ preventScroll: true });
    return;
  }
  if (act === 'change-close' || (act === 'backdrop' && e.target === el && changeOpen(ui))) return closeChange(ui);
  if (act === 'mp-copy' && ui.mp) {
    const url = inviteUrl(ui.mp.conn.code);
    trackMultiplayer('invite_copy', ui.mp.room?.mapId);
    if (isApp()) return shareInApp({ url });
    void navigator.clipboard?.writeText(url).catch(() => {});
    ui.mp.copied = true;
    render(ui);
    window.setTimeout(() => {
      if (ui.mp) {
        ui.mp.copied = false;
        render(ui);
      }
    }, 1500);
    return;
  }
  if (act === 'mp-start' && ui.mp) {
    ui.mp.conn.send({ type: 'start' });
    return;
  }
  if (act === 'mp-rematch' && ui.mp) {
    trackMultiplayer('rematch', ui.mp.room?.mapId);
    ui.mp.conn.send({ type: 'rematch' });
    return;
  }
  if (act === 'mp-advanced' && ui.mp) {
    ui.mp.conn.send({ type: 'config', advanced: el.dataset.v === 'on' });
    return;
  }
  if (act === 'mp-map' && ui.mp) {
    ui.mp.conn.send({ type: 'config', mapId: el.dataset.v ?? '' });
    return;
  }
  if ((act === 'mp-seat' || act === 'mp-count') && ui.mp?.room) {
    const seats: SeatConfig[] = ui.mp.room.seats.map((st) =>
      st.kind === 'bot' ? { kind: 'bot', level: st.level ?? 'normal', name: st.name } : { kind: 'human', name: st.name },
    );
    if (act === 'mp-seat') {
      const kind = pickedKind(ui, el.dataset.v ?? 'human', seats[n].kind === 'bot' ? seats[n].level : undefined);
      seats[n] = kind === 'human' ? { kind: 'human' } : { kind: 'bot', level: kind };
    } else if (el.dataset.v === '2' && seats.length < 3) {
      seats.push({ kind: 'human' });
    } else if (el.dataset.v === '1' && seats.length > 2) {
      seats.pop();
    }
    // Number the bots from 1, as the setup screen does.
    let bots = 0;
    for (const st of seats) if (st.kind === 'bot' && ++bots && /^(Bot \d+)?$/.test(st.name ?? '')) st.name = `Bot ${bots}`;
    ui.mp.conn.send({ type: 'config', seats });
    return;
  }
  const v = el.dataset.v ?? '';
  if (act === 'set-map' || act === 'set-mode' || act === 'set-bot' || act === 'set-third' || act === 'set-count' || act === 'set-palette' || act === 'set-theme' || act === 'set-schematic' || act === 'set-sound' || act === 'set-advanced') {
    if (act === 'set-map') ui.setup.mapId = v;
    if (act === 'set-mode') {
      ui.setup.mode = v as Mode;
      ui.joinOpen = false;
      ui.joinCode = '';
      ui.mpError = null;
    }
    if (act === 'set-third') ui.setup.third = pickedKind(ui, v, ui.setup.third);
    if (act === 'set-bot') ui.setup.bots[n] = v as OpponentKind;
    if (act === 'set-count') {
      const want = v === '1' ? 1 : 2;
      while (ui.setup.bots.length < want) ui.setup.bots.push('normal');
      while (ui.setup.bots.length > want) ui.setup.bots.pop();
    }
    if (act === 'set-palette') ui.setup.palette = v;
    if (act === 'set-schematic') {
      ui.setup.schematic = v === 'on';
      trackSetting('schematic', ui.setup.schematic);
    }
    if (act === 'set-advanced') {
      ui.setup.advanced = v === 'on';
      trackSetting('advanced', ui.setup.advanced);
    }
    if (act === 'set-sound') {
      ui.setup.sound = v === 'on';
      trackSetting('sound', ui.setup.sound);
      if (ui.setup.sound) playCue('piece', true);
    }
    if (act === 'set-theme') {
      ui.setup.theme = v as Theme;
      trackSetting('theme', ui.setup.theme);
      applyTheme(ui.setup.theme);
    }
    saveSetup(ui);
    render(ui);
    // Keep keyboard focus on the control that was just used.
    // A switch flips its data-v, so it is found by name alone.
    const used = ui.root.querySelector(`[data-act="${act}"][data-n="${n}"][data-v="${CSS.escape(v)}"]`) ?? ui.root.querySelector(`[data-act="${act}"][role="switch"]`);
    (used as HTMLElement | null)?.focus();
    return;
  }
  if (act === 'open-menu') {
    ui.showMenu = true;
    render(ui);
    (ui.root.querySelector('.menu-modal [data-act="rules"]') as HTMLElement | null)?.focus({ preventScroll: true });
    return;
  }
  // The menu closes as its rows open something else.
  if (act === 'rules' || act === 'settings' || act === 'menu' || act === 'forfeit') ui.showMenu = false;
  if (act === 'settings') {
    ui.showSettings = true;
    ui.settingsPage = 'main';
    render(ui);
    // The sheet starts below the screen, and a plain focus() would scroll it into view mid-slide.
    (ui.root.querySelector('.settings-modal [data-act="settings-lang"], .settings-modal [role="radio"][aria-checked="true"]') as HTMLElement | null)?.focus({ preventScroll: true });
    return;
  }
  if (act === 'settings-lang') {
    ui.settingsPage = 'language';
    render(ui);
    const body = ui.root.querySelector<HTMLElement>('.settings-body');
    if (body) body.scrollTop = 0;
    const active = ui.root.querySelector<HTMLElement>('.lang-list [role="radio"][aria-checked="true"]');
    active?.focus();
    active?.scrollIntoView({ block: 'nearest' });
    return;
  }
  if (act === 'settings-back') {
    ui.settingsPage = 'main';
    render(ui);
    const body = ui.root.querySelector<HTMLElement>('.settings-body');
    if (body) body.scrollTop = 0;
    (ui.root.querySelector('[data-act="settings-lang"]') as HTMLElement | null)?.focus();
    return;
  }
  if (act === 'set-lang') {
    ui.settingsPage = 'main';
    trackSetting('language', v);
    void setLanguageChoice(v as LangChoice).then(() => {
      render(ui);
      const body = ui.root.querySelector<HTMLElement>('.settings-body');
      if (body) body.scrollTop = 0;
      (ui.root.querySelector('[data-act="settings-lang"]') as HTMLElement | null)?.focus();
    });
    return;
  }
  if (act === 'settings-close' || (act === 'backdrop' && e.target === el && ui.showSettings)) {
    ui.showSettings = false;
    ui.settingsPage = 'main';
    render(ui);
    focusOpener(ui, 'settings');
    return;
  }
  if (act === 'tutorial') {
    startTutorial(ui);
    return;
  }
  if (act === 'tut-exit') {
    exitTutorial(ui, 'exit');
    return;
  }
  if (act === 'tut-continue') {
    exitTutorial(ui, 'continue');
    return;
  }
  if (act === 'tut-menu') {
    exitTutorial(ui, 'menu');
    return;
  }
  if (act === 'menu' && ui.tutorial) {
    exitTutorial(ui, 'exit');
    return;
  }
  if (act === 'resume') {
    openSavedGame(ui);
    resetZoom(ui.root);
    if (ui.state) saveGame(ui);
    render(ui);
    maybeBot(ui);
    return;
  }
  if (act === 'forfeit' && forfeitSeat(ui) !== null) {
    ui.confirm = 'forfeit';
    render(ui);
    (ui.root.querySelector('[data-act="leave-no"]') as HTMLElement | null)?.focus();
    return;
  }
  if (act === 'forfeit-yes') return forfeit(ui);
  if (act === 'menu' && ui.mp && s && !s.end) {
    ui.confirm = 'leave';
    render(ui);
    (ui.root.querySelector('[data-act="leave-no"]') as HTMLElement | null)?.focus();
    return;
  }
  if (act === 'rules') {
    ui.showRules = true;
    trackRulesOpen(Boolean(ui.state));
    render(ui);
    (ui.root.querySelector('[data-act="rules-close"]') as HTMLElement | null)?.focus({ preventScroll: true });
    return;
  }
  if (act === 'leave-no' || act === 'menu-close' || act === 'rules-close' || (act === 'backdrop' && e.target === el)) {
    const refocus = ui.showRules || ui.confirm || ui.showMenu;
    ui.confirm = null;
    ui.showMenu = false;
    ui.showRules = false;
    render(ui);
    if (refocus) focusOpener(ui, 'rules');
    return;
  }
  if (act === 'menu' || act === 'leave-yes') {
    if (ui.mp) return leaveOnlineRoom(ui);
    ui.confirm = null;
    ui.logOpen = false;
    resetCatchup(ui);
    cancelBot(ui);
    // An unfinished game stays saved, to resume from the setup screen. A finished one is done with.
    if (s && !s.end) saveGame(ui, true);
    ui.state = null;
    ui.sel = null;
    if (!s || s.end) saveGame(ui);
    return render(ui);
  }
  if (act === 'log' && PORTRAIT.matches) {
    ui.logOpen = !ui.logOpen;
    return render(ui);
  }
  if (act === 'replay-step' && ui.state?.end && ui.timeline.length > 1) {
    const cur = ui.replayAt ?? ui.timeline.length - 1;
    ui.replayAt = Math.max(0, Math.min(ui.timeline.length - 1, cur + n));
    if (!patchReplayView(ui)) render(ui);
    return;
  }
  if (!s || s.end) return;
  if (act === 'catchup-play' && ui.catchup.length) {
    ui.sel = null;
    stepCatchup(ui, 0, true);
    return;
  }
  if (act === 'catchup-step' && ui.catchupAt !== null) {
    stepCatchup(ui, ui.catchupAt + n, false);
    return;
  }
  if (act === 'catchup-stop') {
    stopCatchup(ui, true);
    return;
  }
  if (act === 'undo') {
    if (ui.mp || ui.tutorial) return;
    const prev = ui.history.pop();
    if (prev) {
      ui.state = prev;
      ui.autoPassPausedKey = prev.phase === 'act' && !hasPlayable(prev.players[prev.current]) ? `${prev.current}:${prev.log.length}` : undefined;
      const idx = ui.timeline.lastIndexOf(prev);
      if (idx >= 0) ui.timeline.length = idx + 1;
      ui.sel = null;
      ui.flash.clear();
      resetCatchup(ui);
      ui.logSeen = prev.log.length;
      cancelBot(ui);
      saveGame(ui);
      render(ui);
    }
    return;
  }
  if (ui.catchupAt !== null) stopCatchup(ui);
  if (!canAct(ui)) return;
  const cl = clickables(ui);
  switch (act) {
    case 'card':
      if (s.phase === 'act') {
        if (ui.tutorial && !tutorialAllowsCard(ui.tutorial, s, n)) break;
        cardStart(ui, n);
      }
      break;
    case 'cancel':
      ui.sel = null;
      ui.flash.clear();
      render(ui);
      break;
    case 'pass':
      if (s.phase === 'act') {
        if (ui.tutorial && !tutorialAllowsPass(ui.tutorial, s)) break;
        commit(ui, { kind: 'pass' });
      }
      break;
    case 'confirm':
      if (cl.confirm) commit(ui, cl.confirm.move);
      break;
    case 'region':
      if (cl.regions.has(n)) onRegion(ui, n);
      break;
    case 'chip': {
      const pick = { region: n, faction: Number(el.dataset.f) };
      if (cl.chips.has(chipKey(pick))) onChip(ui, pick);
      else if (cl.regions.has(n)) onRegion(ui, n);
      break;
    }
    case 'pick': {
      const opt = ui.pickOptions?.[n];
      const sel = ui.sel;
      if (!opt || !sel) break;
      if (opt.k === 'player' && sel.kind === 'mimic') {
        const top = topDiscard(s.players[opt.p]);
        if (top) startSel(ui, sel.card, top, opt.p);
      } else if (opt.k === 'facs' && sel.kind === 'ops') {
        sel.path.push(opt);
        advanceOps(ui, true);
      }
      break;
    }
    case 'slot':
      if (cl.slots.has(n)) onSlot(ui, n);
      else if (cl.regions.has(s.order[n].region)) onRegion(ui, s.order[n].region);
      break;
  }
}

function onKey(ui: UI, e: KeyboardEvent) {
  if (e.key === 'Tab' && (ui.showMenu || ui.showSettings || ui.showRules || ui.confirm || changeOpen(ui))) {
    const dialog = ui.root.querySelector<HTMLElement>('.overlay [role="dialog"], .overlay [role="alertdialog"]');
    if (dialog) {
      const items = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), [tabindex="0"]')];
      if (items.length) {
        const first = items[0];
        const last = items[items.length - 1];
        const cur = document.activeElement as HTMLElement | null;
        if (!cur || !dialog.contains(cur)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
          return;
        }
        // Focus can sit on an element outside the tab order (e.g. a radio reached with the arrow keys): step from
        // its position in the dialog so Tab never falls out of the dialog.
        const after = items.filter((el) => cur.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
        const before = items.filter((el) => cur.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING);
        const target = e.shiftKey ? (before[before.length - 1] ?? last) : (after[0] ?? first);
        e.preventDefault();
        target.focus();
        return;
      }
    }
  }
  if (e.key === 'Escape' && changeOpen(ui)) return closeChange(ui);
  if (e.key === 'Escape' && ui.showSettings) {
    if (ui.settingsPage === 'language') {
      ui.settingsPage = 'main';
      render(ui);
      const body = ui.root.querySelector<HTMLElement>('.settings-body');
      if (body) body.scrollTop = 0;
      (ui.root.querySelector('[data-act="settings-lang"]') as HTMLElement | null)?.focus();
      return;
    }
    ui.showSettings = false;
    ui.settingsPage = 'main';
    render(ui);
    focusOpener(ui, 'settings');
    return;
  }
  if (e.key === 'Escape' && (ui.showMenu || ui.confirm || ui.showRules || ui.logOpen)) {
    const refocus = ui.showRules || ui.confirm || ui.showMenu;
    ui.confirm = null;
    ui.showMenu = false;
    ui.showRules = false;
    ui.logOpen = false;
    render(ui);
    if (refocus) focusOpener(ui, 'rules');
    return;
  }
  if (e.key === 'Escape' && ui.sel) {
    ui.sel = null;
    ui.flash.clear();
    render(ui);
    return;
  }
  // Everything below only concerns controls inside the app.
  if (!(e.target instanceof Element) || !ui.root.contains(e.target)) return;
  const t = e.target as HTMLElement;
  if (e.key === 'Enter' && t instanceof HTMLInputElement) {
    if (t.name === 'join-code') {
      e.preventDefault();
      if (!isBrowserOnline()) return;
      const code = normalizeRoomCode(ui.joinCode);
      if (code) connectOnlineRoom(ui, code);
      return;
    }
    if (t.type !== 'range') {
      t.blur();
      return;
    }
  }
  // Map regions and chips (SVG groups) and the portrait log toggle have role="button": make Enter and Space click them.
  if ((e.key === 'Enter' || e.key === ' ') && (t instanceof SVGElement || t.getAttribute('role') === 'button') && t.dataset.act) {
    e.preventDefault();
    t.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return;
  }
  const group = t.closest('[role="radiogroup"]');
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  if (!group || !step) return;
  e.preventDefault();
  const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
  const next = radios[(radios.indexOf(t) + step + radios.length) % radios.length];
  if (group.classList.contains('lang-list')) {
    // Arrows only move focus here (Enter/Space picks); keep the roving tabindex on the focused option.
    for (const r of radios) r.tabIndex = r === next ? 0 : -1;
    next?.focus();
    return;
  }
  next?.click();
}

/** What a tap on Human, Bot or a level puts in a seat. Bot keeps the seat's level, or starts at the one picked for solo. */
function pickedKind(ui: UI, v: string, now?: OpponentKind): OpponentKind {
  if (v !== 'bot') return v as OpponentKind;
  return now && now !== 'human' ? now : (ui.setup.bots[1] ?? 'normal');
}

function onChange(ui: UI, e: Event) {
  const el = e.target as HTMLInputElement;
  if (el.name === 'name') {
    ui.setup.name = el.value;
    if (ui.mp && !ui.state && e.type === 'change') ui.mp.conn.setName(customPlayerName(el.value));
  }
  if (el.name === 'bot-name') {
    const i = Number(el.dataset.n);
    ui.setup.botNames = [...(ui.setup.botNames ?? [])];
    ui.setup.botNames[i] = el.value;
  }
  if (el.name === 'guest-name') {
    ui.setup.guestNames = [ui.setup.guestNames?.[0] ?? '', ui.setup.guestNames?.[1] ?? ''];
    ui.setup.guestNames[Number(el.dataset.n)] = el.value;
  }
  if (el.name === 'join-code') {
    // Every keystroke came through as input. A late change can come as the field goes away on Enter.
    if (e.type === 'change') return;
    ui.joinCode = el.value.toUpperCase();
    ui.mpError = null;
    ui.setup.mode = 'online'; // It may have been showing only for that error.
    // Typing a new code clears the last error right away (without a re-render, which would steal the caret).
    ui.root.querySelector('.setup-foot .mp-err')?.remove();
    const btn = ui.root.querySelector<HTMLButtonElement>('button[data-act="mp-join"]');
    if (btn) btn.disabled = !isBrowserOnline() || !normalizeRoomCode(ui.joinCode);
    return;
  }
  if (el.name === 'replay-step' && ui.state?.end && ui.timeline.length > 1) {
    ui.replayAt = Math.max(0, Math.min(ui.timeline.length - 1, Number(el.value)));
    if (!patchReplayView(ui)) render(ui);
    return;
  }
  saveSetup(ui);
}

/** Updates board, order, players, log, and win graph in place during replay scrubbing so `<input type="range">` keeps drag capture and focus. */
function patchReplayView(ui: UI): boolean {
  const live = ui.state;
  if (!live?.end || ui.timeline.length < 2) return false;
  const cursor = ui.replayAt ?? ui.timeline.length - 1;
  const s = ui.timeline[cursor];
  if (!s) return false;
  const replayBox = ui.root.querySelector<HTMLElement>('.replay-box');
  const boardEl = ui.root.querySelector<HTMLElement>('.board');
  const orderEl = ui.root.querySelector<HTMLElement>('.order');
  const trackEl = ui.root.querySelector<HTMLElement>('.track');
  const playersEl = ui.root.querySelector<HTMLElement>('.players');
  const logWrapEl = ui.root.querySelector<HTMLElement>('.log-wrap');
  if (!replayBox || !boardEl || !orderEl || !playersEl || !logWrapEl) return false;

  const emptyCl: Clickables = { regions: new Set<number>(), chips: new Set<string>(), slots: new Set<number>(), prompt: '' };
  const viewUi = { ...ui, state: s, activeFx: null };
  const portrait = PORTRAIT.matches;
  const stacked = isStackedPortrait(s.map);
  const seat = viewerSeat(ui);
  const leads = courtLeads(s.players.map((p) => p.court));

  orderEl.outerHTML = renderOrder(viewUi, emptyCl);
  if (!stacked && trackEl) trackEl.outerHTML = renderTrack(viewUi);
  boardEl.innerHTML = renderMap(viewUi, emptyCl) + (portrait ? renderBoardHud(ui, viewUi, s, null, stacked) : '');
  playersEl.innerHTML = renderPlayersInner(ui, s, seat, true, false, null, leads);
  logWrapEl.outerHTML = renderLog(viewUi);

  const parts = renderWinGraphParts(ui.timeline, cursor, esc);
  if (parts) {
    const turnEl = replayBox.querySelector<HTMLElement>('.wg-turn');
    if (turnEl) turnEl.textContent = parts.turnLabel;
    const svgEl = replayBox.querySelector<SVGElement>('.wg-svg');
    if (svgEl) svgEl.outerHTML = parts.svg;
    const legEl = replayBox.querySelector<HTMLElement>('.wg-legend');
    if (legEl) legEl.innerHTML = parts.legend;
  }
  const slider = replayBox.querySelector<HTMLInputElement>('input[name="replay-step"]');
  if (slider && slider.value !== String(cursor)) slider.value = String(cursor);
  const prevBtn = replayBox.querySelector<HTMLButtonElement>('button[data-act="replay-step"][data-n="-1"]');
  const nextBtn = replayBox.querySelector<HTMLButtonElement>('button[data-act="replay-step"][data-n="1"]');
  if (prevBtn) prevBtn.disabled = cursor <= 0;
  if (nextBtn) nextBtn.disabled = cursor >= ui.timeline.length - 1;

  applyZoom(ui.root);
  decorateLabels(ui.root);
  syncLogScroll(ui);
  return true;
}

function syncLogScroll(ui: UI) {
  const log = ui.root.querySelector<HTMLElement>('.log');
  if (!log) return;
  if (log.classList.contains('open')) {
    const wrap = log.parentElement;
    const hdr = ui.root.querySelector<HTMLElement>('.game header');
    if (wrap && hdr) {
      const avail = Math.floor(wrap.getBoundingClientRect().bottom - hdr.getBoundingClientRect().bottom - 6);
      if (avail > 80) log.style.maxHeight = `${avail}px`;
    }
    log.scrollTop = log.scrollHeight;
  } else if (!PORTRAIT.matches) {
    log.scrollTop = log.scrollHeight;
  }
}

// ---------------------------------------------------------------- rendering

let scrollLocked = false;
let savedScrollY = 0;

/** Locks page scroll behind any open modal without jumping scroll position (including on iOS Safari). */
function syncModalScrollLock(open: boolean) {
  if (open === scrollLocked) return;
  scrollLocked = open;
  const html = document.documentElement;
  if (open) {
    savedScrollY = window.scrollY;
    html.style.setProperty('--lock-top', `-${savedScrollY}px`);
    html.classList.add('modal-open');
  } else {
    html.classList.remove('modal-open');
    html.style.removeProperty('--lock-top');
    window.scrollTo(0, savedScrollY);
  }
}

let lastRenderedPortrait = false;
let lastRenderedRotateBlocked = false;
let lastRenderedWide = false;

function render(ui: UI, refit = true) {
  const now = performance.now();
  for (const [k, ts] of ui.flash) if (now - ts > FLASH_MS) ui.flash.delete(k);
  const lobbyMap = ui.mp?.room ? MAPS.find((m) => m.id === ui.mp!.room!.mapId) : null;
  const activeMap = ui.state?.map ?? lobbyMap ?? MAPS.find((m) => m.id === ui.setup.mapId) ?? MAPS[0];
  document.title = mapTitle(activeMap);
  const modalOpen = Boolean(ui.showMenu || ui.showSettings || ui.showRules || ui.confirm || changeOpen(ui));
  syncModalScrollLock(modalOpen);
  // Re-rendering replaces the DOM, so remember which control had focus and modal scroll offset.
  const prev = document.activeElement as HTMLElement | null;
  const hadFocus = prev && ui.root.contains(prev) && prev.dataset?.act ? { act: prev.dataset.act, n: prev.dataset.n, f: prev.dataset.f, v: prev.dataset.v, inMap: !!prev.closest('.map') } : null;
  const typingEl = ui.mp && !ui.state ? typingIn() : null;
  const typing = typingEl && { name: typingEl.name, value: typingEl.value, start: typingEl.selectionStart, end: typingEl.selectionEnd };
  const prevSettingsScroll = ui.root.querySelector<HTMLElement>('.settings-body')?.scrollTop ?? 0;
  lastRenderedPortrait = PORTRAIT.matches;
  const rotateBlocked = ROTATE_NOTICE.matches;
  lastRenderedRotateBlocked = rotateBlocked;
  lastRenderedWide = WIDE.matches;
  const body = ui.state ? renderGame(ui) : ui.mp ? renderLobby(ui) : renderSetup(ui);
  const prevOverlay = ui.root.querySelector<HTMLElement>(':scope > .overlay');
  ui.root.innerHTML = body + renderModals(ui) + renderRotateNotice();
  animateSheet(ui.root, prevOverlay, ui.showSettings ? 'settings' : ui.showRules ? 'rules' : ui.showMenu ? 'menu' : changeOpen(ui) ? 'change' : modalOpen ? 'other' : null);
  if (modalOpen || rotateBlocked) {
    for (const child of Array.from(ui.root.children)) {
      if (child.classList.contains('rotate-notice')) continue;
      if (rotateBlocked || !child.classList.contains('overlay')) child.setAttribute('inert', '');
    }
  }
  // If the board came out at a different scale than its pieces were sized for, draw it once more.
  if (fitBoard(ui.root) && refit) return render(ui, false);
  applyZoom(ui.root);
  decorateLabels(ui.root);
  fitHeaderTitle(ui.root);
  const settingsBody = ui.root.querySelector<HTMLElement>('.settings-body');
  if (settingsBody && prevSettingsScroll) settingsBody.scrollTop = prevSettingsScroll;
  syncLogScroll(ui);
  // Someone joining redraws the lobby: don't take the name field away from whoever is typing in it.
  if (typing && !modalOpen && !rotateBlocked) {
    const field = ui.root.querySelector<HTMLInputElement>(`input[name="${typing.name}"]:not([disabled])`);
    if (field) {
      field.value = typing.value;
      field.focus({ preventScroll: true });
      field.setSelectionRange(typing.start, typing.end);
    }
  }
  if (hadFocus && (!modalOpen || changeOpen(ui)) && !rotateBlocked) {
    let q = `[data-act="${hadFocus.act}"]`;
    if (hadFocus.n !== undefined) q += `[data-n="${hadFocus.n}"]`;
    if (hadFocus.f !== undefined) q += `[data-f="${hadFocus.f}"]`;
    if (hadFocus.v !== undefined) q += `[data-v="${CSS.escape(hadFocus.v)}"]`;
    const same = ui.root.querySelector<HTMLElement | SVGElement>(`${q}:not([disabled])`);
    const focusable = (el: Element | null) => !!el && (el instanceof HTMLButtonElement || el instanceof HTMLInputElement ? el.tabIndex !== -1 : el.getAttribute('tabindex') === '0');
    const fallback = hadFocus.inMap ? ui.root.querySelector<SVGElement>('.map [tabindex="0"]') : null;
    const target = focusable(same) ? same : fallback;
    target?.focus();
  }
  syncAutoPass(ui);
}

/** Phones show the full map name in the header, and its short name only when the full one doesn't fit on the row. */
function fitHeaderTitle(root: HTMLElement) {
  const brand = root.querySelector<HTMLElement>('.game .hdr-brand');
  const name = brand?.querySelector<HTMLElement>('.hdr-map-sm');
  const actions = root.querySelector<HTMLElement>('.game .hdr-actions');
  if (!brand || !name || !actions || !name.offsetParent || !name.dataset.short) return;
  if (name.dataset.full) name.textContent = name.dataset.full;
  const wrapped = actions.offsetTop > brand.offsetTop + brand.offsetHeight / 2;
  if (wrapped || brand.scrollWidth > brand.clientWidth + 1) name.textContent = name.dataset.short;
}

/** Starts, keeps or stops the countdown that passes for a player with no cards left. */
function syncAutoPass(ui: UI) {
  const key = autoPassKey(ui);
  if (ui.autoPass && ui.autoPass.key === key) return;
  if (ui.autoPass) window.clearInterval(ui.autoPass.timer);
  ui.autoPass = undefined;
  if (!key) return;
  const deadline = performance.now() + AUTO_PASS_MS;
  const timer = window.setInterval(() => {
    if (autoPassKey(ui) !== key) {
      window.clearInterval(timer);
      if (ui.autoPass?.timer === timer) ui.autoPass = undefined;
      return;
    }
    if (performance.now() >= deadline) {
      window.clearInterval(timer);
      ui.autoPass = undefined;
      commit(ui, { kind: 'pass' }, { auto: true });
      return;
    }
    const el = ui.root.querySelector('.pass-count');
    if (el) el.textContent = String(autoPassLeft(ui));
  }, 200);
  ui.autoPass = { key, deadline, timer };
  const el = ui.root.querySelector('.pass-count');
  if (el) el.textContent = String(autoPassLeft(ui));
}
