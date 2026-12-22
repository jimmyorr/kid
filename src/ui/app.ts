import {
  applyMove,
  createGame,
  crowningResult,
  factionStandings,
  hasPlayable,
  invasionResult,
  isNoEffect,
  mimicSources,
  movesForCard,
  nextSlot,
  passesToDecide,
  projectedControl,
  regionName,
  sameMove,
  summonMoves,
  topDiscard,
  total,
  UNREST_LIMIT,
} from '../engine/game';
import { ADVANCED_DECK, isOpsKind, isPlayable, isSwapKind } from '../engine/advanced';
import type { BotLevel, Card, CardMove, GameState, MapDef, Move, OpsMove, Pick } from '../engine/types';
import { chooseMove } from '../bots/bots';
import { MAPS } from '../maps';
import { applyZoom, initZoom, resetZoom } from './zoom';
import { layoutSchematic, SCHEMATIC_BORDERS, wrapName, type Tile } from './schematic';
import { courtLeads, type Lead } from './leads';
import { PALETTES, paletteById, regionColors, type Palette } from '../maps/palettes';
import { mapDefs, pickBoardExtras, renderCoastBathymetry, renderCompassRose } from './cartography';
import { OPPONENT_KINDS, parseRoomLink, parseSetupUrl, sanitizeSetup, stripSetupUrl, THEMES, type OpponentKind, type Setup, type Theme } from './setupUrl';
import {
  createTutorialState,
  TUTORIAL_TOTAL_STEPS,
  tutorialAdvance,
  tutorialAllowsCard,
  tutorialAllowsPass,
  tutorialBotMove,
  tutorialFilterTargets,
  tutorialFocus,
  tutorialPrompt,
  tutorialStepNumber,
  type TutorialFocus,
  type TutorialState,
} from './tutorial';
import { cueForTransition, playCue } from './sound';
import { createOnlineRoom, defaultServerUrl, isBrowserOnline, normalizeServerUrl, RoomConnection, type ConnectionStatus } from '../mp/client';
import { deserializeState, normalizeRoomCode, type RoomView, type SeatConfig } from '../mp/protocol';
import { dailyShareText, dailySpec, recordDailyResult, todayKey } from './daily';
import { renderWinGraph, renderWinGraphParts } from './replay';
import { buildMoveFx, fxSequenceMs, renderMoveFxSvg, type MoveFx } from './moveFx';
import { trackGameEnd, trackGameStart, trackMultiplayer, trackRulesOpen, trackSetting } from './analytics';
import { LANGUAGE_OPTIONS, browserLanguage, getLangChoice, joinList, setLanguageChoice, t, type LangChoice } from '../i18n';
import {
  displayName,
  formatEndExplanation,
  formatLogEvent,
  localizeCard,
  localizeCardHelp,
  localizeCardShort,
  localizeFaction,
  localizeMapName,
  localizeMapShortName,
  localizeOffshore,
  mapTitle,
} from '../i18n/format';

const SAVE_KEY = 'kid.save.v1';
const SETUP_KEY = 'kid.setup.v1';
const SHOW_PALETTE_SETTING = false;
const BOT_ACT_AFTER_HUMAN_MS = 650;
const BOT_ACT_AFTER_BOT_MS = 1050;
const BOT_SUMMON_DELAY_MS = 1150;
const FX_LINGER_MS = 2800;
const OWN_FX_LINGER_MS = 1400;
const CATCHUP_STEP_MS = 1400;
/** After this many worker crashes or stalls, bots stay on the main thread for the rest of the session. */
const MAX_WORKER_FAILURES = 3;

interface CatchupStep {
  state: GameState;
  fx: MoveFx;
}

/** `copyFrom`: the card is being played through Mimic, copying that player's top discard. */
type Sel = (
  | { kind: 'rally'; card: number }
  | { kind: 'gather'; card: number; regions: (number | null)[] }
  | { kind: 'bargain'; card: number; slots: number[] }
  | { kind: 'shift'; card: number; a: Pick | null }
  | { kind: 'scheme'; card: number; a: Pick | null; region: number | null; b: number[] }
  | { kind: 'mimic'; card: number }
  | { kind: 'ops'; card: number; path: Tok[] }
) & { copyFrom?: number };

/**
 * One tap while picking an Advanced ops card's move: a region, a follower chip, or a choice of
 * followers to add (shown as buttons). `role` picks the prompt.
 */
type Tok =
  | { k: 'region'; r: number; role: 'place' | 'dest' }
  | { k: 'chip'; r: number; f: number; role: 'remove' | 'move' | 'swapA' | 'swapB' }
  | { k: 'facs'; fs: number[] };

const tokKey = (x: Tok) => (x.k === 'region' ? `r${x.r}` : x.k === 'chip' ? `c${x.r}.${x.f}` : `f${x.fs.join('')}`);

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

interface OnlineState {
  conn: RoomConnection;
  room: RoomView | null;
  status: ConnectionStatus;
  error: string | null;
  pendingSeq: number | null;
  pendingTimer?: number;
  copied?: boolean;
}

interface PendingBot {
  id: number;
  state: GameState;
  level: BotLevel;
  startedAt: number;
  /** Already handed to the main thread, so a later fallback can't compute (and play) it twice. */
  onMainThread?: boolean;
}

interface UI {
  root: HTMLElement;
  /** The buttons shown while picking an ops card's followers to add, or Mimic's source (indexed by `n`). */
  pickOptions?: (Tok | { k: 'player'; p: number })[];
  state: GameState | null;
  sel: Sel | null;
  setup: Setup;
  thinking: boolean;
  requestId: number;
  /** Bot Web Worker; null until (re)spawned lazily on the next bot turn, or when workers are unavailable. */
  worker: Worker | null;
  /** Worker crashes and stalls so far (see MAX_WORKER_FAILURES). */
  workerFailures: number;
  /** The bot move being computed, tied to `requestId` and the exact state it was asked about. */
  pendingBot?: PendingBot | null;
  botWatchdog?: number;
  /** Delay before a bot acts, or a queued main-thread bot computation. */
  botTimer?: number;
  /** Multiplayer server override from a `server=` room link, honored on local dev hosts only and never saved. */
  devServer?: string;
  history: GameState[];
  /** Every GameState snapshot recorded in the current game, for post-game replay & win graph. */
  timeline: GameState[];
  /** When scrubbing a finished game, index into `timeline` (null shows the final board). */
  replayAt: number | null;
  /** Active online multiplayer room, or null for local play. */
  mp: OnlineState | null;
  /** Draft room code typed in the setup screen's Join box. */
  joinCode: string;
  /** Transient error message on the setup screen's online multiplayer box. */
  mpError: string | null;
  /** Creating a room request is in flight. */
  mpBusy?: boolean;
  /** Calendar date key if the active local game is a Daily Challenge. */
  dailyDate: string | null;
  /** Brief confirmation after copying a Daily Challenge share result. */
  dailyCopied?: boolean;
  /** The settings dialog is showing (setup screen or in a game). */
  showSettings?: boolean;
  /** Active sub-view inside the settings dialog. */
  settingsPage?: 'main' | 'language';
  /** In a game: the "leave this game?" dialog is showing. */
  confirmLeave?: boolean;
  /** The rules dialog is showing (from Setup, the lobby, or a game). */
  showRules?: boolean;
  /** Recently changed pieces (see noteChanges) and when they changed. */
  flash: Map<string, number>;
  /** Active visual animation & callout for the latest opponent move. */
  activeFx: MoveFx | null;
  fxTimer?: number;
  /** Counting down to pass for a player who has no cards left. */
  autoPass?: { key: string; deadline: number; timer: number };
  /** Turn key where auto-pass is paused (e.g. immediately after Undo lands on a 0-card turn). */
  autoPassPausedKey?: string;
  /** Latched small-phone schematic default for the active game so browser toolbar resizes don't flip the board mid-turn. */
  autoSchematic?: boolean;
  /** Opponent moves since your last turn, replayable step-by-step on the board. */
  catchup: CatchupStep[];
  catchupAt: number | null;
  catchupTimer?: number;
  /** Log lines before this index were there at (or before) your last move. */
  logSeen: number;
  /** Phones: the whole log is showing instead of just the latest moves. */
  logOpen?: boolean;
  /** Phones: the full "Where things stand" standings drawer is expanded. */
  hintsOpen?: boolean;
  /** Active guided tutorial state, or null during normal play. */
  tutorial: TutorialState | null;
  /** Setup screen: the inline player/opponent name inputs are expanded. */
  namesOpen?: boolean;
}

/** A row of toggle buttons that acts as a single-choice control (radio group). */
function seg(label: string, act: string, n: number, options: { id: string; label: string }[], value: string, cls = ''): string {
  return `<div class="seg ${cls}" role="radiogroup" aria-label="${esc(label)}">${options
    .map(
      (o) =>
        `<button type="button" role="radio" aria-checked="${o.id === value}" tabindex="${o.id === value ? 0 : -1}" class="${o.id === value ? 'on' : ''}" data-act="${act}" data-n="${n}" data-v="${esc(o.id)}">${esc(o.label)}</button>`,
    )
    .join('')}</div>`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------------------------------------------------------------- persistence

/** Saves preferences only. The saved game is separate, so changing a setting anywhere can never touch it. */
function saveSetup(ui: UI) {
  try {
    localStorage.setItem(SETUP_KEY, JSON.stringify(ui.setup));
  } catch {
    /* storage unavailable */
  }
}

/** Saves the local game, or clears it when there is none. Online rooms and the tutorial never replace it. */
function saveGame(ui: UI) {
  if (ui.mp || ui.tutorial) return;
  try {
    if (ui.state) localStorage.setItem(SAVE_KEY, JSON.stringify({ ...ui.state, map: ui.state.map.id, dailyDate: ui.dailyDate }));
    else localStorage.removeItem(SAVE_KEY);
  } catch {
    /* storage unavailable */
  }
}

/**
 * Reads saved preferences and the saved game separately, so a corrupt or outdated game save never costs the
 * player their preferences (and vice versa).
 */
function load(): { state: GameState | null; setup: Setup | null; dailyDate: string | null } {
  let setup: Setup | null = null;
  try {
    const rawSetup: unknown = JSON.parse(localStorage.getItem(SETUP_KEY) ?? 'null');
    setup = sanitizeSetup(rawSetup);
    // Heal setups saved while a `?server=` link could still redirect the multiplayer server.
    if (rawSetup && typeof rawSetup === 'object' && 'mpServer' in rawSetup) {
      if (setup) localStorage.setItem(SETUP_KEY, JSON.stringify(setup));
      else localStorage.removeItem(SETUP_KEY);
    }
  } catch {
    setup = null;
  }
  try {
    const restored = restoreSave(JSON.parse(localStorage.getItem(SAVE_KEY) ?? 'null'));
    return { setup, state: restored?.state ?? null, dailyDate: restored?.dailyDate ?? null };
  } catch {
    return { setup, state: null, dailyDate: null };
  }
}

/** Rebuilds a saved game, upgrading older save shapes; returns null if the save is unusable. */
function restoreSave(raw: unknown): { state: GameState; dailyDate: string | null } | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, any>;
  const map = MAPS.find((m) => m.id === r.map);
  if (!map) return null;
  if (!Array.isArray(r.players) || r.players.length < 2 || r.players.length > 3) return null;
  if (!Array.isArray(r.regions) || r.regions.length !== map.regions.length) return null;
  if (!Array.isArray(r.order) || !Array.isArray(r.log) || typeof r.current !== 'number' || !r.players[r.current]) return null;
  for (const p of r.players) {
    if (!p || typeof p !== 'object' || !Array.isArray(p.hand) || !Array.isArray(p.court)) return null;
  }
  if (r.end) {
    // Saves from before shared wins carry a single `winner`.
    if (!Array.isArray(r.end.winners)) r.end.winners = typeof r.end.winner === 'number' ? [r.end.winner] : [];
    delete r.end.winner;
    if (!r.end.winners.length || r.end.winners.some((w: unknown) => typeof w !== 'number' || !r.players[w])) return null;
  }
  const dailyDate = typeof r.dailyDate === 'string' ? r.dailyDate : null;
  delete r.dailyDate;
  return { state: { ...r, map } as GameState, dailyDate };
}

// ---------------------------------------------------------------- theme

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

/** Sets data-theme on <html> to the theme actually in effect (index.html does the same before first paint). */
function applyTheme(theme: Theme | undefined) {
  const dark = theme === 'dark' || (theme !== 'light' && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#12181c' : '#fbf8f1');
}

// ---------------------------------------------------------------- seat & online helpers

const isPassAndPlay = (s: GameState) => s.players.filter((p) => p.bot === null).length > 1;

/** Seat index controlled/viewed by this browser, or null when spectating an online room. */
function viewerSeat(ui: UI): number | null {
  if (ui.mp) return ui.mp.room?.mySeat ?? null;
  const s = ui.state;
  if (!s) return 0;
  if (s.players[s.current].bot === null) return s.current;
  const firstHuman = s.players.findIndex((p) => p.bot === null);
  return firstHuman >= 0 ? firstHuman : 0;
}

/** Whether the local user can act right now on the active board. */
function canAct(ui: UI): boolean {
  const s = ui.state;
  if (!s || s.end) return false;
  const seat = viewerSeat(ui);
  if (seat === null || s.current !== seat) return false;
  if (ui.mp) {
    if (ui.mp.status !== 'connected') return false;
    if (ui.mp.pendingSeq !== null && ui.mp.pendingSeq === ui.mp.room?.seq) return false;
  }
  return true;
}

function effectiveServerUrl(ui: UI): string {
  return normalizeServerUrl(ui.devServer ?? '') || defaultServerUrl();
}

/** Invite links only ever carry the room code: the server always comes from the build (or a local dev override). */
function inviteUrl(code: string): string {
  return `${location.origin}${location.pathname}?${new URLSearchParams({ room: code }).toString()}`;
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
}

function leaveOnlineRoom(ui: UI) {
  // Leaving the lobby frees the seat for someone else. The host's seat, and seats in a started game, can be rejoined.
  const room = ui.mp?.room;
  if (ui.mp && room && !room.state && room.mySeat) ui.mp.conn.leaveSeat();
  closeOnline(ui);
  // Go back to the unfinished local game this room interrupted, if there is one.
  const saved = load();
  const resumed = saved.state && !saved.state.end ? saved.state : null;
  ui.state = resumed;
  ui.dailyDate = resumed ? saved.dailyDate : null;
  ui.history = [];
  ui.timeline = resumed ? [resumed] : [];
  ui.logSeen = resumed?.log.length ?? 0;
  ui.flash.clear();
  resetCatchup(ui);
  ui.replayAt = null;
  ui.sel = null;
  ui.confirmLeave = false;
  ui.showRules = false;
  ui.logOpen = false;
  ui.hintsOpen = false;
  ui.joinCode = '';
  ui.mpError = null;
  cancelBot(ui);
  setRoomQueryUrl(null);
  render(ui);
  maybeBot(ui);
}

/** Treats empty or the generic solo default "You" as unset so multiplayer seats become Player 1/2/3 instead of You vs You. */
function customPlayerName(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  return !trimmed || trimmed.toLowerCase() === 'you' ? '' : trimmed;
}

/**
 * Server and client multiplayer errors arrive as English sentences: show the localized version of known ones, and a
 * generic localized message (with the original text for bug reports) otherwise.
 */
function localizeMpError(message: string): string {
  const trimmed = message.trim();
  const known = MP_ERRORS[trimmed];
  if (known) return known();
  const status = /^Server returned (\d+)$/.exec(trimmed);
  if (status) return t('The multiplayer server returned an error ({status}).', { status: status[1] });
  const unknownMap = /^Unknown map:\s*(.+)$/.exec(trimmed);
  if (unknownMap) return t('Unknown map: {map}', { map: unknownMap[1] });
  return trimmed ? `${t('Something went wrong.')} (${trimmed})` : t('Something went wrong.');
}

const MP_ERRORS: Record<string, () => string> = {
  'No multiplayer server URL configured.': () => t('Multiplayer server is unavailable.'),
  'Offline — local and bot games still work.': () => t('Offline — local and bot games still work.'),
  'Could not reach multiplayer server.': () => t('Could not reach multiplayer server.'),
  'Invalid room code.': () => t('Enter a valid room code.'),
  'Room not found.': () => t('Room not found.'),
  'Connection timed out.': () => t('Connection timed out.'),
  'Invalid JSON message.': () => t('Invalid message.'),
  'Invalid message.': () => t('Invalid message.'),
  'Server error.': () => t('Server error.'),
  'Could not allocate room code.': () => t('Could not allocate room code.'),
  'Invalid request body.': () => t('Invalid request body.'),
  'Invalid seats.': () => t('Invalid seats.'),
  'Games require 2 or 3 players.': () => t('Games require 2 or 3 players.'),
  'Invalid bot level.': () => t('Invalid bot level.'),
  'Seat 1 must remain human (host).': () => t('Seat 1 must remain human (host).'),
  'Not seated.': () => t('Not seated.'),
  'Cannot leave a seat once the game has started.': () => t('Cannot leave a seat once the game has started.'),
  'The host cannot vacate seat 1.': () => t('The host cannot vacate seat 1.'),
  'Cannot rename after the game starts.': () => t('Cannot rename after the game starts.'),
  'Only the host can change room settings.': () => t('Only the host can change room settings.'),
  'Cannot change settings after the game starts.': () => t('Cannot change settings after the game starts.'),
  'Only the host can start the game.': () => t('Only the host can start the game.'),
  'Game has already started.': () => t('Game has already started.'),
  'Waiting for all human seats to be filled.': () => t('Waiting for all human seats to be filled.'),
  'Only seated players can start a rematch.': () => t('Only seated players can start a rematch.'),
  'Game is not finished yet.': () => t('Game is not finished yet.'),
  'Game has not started yet.': () => t('Game has not started yet.'),
  'Invalid game state.': () => t('Invalid game state.'),
  'Game is already over.': () => t('Game is already over.'),
  'Not your turn.': () => t('Not your turn.'),
  'Illegal move.': () => t('Illegal move.'),
};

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
      clearPendingMove();
      if (room.state) {
        const nextState = deserializeState(room.state);
        if (nextState) {
          if (!before || (before.end && !nextState.end)) {
            resetZoom(ui.root);
            ui.autoSchematic = SMALL_PHONE.matches;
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
  render(ui);
  try {
    const seats: SeatConfig[] = [
      { kind: 'human', name: customPlayerName(ui.setup.name) || 'Player 1' },
      ...ui.setup.bots.map((b, i): SeatConfig => {
        const custom = (ui.setup.botNames?.[i] ?? '').trim();
        return b === 'human' ? { kind: 'human', ...(custom ? { name: custom } : {}) } : { kind: 'bot', level: b, ...(custom ? { name: custom } : {}) };
      }),
    ];
    // Default new online room to at least 2 humans if user only had bots configured.
    if (seats.filter((s) => s.kind === 'human').length < 2) seats[1] = { kind: 'human' };
    const code = await createOnlineRoom(server, { mapId: ui.setup.mapId, seats, ...(ui.setup.advanced ? { advanced: true } : {}) });
    ui.mpBusy = false;
    connectOnlineRoom(ui, code);
  } catch (err) {
    ui.mpBusy = false;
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
  const roomLink = parseRoomLink(location.hash, location.search, location.hostname);
  const fromUrl = parseSetupUrl(location.hash, location.search);
  const baseSetup: Setup = saved.setup ?? { mapId: MAPS[0].id, name: '', bots: ['normal', 'normal'] };
  const mergedSetup: Setup = {
    ...baseSetup,
    ...(!SHOW_PALETTE_SETTING ? { palette: undefined } : {}),
    ...(fromUrl ?? {}),
  };
  const ui: UI = {
    root,
    state: fromUrl || roomLink ? null : saved.state,
    sel: null,
    setup: mergedSetup,
    thinking: false,
    requestId: 0,
    worker: null,
    workerFailures: 0,
    pendingBot: null,
    devServer: roomLink?.server,
    history: [],
    timeline: !fromUrl && !roomLink && saved.state ? [saved.state] : [],
    replayAt: null,
    mp: null,
    joinCode: roomLink?.room ?? '',
    mpError: null,
    dailyDate: fromUrl || roomLink ? null : saved.dailyDate,
    flash: new Map(),
    activeFx: null,
    catchup: [],
    catchupAt: null,
    logSeen: fromUrl || roomLink ? 0 : saved.state?.log.length ?? 0,
    autoSchematic: SMALL_PHONE.matches,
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
    const rl = parseRoomLink(location.hash, location.search, location.hostname);
    if (rl) {
      if (rl.server) ui.devServer = rl.server;
      connectOnlineRoom(ui, rl.room);
      return;
    }
    if (location.hash.replace(/^[#/?]+/, '').toLowerCase() === 'daily') {
      ui.confirmLeave = false;
      ui.showRules = false;
      ui.showSettings = false;
      startDaily(ui);
      return;
    }
    const next = parseSetupUrl(location.hash);
    if (!next) return;
    closeOnline(ui);
    ui.tutorial = null;
    ui.setup = { ...ui.setup, ...next };
    ui.state = null;
    ui.timeline = [];
    ui.replayAt = null;
    ui.dailyDate = null;
    ui.sel = null;
    ui.confirmLeave = false;
    ui.showRules = false;
    ui.showSettings = false;
    ui.settingsPage = 'main';
    ui.logOpen = false;
    ui.hintsOpen = false;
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
        ui.hintsOpen = false;
      }
    }
    if (forceRender || orientationChanged || fitBoard(ui.root)) {
      render(ui);
    } else {
      fitHeaderTitle(ui.root);
    }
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

function newGame(ui: UI) {
  closeOnline(ui);
  ui.tutorial = null;
  const map = MAPS.find((m) => m.id === ui.setup.mapId) ?? MAPS[0];
  const anyOtherHuman = ui.setup.bots.some((b) => b === 'human');
  const players = [
    { name: anyOtherHuman ? customPlayerName(ui.setup.name) || 'Player 1' : ui.setup.name.trim() || 'You', bot: null },
    ...ui.setup.bots.map((b, i) => ({
      name:
        (ui.setup.botNames?.[i] ?? '').trim() ||
        (b === 'human' ? `Player ${i + 2}` : `Bot ${i + 1}`),
      bot: b === 'human' ? null : b,
    })),
  ];
  ui.state = createGame(map, { players, advanced: !!ui.setup.advanced });
  ui.autoSchematic = SMALL_PHONE.matches;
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
  ui.hintsOpen = false;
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
  ui.autoSchematic = SMALL_PHONE.matches;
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
  ui.hintsOpen = false;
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
  ui.confirmLeave = false;
  ui.state = createTutorialState(map);
  ui.autoSchematic = SMALL_PHONE.matches;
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
  ui.hintsOpen = false;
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
  ui.hintsOpen = false;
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

/** How long a changed piece stays highlighted after a move. */
const FLASH_MS = 1800;

/**
 * Records what a move changed so the board can flash it. Bot moves flash everything they
 * touched; your own moves only flash regions being decided (you already know what you did).
 * Keys: `r:region`, `c:region:faction` (chip), `m:region` (control marker), `s:slot`,
 * `u:index` (unrest space), `p:player:faction` (court counter).
 */
function noteChanges(ui: UI, before: GameState, after: GameState, byHuman: boolean) {
  const now = performance.now();
  const add = (k: string) => ui.flash.set(k, now);
  before.regions.forEach((rb, r) => {
    const ra = after.regions[r];
    if (rb.marker !== ra.marker) {
      add(`m:${r}`);
      add(`r:${r}`);
      return;
    }
    if (byHuman) return;
    let changed = false;
    for (let f = 0; f < 3; f++) {
      if (rb.followers[f] === ra.followers[f]) continue;
      changed = true;
      if (ra.followers[f] > 0) add(`c:${r}:${f}`);
    }
    if (changed) add(`r:${r}`);
  });
  after.order.forEach((o, i) => {
    const b = before.order[i];
    if (o.resolved !== b.resolved || (!byHuman && (o.region !== b.region || o.sealed !== b.sealed))) add(`s:${i}`);
  });
  for (let u = before.unrest; u < after.unrest; u++) add(`u:${u}`);
  for (let f = 0; f < 3; f++) if (after.supply[f] !== before.supply[f]) add(`sup:${f}`);
  if (!byHuman) {
    after.players.forEach((p, i) => p.court.forEach((n, f) => n !== before.players[i].court[f] && add(`p:${i}:${f}`)));
  }
}

/** Milliseconds since `key` changed, or null if it isn't highlighted. */
function flashAge(ui: UI, key: string): number | null {
  const t = ui.flash.get(key);
  return t === undefined ? null : Math.round(performance.now() - t);
}

/**
 * Class and style for a highlighted element. The negative animation delay keeps the
 * animation in step across re-renders instead of restarting it.
 */
function flashAttrs(ui: UI, key: string): { cls: string; style: string } {
  const age = flashAge(ui, key);
  return age === null ? { cls: '', style: '' } : { cls: 'flash', style: `--fd:-${age}ms;` };
}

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

interface Clickables {
  regions: Set<number>;
  chips: Set<string>; // `${region}:${faction}`
  slots: Set<number>;
  prompt: string;
  /** A ready-made move the player can confirm (e.g. no-effect plays). */
  confirm?: { label: string; move: Move };
  /** Extra buttons in the prompt that act like clicking a board element. */
  choices?: { label: string; act: string; n: number; /** Shown instead of the label (which stays as the accessible name). */ html?: string }[];
}

/** Moves for the selected card, or for the card Mimic is copying (as that card's own moves). */
function cands(ui: UI, sel: Sel): Move[] {
  const s = ui.state!;
  const all = movesForCard(s, sel.card);
  if (sel.copyFrom === undefined) return all;
  return all.flatMap((m) => (m.kind === 'mimic' && m.from === sel.copyFrom && m.move ? [m.move] : []));
}

/** Ops moves matching the taps so far, each with the tap sequence that reaches it. */
function opsMatches(ui: UI, sel: Extract<Sel, { kind: 'ops' }>): { move: OpsMove; path: Tok[] }[] {
  const pre = sel.path.map(tokKey);
  const out: { move: OpsMove; path: Tok[] }[] = [];
  for (const m of cands(ui, sel)) {
    if (!('ops' in m) || !m.ops.length) continue;
    for (const path of opsPaths(m)) if (pre.every((k, i) => path[i] && tokKey(path[i]) === k)) out.push({ move: m, path });
  }
  return out;
}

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

const chipKey = (p: Pick) => `${p.region}:${p.faction}`;
const samePick = (a: Pick | null, b: Pick | null) => !!a && !!b && a.region === b.region && a.faction === b.faction;

/** Region in each order slot, with a pending Swap order previewed once both slots are picked. */
function shownOrder(ui: UI): number[] {
  const s = ui.state!;
  const regions = s.order.map((o) => o.region);
  if (ui.sel?.kind === 'bargain' && ui.sel.slots.length === 2) {
    const [a, b] = ui.sel.slots;
    [regions[a], regions[b]] = [regions[b], regions[a]];
  }
  return regions;
}

function clickables(ui: UI): Clickables {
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

function cardStart(ui: UI, card: number) {
  const seat = viewerSeat(ui);
  if (seat === null) return;
  stopCatchup(ui);
  clearActiveFx(ui);
  const c = ui.state!.players[seat].hand[card];
  if (!c || !isPlayable(c)) return;
  startSel(ui, card, c);
}

/** Pending +1 placement on (region, faction) during a multi-step Place 3 selection. */
function stagedGatherDelta(ui: UI, region: number, faction: number): number {
  return ui.sel?.kind === 'gather' && ui.sel.regions[faction] === region ? 1 : 0;
}

/** Pending -1 supply debit for `faction` during a multi-step Place 3 selection. */
function stagedSupplyUsed(ui: UI, faction: number): number {
  return ui.sel?.kind === 'gather' && ui.sel.regions[faction] !== undefined && ui.sel.regions[faction] !== null ? 1 : 0;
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
  if (act === 'start') return newGame(ui);
  if (act === 'daily-start') return startDaily(ui);
  if (act === 'daily-share' && ui.state && ui.dailyDate) {
    const spec = dailySpec(ui.dailyDate);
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
  if (act === 'mp-copy' && ui.mp) {
    const url = inviteUrl(ui.mp.conn.code);
    void navigator.clipboard?.writeText(url).catch(() => {});
    trackMultiplayer('invite_copy', ui.mp.room?.mapId);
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
  if ((act === 'mp-seat' || act === 'mp-add-seat' || act === 'mp-remove-seat') && ui.mp?.room) {
    const seats: SeatConfig[] = ui.mp.room.seats.map((st) =>
      st.kind === 'bot' ? { kind: 'bot', level: st.level ?? 'normal', name: st.name } : { kind: 'human', name: st.name },
    );
    if (act === 'mp-seat') {
      const kind = (el.dataset.v ?? 'human') as OpponentKind;
      seats[n] = kind === 'human' ? { kind: 'human' } : { kind: 'bot', level: kind };
    } else if (act === 'mp-add-seat' && seats.length < 3) {
      seats.push({ kind: 'human' });
    } else if (act === 'mp-remove-seat' && seats.length > 2) {
      seats.pop();
    }
    ui.mp.conn.send({ type: 'config', seats });
    return;
  }
  const v = el.dataset.v ?? '';
  if (act === 'set-map' || act === 'set-bot' || act === 'set-count' || act === 'set-palette' || act === 'set-theme' || act === 'set-hints' || act === 'set-schematic' || act === 'set-sound' || act === 'set-advanced') {
    if (act === 'set-map') ui.setup.mapId = v;
    if (act === 'set-bot') ui.setup.bots[n] = v as OpponentKind;
    if (act === 'set-count') {
      const want = v === '1' ? 1 : 2;
      while (ui.setup.bots.length < want) ui.setup.bots.push('normal');
      while (ui.setup.bots.length > want) ui.setup.bots.pop();
    }
    if (act === 'set-palette') ui.setup.palette = v;
    if (act === 'set-hints') {
      ui.setup.hints = v === 'on';
      if (!ui.setup.hints) ui.hintsOpen = false;
      trackSetting('hints', ui.setup.hints);
    }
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
    (ui.root.querySelector(`[data-act="${act}"][data-n="${n}"][data-v="${CSS.escape(v)}"]`) as HTMLElement | null)?.focus();
    return;
  }
  if (act === 'settings') {
    ui.showSettings = true;
    ui.settingsPage = 'main';
    render(ui);
    (ui.root.querySelector('.settings-modal [data-act="settings-lang"], .settings-modal [role="radio"][aria-checked="true"]') as HTMLElement | null)?.focus();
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
    (ui.root.querySelector('[data-act="settings"]') as HTMLElement | null)?.focus();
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
  if (act === 'menu' && s && !s.end) {
    ui.confirmLeave = true;
    render(ui);
    (ui.root.querySelector('[data-act="leave-no"]') as HTMLElement | null)?.focus();
    return;
  }
  if (act === 'rules') {
    ui.showRules = true;
    trackRulesOpen(Boolean(ui.state));
    render(ui);
    (ui.root.querySelector('[data-act="rules-close"]') as HTMLElement | null)?.focus();
    return;
  }
  if (act === 'leave-no' || act === 'rules-close' || (act === 'backdrop' && e.target === el)) {
    const returnTo = ui.showRules ? '[data-act="rules"]' : ui.confirmLeave ? '[data-act="menu"]' : null;
    ui.confirmLeave = false;
    ui.showRules = false;
    render(ui);
    if (returnTo) (ui.root.querySelector(returnTo) as HTMLElement | null)?.focus();
    return;
  }
  if (act === 'menu' || act === 'leave-yes') {
    if (ui.mp) return leaveOnlineRoom(ui);
    ui.confirmLeave = false;
    ui.logOpen = false;
    ui.hintsOpen = false;
    ui.state = null;
    resetCatchup(ui);
    cancelBot(ui);
    saveGame(ui);
    return render(ui);
  }
  if (act === 'toggle-names') {
    ui.namesOpen = !ui.namesOpen;
    return render(ui);
  }
  if (act === 'log' && PORTRAIT.matches) {
    ui.logOpen = !ui.logOpen;
    if (ui.logOpen) ui.hintsOpen = false;
    return render(ui);
  }
  if (act === 'hints-toggle' && PORTRAIT.matches) {
    ui.hintsOpen = !ui.hintsOpen;
    if (ui.hintsOpen) ui.logOpen = false;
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
        ui.hintsOpen = false;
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
        ui.hintsOpen = false;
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
  if (e.key === 'Tab' && (ui.showSettings || ui.showRules || ui.confirmLeave)) {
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
    (ui.root.querySelector('[data-act="settings"]') as HTMLElement | null)?.focus();
    return;
  }
  if (e.key === 'Escape' && (ui.confirmLeave || ui.showRules || ui.logOpen || ui.hintsOpen)) {
    const returnTo = ui.showRules ? '[data-act="rules"]' : ui.confirmLeave ? '[data-act="menu"]' : null;
    ui.confirmLeave = false;
    ui.showRules = false;
    ui.logOpen = false;
    ui.hintsOpen = false;
    render(ui);
    if (returnTo) (ui.root.querySelector(returnTo) as HTMLElement | null)?.focus();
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
  if (el.name === 'join-code') {
    ui.joinCode = el.value.toUpperCase();
    ui.mpError = null;
    // Typing a new code clears the last error right away (without a re-render, which would steal the caret).
    ui.root.querySelector('.mp-box .mp-err')?.remove();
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
  boardEl.innerHTML = renderMap(viewUi, emptyCl) + (portrait ? renderBoardHud(ui, viewUi, s, null, stacked, false) : '');
  playersEl.innerHTML = renderPlayersInner(ui, s, seat, true, false, null, leads, portrait && !stacked, true);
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
  const modalOpen = Boolean(ui.showSettings || ui.showRules || ui.confirmLeave);
  syncModalScrollLock(modalOpen);
  // Re-rendering replaces the DOM, so remember which control had focus and modal scroll offset.
  const prev = document.activeElement as HTMLElement | null;
  const hadFocus = prev && ui.root.contains(prev) && prev.dataset?.act ? { act: prev.dataset.act, n: prev.dataset.n, f: prev.dataset.f, v: prev.dataset.v, inMap: !!prev.closest('.map') } : null;
  const prevSettingsScroll = ui.root.querySelector<HTMLElement>('.settings-body')?.scrollTop ?? 0;
  lastRenderedPortrait = PORTRAIT.matches;
  const rotateBlocked = ROTATE_NOTICE.matches;
  lastRenderedRotateBlocked = rotateBlocked;
  lastRenderedWide = WIDE.matches;
  const body = ui.state ? renderGame(ui) : ui.mp ? renderLobby(ui) : renderSetup(ui);
  ui.root.innerHTML = body + renderModals(ui) + renderRotateNotice();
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
  if (hadFocus && !modalOpen && !rotateBlocked) {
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

const AUTO_PASS_MS = 3000;

/** When it's your turn and you have no cards left, passing is the only move: the key names that moment, else ''. */
function autoPassKey(ui: UI): string {
  const s = ui.state;
  if (!s || ui.tutorial || s.phase !== 'act' || ui.sel || !canAct(ui)) return '';
  if (ui.replayAt !== null || ui.catchupAt !== null || ui.showSettings || ui.showRules || ui.confirmLeave) return '';
  if (ui.logOpen || ui.hintsOpen || ROTATE_NOTICE.matches || document.hidden) return '';
  if (hasPlayable(s.players[s.current])) return '';
  const key = `${s.current}:${s.log.length}`;
  if (ui.autoPassPausedKey === key) return '';
  return key;
}

/** Seconds left on the auto-pass countdown, as shown on the Pass button. */
function autoPassLeft(ui: UI): number {
  const left = ui.autoPass && ui.autoPass.key === autoPassKey(ui) ? ui.autoPass.deadline - performance.now() : AUTO_PASS_MS;
  return Math.max(1, Math.ceil(left / 1000));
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
      ui.hintsOpen = false;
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

/** Bespoke 3-jewel crown crest whose jewels echo the three factions (Red, Yellow, Blue). */
function crownCrestSvg(size = 34): string {
  const h = Math.round(size * 0.74);
  return `<svg class="crown-crest" width="${size}" height="${h}" viewBox="0 0 46 34" aria-hidden="true">
    <path d="M5 27 L3 11 L14 18 L23 6 L32 18 L43 11 L41 27 Z" fill="var(--gold)" fill-opacity="0.14" stroke="var(--gold)" stroke-width="2.1" stroke-linejoin="round"/>
    <line x1="6" y1="31" x2="40" y2="31" stroke="var(--gold)" stroke-width="2" stroke-linecap="round"/>
    <circle cx="3" cy="10" r="2.7" fill="var(--f-red)" stroke="var(--paper)" stroke-width="0.9"/>
    <circle cx="23" cy="5" r="3.1" fill="var(--f-yellow)" stroke="var(--paper)" stroke-width="0.9"/>
    <circle cx="43" cy="10" r="2.7" fill="var(--f-blue)" stroke="var(--paper)" stroke-width="0.9"/>
  </svg>`;
}

/** Lightweight cartographic silhouette of the selected map, tightly cropped to its landmass bounds. */
function mapSilhouetteSvg(map: MapDef): string {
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
  return `<svg class="atlas-sil-svg" viewBox="${vb}" preserveAspectRatio="xMidYMid meet" aria-hidden="true"><g>${polys}</g></svg>`;
}

/**
 * Splits the localized "King of {map}" title around the map name, so the small eyebrow text can sit before the name
 * ("King of" Cowneck, "Roi d’" Irlande) or after it (Cowneck "Kralı" in Turkish).
 */
function titleParts(map: MapDef): { before: string; name: string; after: string } {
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
const localizedThemes = () => THEMES.map((o) => ({ id: o.id, label: t(o.label) }));

function mapPicker(act: string, selectedId: string): string {
  return seg(
    t('Map'),
    act,
    0,
    MAPS.map((m) => ({ id: m.id, label: localizeMapName(m) })),
    selectedId,
    MAPS.length > 3 ? 'map-grid' : '',
  );
}

/** Longest room code normalizeRoomCode (src/mp/protocol.ts) accepts. */
const ROOM_CODE_MAX = 12;

function renderSetup(ui: UI): string {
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
    <div class="field"><span class="section-lbl">${esc(t('Map'))}</span>${mapPicker('set-map', map.id)}</div>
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
      <div class="opp-row adv-row" title="${esc(t('Each player swaps their 3 Rally cards for 3 secret Advanced cards.'))}"><span class="opp-lbl">${esc(t('Advanced'))}</span>${seg(t('Advanced'), 'set-advanced', 0, [{ id: 'off', label: t('Off') }, { id: 'on', label: t('On') }], st.advanced ? 'on' : 'off', 'seg-compact seg-count')}</div>
    </section>
    <div class="setup-actions">
      <button data-act="start" class="primary setup-cta">${esc(t('Start game'))}</button>
      <button data-act="tutorial" class="ghost setup-rules">${esc(t('Tutorial'))}</button>
      <button data-act="rules" class="ghost setup-rules">${esc(t('Rules'))}</button>
    </div>
    <section class="setup-card mp-box">
      <h2 class="section-lbl">${esc(t('Online multiplayer'))}</h2>
      <div class="mp-row">
        <button data-act="mp-create" class="ghost mp-create" ${ui.mpBusy || !online ? 'disabled' : ''}>${esc(ui.mpBusy ? t('Creating room…') : t('Create room'))}</button>
        <div class="mp-join"><input name="join-code" value="${esc(ui.joinCode)}" placeholder="${esc(t('Room code'))}" maxlength="${ROOM_CODE_MAX}" autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false" enterkeyhint="go" aria-label="${esc(t('Room code'))}" ${online ? '' : 'disabled'}><button data-act="mp-join" class="ghost" ${online && normalizeRoomCode(ui.joinCode) ? '' : 'disabled'}>${esc(t('Join'))}</button></div>
      </div>
      ${!online ? `<div class="mp-offline">${esc(t('Offline — local and bot games still work.'))}</div>` : ''}
      ${ui.mpError ? `<div class="mp-err">${esc(ui.mpError)}</div>` : ''}
    </section>
  </main>`;
}

function renderLobby(ui: UI): string {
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
      ${
        isHost
          ? `<div class="field"><span class="section-lbl">${esc(t('Map'))}</span>${mapPicker('mp-map', map.id)}</div>`
          : `<div class="field"><span class="section-lbl">${esc(t('Map'))}</span><span class="lobby-map">${esc(localizeMapName(map))}</span></div>`
      }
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
        ${
          isHost
            ? `<div class="opp-row adv-row" title="${esc(t('Each player swaps their 3 Rally cards for 3 secret Advanced cards.'))}"><span class="opp-lbl">${esc(t('Advanced'))}</span>${seg(t('Advanced'), 'mp-advanced', 0, [{ id: 'off', label: t('Off') }, { id: 'on', label: t('On') }], room.advanced ? 'on' : 'off', 'seg-compact seg-count')}</div>`
            : room.advanced
              ? `<div class="opp-row adv-row"><span class="opp-lbl">${esc(t('Advanced'))}</span><span class="muted">${esc(t('On'))}</span></div>`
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

const GEAR = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" class="ico"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="M10.21 5.34L10.35 2.64L13.65 2.64L13.79 5.34A6.9 6.9 0 0 1 16.88 7.12L19.28 5.89L20.93 8.75L18.66 10.21A6.9 6.9 0 0 1 18.66 13.79L20.93 15.25L19.28 18.11L16.88 16.88A6.9 6.9 0 0 1 13.79 18.66L13.65 21.36L10.35 21.36L10.21 18.66A6.9 6.9 0 0 1 7.12 16.88L4.72 18.11L3.07 15.25L5.34 13.79A6.9 6.9 0 0 1 5.34 10.21L3.07 8.75L4.72 5.89L7.12 7.12A6.9 6.9 0 0 1 10.21 5.34Z"/><circle cx="12" cy="12" r="2.9" fill="none" stroke="currentColor" stroke-width="1.9"/></svg>`;

const icon = (d: string) => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" class="ico"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="${d}"/></svg>`;
const ICONS = {
  undo: icon('M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11'),
  help: icon('M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.6-3 4.5M12 18.2v.1M12 2.8a9.2 9.2 0 1 0 0 18.4 9.2 9.2 0 0 0 0-18.4z'),
  newGame: icon('M12 5v14M5 12h14'),
};

const settingsButton = () => `<button data-act="settings" class="ghost icon-btn" title="${esc(t('Settings'))}" aria-label="${esc(t('Settings'))}">${GEAR}</button>`;

/** Settings dialog: language (its own sub-page), theme, hints, schematic, sound, and map colors when SHOW_PALETTE_SETTING is on. */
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
  const strip = (p: Palette) => `<span class="pal-strip">${regionColors(map, p).map((c) => `<i style="background:${c}"></i>`).join('')}</span>`;
  return `<div class="overlay" data-act="backdrop"><div class="end settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-t">
    <div class="faction-hairline" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="rules-head settings-head"><h2 id="settings-t">${esc(t('Settings'))}</h2><button data-act="settings-close" class="ghost" aria-label="${esc(t('Close settings'))}">✕</button></div>
    <div class="settings-body">
      <button type="button" class="setting-nav" data-act="settings-lang"><span>${esc(t('Language'))}</span><span class="setting-nav-val">${esc(langLabel(langChoice))}<i aria-hidden="true">›</i></span></button>
      <div class="field"><span>${esc(t('Theme'))}</span>${seg(t('Theme'), 'set-theme', 0, localizedThemes(), ui.setup.theme ?? 'system', 'seg-full')}</div>
      <div class="setting-toggles">
        <div class="setting-row" title="${esc(t('Show who leads each upcoming region and who would win if the game ended now'))}"><span>${esc(t('Hints'))}</span>${seg(t('Hints'), 'set-hints', 0, offOn, ui.setup.hints ? 'on' : 'off', 'seg-compact')}</div>
        <div class="setting-row" title="${esc(t('Draw every region as an equal tile, with lines for borders'))}"><span>${esc(t('Schematic'))}</span>${seg(t('Schematic'), 'set-schematic', 0, offOn, schematicOn(ui) ? 'on' : 'off', 'seg-compact')}</div>
        <div class="setting-row" title="${esc(t('Play subtle tabletop sound effects on moves and showdowns'))}"><span>${esc(t('Sound'))}</span>${seg(t('Sound'), 'set-sound', 0, offOn, ui.setup.sound === false ? 'off' : 'on', 'seg-compact')}</div>
      </div>
      ${
        SHOW_PALETTE_SETTING
          ? `<div class="field"><span>${esc(t('Map colors'))}</span><div class="seg pal-list" role="radiogroup" aria-label="${esc(t('Map colors'))}">${PALETTES.map((p) => {
              const on = p.id === current;
              return `<button type="button" role="radio" aria-checked="${on}" tabindex="${on ? 0 : -1}" class="palette-opt ${on ? 'on' : ''}" data-act="set-palette" data-n="0" data-v="${p.id}"><span class="pal-name">${esc(t(p.label))}</span> ${strip(p)}</button>`;
            }).join('')}</div></div>`
          : ''
      }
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

function cardShort(s: GameState, c: Card): string {
  return localizeCardShort(s, c);
}

function cardHelp(s: GameState, c: Card): string {
  return localizeCardHelp(s, c);
}

/** Compact SVG diagram illustrating a card's action so cards read at a glance. */
function cardIcon(s: GameState, c: Card, liveSupply = false): string {
  const wrap = (inner: string) => `<svg viewBox="0 0 28 18" class="card-ico" aria-hidden="true">${inner}</svg>`;
  const dot = (cx: number, r: number, col: string, available: boolean) =>
    available
      ? `<circle cx="${cx}" cy="9" r="${r}" fill="${col}" stroke="#1d1d1d" stroke-width="1"/>`
      : `<circle cx="${cx}" cy="9" r="${(r - 0.3).toFixed(1)}" fill="none" stroke="color-mix(in srgb, ${col} 78%, var(--ink))" stroke-width="1.5" opacity="0.82"/>`;
  switch (c.kind) {
    case 'rally': {
      const f = c.faction;
      const col = f !== undefined ? s.map.factions[f]?.color ?? 'currentColor' : 'currentColor';
      const avail = liveSupply && f !== undefined ? s.supply[f] : 2;
      return wrap(
        `<path d="M4 9h4M6 7v4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"${avail === 0 ? ' opacity="0.45"' : ''}/>` +
          dot(14.5, 3.6, col, avail >= 1) +
          dot(22.5, 3.6, col, avail >= 2),
      );
    }
    case 'gather': {
      const cols = s.map.factions.map((f) => f.color);
      return wrap(
        dot(6.5, 3.4, cols[0], !liveSupply || s.supply[0] > 0) +
          dot(14, 3.4, cols[1], !liveSupply || s.supply[1] > 0) +
          dot(21.5, 3.4, cols[2], !liveSupply || s.supply[2] > 0),
      );
    }
    case 'bargain':
      return wrap(
        `<rect x="1.5" y="4" width="7.5" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/>` +
          `<rect x="19" y="4" width="7.5" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/>` +
          `<path d="M11 6.5h6m-2-2 2 2-2 2M17 11.5h-6m2-2-2 2 2 2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`,
      );
    case 'shift':
      return wrap(
        `<circle cx="5.5" cy="9" r="3.4" fill="currentColor" opacity="0.85"/>` +
          `<circle cx="22.5" cy="9" r="3.4" fill="none" stroke="currentColor" stroke-width="1.6"/>` +
          `<path d="M11 6.5h6m-2-2 2 2-2 2M17 11.5h-6m2-2-2 2 2 2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`,
      );
    case 'scheme':
      return wrap(
        `<circle cx="5" cy="9" r="3.3" fill="currentColor" opacity="0.85"/>` +
          `<path d="M10.5 6.5h5.5m-1.8-2 1.8 2-1.8 2M16 11.5h-5.5m1.8-2-1.8 2 1.8 2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>` +
          `<circle cx="22.5" cy="5.2" r="3" fill="none" stroke="currentColor" stroke-width="1.5"/>` +
          `<circle cx="22.5" cy="12.8" r="3" fill="none" stroke="currentColor" stroke-width="1.5"/>`,
      );
    case 'mimic':
      return wrap(
        `<rect x="3" y="3" width="10" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/>` +
          `<rect x="15" y="3" width="10" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2 1.6"/>`,
      );
    case 'exodus':
      return wrap(
        `<circle cx="4.5" cy="6" r="2.6" fill="currentColor" opacity="0.85"/><circle cx="4.5" cy="12" r="2.6" fill="currentColor" opacity="0.85"/>` +
          `<path d="M10 9h13m-3-3 3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`,
      );
    case 'wildcard':
      return wrap(`<path d="M14 2.5l1.9 4.2 4.6.5-3.4 3.1 1 4.5-4.1-2.4-4.1 2.4 1-4.5-3.4-3.1 4.6-.5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>`);
    case 'underdog':
      return wrap(
        `<path d="M5 13V5m-3 3 3-3 3 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>` +
          `<circle cx="15" cy="9" r="3.4" fill="currentColor" opacity="0.85"/><circle cx="23" cy="9" r="3.4" fill="currentColor" opacity="0.85"/>`,
      );
  }
  // Faction cards: the card's faction color, with + and − for what they add and remove.
  const col = c.faction !== undefined ? (s.map.factions[c.faction]?.color ?? 'currentColor') : 'currentColor';
  const plus = (x: number) => `<path d="M${x - 2} 9h4M${x} 7v4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>`;
  const minus = (x: number) => `<path d="M${x - 2} 9h4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>`;
  const arrows = `<path d="M11 6.5h6m-2-2 2 2-2 2M17 11.5h-6m2-2-2 2 2 2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`;
  const fdot = (cx: number, cy = 9, r = 3.2) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${col}" stroke="#1d1d1d" stroke-width="1"/>`;
  const ring = (cx: number, cy = 9, r = 3.2) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="currentColor" stroke-width="1.5"/>`;
  switch (c.kind) {
    case 'raid':
      return wrap(plus(3.5) + fdot(10.5) + fdot(17.5) + minus(24.5));
    case 'recruit':
    case 'purge':
      return wrap(minus(3.5) + fdot(10) + plus(17) + ring(23.5));
    case 'backlash':
      return wrap(plus(4) + ring(12) + ring(20) + `<path d="M24.5 4.5l-4 9" stroke="${col}" stroke-width="2" stroke-linecap="round"/>`);
    case 'exchange':
      return wrap(fdot(4.5, 5.6, 2.8) + fdot(4.5, 12.4, 2.8) + arrows + ring(23.5, 5.6, 2.8) + ring(23.5, 12.4, 2.8));
    case 'turncoat':
      return wrap(fdot(5.5) + arrows + ring(22.5));
    case 'sweep':
      return wrap(minus(3) + fdot(9) + ring(16) + plus(23.5));
    case 'bribe':
      return wrap(fdot(5) + arrows + ring(22.5, 5.2, 3) + ring(22.5, 12.8, 3));
  }
  return '';
}

function factionDot(s: GameState, f: number, n?: number, cls = '', opts: { title?: string; style?: string } = {}): string {
  const fd = s.map.factions[f];
  return `<span class="dot ${cls}" style="--fc:${fd.color};--fi:${fd.ink};${opts.style ?? ''}" title="${esc(opts.title ?? localizeFaction(s, f))}">${n ?? ''}</span>`;
}

/** "Red leads 3–1", "Red and Blue tied at 2", or "Empty". */
function leadText(s: GameState, r: number): string {
  const fc = s.regions[r].followers;
  const ranked = [0, 1, 2].sort((a, b) => fc[b] - fc[a]);
  const [a, b] = ranked;
  if (fc[a] === 0) return t('Empty');
  if (fc[a] === fc[b]) {
    const tied = ranked.filter((f) => fc[f] === fc[a]).map((f) => localizeFaction(s, f));
    return t('{factions} tied at {n}', { factions: joinList(tied), n: fc[a] });
  }
  return t('{faction} leads {a}–{b}', { faction: localizeFaction(s, a), a: fc[a], b: fc[b] });
}

const whoList = (s: GameState, ids: number[]) => joinList(ids.map((i) => displayName(s.players[i].name)));

/** Where things stand: what the next pass decides, regions held, and who would win right now. */
function renderStandings(ui: UI): string {
  const s = ui.state!;
  const slot = nextSlot(s);
  if (slot < 0) return '';
  // Follow a Swap order being previewed, like the order bar does.
  const r = shownOrder(ui)[slot];
  const proj = projectedControl(s, r);
  const offshore = localizeOffshore(s.map);
  const outcome =
    proj === 'unrest'
      ? `<span class="unrest-mark">✕</span> ${esc(t('unrest'))} (${s.unrest + 1}/${UNREST_LIMIT})${s.unrest + 1 >= UNREST_LIMIT ? ` <b class="warn">${esc(t('{offshore} invades!', { offshore }))}</b>` : ''}`
      : `${factionDot(s, proj, undefined, 'small')}${esc(t('{faction} control', { faction: localizeFaction(s, proj) }))}${s.order.filter((o) => !o.resolved).length === 1 ? ` <b class="warn">${esc(t('Game ends.'))}</b>` : ''}`;
  const left = passesToDecide(s);
  const pips = s.players.map((_, i) => `<i class="${i < s.consecutivePasses ? 'on' : ''}"></i>`).join('');
  const passLine = left === 1 ? t('One more pass decides it.') : t('{n} passes in a row decide it.', { n: left });

  const st = factionStandings(s);
  const held = st.count;
  const anyHeld = held.some((n) => n > 0);
  const mySeat = viewerSeat(ui);
  const me = (ids: number[]) => (mySeat !== null && ids.includes(mySeat) ? 'me' : '');
  let crowning = `<span class="muted">${esc(t('No faction holds a region yet.'))}</span>`;
  if (anyHeld) {
    // A rival's Wildcard is secret until the crowning, so the forecast can't count it.
    const visible = { ...s, players: s.players.map((p, i) => (i === mySeat ? p : { ...p, hand: p.hand.filter(isPlayable) })) };
    const cr = crowningResult(visible);
    const [top, second] = st.ranking;
    const topSlot = st.lastWin[top];
    const tiedTop = st.count[top] === st.count[second] && topSlot >= 0;
    const reason = tiedTop
      ? t('(most {faction}, strongest via #{slot} {region})', {
          faction: localizeFaction(s, top),
          slot: topSlot + 1,
          region: regionName(s, s.showdowns[topSlot].region),
        })
      : t('(most {faction}, the strongest)', { faction: localizeFaction(s, top) });
    crowning = `<b class="${me(cr.winners)}">${esc(whoList(s, cr.winners))}</b> <span class="muted">${esc(reason)}</span>`;
  }
  const inv = invasionResult(s);
  const sets = Math.min(...s.players[inv.winners[0]].court);
  const setsLabel = sets === 1 ? t('(1 set)') : t('({n} sets)', { n: sets });
  const invasion = `<b class="${me(inv.winners)}">${esc(whoList(s, inv.winners))}</b> <span class="muted">${esc(setsLabel)}</span>`;

  return `<section class="standings" aria-label="${esc(t('Where things stand'))}">
    <div class="st-next">
      <div class="st-label">${esc(t('Next to be decided'))}</div>
      <div><b>#${slot + 1} ${esc(regionName(s, r))}</b>: ${esc(leadText(s, r))} → ${outcome}</div>
      <div class="st-passes"><span class="pips" aria-hidden="true">${pips}</span><span>${esc(t('{passed} of {total} passed.', { passed: s.consecutivePasses, total: s.players.length }))} ${esc(passLine)}</span></div>
    </div>
    <div class="st-row"><span class="st-label">${esc(t('Regions held'))}</span><span>${[0, 1, 2]
      .map((f) => factionDot(s, f, held[f], 'small', { title: t('{faction} holds {n}', { faction: localizeFaction(s, f), n: held[f] }) }))
      .join('')} <span class="muted">· ${esc(t('unrest'))} ${s.unrest}/${UNREST_LIMIT}</span></span></div>
    <div class="st-row"><span class="st-label">${esc(t('If it ended now'))}</span><span>${crowning}</span></div>
    <div class="st-row"><span class="st-label">${esc(t('If {offshore} invaded', { offshore }))}</span><span>${invasion}</span></div>
  </section>`;
}

/** Compact floating callout on the map showing what a bot or remote opponent just did. */
function renderMoveBanner(s: GameState, fx: MoveFx | null, stepInfo?: { index: number; total: number }): string {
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

/** Portrait board overlay HUD: bottom Supply pill (side-by-side) or Unrest+Supply bar + optional Hints pill (stacked). */
function renderBoardHud(ui: UI, viewUi: UI, s: GameState, fx: MoveFx | null, stacked: boolean, showHints: boolean, tutFocus?: TutorialFocus | null): string {
  const supply = renderBoardSupplyPill(ui, s, fx, stacked);
  if (!stacked) return supply;
  const hints = showHints ? `<div class="board-hints">${renderPortraitHintsToggle(ui, s)}</div>` : '';
  return `${hints}<div class="board-hud">${renderTrack(viewUi, tutFocus)}${supply}</div>`;
}

/** Compact portrait Hints strip at the top of `.players` (or top-right of `.board` when stacked) that expands the full-width Standings sheet cleanly over the board. */
function renderPortraitHintsToggle(ui: UI, s: GameState): string {
  const slot = nextSlot(s);
  if (slot < 0) return '';
  const r = shownOrder(ui)[slot];
  const proj = projectedControl(s, r);
  const badge = proj === 'unrest' ? `<span class="unrest-mark">✕</span>` : factionDot(s, proj, undefined, 'small');
  return `<button type="button" class="hints-toggle${ui.hintsOpen ? ' open' : ''}" data-act="hints-toggle" aria-expanded="${!!ui.hintsOpen}" aria-label="${esc(t('Where things stand'))}">
    <span class="ht-lbl">${esc(t('Hints'))}</span><span class="ht-meta">#${slot + 1} ${badge}</span><span class="ht-chev" aria-hidden="true">${ui.hintsOpen ? '▴' : '▾'}</span>
  </button>`;
}

/** Renders the player cards list (shared by full renderGame and in-place patchReplayView). */
function renderPlayersInner(
  ui: UI,
  s: GameState,
  seat: number | null,
  scrubbing: boolean,
  playingCatchup: boolean,
  fx: MoveFx | null,
  leads: Lead[][],
  showInlineHints: boolean,
  liveEnd: boolean,
  tutFocus?: TutorialFocus | null,
): string {
  const hintsBtn = showInlineHints && ui.setup.hints && !liveEnd ? renderPortraitHintsToggle(ui, s) : '';
  // Upright phones: tag each player who has passed since the last card was played, as they'd say at the table.
  const n = s.players.length;
  const passedNow = new Set<number>(
    PORTRAIT.matches && !s.end ? Array.from({ length: s.consecutivePasses }, (_, k) => (s.current - 1 - k + 2 * n) % n) : [],
  );
  const cards = s.players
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
  return hintsBtn + cards;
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

function renderGame(ui: UI): string {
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

/** Renders all active modal overlays at root level (outside `.game`'s grid/overflow stacking context). */
function renderModals(ui: UI): string {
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
  if (ui.confirmLeave && s) {
    parts.push(`<div class="overlay" data-act="backdrop"><div class="end leave-modal" role="alertdialog" aria-modal="true" aria-labelledby="leave-t">
      <div class="faction-hairline" aria-hidden="true"><i></i><i></i><i></i></div>
      <div class="leave-body">
        <h2 id="leave-t">${esc(ui.mp ? t('Leave this room?') : t('Leave this game?'))}</h2>
        <p>${esc(ui.mp ? t('You can rejoin later with the same room link.') : t('Your current game will be lost.'))}</p>
        <div class="row"><button data-act="leave-no" class="primary">${esc(t('Keep playing'))}</button><button data-act="leave-yes" class="ghost">${esc(ui.mp ? t('Leave room') : t('Leave game'))}</button></div>
      </div>
    </div></div>`);
  }
  if (ui.showSettings) parts.push(renderSettings(ui));
  return parts.join('');
}

/** The unrest track shown on phones, where the board leaves the offshore label off. Uses a short fixed label so it never truncates. */
function renderTrack(ui: UI, tutFocus?: TutorialFocus | null): string {
  const s = ui.state!;
  const label = t('Unrest');
  const slots = Array.from({ length: UNREST_LIMIT }, (_, i) => {
    const fa = flashAttrs(ui, `u:${i}`);
    return `<i class="${i < s.unrest ? 'on' : ''} ${fa.cls}" ${fa.style ? `style="${fa.style}"` : ''}>✕</i>`;
  }).join('');
  return `<div class="track${tutFocus?.track ? ' tut-focus' : ''}" title="${esc(t('{offshore} invades at {limit} unrest', { offshore: localizeOffshore(s.map), limit: UNREST_LIMIT }))}" aria-label="${esc(t('Unrest {n} of {limit}', { n: s.unrest, limit: UNREST_LIMIT }))}"><span class="track-name">${esc(label)}</span><span class="track-slots">${slots}</span></div>`;
}

/** The game log. On portrait phones it shows only the latest moves until tapped. */
function renderLog(ui: UI): string {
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

function renderOrder(ui: UI, cl: Clickables, tutFocus?: TutorialFocus | null): string {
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
      } else if (ui.setup.hints) {
        // Faded forecast: who would take this region if it were decided right now.
        const proj = projectedControl(s, ri);
        statusText = proj === 'unrest' ? `, ${t('tied now')}` : `, ${t('{faction} leads', { faction: localizeFaction(s, proj) })}`;
        status =
          proj === 'unrest'
            ? `<span class="unrest-mark proj" title="${esc(t('No clear leader: unrest if decided now'))}">✕</span>`
            : factionDot(s, proj, undefined, 'small proj', {
                title: t('{faction} would take it if decided now', { faction: localizeFaction(s, proj) }),
              });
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

const CHIP_R = 11;
const CHIP_GAP = 24;

function liveMediaQuery(query: string) {
  const list = matchMedia(query);
  return {
    // WebKit can leave a cached MediaQueryList.matches stale after rotating landscape -> portrait;
    // querying matchMedia(query).matches freshly always reflects the live viewport.
    get matches() {
      return matchMedia(query).matches;
    },
    addEventListener: list.addEventListener.bind(list),
  };
}

/** Wide screens: the log fills the bottom of the right column instead of sharing a strip under the board. */
const WIDE = liveMediaQuery('(min-width: 901px) and (min-height: 501px)');
/** Phones held upright: the portrait layout, where maps with a `portraitTurn` turn a quarter turn so a long map runs top to bottom. */
const PORTRAIT = liveMediaQuery('(max-width: 700px) and (orientation: portrait)');
/** Phones too small for the real map to stay legible: very narrow, or short (an SE-sized phone in Safari). */
const SMALL_PHONE = liveMediaQuery('(orientation: portrait) and (max-width: 340px), (orientation: portrait) and (max-width: 700px) and (max-height: 620px)');
/** Sideways phones: mirrors CSS .rotate-notice media query so JS can pause auto-pass and mark the app inert. */
const ROTATE_NOTICE = liveMediaQuery('(orientation: landscape) and (max-height: 500px) and (pointer: coarse)');

/** Schematic board in effect: the player's own choice once they've made one, else on for small phones only. */
function schematicOn(ui: UI): boolean {
  return ui.setup.schematic ?? (ui.state ? (ui.autoSchematic ?? SMALL_PHONE.matches) : SMALL_PHONE.matches);
}

/** Covers the app when a phone is held sideways (shown by CSS only, see .rotate-notice). */
function renderRotateNotice(): string {
  const active = ROTATE_NOTICE.matches;
  const phone = `<svg viewBox="0 0 48 48" width="56" height="56" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="15" y="5" width="18" height="34" rx="3.5"/><path d="M21.5 34h5"/><path d="M8 26a16 16 0 0 0 9 14"/><path d="M13 41.5l4-1.5-1.5-4"/></svg>`;
  return `<div class="rotate-notice"${active ? ' role="status"' : ' aria-hidden="true"'}>${phone}<p>${esc(t('Turn your phone upright'))}</p></div>`;
}

type PieceBox = { x0: number; x1: number; y0: number; y1: number };
const boxesHit = (a: PieceBox, b: PieceBox) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

let layoutMemo: { key: string; pieces: ReturnType<typeof layoutPieces>; labels: ReturnType<typeof placeRotatedLabels> } | null = null;
/**
 * Where each region's pieces go on the turned board. Pieces huddle (two side by side, three in a triangle). A
 * cluster switches to another shape (an upside-down triangle, a column or a row) only where that keeps pieces off
 * a neighbor's and inside their own region better, and clusters that still touch are nudged apart a little.
 */
function layoutPieces(ui: UI, P: (x: number, y: number) => [number, number], R: number) {
  const s = ui.state!;
  const h = 1.05 * R;
  const huddle = (n: number): [number, number][] =>
    n <= 1 ? [[0, 0]] : n === 2 ? [[-h, 0], [h, 0]] : [[-h, -0.9 * R], [h, -0.9 * R], [0, 0.9 * R]];
  const column = (n: number): [number, number][] => Array.from({ length: n }, (_, k) => [0, (k - (n - 1) / 2) * 2.1 * R]);
  const boxOf = (c: [number, number], offs: [number, number][]): PieceBox => ({
    x0: c[0] + Math.min(...offs.map((o) => o[0])) - R,
    x1: c[0] + Math.max(...offs.map((o) => o[0])) + R,
    y0: c[1] + Math.min(...offs.map((o) => o[1])) - R,
    y1: c[1] + Math.max(...offs.map((o) => o[1])) + R,
  });
  const L = s.map.regions.map((r, i) => {
    const n = s.regions[i].marker === null ? [0, 1, 2].filter((f) => s.regions[i].followers[f] + stagedGatherDelta(ui, i, f) > 0).length : 0;
    const anchor = P(r.label.x, r.label.y);
    const offs = huddle(n);
    return { n, anchor, home: [...anchor] as [number, number], c: [...anchor] as [number, number], offs, box: boxOf(anchor, offs) };
  });
  // Nudges clusters that still touch apart a little, starting from their home spots.
  const push = () => {
    for (const q of L) {
      q.c = [...q.home];
      q.box = boxOf(q.c, q.offs);
    }
    for (let pass = 0; pass < 12; pass++) {
      let moved = false;
      L.forEach((a, i) =>
        L.forEach((b, j) => {
          if (j <= i || !boxesHit(a.box, b.box)) return;
          const ox = Math.min(a.box.x1, b.box.x1) - Math.max(a.box.x0, b.box.x0);
          const oy = Math.min(a.box.y1, b.box.y1) - Math.max(a.box.y0, b.box.y0);
          const ax = ox < oy ? 0 : 1; // push apart along the axis that overlaps less
          const d = (Math.min(ox, oy) + 1) / 2;
          const sign = a.c[ax] < b.c[ax] || (a.c[ax] === b.c[ax] && i < j) ? -1 : 1;
          for (const [q, sg] of [[a, sign], [b, -sign]] as const) {
            const next = q.c[ax] + sg * d;
            // Control markers stay put, and pieces don't stray far from their region.
            if (q.n === 0 || Math.abs(next - q.home[ax]) > 2.2 * R) continue;
            q.c[ax] = next;
            q.box = boxOf(q.c, q.offs);
            moved = true;
          }
        }),
      );
      if (!moved) break;
    }
  };
  const inRegion = regionTester(s.map, P);
  // Points around a piece's rim: a piece reads as its region's only when all of it sits inside that region.
  const rim = [0, 1, 2, 3, 4, 5, 6, 7].map((k): [number, number] => [0.85 * R * Math.cos((k * Math.PI) / 4), 0.85 * R * Math.sin((k * Math.PI) / 4)]);
  // How good a layout is: pieces of different regions touching is worst, then pieces over a region border, then
  // how far clusters moved from their region's spot, then shapes other than the huddle.
  const shapeCost = new Map<number, number>();
  // Each region's name goes right above or below its pieces, so a layout that leaves no room for it there costs more.
  const LF = rotSizes().LF;
  const homes = new Set(s.map.factions.map((f) => f.home));
  const nameW = s.map.regions.map((r) => (r.name.length + (homes.has(r.id) ? 1.5 : 0)) * LF * 0.56 + LF * 0.65);
  // Pieces over a region's border, remembered per cluster spot and shape since the search revisits them often.
  const borderMemo = new Map<string, number>();
  const shapeIds = new Map<[number, number][], number>();
  const borderCost = (i: number, c: [number, number], offs: [number, number][]) => {
    if (!shapeIds.has(offs)) shapeIds.set(offs, shapeIds.size);
    const key = `${i}|${Math.round(c[0] * 2)}|${Math.round(c[1] * 2)}|${shapeIds.get(offs)}`;
    let v = borderMemo.get(key);
    if (v === undefined) {
      v = 0;
      for (const [ox, oy] of offs) {
        const [x, y] = [c[0] + ox, c[1] + oy];
        if (!inRegion(i, x, y)) v += 3;
        for (const [dx, dy] of rim) if (!inRegion(i, x + dx, y + dy)) v += 1;
      }
      borderMemo.set(key, v);
    }
    return v;
  };
  // The board's top edge, as rotatedBox draws it: a name can't go above it.
  const topEdge =
    Math.min(...inRegionTops(s.map, P), ...L.map((q) => q.anchor[1] - 1.9 * R)) - LF * 1.8;
  const cost = () => {
    let c = 0;
    const pts = L.map((q) => q.offs.map((o): [number, number] => [q.c[0] + o[0], q.c[1] + o[1]]));
    const blocked = (i: number, x0: number, x1: number, y0: number, y1: number) =>
      y0 < topEdge ||
      pts.some((ps, j) => j !== i && ps.some(([x, y]) => Math.hypot(Math.max(0, x0 - x, x - x1), Math.max(0, y0 - y, y - y1)) < R + 1));
    L.forEach((q, i) => {
      const cx = (q.box.x0 + q.box.x1) / 2;
      const [x0, x1] = [cx - nameW[i] / 2, cx + nameW[i] / 2];
      if (blocked(i, x0, x1, q.box.y0 - LF * 1.5, q.box.y0) && blocked(i, x0, x1, q.box.y1, q.box.y1 + LF * 1.6)) c += 5;
      c += Math.hypot(q.c[0] - q.anchor[0], q.c[1] - q.anchor[1]) / R;
      c += shapeCost.get(i) ?? 0;
      c += borderCost(i, q.c, q.offs);
      for (let j = i + 1; j < L.length; j++)
        for (const [x, y] of pts[i]) for (const [u, v] of pts[j]) c += 40 * Math.max(0, 2.15 * R - Math.hypot(x - u, y - v)) / R;
    });
    return c;
  };
  // Each cluster tries a few shapes and small moves off its region's spot; keep whichever makes the whole board read
  // best. The huddle is preferred, and a straight column only wins where it really avoids a clash.
  const shapes = (n: number): [[number, number][], number][] =>
    n <= 1
      ? [[huddle(n), 0]]
      : n === 2
        ? [[huddle(2), 0], [column(2), 0.6]]
        : [[huddle(3), 0], [[[0, -0.9 * R], [-h, 0.9 * R], [h, 0.9 * R]], 0.15], [column(3), 0.9], [[[-2 * h, 0], [0, 0], [2 * h, 0]], 0.9]];
  const shapeList = [0, 1, 2, 3].map(shapes);
  const shifts: [number, number][] = [[0, 0]];
  for (const d of [0.6, 1.2, 1.8]) shifts.push([d, 0], [-d, 0], [0, d], [0, -d], [d * 0.7, d * 0.7], [-d * 0.7, d * 0.7], [d * 0.7, -d * 0.7], [-d * 0.7, -d * 0.7]);
  push();
  let best = cost();
  for (let round = 0; round < 3; round++) {
    let improved = false;
    L.forEach((q, i) => {
      if (q.n < 1) return;
      // Skip candidates whose own cost (move, shape, border) already exceeds what they could win back from
      // clashes with neighbors and room for the name; this keeps the search quick.
      push();
      const own = (c: [number, number], offs: [number, number][], extra: number) =>
        Math.hypot(c[0] - q.anchor[0], c[1] - q.anchor[1]) / R + extra + borderCost(i, c, offs);
      let clash = 5;
      for (const [j, r] of L.entries())
        if (j !== i)
          for (const [ox, oy] of q.offs)
            for (const [px, py] of r.offs) clash += 40 * Math.max(0, 2.15 * R - Math.hypot(q.c[0] + ox - r.c[0] - px, q.c[1] + oy - r.c[1] - py)) / R;
      const limit = own(q.c, q.offs, shapeCost.get(i) ?? 0) + clash;
      for (const [offs, extra] of shapeList[q.n])
        for (const [dx, dy] of shifts) {
          const home: [number, number] = [q.anchor[0] + dx * R, q.anchor[1] + dy * R];
          if (own(home, offs, extra) > limit) continue;
          const prev = { offs: q.offs, extra: shapeCost.get(i) ?? 0, home: q.home };
          q.offs = offs;
          q.home = home;
          shapeCost.set(i, extra);
          push();
          const c = cost();
          if (c < best - 1e-6) {
            best = c;
            improved = true;
          } else {
            q.offs = prev.offs;
            q.home = prev.home;
            shapeCost.set(i, prev.extra);
          }
        }
    });
    if (!improved) break;
  }
  push();
  return L;
}

/** Each region's topmost point on the turned board. */
function inRegionTops(m: MapDef, P: (x: number, y: number) => [number, number]): number[] {
  return m.regions.map((r) =>
    Math.min(...r.shape.flatMap((poly) => poly.trim().split(/\s+/).map((pt) => P(...(pt.split(',').map(Number) as [number, number]))[1]))),
  );
}

/** Point-in-region test on the turned board, remembering answers since layouts ask about the same points often. */
function regionTester(m: MapDef, P: (x: number, y: number) => [number, number]) {
  const polys = m.regions.map((r) => r.shape.map((poly) => poly.trim().split(/\s+/).map((pt) => P(...(pt.split(',').map(Number) as [number, number])))));
  const bounds = polys.map((ps) => {
    const all = ps.flat();
    return { x0: Math.min(...all.map((p) => p[0])), x1: Math.max(...all.map((p) => p[0])), y0: Math.min(...all.map((p) => p[1])), y1: Math.max(...all.map((p) => p[1])) };
  });
  const memo = new Map<number, boolean>();
  const inside = (i: number, x: number, y: number) => {
    const bb = bounds[i];
    if (x < bb.x0 || x > bb.x1 || y < bb.y0 || y > bb.y1) return false;
    const key = (i * 65536 + Math.round(x * 2) + 32768) * 65536 + Math.round(y * 2) + 32768;
    let v = memo.get(key);
    if (v === undefined) {
      v = polys[i].some((pts) => {
        let c = false;
        for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) {
          const [xa, ya] = pts[a], [xb, yb] = pts[b];
          if (ya > y !== yb > y && x < ((xb - xa) * (y - ya)) / (yb - ya) + xa) c = !c;
        }
        return c;
      });
      memo.set(key, v);
    }
    return v;
  };
  // Some maps' shapes overlap a little where they meet, so a point inside two regions counts as neither's.
  return (i: number, x: number, y: number) => inside(i, x, y) && !polys.some((_, j) => j !== i && inside(j, x, y));
}

/**
 * The turned board is drawn to fit the screen, so its scale depends on the phone. Pieces, markers and names are
 * sized from the scale of the last layout (screen pixels per board unit) so they keep a readable, tappable size.
 * Compact upright maps (nearly square, width-bound on phones) gently scale pieces down so neighbors don't crowd.
 */
let rotScale = 0.45;
let rotCompact = 1;
const rotSizes = () => {
  const R = (11 * rotCompact) / rotScale;
  const LF = (10.5 * (0.28 + 0.72 * rotCompact)) / rotScale;
  return { R, GAP: R * 2.15, K: R / 15, LF };
};

/**
 * The turned board's viewBox: the regions' bounds after turning, widened to fit a full column of three pieces on
 * any region, plus side margins and headroom at top and bottom for edge regions' names.
 */
function rotatedBox(m: MapDef, P: (x: number, y: number) => [number, number], R: number): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = ([x, y]: [number, number]) => {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  };
  for (const r of m.regions) {
    for (const poly of r.shape)
      for (const pt of poly.trim().split(/\s+/)) {
        const [a, b] = pt.split(',').map(Number);
        add(P(a, b));
      }
    const [x, y] = P(r.label.x, r.label.y);
    add([x - 2.1 * R, y - 1.9 * R]);
    add([x + 2.1 * R, y + 1.9 * R]);
  }
  const M = 18;
  const PAD_TOP = rotSizes().LF * 1.8;
  const PAD_BOT = Math.max(PAD_TOP, 36 / rotScale);
  return [Math.round(x0 - M), Math.round(y0 - PAD_TOP), Math.round(x1 - x0 + 2 * M), Math.round(y1 - y0 + PAD_TOP + PAD_BOT)];
}

const portraitAspectCache = new Map<string, number>();
/** Portrait landmass width/height ratio after portraitTurn; maps at 0.50 or wider use the full-width stacked portrait layout (isStackedPortrait). */
function portraitAspect(m: MapDef): number {
  const cached = portraitAspectCache.get(m.id);
  if (cached !== undefined) return cached;
  const [vx, vy, vw, vh] = m.viewBox.split(/[\s,]+/).map(Number);
  const turn = m.portraitTurn ?? 'none';
  const P = (x: number, y: number): [number, number] =>
    turn === 'none' ? [x, y] : turn === 'ccw' ? [y - vy, vx + vw - x] : [vy + vh - y, x - vx];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of m.regions) {
    for (const poly of r.shape) {
      for (const pt of poly.trim().split(/\s+/)) {
        const [a, b] = pt.split(',').map(Number);
        const [x, y] = P(a, b);
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  const ratio = (x1 - x0) / Math.max(1, y1 - y0);
  portraitAspectCache.set(m.id, ratio);
  return ratio;
}
const isStackedPortrait = (m: MapDef) => PORTRAIT.matches && portraitAspect(m) >= 0.5;

/**
 * Phones held upright: square/medium maps (p-stack) take full width above the players strip;
 * tall ribbon maps sit beside a compact right column sized to fit readable order names.
 */
function fitBoard(root: HTMLElement): boolean {
  const game = root.querySelector<HTMLElement>('.game');
  const board = root.querySelector<HTMLElement>('.board');
  const svg = root.querySelector<SVGSVGElement>('svg.map.rot');
  if (!game || !board || !svg) {
    game?.style.removeProperty('--bw');
    lastBoardWidth = 0;
    return false;
  }
  const [, , w, h] = (svg.dataset.box ?? '').split(' ').map(Number);
  const schem = svg.classList.contains('schem');
  const stacked = game.classList.contains('p-stack');
  if (stacked) {
    game.style.removeProperty('--bw');
    lastBoardWidth = 0;
  } else {
    const boardH = board.clientHeight - (parseFloat(getComputedStyle(board).paddingTop) || 0);
    if (game.clientWidth > 0 && boardH > 0) {
      const minSide = game.clientWidth >= 385 ? 142 : 134;
      const maxBw = Math.max(118, Math.min(game.clientWidth * (schem ? 0.58 : 0.63), game.clientWidth - minSide - 24));
      const bw = Math.round(Math.min(boardH * (w / h), maxBw));
      game.style.setProperty('--bw', `${bw}px`);
      lastBoardWidth = bw;
    }
  }
  if (schem) return false;
  const scale = Math.min(svg.clientWidth / w, svg.clientHeight / h);
  if (!scale) return false;
  const compact = Math.min(1, Math.max(0.62, (h * scale) / (stacked ? 320 : 390)));
  if (Math.abs(scale - rotScale) / rotScale < 0.04 && Math.abs(compact - rotCompact) < 0.04) return false;
  rotScale = scale;
  rotCompact = compact;
  return true;
}
let lastBoardWidth = 0;

/** Computes the SVG anchor points aligned with the docked HTML `.board-supply` pill at the bottom of `.board`. */
function portraitSupplyPoints(ui: UI, box: [number, number, number, number]): [number, number][] {
  const stacked = !!ui.state && isStackedPortrait(ui.state.map);
  let sx = box[0] + box[2] * (stacked ? 0.78 : 0.5);
  let sy = box[1] + box[3] - 10;
  const boardEl = ui.root.querySelector<HTMLElement>('.board');
  if (boardEl && boardEl.clientWidth > 0 && boardEl.clientHeight > 0) {
    const scale = Math.min(boardEl.clientWidth / box[2], boardEl.clientHeight / box[3]);
    if (scale > 0) {
      sy = box[1] + box[3] / 2 + (boardEl.clientHeight / 2 - 16) / scale;
      if (stacked) sx = box[0] + box[2] / 2 + (boardEl.clientWidth / 2 - 58) / scale;
    }
  }
  return [0, 1, 2].map((f): [number, number] => [sx + (f - 1) * 24, sy]);
}

/** Relative luminance of a #rrggbb color, used to pick light vs. dark label ink on schematic tiles. */
function isDarkFill(hex: string): boolean {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const L = 0.2126 * ch(((n >> 16) & 255) / 255) + 0.7152 * ch(((n >> 8) & 255) / 255) + 0.0722 * ch((n & 255) / 255);
  return L < 0.28;
}

/** Gives each region name a soft backdrop, sized to the text as drawn once it's on the page. */
function decorateLabels(root: HTMLElement) {
  root.querySelectorAll<SVGGElement>('svg.map .rlabel-g').forEach((g) => {
    const text = g.querySelector('text');
    if (!text || g.querySelector('rect') || !text.getNumberOfChars()) return;
    const bb = text.getBBox();
    const padX = bb.height * 0.3, padY = bb.height * 0.06;
    const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    r.setAttribute('class', 'rl-bg');
    r.setAttribute('x', String(bb.x - padX));
    r.setAttribute('y', String(bb.y - padY));
    r.setAttribute('width', String(bb.width + 2 * padX));
    r.setAttribute('height', String(bb.height + 2 * padY));
    r.setAttribute('rx', String(bb.height / 2 + padY));
    g.insertBefore(r, text);
  });
}

/**
 * Touch and hold a card to read its full text (a mouse gets the hover title). Releasing after the text shows
 * doesn't play the card.
 */
function initLongPress(root: HTMLElement) {
  let timer = 0;
  let start: { x: number; y: number } | null = null;
  let shown = false;
  const hide = () => {
    clearTimeout(timer);
    start = null;
    root.querySelector('.card-tip')?.remove();
  };
  root.addEventListener('pointerdown', (e) => {
    const card = (e.target as Element).closest?.<HTMLElement>('.card[data-help]');
    if (!card || e.pointerType === 'mouse') return;
    hide();
    shown = false;
    start = { x: e.clientX, y: e.clientY };
    timer = window.setTimeout(() => {
      shown = true;
      const tip = document.createElement('div');
      tip.className = 'card-tip';
      tip.setAttribute('role', 'tooltip');
      tip.textContent = card.dataset.help ?? '';
      root.appendChild(tip);
      const r = card.getBoundingClientRect();
      const w = tip.offsetWidth;
      tip.style.left = `${Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8)}px`;
      tip.style.top = `${Math.max(8, r.top - tip.offsetHeight - 8)}px`;
    }, 450);
  });
  root.addEventListener('pointermove', (e) => {
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) hide();
  });
  root.addEventListener('pointerup', hide);
  root.addEventListener('pointercancel', hide);
  root.addEventListener('contextmenu', (e) => {
    if ((e.target as Element).closest?.('.card')) e.preventDefault();
  });
  root.addEventListener(
    'click',
    (e) => {
      if (shown && (e.target as Element).closest?.('.card')) {
        e.stopPropagation();
        e.preventDefault();
      }
      shown = false;
    },
    true,
  );
}

function renderMap(ui: UI, cl: Clickables): string {
  const s = ui.state!;
  const m = s.map;
  // Portrait (`rot`): maps with a portraitTurn turn their shapes a quarter turn; text and pieces are placed at the
  // turned positions but drawn upright, and pieces are laid out by layoutPieces with portrait sizing.
  const rot = PORTRAIT.matches;
  const [vx, vy, vw, vh] = m.viewBox.split(/[\s,]+/).map(Number);
  // Maps stay upright by default; wide horizontal maps (Long Island, Japan) opt into 'cw' or 'ccw' on upright phones.
  const turn = rot ? (m.portraitTurn ?? 'none') : 'none';
  const P = (x: number, y: number): [number, number] =>
    turn === 'none' ? [x, y] : turn === 'ccw' ? [y - vy, vx + vw - x] : [vy + vh - y, x - vx];
  // The turned board is drawn smaller (it fits the screen), so its pieces and markers are drawn bigger.
  const rs = rotSizes();
  const R = rot ? rs.R : CHIP_R;
  const GAP = rot ? rs.GAP : CHIP_GAP;
  const K = rot ? rs.K : 1;
  const sel = ui.sel;
  const picked = new Set<string>();
  if (sel?.kind === 'shift' && sel.a) picked.add(chipKey(sel.a));
  if (sel?.kind === 'scheme' && sel.a) picked.add(chipKey(sel.a));
  if (sel?.kind === 'scheme' && sel.region !== null) for (const f of sel.b) picked.add(chipKey({ region: sel.region, faction: f }));
  const next = s.end ? -1 : nextSlot(s);
  const nextRegion = next >= 0 ? s.order[next].region : -1;
  const fills = regionColors(m, paletteById(ui.setup.palette));
  if (schematicOn(ui)) return renderSchematic(ui, cl, rot, P, picked, nextRegion, fills);
  const parts: string[] = [];
  // Turned, the board is cropped to the regions (the empty water and mainland beside them go), with headroom at the
  // top for the first region's name. The offshore name and unrest spaces move off the board (see renderTrack).
  const box: [number, number, number, number] = rot ? rotatedBox(m, P, R) : [vx, vy, vw, vh];
  // Oversize water & ocean patterns so letterboxing around the viewBox still shows seamless ocean & graticule.
  const pad = Math.max(box[2], box[3]);
  const wRect = `x="${box[0] - pad}" y="${box[1] - pad}" width="${box[2] + 2 * pad}" height="${box[3] + 2 * pad}"`;
  parts.push(mapDefs('kid'));
  parts.push(`<rect ${wRect} fill="url(#kid-ocean)" class="water"/>`);
  parts.push(`<rect ${wRect} fill="url(#kid-graticule)" class="water-decor" aria-hidden="true"/>`);
  parts.push(`<rect ${wRect} fill="url(#kid-waves)" class="water-decor" aria-hidden="true"/>`);
  if (turn !== 'none') parts.push(turn === 'ccw' ? `<g transform="matrix(0 -1 1 0 ${-vy} ${vx + vw})">` : `<g transform="matrix(0 1 -1 0 ${vy + vh} ${-vx})">`);
  parts.push(renderCoastBathymetry(m));
  if (m.contextLand?.length) {
    parts.push(`<g class="context-land-g" aria-hidden="true">${m.contextLand.map((p) => `<polygon points="${p}" class="context-land"/>`).join('')}</g>`);
  }
  parts.push(
    `<g class="offshore-g">${m.offshore.shape.map((p) => `<polygon points="${p}" class="offshore"/>`).join('')}${m.offshore.shape
      .map((p) => `<polygon points="${p}" fill="url(#kid-hatch)" class="offshore-hatch" aria-hidden="true"/>`)
      .join('')}</g>`,
  );
  parts.push(
    (m.seaLanes ?? [])
      .map((l) => `<g class="sea-lane-g"><path d="${l.path}" class="sea-lane-halo"/><path d="${l.path}" class="sea-lane"/></g>`)
      .join(''),
  );
  const [ox, oy] = P(m.offshore.label.x, m.offshore.label.y);
  const text: string[] = [];
  text.push(`<text x="${ox}" y="${oy}" class="offshore-name">${esc(localizeOffshore(m))}</text>`);
  for (let i = 0; i < UNREST_LIMIT; i++) {
    const x = ox - 30 + i * 30;
    const y = oy + 22;
    const fa = flashAttrs(ui, `u:${i}`);
    const ping = fa.cls ? `<circle class="ping" cx="${x}" cy="${y}" r="10"/>` : '';
    text.push(`<g class="unrest-slot ${i < s.unrest ? 'on' : ''} ${fa.cls}" ${fa.style ? `style="${fa.style}"` : ''}>${ping}<circle cx="${x}" cy="${y}" r="10"/><text x="${x}" y="${y + 4}">✕</text></g>`);
  }
  // Draw pickable regions last so their highlight isn't painted over by neighbors.
  const regionOrder = m.regions.map((_, i) => i).sort((a, b) => Number(cl.regions.has(a)) - Number(cl.regions.has(b)));
  for (const i of regionOrder) {
    const r = m.regions[i];
    const st = s.regions[i];
    const pickable = cl.regions.has(i);
    const fa = flashAttrs(ui, `r:${i}`);
    const cls = ['region', pickable ? 'clickable' : '', st.marker !== null ? 'closed' : '', i === nextRegion ? 'next' : '', fa.cls].join(' ');
    const a11y = pickable ? ` role="button" tabindex="0" aria-label="${esc(t('Pick {name}', { name: r.name }))}"` : '';
    parts.push(`<g class="${cls}" ${fa.style ? `style="${fa.style}"` : ''} data-act="region" data-n="${i}"${a11y}>${r.shape.map((p) => `<polygon points="${p}" fill="${fills[i]}"/>`).join('')}<title>${esc(r.name)}</title></g>`);
  }
  // Subtle matte board-stock paper weave + directional relief over the playable landmass.
  parts.push(
    `<clipPath id="kid-land-clip">${m.regions.flatMap((r) => r.shape).map((p) => `<polygon points="${p}"/>`).join('')}</clipPath>` +
      `<g class="land-finish" clip-path="url(#kid-land-clip)" aria-hidden="true">` +
      `<rect x="${vx - 40}" y="${vy - 40}" width="${vw + 80}" height="${vh + 80}" fill="url(#kid-paper)"/>` +
      `<rect x="${vx - 40}" y="${vy - 40}" width="${vw + 80}" height="${vh + 80}" fill="url(#kid-land-light)"/>` +
      `</g>`,
  );
  if (turn !== 'none') parts.push('</g>');
  let supplyPts: [number, number][];
  if (!rot) {
    if (m.waterLabels?.length) {
      parts.push(
        `<g class="water-labels" aria-hidden="true">${m.waterLabels
          .map((wl) => {
            const tf = wl.rotate ? ` transform="rotate(${wl.rotate} ${wl.x} ${wl.y})"` : '';
            return `<text x="${wl.x}" y="${wl.y}" class="water-label"${tf}>${esc(wl.name)}</text>`;
          })
          .join('')}</g>`,
      );
    }
    const { supply, compass } = pickBoardExtras(m, box);
    if (compass) parts.push(renderCompassRose(compass.x, compass.y, compass.r, m.northDeg ?? 0));
    parts.push(`<g class="cluster" style="transform-origin:${ox}px ${oy}px">`, ...text, '</g>');
    parts.push(renderSupplyTraySvg(ui, s, supply.x, supply.y, supply.w, supply.h, supply.chipPts));
    supplyPts = supply.chipPts;
  } else {
    supplyPts = portraitSupplyPoints(ui, box);
  }
  // Laying out pieces and names takes a moment, so reuse the last layout while the board looks the same.
  const layoutKey = rot
    ? JSON.stringify([m.id, R, rotSizes().LF, box, s.regions.map((st, i) => (st.marker === null ? [0, 1, 2].map((f) => st.followers[f] + stagedGatherDelta(ui, i, f) > 0) : st.marker))])
    : '';
  if (rot && layoutMemo?.key !== layoutKey) {
    const p = layoutPieces(ui, P, R);
    layoutMemo = { key: layoutKey, pieces: p, labels: placeRotatedLabels(m, p, box, P) };
  }
  const pieces = rot ? layoutMemo!.pieces : null;
  const labels = rot ? layoutMemo!.labels : null;
  // Render pieces first, then region labels in a top layer so neighboring chips can never cover label text.
  m.regions.forEach((r, i) => {
    const [x, y] = P(r.label.x, r.label.y);
    const offs = (present: number[]) =>
      present.map((_, k): [number, number] => (pieces ? [pieces[i].c[0] - x + pieces[i].offs[k][0], pieces[i].c[1] - y + pieces[i].offs[k][1]] : [(k - (present.length - 1) / 2) * GAP, 0]));
    parts.push(`<g class="cluster" style="transform-origin:${x}px ${y}px">`);
    parts.push(regionPieces(ui, cl, i, x, y, offs, R, K, picked, rot));
    parts.push('</g>');
  });
  m.regions.forEach((r, i) => {
    const [x, y] = P(r.label.x, r.label.y);
    const homeFaction = m.factions.find((f) => f.home === r.id);
    const homeDot = homeFaction ? `<tspan class="home-mark" fill="${homeFaction.color}">◆ </tspan>` : '';
    const lblCls = i === nextRegion ? 'rlabel-g next' : 'rlabel-g';
    parts.push(`<g class="cluster" style="transform-origin:${x}px ${y}px">`);
    if (labels) {
      const l = labels[i];
      if (l) parts.push(`<g class="${lblCls}"><text x="${l.x}" y="${l.y}" class="rlabel" text-anchor="middle" style="font-size:${l.size.toFixed(1)}px">${homeDot}${esc(r.name)}</text></g>`);
    } else {
      const nm = r.nameAt ?? { x, y: y - CHIP_R - 6, anchor: 'middle' };
      parts.push(`<g class="${lblCls}"><text x="${nm.x}" y="${nm.y}" class="rlabel" text-anchor="${nm.anchor ?? 'middle'}">${homeDot}${esc(r.name)}</text></g>`);
    }
    parts.push('</g>');
  });
  if (ui.activeFx) {
    const centers: [number, number][] = m.regions.map((r, i) => (pieces ? pieces[i].c : P(r.label.x, r.label.y)));
    parts.push(renderMoveFxSvg(ui.activeFx, s, centers, R, K, performance.now() - ui.activeFx.at, supplyPts));
  }
  const choosing = cl.regions.size > 0 ? 'choosing' : s.end ? 'over' : '';
  return `<svg viewBox="${box.join(' ')}" data-box="${box.join(' ')}" class="map ${choosing} ${rot ? 'rot' : ''}" role="group" aria-label="${esc(t('{map} map', { map: localizeMapName(m) }))}">${parts.join('')}</svg>`;
}

/** Cartographic on-board Supply tray showing remaining follower tokens for each faction. */
function renderSupplyTraySvg(
  ui: UI,
  s: GameState,
  cx: number,
  cy: number,
  w: number,
  h: number,
  chipPts: [number, number][],
  schem = false,
): string {
  const m = s.map;
  const r = schem ? CHIP_R : 11;
  const fxAge = ui.activeFx ? Math.max(0, performance.now() - ui.activeFx.at) : 0;
  const chips = [0, 1, 2]
    .map((f) => {
      const [px, py] = chipPts[f];
      const n = Math.max(0, s.supply[f] - stagedSupplyUsed(ui, f));
      const fd = m.factions[f];
      const fa = flashAttrs(ui, `sup:${f}`);
      const fxArc = ui.activeFx?.arcs.find((a) => a.fromSupply && a.faction === f);
      const cls = ['chip', 'supply-chip', n === 0 ? 'empty' : '', fxArc ? 'flash' : fa.cls].filter(Boolean).join(' ');
      const styleVal = `--fc:${fd.color};${fxArc ? `--fd:${Math.round(fxArc.delayMs - fxAge)}ms;` : fa.style}`;
      const style = ` style="${styleVal}"`;
      const ping = fxArc || fa.cls ? `<circle class="ping" cx="${px}" cy="${py}" r="${r}"/>` : '';
      const desc = t('{n} {faction} in supply', { n, faction: localizeFaction(s, f) });
      return (
        `<g class="${cls}"${style}>${ping}` +
        (n > 0 ? `<circle class="chip-drop" cx="${px}" cy="${py + 1.4}" r="${r}"/>` : '') +
        `<circle class="chip-base" cx="${px}" cy="${py}" r="${r}" fill="${n > 0 ? fd.color : 'none'}"/>` +
        (n > 0 ? `<circle class="chip-sheen" cx="${px}" cy="${py}" r="${(r - 0.6).toFixed(2)}" fill="url(#kid-chip-sheen)"/>` : '') +
        `<text x="${px}" y="${py + 4.5}" fill="${n > 0 ? fd.ink : 'var(--muted)'}">${n}</text><title>${esc(desc)}</title></g>`
      );
    })
    .join('');
  const rect = `<rect x="${cx - w / 2}" y="${cy - h / 2}" width="${w}" height="${h}" rx="10" class="${schem ? 'supply-tray schem-supply' : 'supply-tray'}"/>`;
  if (schem) {
    return (
      `${rect}<g class="cluster supply-group" style="transform-origin:${cx}px ${cy}px" aria-label="${esc(t('Follower supply'))}">` +
      `<text x="${cx}" y="${cy - 10}" class="offshore-name">${esc(t('Supply'))}</text>` +
      chips +
      `</g>`
    );
  }
  return (
    `<g class="cluster supply-group" style="transform-origin:${cx}px ${cy}px" aria-label="${esc(t('Follower supply'))}">` +
    `${rect}<text x="${cx}" y="${cy - 12}" class="supply-title">${esc(t('Supply'))}</text>` +
    chips +
    `</g>`
  );
}

/**
 * The schematic board: each region an equal tile, borders as links between tiles (see schematic.ts). Upright
 * phones get a tall grid instead of a turned one, and the invader stays off the board, as on the real map.
 */
function renderSchematic(ui: UI, cl: Clickables, rot: boolean, P: (x: number, y: number) => [number, number], picked: Set<string>, nextRegion: number, fills: string[]): string {
  const s = ui.state!;
  const m = s.map;
  // A full-width phone board is wider than tall, so lay the tiles out across it rather than down.
  const sc = layoutSchematic(m, rot, (i) => P(m.regions[i].label.x, m.regions[i].label.y), rot && isStackedPortrait(m));
  const { box, tiles } = sc;
  const R = rot ? 10 : CHIP_R;
  const LF0 = rot ? 9.5 : 12.5;
  const mid = (tl: Tile): [number, number] => [tl.x + tl.w / 2, tl.y + tl.h / 2];
  const parts: string[] = [];
  parts.push(mapDefs('kid'));
  parts.push(`<rect x="${box[0]}" y="${box[1]}" width="${box[2]}" height="${box[3]}" class="schem-bg"/>`);
  parts.push(
    SCHEMATIC_BORDERS.map(([a, b]) => {
      const [x1, y1] = mid(tiles[a]), [x2, y2] = mid(tiles[b]);
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="link"/>`;
    }).join(''),
  );
  if (sc.offshore) {
    const o = sc.offshore;
    const [ox, oy] = mid(o);
    parts.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="10" class="offshore tile-off"/>`);
    parts.push(`<g class="cluster" style="transform-origin:${ox}px ${oy}px"><text x="${ox}" y="${oy - 8}" class="offshore-name">${esc(localizeOffshore(m))}</text>`);
    for (let k = 0; k < UNREST_LIMIT; k++) {
      const x = ox + (k - (UNREST_LIMIT - 1) / 2) * 30;
      const y = oy + 16;
      const fa = flashAttrs(ui, `u:${k}`);
      const ping = fa.cls ? `<circle class="ping" cx="${x}" cy="${y}" r="10"/>` : '';
      parts.push(`<g class="unrest-slot ${k < s.unrest ? 'on' : ''} ${fa.cls}" ${fa.style ? `style="${fa.style}"` : ''}>${ping}<circle cx="${x}" cy="${y}" r="10"/><text x="${x}" y="${y + 4}">✕</text></g>`);
    }
    parts.push('</g>');
  }
  let supplyPts: [number, number][];
  if (sc.supply) {
    const sup = sc.supply;
    const [sx, sy] = mid(sup);
    supplyPts = [0, 1, 2].map((f): [number, number] => [sx + (f - 1) * 34, sy + 15]);
    parts.push(renderSupplyTraySvg(ui, s, sx, sy, sup.w, sup.h, supplyPts, true));
  } else {
    supplyPts = portraitSupplyPoints(ui, box);
  }
  const regionOrder = m.regions.map((_, i) => i).sort((a, b) => Number(cl.regions.has(a)) - Number(cl.regions.has(b)));
  const rect = (tl: Tile) => `<rect x="${tl.x}" y="${tl.y}" width="${tl.w}" height="${tl.h}" rx="10"`;
  for (const i of regionOrder) {
    const r = m.regions[i];
    const st = s.regions[i];
    const pickable = cl.regions.has(i);
    const fa = flashAttrs(ui, `r:${i}`);
    const cls = ['region', pickable ? 'clickable' : '', st.marker !== null ? 'closed' : '', i === nextRegion ? 'next' : '', fa.cls].join(' ');
    const a11y = pickable ? ` role="button" tabindex="0" aria-label="${esc(t('Pick {name}', { name: r.name }))}"` : '';
    parts.push(`<g class="${cls}" ${fa.style ? `style="${fa.style}"` : ''} data-act="region" data-n="${i}"${a11y}>${rect(tiles[i])} fill="${fills[i]}"/><title>${esc(r.name)}</title></g>`);
  }
  if (nextRegion >= 0) parts.push(`<g class="next-outline" aria-hidden="true">${rect(tiles[nextRegion])}/></g>`);
  const wrapped = m.regions.map((r) => wrapName(r.name, rot ? 11 : 20));
  const homeByRegion = m.regions.map((r) => m.factions.find((f) => f.home === r.id));
  const LF = Math.min(
    LF0,
    ...m.regions.map((_, i) => {
      const longest = Math.max(...wrapped[i].map((l, k) => l.length + (k === 0 && homeByRegion[i] ? 1.5 : 0)));
      return (tiles[i].w - 10) / (0.66 * longest);
    }),
  );
  m.regions.forEach((_, i) => {
    const tl = tiles[i];
    // The name along the top of the tile (two lines if it's long on a phone), the pieces centered below it.
    const lines = wrapped[i];
    const nameH = lines.length * LF * 1.15;
    const x = tl.x + tl.w / 2;
    const top = tl.y + 6;
    const y = top + nameH + (tl.h - 6 - nameH) / 2;
    const labelCls = isDarkFill(fills[i]) ? 'tlabel light' : 'tlabel';
    const homeFaction = homeByRegion[i];
    const homeDot = homeFaction ? `<tspan class="home-mark" fill="${homeFaction.color}">◆ </tspan>` : '';
    parts.push(`<g class="cluster" style="transform-origin:${x}px ${y}px">`);
    parts.push(
      `<text class="${labelCls}" x="${x}" y="${top + LF}" style="font-size:${LF.toFixed(1)}px">${lines.map((l, k) => `<tspan x="${x}" dy="${k ? LF * 1.15 : 0}">${k === 0 ? homeDot : ''}${esc(l)}</tspan>`).join('')}</text>`,
    );
    const h = 1.05 * R;
    const offs = (present: number[]): [number, number][] => {
      const n = present.length;
      if (!rot) return present.map((_, k) => [(k - (n - 1) / 2) * CHIP_GAP, 0]);
      // Phones: two side by side, three in a triangle.
      return n <= 1 ? [[0, 0]] : n === 2 ? [[-h, 0], [h, 0]] : [[-h, -0.92 * R], [h, -0.92 * R], [0, 0.92 * R]];
    };
    parts.push(regionPieces(ui, cl, i, x, y, offs, R, rot ? R / 13 : 1, picked, rot));
    parts.push('</g>');
  });
  if (ui.activeFx) {
    const centers: [number, number][] = tiles.map((tl) => mid(tl));
    parts.push(renderMoveFxSvg(ui.activeFx, s, centers, R, rot ? R / 13 : 1, performance.now() - ui.activeFx.at, supplyPts));
  }
  const choosing = cl.regions.size > 0 ? 'choosing' : s.end ? 'over' : '';
  return `<svg viewBox="${box.join(' ')}" data-box="${box.join(' ')}" class="map schem ${choosing} ${rot ? 'rot' : ''}" role="group" aria-label="${esc(t('{map} map', { map: localizeMapName(m) }))}">${parts.join('')}</svg>`;
}

/** A region's control marker, or its pieces at `offs(present factions)` from (x, y). */
function regionPieces(ui: UI, cl: Clickables, i: number, x: number, y: number, offs: (present: number[]) => [number, number][], R: number, K: number, picked: Set<string>, sized: boolean): string {
  const s = ui.state!;
  const m = s.map;
  const r = m.regions[i];
  const st = s.regions[i];
  const fs = (px: number) => (sized ? ` style="font-size:${(px * K).toFixed(1)}px"` : '');
  const parts: string[] = [];
  const mf = flashAttrs(ui, `m:${i}`);
  const mStyle = mf.style ? ` style="${mf.style}"` : '';
  if (st.marker === 'unrest') {
    parts.push(
      `<g class="marker unrest ${mf.cls}"${mStyle}>` +
        `<circle class="chip-drop" cx="${x}" cy="${y + 1.8 * K}" r="${15 * K}"/>` +
        `<circle class="unrest-seal" cx="${x}" cy="${y}" r="${15 * K}"/>` +
        `<circle class="unrest-ring" cx="${x}" cy="${y}" r="${12 * K}"/>` +
        `<text x="${x}" y="${y + 5 * K}"${fs(15)}>✕</text></g>`,
    );
  } else if (st.marker !== null) {
    const fd = m.factions[st.marker];
    const banner = (dy: number) => `M${x - 12 * K},${y - 14 * K + dy} h${24 * K} v${21 * K} l${-12 * K},${8 * K} l${-12 * K},${-8 * K} z`;
    const inner = `M${x - 9.5 * K},${y - 11.5 * K} h${19 * K} v${16.8 * K} l${-9.5 * K},${6.2 * K} l${-9.5 * K},${-6.2 * K} z`;
    // Small 3-point crown emblem centered on the banner.
    const cr = `M${x - 6 * K},${y + 3 * K} L${x - 7 * K},${y - 4 * K} L${x - 3 * K},${y - 1 * K} L${x},${y - 6.5 * K} L${x + 3 * K},${y - 1 * K} L${x + 7 * K},${y - 4 * K} L${x + 6 * K},${y + 3 * K} Z`;
    parts.push(
      `<g class="marker ${mf.cls}"${mStyle}>` +
        `<path d="${banner(2 * K)}" class="chip-drop"/>` +
        `<path d="${banner(0)}" fill="${fd.color}" stroke="#1d1d1d" stroke-width="1.6" stroke-linejoin="round"/>` +
        `<path d="${banner(0)}" fill="url(#kid-chip-sheen)" class="chip-sheen"/>` +
        `<path d="${inner}" fill="none" stroke="${fd.ink}" stroke-opacity="0.38" stroke-width="1" stroke-linejoin="round"/>` +
        `<path d="${cr}" fill="${fd.ink}" fill-opacity="0.9"/>` +
        `<title>${esc(t('{faction} control', { faction: localizeFaction(s, st.marker) }))}</title></g>`,
    );
  } else {
    const present = [0, 1, 2].filter((f) => st.followers[f] + stagedGatherDelta(ui, i, f) > 0);
    const at = offs(present);
    present.forEach((f, k) => {
      const staged = stagedGatherDelta(ui, i, f);
      const n = st.followers[f] + staged;
      const [dx, dy] = at[k];
      const cx = x + dx;
      const cy = y + dy;
      const fd = m.factions[f];
      const key = `${i}:${f}`;
      const isClickable = cl.chips.has(key);
      const fa = flashAttrs(ui, `c:${i}:${f}`);
      const ccls = ['chip', isClickable ? 'clickable' : '', picked.has(key) ? 'picked' : '', staged ? 'staged' : '', fa.cls].filter(Boolean).join(' ');
      const desc = t('{n} {faction} in {region}', { n, faction: localizeFaction(s, f), region: r.name });
      const a11y = isClickable ? ` role="button" tabindex="0" aria-label="${esc(t('Pick {name}', { name: desc }))}"` : '';
      const hitRing = isClickable ? `<circle class="chip-hit" cx="${cx}" cy="${cy}" r="${(R * 1.35).toFixed(1)}" fill="transparent"/>` : '';
      const ping = fa.cls ? `<circle class="ping" cx="${cx}" cy="${cy}" r="${R}"/>` : '';
      const badge = staged
        ? `<g class="staged-badge" aria-hidden="true"><circle cx="${(cx + 0.72 * R).toFixed(1)}" cy="${(cy - 0.72 * R).toFixed(1)}" r="${(7.2 * K).toFixed(1)}"/><text x="${(cx + 0.72 * R).toFixed(1)}" y="${(cy - 0.72 * R + 3.1 * K).toFixed(1)}"${fs(9.5)}>+1</text></g>`
        : '';
      parts.push(
        `<g class="${ccls}" ${fa.style ? `style="${fa.style}"` : ''} data-act="chip" data-n="${i}" data-f="${f}"${a11y}>${hitRing}${ping}` +
          `<circle class="chip-drop" cx="${cx}" cy="${cy + 1.4 * K}" r="${R}"/>` +
          `<circle class="chip-base" cx="${cx}" cy="${cy}" r="${R}" fill="${fd.color}"/>` +
          `<circle class="chip-sheen" cx="${cx}" cy="${cy}" r="${(R - 0.6).toFixed(2)}" fill="url(#kid-chip-sheen)"/>` +
          `<text x="${cx}" y="${cy + 4.5 * K}" fill="${fd.ink}"${fs(15)}>${n}</text>${badge}<title>${esc(desc)}</title></g>`,
      );
    });
  }
  return parts.join('');
}

/**
 * Places each region's name on the turned board. A name should read as belonging to its own pieces: it goes where it
 * is closer to them than to any other region's pieces, inside its own region where it can, and never over another
 * name or (if avoidable) another region's pieces. The most boxed-in regions pick their spot first.
 */
function placeRotatedLabels(m: MapDef, pieces: ReturnType<typeof layoutPieces>, box: number[], P: (x: number, y: number) => [number, number]) {
  type Box = PieceBox;
  const hit = boxesHit;
  const pieceBox = pieces.map((p) => p.box);
  const baseLF = rotSizes().LF;
  const homes = new Set(m.factions.map((f) => f.home));
  const botLimit = box[1] + box[3] - 32 / rotScale;
  const inside = (b: Box) => b.x0 >= box[0] && b.x1 <= box[0] + box[2] && b.y0 >= box[1] && b.y1 <= botLimit;
  const inRegion = regionTester(m, P);
  // Distances are measured to the round pieces themselves, so a name can tuck in beside a cluster's corner.
  const R = rotSizes().R;
  const chips = pieces.map((q) => q.offs.map((o): [number, number] => [q.c[0] + o[0], q.c[1] + o[1]]));
  const chipGap = (b: Box, j: number) =>
    Math.min(...chips[j].map(([x, y]) => Math.hypot(Math.max(0, b.x0 - x, x - b.x1), Math.max(0, b.y0 - y, y - b.y1)) - R));

  const trySize = (size: number, allowPieceOverlap: boolean) => {
    type Cand = { x: number; y: number; b: Box; cost: number; clear?: boolean };
    const candidates = (i: number, placed: Box[]): Cand[] => {
      const r = m.regions[i];
      const pb = pieceBox[i];
      const cx = (pb.x0 + pb.x1) / 2;
      const chars = r.name.length + (homes.has(r.id) ? 1.5 : 0);
      const w = chars * size * 0.56 + size * 0.65;
      const label = (x: number, y: number): Box => ({ x0: x - w / 2, x1: x + w / 2, y0: y - size * 1.05, y1: y + size * 0.35 });
      const clampX = (x: number) => Math.min(Math.max(x, box[0] + w / 2 + 4), box[0] + box[2] - w / 2 - 4);
      const spots: [number, number, number][] = []; // x, y, preference cost
      const xs = [0, -0.12, 0.12, -0.25, 0.25, -0.37, 0.37, -0.5, 0.5].map((k) => clampX(cx + k * w));
      const rows = [[pb.y0 - size * 0.42, 0], [pb.y0 - size * 0.75, 0.1], [pb.y0 - size * 1.1, 0.2], [pb.y1 + size * 1.15, 0.3], [pb.y1 + size * 1.5, 0.4], [pb.y1 + size * 1.85, 0.5]] as const;
      for (const [y, pref] of rows) for (const x of xs) spots.push([x, y, pref + Math.abs(x - cx) / w]);
      const midY = (pb.y0 + pb.y1) / 2 + size * 0.35;
      for (const y of [midY, pb.y0 + size * 0.75, pb.y1 - size * 0.05]) spots.push([pb.x1 + 3 + w / 2, y, 0.6], [pb.x0 - 3 - w / 2, y, 0.6]);
      const out: Cand[] = [];
      for (const [x, y, pref] of spots) {
        const b = label(x, y);
        if (!inside(b) || placed.some((p) => hit(p, b))) continue;
        if (!allowPieceOverlap && chips.some((_, j) => chipGap(b, j) < (j === i ? 0 : 1))) continue;
        const dOwn = chipGap(b, i);
        const dOther = Math.min(...chips.map((_, j) => (j === i ? Infinity : chipGap(b, j))));
        // How much of the name lies over a neighboring region (water matters less), sampled at its middle and
        // toward each end.
        const my = (b.y0 + b.y1) / 2;
        const owner = (px: number) => m.regions.findIndex((_, j) => inRegion(j, px, my));
        const owners = [0.5, 0.2, 0.8, 0.05, 0.95].map((f) => owner(b.x0 + f * (b.x1 - b.x0)));
        const outside = owners.reduce((n, o) => n + (o === i ? 0 : o < 0 ? 0.3 : 1), 0) / 5;
        // Closer to a neighbor's pieces than its own reads as the neighbor's name, so that costs most of all.
        const cost = dOwn + 4 * Math.max(0, dOwn - dOther + size * 0.6) + (dOther < dOwn + size * 0.2 ? size * 6 : 0) + outside * size * 3 + pref * size;
        // Clear: right beside its own pieces, nearer them than any neighbor's, and not centered over a neighbor.
        out.push({ x, y, b, cost, clear: dOwn <= size * 0.6 && dOther >= dOwn + size * 0.2 && (owners[0] === i || owners[0] < 0) });
      }
      return out;
    };
    const placed: Box[] = [];
    let unclear = 0;
    const out: { x: number; y: number; size: number }[] & { unclear?: number } = new Array(m.regions.length);
    const todo = new Set(m.regions.map((_, i) => i));
    while (todo.size) {
      let pick = -1, picks: Cand[] = [];
      for (const i of todo) {
        const c = candidates(i, placed);
        // Fewest clear spots first (spots nearer its own pieces than any neighbor's), so a crowded region isn't
        // left with only a spot beside someone else's pieces.
        const clear = (cs: Cand[]) => cs.filter((x) => x.clear).length * 100 + cs.length;
        if (pick < 0 || clear(c) < clear(picks)) [pick, picks] = [i, c];
      }
      todo.delete(pick);
      if (!picks.some((c) => c.clear)) unclear++;
      let best = picks.sort((a, b) => a.cost - b.cost)[0];
      if (!best) {
        if (!allowPieceOverlap) return null;
        const pb = pieceBox[pick];
        const x = Math.min(Math.max((pb.x0 + pb.x1) / 2, box[0] + 4), box[0] + box[2] - 4);
        const y = Math.min(Math.max(pb.y0 - size * 0.42, box[1] + size * 1.1), botLimit - size * 0.4);
        best = { x, y, b: { x0: x, x1: x, y0: y, y1: y }, cost: 0 };
      }
      placed.push(best.b);
      out[pick] = { x: best.x, y: best.y, size };
    }
    out.unclear = unclear;
    return out;
  };

  // A smaller name that clearly belongs to its region beats a full-size one beside a neighbor's pieces: use the
  // largest size that leaves the fewest names without a clear spot.
  let pick: ReturnType<typeof trySize> = null;
  for (const size of [baseLF, baseLF * 0.9, baseLF * 0.82, baseLF * 0.75]) {
    const res = trySize(size, false);
    if (res && (!pick || res.unclear! < pick.unclear!)) pick = res;
    if (pick?.unclear === 0) break;
  }
  if (pick) return pick;
  return trySize(baseLF * 0.78, true)!;
}

function renderEnd(ui: UI): string {
  const s = ui.state!;
  const end = s.end!;
  const w = end.winners;
  const seat = viewerSeat(ui);
  const soloMe = !isPassAndPlay(s) && seat !== null;
  const names = w.map((i) => (soloMe && i === seat ? t('You') : displayName(s.players[i].name)));
  const title =
    w.length > 1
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
  const explanation = formatEndExplanation(s);
  // Only the headline is a live region: the rest re-renders while scrubbing the replay and shouldn't be announced.
  return `<section class="result">
    <div class="faction-hairline result-hairline" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="result-head" role="status">${crownCrestSvg(28)}<h2>${esc(title)}</h2></div>
    ${explanation.map((l) => `<p>${esc(l)}</p>`).join('')}
    ${ui.timeline.length > 1 ? renderWinGraph(ui.timeline, cursor, esc) : ''}
    ${actions}
  </section>`;
}

