import {
  applyMove,
  cardLabel,
  createGame,
  crowningResult,
  factionName,
  invasionResult,
  movesForCard,
  nextSlot,
  passesToDecide,
  projectedControl,
  regionName,
  summonMoves,
  total,
  UNREST_LIMIT,
} from '../engine/game';
import type { BotLevel, Card, GameState, MapDef, Move, Pick } from '../engine/types';
import { BOT_LEVELS } from '../bots/bots';
import { MAPS } from '../maps';
import { applyZoom, initZoom, resetZoom } from './zoom';
import { layoutSchematic, SCHEMATIC_BORDERS, wrapName, type Tile } from './schematic';
import { courtLeads, type Lead } from './leads';
import { PALETTES, paletteById, regionColors, type Palette } from '../maps/palettes';
import { TERMS } from '../terms';
import { mapDefs, pickCompassCorner, renderCoastBathymetry, renderCompassRose } from './cartography';
import { parseSetupUrl, stripSetupUrl, THEMES, type Setup, type Theme } from './setupUrl';
import { cueForTransition, playCue } from './sound';

const HUMAN = 0;
const SAVE_KEY = 'kid.save.v1';
const SETUP_KEY = 'kid.setup.v1';
const BOT_DELAY_MS = 650;

type Sel =
  | { kind: 'rally'; card: number }
  | { kind: 'gather'; card: number; regions: (number | null)[] }
  | { kind: 'bargain'; card: number; slots: number[] }
  | { kind: 'shift'; card: number; a: Pick | null }
  | { kind: 'scheme'; card: number; a: Pick | null; region: number | null; b: number[] };

interface UI {
  root: HTMLElement;
  state: GameState | null;
  sel: Sel | null;
  setup: Setup;
  thinking: boolean;
  requestId: number;
  worker: Worker;
  history: GameState[];
  /** The settings dialog is showing (setup screen or in a game). */
  showSettings?: boolean;
  /** In a game: the "leave this game?" dialog is showing. */
  confirmLeave?: boolean;
  /** In a game: the rules are showing. */
  showRules?: boolean;
  /** Recently changed pieces (see noteChanges) and when they changed. */
  flash: Map<string, number>;
  /** Log lines before this index were there at (or before) your last move. */
  logSeen: number;
  /** Phones: the whole log is showing instead of just the latest moves. */
  logOpen?: boolean;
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

function save(ui: UI) {
  try {
    if (ui.state) localStorage.setItem(SAVE_KEY, JSON.stringify({ ...ui.state, map: ui.state.map.id }));
    else localStorage.removeItem(SAVE_KEY);
    localStorage.setItem(SETUP_KEY, JSON.stringify(ui.setup));
  } catch {
    /* storage unavailable */
  }
}

function load(): { state: GameState | null; setup: Setup | null } {
  try {
    const setup = JSON.parse(localStorage.getItem(SETUP_KEY) ?? 'null') as Setup | null;
    const raw = JSON.parse(localStorage.getItem(SAVE_KEY) ?? 'null');
    if (!raw) return { state: null, setup };
    const map = MAPS.find((m) => m.id === raw.map);
    if (!map) return { state: null, setup };
    for (const p of raw.players) if (p.emptiedSeq === null) p.emptiedSeq = Infinity;
    if (raw.end && !raw.end.winners) raw.end.winners = [raw.end.winner];
    return { state: { ...raw, map } as GameState, setup };
  } catch {
    return { state: null, setup: null };
  }
}

// ---------------------------------------------------------------- theme

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

/** Sets data-theme on <html> to the theme actually in effect (index.html does the same before first paint). */
function applyTheme(theme: Theme | undefined) {
  const dark = theme === 'dark' || (theme !== 'light' && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#12181c' : '#fbf8f1');
}

// ---------------------------------------------------------------- app

export function startApp(root: HTMLElement) {
  const saved = load();
  const fromUrl = parseSetupUrl(location.hash, location.search);
  const baseSetup: Setup = saved.setup ?? { mapId: MAPS[0].id, name: 'You', bots: ['normal'] };
  const ui: UI = {
    root,
    state: fromUrl ? null : saved.state,
    sel: null,
    setup: fromUrl ? { ...baseSetup, ...fromUrl } : baseSetup,
    thinking: false,
    requestId: 0,
    worker: new Worker(new URL('../bots/worker.ts', import.meta.url), { type: 'module' }),
    history: [],
    flash: new Map(),
    logSeen: fromUrl ? 0 : saved.state?.log.length ?? 0,
  };
  ui.worker.onmessage = (e: MessageEvent<{ id: number; move: Move }>) => {
    if (e.data.id !== ui.requestId || !ui.state) return;
    ui.thinking = false;
    commit(ui, e.data.move);
  };
  applyTheme(ui.setup.theme);
  darkQuery.addEventListener('change', () => applyTheme(ui.setup.theme));
  window.addEventListener('hashchange', () => {
    const next = parseSetupUrl(location.hash);
    if (!next) return;
    ui.setup = { ...ui.setup, ...next };
    ui.state = null;
    ui.sel = null;
    ui.confirmLeave = false;
    ui.showRules = false;
    ui.requestId++;
    ui.thinking = false;
    applyTheme(ui.setup.theme);
    render(ui);
  });
  initZoom(root);
  root.addEventListener('click', (e) => onClick(ui, e));
  root.addEventListener('input', (e) => onChange(ui, e));
  root.addEventListener('change', (e) => onChange(ui, e));
  root.addEventListener('keydown', (e) => onKey(ui, e));
  PORTRAIT.addEventListener('change', () => {
    if (!PORTRAIT.matches) ui.logOpen = false;
    render(ui);
  });
  window.addEventListener('resize', () => fitBoard(ui.root) && render(ui));
  initLongPress(root);
  render(ui);
  maybeBot(ui);
}

function newGame(ui: UI) {
  const map = MAPS.find((m) => m.id === ui.setup.mapId) ?? MAPS[0];
  const players = [
    { name: ui.setup.name.trim() || 'You', bot: null },
    ...ui.setup.bots.map((b, i) => ({
      name: (ui.setup.botNames?.[i] ?? '').trim() || `Bot ${i + 1} (${BOT_LEVELS.find((l) => l.id === b)!.label})`,
      bot: b,
    })),
  ];
  ui.state = createGame(map, { players });
  ui.sel = null;
  ui.history = [];
  ui.flash.clear();
  ui.logSeen = 0;
  ui.logOpen = false;
  ui.requestId++;
  ui.thinking = false;
  resetZoom(ui.root);
  try {
    const clean = stripSetupUrl(location.pathname, location.search, location.hash);
    if (clean !== location.pathname + location.search + location.hash) history.replaceState(null, '', clean);
  } catch {
    /* history API unavailable */
  }
  save(ui);
  render(ui);
  maybeBot(ui);
}

function commit(ui: UI, move: Move) {
  if (!ui.state) return;
  const before = ui.state;
  const byHuman = before.current === HUMAN;
  if (byHuman && move.kind !== 'summon') ui.history.push(before);
  ui.state = applyMove(before, move);
  playCue(cueForTransition(before, ui.state, move, HUMAN), ui.setup.sound !== false);
  noteChanges(ui, before, ui.state, byHuman);
  // Everything up to and including your own move counts as seen; bot moves after it show as new.
  if (byHuman) ui.logSeen = ui.state.log.length;
  ui.sel = null;
  save(ui);
  render(ui);
  maybeBot(ui);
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

function maybeBot(ui: UI) {
  const s = ui.state;
  if (!s || s.end || s.current === HUMAN || ui.thinking) return;
  const level = s.players[s.current].bot;
  if (!level) return;
  ui.thinking = true;
  const id = ++ui.requestId;
  render(ui);
  setTimeout(() => {
    if (id !== ui.requestId) return;
    ui.worker.postMessage({ id, state: s, level });
  }, BOT_DELAY_MS);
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
  choices?: { label: string; act: string; n: number }[];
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
  if (s.current !== HUMAN) {
    c.prompt = `${s.players[s.current].name} is thinking…`;
    return c;
  }
  if (s.phase === 'summon') {
    for (const m of summonMoves(s)) if (m.kind === 'summon' && m.pick) c.chips.add(chipKey(m.pick));
    c.prompt = `Pick any ${TERMS.follower} on the board to join your ${TERMS.court}.`;
    return c;
  }
  const sel = ui.sel;
  if (!sel) {
    c.prompt = s.players[HUMAN].hand.length ? 'Your turn: play a card or pass.' : 'You have no cards left, so you can only pass.';
    return c;
  }
  const cand = movesForCard(s, sel.card);
  const only = cand.length === 1 ? cand[0] : null;
  const noEffect =
    only &&
    ((only.kind === 'rally' && only.region === null) ||
      (only.kind === 'bargain' && !only.slots) ||
      (only.kind === 'shift' && !only.a) ||
      (only.kind === 'scheme' && !only.a) ||
      (only.kind === 'gather' && only.regions.every((r) => r === null)));
  if (noEffect) {
    c.prompt = 'This card has no legal target right now. You can still play it (and still take a follower).';
    c.confirm = { label: 'Play with no effect', move: only };
    return c;
  }
  switch (sel.kind) {
    case 'rally': {
      for (const m of cand) if (m.kind === 'rally' && m.region !== null) c.regions.add(m.region);
      c.prompt = 'Pick a highlighted region for the 2 new followers.';
      break;
    }
    case 'gather': {
      const f = sel.regions.length;
      for (const m of cand) if (m.kind === 'gather' && m.regions[f] !== null) c.regions.add(m.regions[f]!);
      c.prompt = `Pick a region for the ${factionName(s, f)} follower.`;
      break;
    }
    case 'bargain': {
      if (sel.slots.length < 2) {
        for (const m of cand) if (m.kind === 'bargain' && m.slots) m.slots.forEach((x) => !sel.slots.includes(x) && c.slots.add(x));
        // Clicking the already-picked region un-picks it.
        sel.slots.forEach((x) => c.slots.add(x));
        c.prompt = sel.slots.length ? 'Pick the second region to swap with.' : 'Pick two upcoming regions in the order bar to swap.';
      } else {
        // The order bar now previews the swap, so each slot shows the region that will end up there.
        const shown = shownOrder(ui);
        sel.slots.forEach((x) => c.slots.add(x));
        c.choices = [...sel.slots]
          .sort((a, b) => a - b)
          .map((x) => ({ label: `${TERMS.seal[0].toUpperCase()}${TERMS.seal.slice(1)} ${regionName(s, shown[x])} (#${x + 1})`, act: 'slot', n: x }));
        c.prompt = `Swap previewed above. Pick which region to ${TERMS.seal} (it can’t be swapped again).`;
      }
      break;
    }
    case 'shift': {
      for (const m of cand) {
        if (m.kind !== 'shift' || !m.a || !m.b) continue;
        if (!sel.a) c.chips.add(chipKey(m.a)), c.chips.add(chipKey(m.b));
        else if (samePick(m.a, sel.a)) c.chips.add(chipKey(m.b));
        else if (samePick(m.b, sel.a)) c.chips.add(chipKey(m.a));
      }
      c.prompt = sel.a ? 'Pick a follower in another region to swap with.' : 'Pick the first follower to swap.';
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
        ? 'Pick the single follower to swap away.'
        : sel.b.length
          ? 'Pick the second follower from that region.'
          : 'Pick a follower in a bordering region (you’ll take two if it has two or more).';
      break;
    }
  }
  return c;
}

function cardStart(ui: UI, card: number) {
  const c = ui.state!.players[HUMAN].hand[card];
  switch (c.kind) {
    case 'rally':
      ui.sel = { kind: 'rally', card };
      break;
    case 'gather':
      ui.sel = { kind: 'gather', card, regions: [] };
      advanceGather(ui);
      return;
    case 'bargain':
      ui.sel = { kind: 'bargain', card, slots: [] };
      break;
    case 'shift':
      ui.sel = { kind: 'shift', card, a: null };
      break;
    case 'scheme':
      ui.sel = { kind: 'scheme', card, a: null, region: null, b: [] };
      break;
  }
  render(ui);
}

/** Skips factions that can't be placed, and commits once all three are decided. */
function advanceGather(ui: UI) {
  const s = ui.state!;
  const sel = ui.sel as Extract<Sel, { kind: 'gather' }>;
  const cand = movesForCard(s, sel.card);
  while (sel.regions.length < 3) {
    const f = sel.regions.length;
    if (cand.some((m) => m.kind === 'gather' && m.regions[f] !== null)) break;
    sel.regions.push(null);
  }
  if (sel.regions.length === 3) {
    commit(ui, { kind: 'gather', card: sel.card, regions: sel.regions });
    return;
  }
  render(ui);
}

function onRegion(ui: UI, r: number) {
  const sel = ui.sel;
  if (!sel) return;
  if (sel.kind === 'rally') commit(ui, { kind: 'rally', card: sel.card, region: r });
  else if (sel.kind === 'gather') {
    sel.regions.push(r);
    advanceGather(ui);
  }
}

function onChip(ui: UI, pick: Pick) {
  const s = ui.state!;
  if (s.phase === 'summon') return commit(ui, { kind: 'summon', pick });
  const sel = ui.sel;
  if (!sel) return;
  if (sel.kind === 'shift') {
    if (!sel.a) {
      sel.a = pick;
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
    render(ui);
  }
}

function onSlot(ui: UI, slot: number) {
  const sel = ui.sel;
  if (!sel || sel.kind !== 'bargain') return;
  if (sel.slots.length < 2) {
    if (sel.slots.includes(slot)) sel.slots = sel.slots.filter((x) => x !== slot);
    else sel.slots.push(slot);
    render(ui);
  } else {
    // The order bar shows the swap applied, so the clicked slot is the position to seal.
    const [a, b] = sel.slots;
    commit(ui, { kind: 'bargain', card: sel.card, slots: a < b ? [a, b] : [b, a], seal: slot });
  }
}

function onClick(ui: UI, e: Event) {
  const t = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
  if (!t) return;
  const act = t.dataset.act!;
  const n = Number(t.dataset.n);
  const s = ui.state;
  if (act === 'start') return newGame(ui);
  const v = t.dataset.v ?? '';
  if (act === 'set-map' || act === 'set-bot' || act === 'set-palette' || act === 'set-theme' || act === 'set-hints' || act === 'set-schematic' || act === 'set-sound') {
    if (act === 'set-map') ui.setup.mapId = v;
    if (act === 'set-bot') ui.setup.bots[n] = v as BotLevel;
    if (act === 'set-palette') ui.setup.palette = v;
    if (act === 'set-hints') ui.setup.hints = v === 'on';
    if (act === 'set-schematic') ui.setup.schematic = v === 'on';
    if (act === 'set-sound') {
      ui.setup.sound = v === 'on';
      if (ui.setup.sound) playCue('piece', true);
    }
    if (act === 'set-theme') {
      ui.setup.theme = v as Theme;
      applyTheme(ui.setup.theme);
    }
    save(ui);
    render(ui);
    // Keep keyboard focus on the control that was just used.
    (ui.root.querySelector(`[data-act="${act}"][data-n="${n}"][data-v="${CSS.escape(v)}"]`) as HTMLElement | null)?.focus();
    return;
  }
  if (act === 'settings') {
    ui.showSettings = true;
    render(ui);
    (ui.root.querySelector('.settings-modal [role="radio"][aria-checked="true"]') as HTMLElement | null)?.focus();
    return;
  }
  if (act === 'settings-close' || (act === 'backdrop' && e.target === t && ui.showSettings)) {
    ui.showSettings = false;
    render(ui);
    (ui.root.querySelector('[data-act="settings"]') as HTMLElement | null)?.focus();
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
    render(ui);
    (ui.root.querySelector('[data-act="rules-close"]') as HTMLElement | null)?.focus();
    return;
  }
  if (act === 'leave-no' || act === 'rules-close' || (act === 'backdrop' && e.target === t)) {
    ui.confirmLeave = false;
    ui.showRules = false;
    return render(ui);
  }
  if (act === 'menu' || act === 'leave-yes') {
    ui.confirmLeave = false;
    ui.logOpen = false;
    ui.state = null;
    ui.requestId++;
    ui.thinking = false;
    save(ui);
    return render(ui);
  }
  if (act === 'add-bot' && ui.setup.bots.length < 2) ui.setup.bots.push('normal');
  if (act === 'remove-bot' && ui.setup.bots.length > 1) ui.setup.bots.pop();
  if (act === 'add-bot' || act === 'remove-bot') {
    save(ui);
    return render(ui);
  }
  if (act === 'log' && PORTRAIT.matches) {
    ui.logOpen = !ui.logOpen;
    return render(ui);
  }
  if (!s || s.end) return;
  if (act === 'undo') {
    const prev = ui.history.pop();
    if (prev) {
      ui.state = prev;
      ui.sel = null;
      ui.flash.clear();
      ui.logSeen = prev.log.length;
      ui.requestId++;
      ui.thinking = false;
      save(ui);
      render(ui);
    }
    return;
  }
  if (s.current !== HUMAN) return;
  const cl = clickables(ui);
  switch (act) {
    case 'card':
      if (s.phase === 'act') cardStart(ui, n);
      break;
    case 'cancel':
      ui.sel = null;
      render(ui);
      break;
    case 'pass':
      if (s.phase === 'act') commit(ui, { kind: 'pass' });
      break;
    case 'confirm':
      if (cl.confirm) commit(ui, cl.confirm.move);
      break;
    case 'region':
      if (cl.regions.has(n)) onRegion(ui, n);
      break;
    case 'chip': {
      const pick = { region: n, faction: Number(t.dataset.f) };
      if (cl.chips.has(chipKey(pick))) onChip(ui, pick);
      break;
    }
    case 'slot':
      if (cl.slots.has(n)) onSlot(ui, n);
      else if (cl.regions.has(s.order[n].region)) onRegion(ui, s.order[n].region);
      break;
  }
}

function onKey(ui: UI, e: KeyboardEvent) {
  if (e.key === 'Escape' && ui.showSettings) {
    ui.showSettings = false;
    render(ui);
    (ui.root.querySelector('[data-act="settings"]') as HTMLElement | null)?.focus();
    return;
  }
  if (e.key === 'Escape' && (ui.confirmLeave || ui.showRules || ui.logOpen)) {
    ui.confirmLeave = false;
    ui.showRules = false;
    ui.logOpen = false;
    return render(ui);
  }
  const t = e.target as HTMLElement;
  // Map regions and chips are SVG groups with role="button": make Enter and Space click them.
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
  radios[(radios.indexOf(t) + step + radios.length) % radios.length]?.click();
}

function onChange(ui: UI, e: Event) {
  const t = e.target as HTMLInputElement | HTMLSelectElement;
  if (t.name === 'name') ui.setup.name = t.value;
  if (t.name === 'bot-name') {
    const i = Number(t.dataset.n);
    ui.setup.botNames = [...(ui.setup.botNames ?? [])];
    ui.setup.botNames[i] = t.value;
  }
  save(ui);
}

// ---------------------------------------------------------------- rendering

function render(ui: UI, refit = true) {
  const now = performance.now();
  for (const [k, t] of ui.flash) if (now - t > FLASH_MS) ui.flash.delete(k);
  const activeMap = ui.state?.map ?? MAPS.find((m) => m.id === ui.setup.mapId) ?? MAPS[0];
  document.title = TERMS.title(activeMap.name);
  // Re-rendering replaces the DOM, so remember which control had focus and put it back.
  const prev = document.activeElement as HTMLElement | null;
  const hadFocus = prev && ui.root.contains(prev) && prev.dataset?.act ? { act: prev.dataset.act, n: prev.dataset.n, f: prev.dataset.f, v: prev.dataset.v, inMap: !!prev.closest('.map') } : null;
  ui.root.innerHTML = (ui.state ? renderGame(ui) : renderSetup(ui)) + (ui.showSettings ? renderSettings(ui) : '');
  // If the board came out at a different scale than its pieces were sized for, draw it once more.
  if (fitBoard(ui.root) && refit) return render(ui, false);
  applyZoom(ui.root);
  decorateLabels(ui.root);
  const log = ui.root.querySelector('.log');
  if (log) log.scrollTop = log.scrollHeight;
  if (hadFocus && !ui.confirmLeave && !ui.showRules) {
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
}

function renderSetup(ui: UI): string {
  const st = ui.setup;
  const map = MAPS.find((m) => m.id === st.mapId) ?? MAPS[0];
  return `
  <main class="setup">
    <div class="setup-head"><h1>${esc(TERMS.title(map.name))}</h1>${settingsButton()}</div>
    <p class="lede">A game of shifting loyalties for one human and some bots. Win the favor of whichever faction ends up on top, or hold a balanced ${TERMS.court} if the land falls into chaos.</p>
    <label>Your name <input name="name" value="${esc(st.name)}" maxlength="20"></label>
    <div class="field"><span>Map</span>${seg('Map', 'set-map', 0, MAPS.map((m) => ({ id: m.id, label: m.name })), map.id, MAPS.length > 3 ? 'map-grid' : '')}</div>
    <fieldset><legend>Opponents</legend>
      ${st.bots
        .map(
          (b, i) => `<div class="field"><span>Bot ${i + 1}</span><div class="bot-row"><input name="bot-name" data-n="${i}" value="${esc(st.botNames?.[i] ?? '')}" placeholder="Bot ${i + 1}" maxlength="20" aria-label="Bot ${i + 1} name">${seg(`Bot ${i + 1} level`, 'set-bot', i, BOT_LEVELS, b)}</div></div>`,
        )
        .join('')}
      <div class="row">
        ${st.bots.length < 2 ? '<button data-act="add-bot" class="ghost">+ Add a bot</button>' : ''}
        ${st.bots.length > 1 ? '<button data-act="remove-bot" class="ghost">− Remove a bot</button>' : ''}
      </div>
    </fieldset>
    <button data-act="start" class="primary">Start game</button>
    <details class="rules"><summary>How to play</summary>${rulesHtml(MAPS.find((m) => m.id === st.mapId) ?? MAPS[0])}</details>
  </main>`;
}

const GEAR = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M10.3 2h3.4l.5 2.6a8 8 0 0 1 1.9 1.1l2.5-.9 1.7 2.9-2 1.7a8 8 0 0 1 0 2.2l2 1.7-1.7 2.9-2.5-.9a8 8 0 0 1-1.9 1.1l-.5 2.6h-3.4l-.5-2.6a8 8 0 0 1-1.9-1.1l-2.5.9-1.7-2.9 2-1.7a8 8 0 0 1 0-2.2l-2-1.7 1.7-2.9 2.5.9a8 8 0 0 1 1.9-1.1zM12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8z"/></svg>`;

const icon = (d: string) => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" class="ico"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="${d}"/></svg>`;
const ICONS = {
  undo: icon('M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11'),
  help: icon('M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.6-3 4.5M12 18.2v.1M12 2.8a9.2 9.2 0 1 0 0 18.4 9.2 9.2 0 0 0 0-18.4z'),
  newGame: icon('M12 5v14M5 12h14'),
};

const settingsButton = () => `<button data-act="settings" class="ghost icon-btn" title="Settings" aria-label="Settings">${GEAR}</button>`;

/** Settings dialog: theme and map colors. Reachable from the setup screen and during a game. */
function renderSettings(ui: UI): string {
  const map = ui.state?.map ?? MAPS.find((m) => m.id === ui.setup.mapId) ?? MAPS[0];
  const current = paletteById(ui.setup.palette).id;
  const strip = (p: Palette) => `<span class="pal-strip">${regionColors(map, p).map((c) => `<i style="background:${c}"></i>`).join('')}</span>`;
  return `<div class="overlay" data-act="backdrop"><div class="end settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-t">
    <div class="rules-head"><h2 id="settings-t">Settings</h2><button data-act="settings-close" class="ghost" aria-label="Close settings">✕</button></div>
    <div class="field"><span>Theme</span>${seg('Theme', 'set-theme', 0, THEMES, ui.setup.theme ?? 'system')}</div>
    <div class="field" title="Show who leads each upcoming region and who would win if the game ended now"><span>Hints</span>${seg('Hints', 'set-hints', 0, [{ id: 'off', label: 'Off' }, { id: 'on', label: 'On' }], ui.setup.hints ? 'on' : 'off')}</div>
    <div class="field" title="Draw every region as an equal tile, with lines for borders"><span>Schematic</span>${seg('Schematic', 'set-schematic', 0, [{ id: 'off', label: 'Off' }, { id: 'on', label: 'On' }], ui.setup.schematic ? 'on' : 'off')}</div>
    <div class="field" title="Play subtle tabletop sound effects on moves and showdowns"><span>Sound</span>${seg('Sound', 'set-sound', 0, [{ id: 'off', label: 'Off' }, { id: 'on', label: 'On' }], ui.setup.sound === false ? 'off' : 'on')}</div>
    <div class="field"><span>Map colors</span><div class="seg pal-list" role="radiogroup" aria-label="Map colors">${PALETTES.map((p) => {
      const on = p.id === current;
      return `<button type="button" role="radio" aria-checked="${on}" tabindex="${on ? 0 : -1}" class="palette-opt ${on ? 'on' : ''}" data-act="set-palette" data-n="0" data-v="${p.id}"><span class="pal-name">${esc(p.label)}</span> ${strip(p)}</button>`;
    }).join('')}</div></div>
  </div></div>`;
}

function rulesHtml(map: MapDef): string {
  const f = map.factions;
  return `
  <p>${map.regions.length} regions are decided one at a time, in the order shown on the order bar. Three factions compete: ${f
    .map((x) => `<b class="fname fname-${x.id}">${esc(x.name)}</b> (home: ${esc(map.regions.find((r) => r.id === x.home)!.name)})`)
    .join(', ')}.</p>
  <p>On your turn, either <b>play a card</b> and then take any ${TERMS.follower} from the board into your ${TERMS.court}, or <b>pass</b>. Everyone has the same 8 cards and each card is used once.</p>
  <p>When every player passes in a row, the next region in the order is decided: the faction with the most ${TERMS.followers} there takes ${TERMS.control}. A tie (or an empty region) adds an <b>${TERMS.unrest}</b> marker instead. Either way the region's ${TERMS.followers} go back to the supply and the region is closed.</p>
  <p><b>Game end.</b> Once the last region is decided, the faction controlling the most regions is strongest, and whoever has the most of that faction in their ${TERMS.court} wins.</p>
  <p><b>Early end.</b> If ${UNREST_LIMIT} ${TERMS.unrest} markers pile up first, ${esc(map.offshore.name)} invades and the game ends at once: whoever has the most complete sets (one of each faction) in their ${TERMS.court} wins.</p>
  <p><b>Ties.</b></p>
  <ul>
    <li><b>Deciding a region:</b> a tie for the most ${TERMS.followers}, or an empty region, adds ${TERMS.unrest} instead of ${TERMS.control}.</li>
    <li><b>Strongest faction:</b> if two factions control the same number of regions, the one that won a region most recently is stronger.</li>
    <li><b>Winner, last region decided:</b> most of the strongest faction. If tied, most of the second-strongest faction. If still tied, whoever played all their cards first. If still tied, the tied players share the win.</li>
    <li><b>Winner, invasion:</b> most complete sets. If tied, whoever played a card most recently. If still tied, the tied players share the win.</li>
  </ul>
  <p>The colored stripe on a player's panel marks each faction they hold the most of in their ${TERMS.court} (dashed: tied with someone).</p>
  <ul>
    <li><b>${TERMS.cards.rally('X')}</b>: ${TERMS.cardHelp.rally('X')}</li>
    <li><b>${TERMS.cards.gather}</b>: ${TERMS.cardHelp.gather}</li>
    <li><b>${TERMS.cards.bargain}</b>: ${TERMS.cardHelp.bargain}</li>
    <li><b>${TERMS.cards.shift}</b>: ${TERMS.cardHelp.shift}</li>
    <li><b>${TERMS.cards.scheme}</b>: ${TERMS.cardHelp.scheme}</li>
  </ul>
  <p>You can't immediately undo another player's swap with an exact reverse swap.</p>`;
}

function cardShort(s: GameState, c: Card): string {
  return c.kind === 'rally' ? TERMS.cardShort.rally(factionName(s, c.faction!)) : TERMS.cardShort[c.kind];
}

function cardHelp(s: GameState, c: Card): string {
  return c.kind === 'rally' ? TERMS.cardHelp.rally(factionName(s, c.faction!)) : TERMS.cardHelp[c.kind];
}

function factionDot(s: GameState, f: number, n?: number, cls = '', opts: { title?: string; style?: string } = {}): string {
  const fd = s.map.factions[f];
  return `<span class="dot ${cls}" style="--fc:${fd.color};--fi:${fd.ink};${opts.style ?? ''}" title="${esc(opts.title ?? fd.name)}">${n ?? ''}</span>`;
}

/** "Red leads 3–1", "Red and Blue tied at 2", or "Empty". */
function leadText(s: GameState, r: number): string {
  const fc = s.regions[r].followers;
  const ranked = [0, 1, 2].sort((a, b) => fc[b] - fc[a]);
  const [a, b] = ranked;
  if (fc[a] === 0) return 'Empty';
  if (fc[a] === fc[b]) {
    const tied = ranked.filter((f) => fc[f] === fc[a]).map((f) => factionName(s, f));
    return `${tied.slice(0, -1).join(', ')} and ${tied[tied.length - 1]} tied at ${fc[a]}`;
  }
  return `${factionName(s, a)} leads ${fc[a]}–${fc[b]}`;
}

const whoList = (s: GameState, ids: number[]) => {
  const names = ids.map((i) => s.players[i].name);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
};

/** Where things stand: what the next pass decides, regions held, and who would win right now. */
function renderStandings(ui: UI): string {
  const s = ui.state!;
  const slot = nextSlot(s);
  if (slot < 0) return '';
  const r = s.order[slot].region;
  const proj = projectedControl(s, r);
  const outcome =
    proj === 'unrest'
      ? `<span class="unrest-mark">✕</span> ${esc(TERMS.unrest)} (${s.unrest + 1}/${UNREST_LIMIT})${s.unrest + 1 >= UNREST_LIMIT ? ` <b class="warn">${esc(s.map.offshore.name)} invades!</b>` : ''}`
      : `${factionDot(s, proj, undefined, 'small')}${esc(factionName(s, proj))} ${TERMS.control}${s.order.filter((o) => !o.resolved).length === 1 ? ' <b class="warn">Game ends.</b>' : ''}`;
  const left = passesToDecide(s);
  const pips = s.players.map((_, i) => `<i class="${i < s.consecutivePasses ? 'on' : ''}"></i>`).join('');
  const passLine = left === 1 ? 'One more pass decides it.' : `${left} passes in a row decide it.`;

  const held = [0, 1, 2].map((f) => s.showdowns.filter((sd) => sd.winner === f).length);
  const anyHeld = held.some((n) => n > 0);
  const me = (ids: number[]) => (ids.includes(HUMAN) ? 'me' : '');
  let crowning = '<span class="muted">No faction holds a region yet.</span>';
  if (anyHeld) {
    const cr = crowningResult(s);
    const top = cr.ranking![0];
    crowning = `<b class="${me(cr.winners)}">${esc(whoList(s, cr.winners))}</b> <span class="muted">(most ${esc(factionName(s, top))}, the strongest)</span>`;
  }
  const inv = invasionResult(s);
  const sets = Math.min(...s.players[inv.winners[0]].court);
  const invasion = `<b class="${me(inv.winners)}">${esc(whoList(s, inv.winners))}</b> <span class="muted">(${sets} set${sets === 1 ? '' : 's'})</span>`;

  return `<section class="standings" aria-label="Where things stand">
    <div class="st-next">
      <div class="st-label">Next to be decided</div>
      <div><b>#${slot + 1} ${esc(regionName(s, r))}</b>: ${esc(leadText(s, r))} → ${outcome}</div>
      <div class="st-passes"><span class="pips" aria-hidden="true">${pips}</span><span>${s.consecutivePasses} of ${s.players.length} passed. ${passLine}</span></div>
    </div>
    <div class="st-row"><span class="st-label">Regions held</span><span>${[0, 1, 2]
      .map((f) => factionDot(s, f, held[f], 'small', { title: `${factionName(s, f)} holds ${held[f]}` }))
      .join('')} <span class="muted">· ${TERMS.unrest} ${s.unrest}/${UNREST_LIMIT}</span></span></div>
    <div class="st-row"><span class="st-label">If it ended now</span><span>${crowning}</span></div>
    <div class="st-row"><span class="st-label">If ${esc(s.map.offshore.name)} invaded</span><span>${invasion}</span></div>
  </section>`;
}

function renderGame(ui: UI): string {
  const s = ui.state!;
  const leads = courtLeads(s.players.map((p) => p.court));
  const cl = clickables(ui);
  const me = s.players[HUMAN];
  const myTurn = s.current === HUMAN && !s.end;
  const selCard = ui.sel?.card;
  const portrait = PORTRAIT.matches;
  return `
  <div class="game" ${lastBoardWidth ? `style="--bw:${lastBoardWidth}px"` : ''}>
    <header>
      <h1>${esc(TERMS.title(s.map.name))}</h1>
      <div class="hdr-actions">
        <button data-act="undo" class="ghost" ${ui.history.length && !s.end ? '' : 'disabled'} title="Take back your last action" aria-label="Undo">${ICONS.undo}<span class="lbl">Undo</span></button>
        <button data-act="rules" class="ghost" title="How to play" aria-label="Help">${ICONS.help}<span class="lbl">Help</span></button>
        <button data-act="menu" class="ghost" title="New game" aria-label="New game">${ICONS.newGame}<span class="lbl">New game</span></button>
        ${settingsButton()}
      </div>
    </header>
    ${renderOrder(ui, cl)}
    ${renderTrack(ui)}
    <section class="board">${renderMap(ui, cl)}</section>
    <section class="status">
      <div class="players">
        ${s.players
          .map(
            (p, i) => `<div class="player ${i === s.current && !s.end ? 'active' : ''}" ${leadTitle(s, leads[i])}>${leadStripe(s, leads[i])}
              <div class="pname">${esc(p.name)}${i === s.current && !s.end && ui.thinking ? ' <span class="spinner"></span>' : ''}</div>
              <div class="court"><span class="court-lbl">${TERMS.court}:</span> ${[0, 1, 2]
                .map((f) => {
                  const fa = flashAttrs(ui, `p:${i}:${f}`);
                  return factionDot(s, f, p.court[f], fa.cls, { style: fa.style });
                })
                .join('')}</div>
              <div class="muted">${p.hand.length} card${p.hand.length === 1 ? '' : 's'} left · sets: ${Math.min(...p.court)}</div>
            </div>`,
          )
          .join('')}
        <div class="supply muted">Supply: ${[0, 1, 2].map((f) => factionDot(s, f, s.supply[f], 'small')).join('')}</div>
        ${portrait && ui.setup.hints && !s.end ? renderStandings(ui) : ''}
      </div>
      ${renderLog(ui)}
    </section>
    <aside class="side">
      ${
        s.end
          ? renderEnd(s)
          : `<div class="prompt ${myTurn ? 'mine' : ''}">
        <div class="prompt-text" aria-live="polite">${esc(cl.prompt)}</div>
        <div class="row">
          ${(cl.choices ?? []).map((ch) => `<button data-act="${ch.act}" data-n="${ch.n}" class="primary">${esc(ch.label)}</button>`).join('')}
          ${cl.confirm ? `<button data-act="confirm" class="primary">${esc(cl.confirm.label)}</button>` : ''}
          ${ui.sel ? '<button data-act="cancel" class="ghost">Cancel</button>' : ''}
          ${myTurn && s.phase === 'act' && !ui.sel ? '<button data-act="pass" class="primary">Pass</button>' : ''}
        </div>
      </div>
      ${!portrait && ui.setup.hints ? renderStandings(ui) : ''}
      <div class="hand">
        <h2>Your cards</h2>
        <div class="cards">
          ${me.hand
            .map((c, i) => {
              const fd = c.kind === 'rally' ? s.map.factions[c.faction!] : null;
              const usable = myTurn && s.phase === 'act';
              // aria-disabled rather than disabled, so a long press can still show the card's text on a bot's turn.
              return `<button class="card ${selCard === i ? 'selected' : ''}" data-act="card" data-n="${i}" ${usable ? '' : 'aria-disabled="true"'} title="${esc(cardHelp(s, c))}" data-help="${esc(cardHelp(s, c))}" ${fd ? `style="--fc:${fd.color}"` : ''}>
                <span class="card-name">${esc(cardLabel(s, c)).replace(/-/g, '\u2011')}</span><span class="card-help">${esc(cardShort(s, c))}</span></button>`;
            })
            .join('') || '<p class="muted">No cards left.</p>'}
        </div>
      </div>`
      }
    </aside>
    ${
      ui.showRules
        ? `<div class="overlay" data-act="backdrop"><div class="end rules-modal" role="dialog" aria-modal="true" aria-labelledby="rules-t">
      <div class="rules-head"><h2 id="rules-t">How to play</h2><button data-act="rules-close" class="ghost" aria-label="Close rules">✕</button></div>
      <div class="rules-body">${rulesHtml(s.map)}</div>
    </div></div>`
        : ''
    }
    ${ui.confirmLeave ? `<div class="overlay" data-act="backdrop"><div class="end" role="alertdialog" aria-modal="true" aria-labelledby="leave-t">
      <h2 id="leave-t">Leave this game?</h2>
      <p>Your current game will be lost.</p>
      <div class="row"><button data-act="leave-no" class="primary">Keep playing</button><button data-act="leave-yes" class="ghost">Leave game</button></div>
    </div></div>` : ''}
  </div>`;
}

/** The invader and its unrest spaces. Shown on phones, where the board leaves the offshore name off. */
function renderTrack(ui: UI): string {
  const s = ui.state!;
  const slots = Array.from({ length: UNREST_LIMIT }, (_, i) => {
    const fa = flashAttrs(ui, `u:${i}`);
    return `<i class="${i < s.unrest ? 'on' : ''} ${fa.cls}" ${fa.style ? `style="${fa.style}"` : ''}>✕</i>`;
  }).join('');
  return `<div class="track" title="${esc(`${s.map.offshore.name} invades at ${UNREST_LIMIT} ${TERMS.unrest}`)}" aria-label="${esc(`${TERMS.unrest} ${s.unrest} of ${UNREST_LIMIT}`)}"><span class="track-name">${esc(s.map.offshore.name)}</span><span class="track-slots">${slots}</span></div>`;
}

/** The game log. On portrait phones it shows only the latest moves until tapped. */
function renderLog(ui: UI): string {
  const s = ui.state!;
  // Collapsed: what happened since your last move (at most two lines), or else the last line.
  const from = Math.max(Math.min(ui.logSeen, s.log.length - 1), s.log.length - 2);
  const lines = s.log
    .map((l, i) => `<div class="${i >= ui.logSeen && !s.end ? 'new' : ''} ${i >= from ? 'latest' : ''}">${esc(l)}</div>`)
    .join('');
  const toggle = PORTRAIT.matches ? ` data-act="log" role="button" tabindex="0" aria-expanded="${!!ui.logOpen}"` : '';
  // The wrapper keeps the log's place on phones, where the open log spreads up over the board.
  return `<div class="log-wrap"><div class="log ${PORTRAIT.matches && ui.logOpen ? 'open' : ''}"${toggle} aria-label="Game log">${lines}</div></div>`;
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
  const parts = leads.map(({ faction, tied }) => `${factionName(s, faction)}${tied ? ' (tied)' : ''}`);
  return `title="${esc(`Wins if ${parts.join(' or ')} ends on top`)}"`;
}

function renderOrder(ui: UI, cl: Clickables): string {
  const s = ui.state!;
  const next = s.end ? -1 : nextSlot(s);
  const sel = ui.sel?.kind === 'bargain' ? ui.sel.slots : [];
  const previewing = sel.length === 2;
  const shown = shownOrder(ui);
  const fills = regionColors(s.map, paletteById(ui.setup.palette));
  return `<nav class="order" aria-label="Order regions are decided">${s.order
    .map((o, i) => {
      const ri = shown[i];
      const r = s.map.regions[ri];
      const mk = s.regions[ri].marker;
      let status = '';
      let statusText = '';
      if (o.resolved) {
        status = mk === 'unrest' ? `<span class="unrest-mark" title="${TERMS.unrest}">✕</span>` : factionDot(s, mk as number, undefined, 'small');
        statusText = mk === 'unrest' ? `, ${TERMS.unrest}` : `, ${factionName(s, mk as number)} ${TERMS.control}`;
      } else if (ui.setup.hints) {
        // Faded forecast: who would take this region if it were decided right now.
        const proj = projectedControl(s, ri);
        statusText = proj === 'unrest' ? ', tied now' : `, ${factionName(s, proj)} leads`;
        status =
          proj === 'unrest'
            ? `<span class="unrest-mark proj" title="No clear leader: ${TERMS.unrest} if decided now">✕</span>`
            : factionDot(s, proj, undefined, 'small proj', { title: `${factionName(s, proj)} would take it if decided now` });
      }
      // During Rally / Place 3 an upcoming slot can stand in for its region on the map.
      const pickRegion = !o.resolved && cl.regions.has(ri);
      const clickable = cl.slots.has(i) || pickRegion;
      const fa = flashAttrs(ui, `s:${i}`);
      const cls = ['slot', o.resolved ? 'done' : '', i === next ? 'next' : '', clickable ? 'clickable' : '', sel.includes(i) ? 'picked' : '', previewing && sel.includes(i) ? 'preview' : '', fa.cls].join(' ');
      const sealed = o.sealed && !o.resolved;
      const label = `#${i + 1} ${r.name}${sealed ? `, ${TERMS.seal}ed` : ''}${statusText}${i === next ? ', next' : ''}`;
      return `<button class="${cls}" ${fa.style ? `style="${fa.style}"` : ''} data-act="slot" data-n="${i}" title="${esc(r.name)}" aria-label="${esc(label)}" ${clickable ? '' : 'aria-disabled="true"'}>
        <span class="slot-top"><span class="num">${i + 1}</span><span class="swatch" style="background:${fills[ri]}"></span><span class="slot-end">${sealed ? `<span class="seal" title="${TERMS.seal}ed">🔒</span>` : ''}${status}</span></span>
        <span class="rname">${esc(r.name)}</span></button>`;
    })
    .join('')}</nav>`;
}

const CHIP_R = 11;
const CHIP_GAP = 24;

/** Phones held upright get the board turned a quarter turn, so a long map runs top to bottom. */
const PORTRAIT = matchMedia('(max-width: 700px) and (orientation: portrait)');

type PieceBox = { x0: number; x1: number; y0: number; y1: number };
const boxesHit = (a: PieceBox, b: PieceBox) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/**
 * Where each region's pieces go on the turned board. Pieces huddle (two side by side, three in a triangle); where
 * that would run into a neighbor's pieces they line up in a column instead, and clusters that still touch are
 * nudged apart a little.
 */
function layoutPieces(s: GameState, P: (x: number, y: number) => [number, number], R: number) {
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
    const n = s.regions[i].marker === null ? s.regions[i].followers.filter((x) => x > 0).length : 0;
    const home = P(r.label.x, r.label.y);
    const offs = huddle(n);
    return { n, home, c: [...home] as [number, number], offs, box: boxOf(home, offs) };
  });
  L.forEach((a, i) => {
    if (a.n < 2 || !L.some((b, j) => j !== i && boxesHit(a.box, b.box))) return;
    a.offs = column(a.n);
    a.box = boxOf(a.c, a.offs);
  });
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
  return L;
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
  const M = 18, PAD_Y = rotSizes().LF * 1.8;
  return [Math.round(x0 - M), Math.round(y0 - PAD_Y), Math.round(x1 - x0 + 2 * M), Math.round(y1 - y0 + 2 * PAD_Y)];
}

/**
 * Phones held upright: size the board column so the turned board fills the height it has, and the panels
 * beside it take the rest of the width.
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
  const bw = Math.round(Math.min(board.clientHeight * (w / h), game.clientWidth * (schem ? 0.56 : 0.62)));
  game.style.setProperty('--bw', `${bw}px`);
  lastBoardWidth = bw;
  if (schem) return false;
  const scale = Math.min(svg.clientWidth / w, svg.clientHeight / h);
  if (!scale) return false;
  const compact = Math.min(1, Math.max(0.7, (h * scale) / 390));
  if (Math.abs(scale - rotScale) / rotScale < 0.04 && Math.abs(compact - rotCompact) < 0.04) return false;
  rotScale = scale;
  rotCompact = compact;
  return true;
}
let lastBoardWidth = 0;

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
  // Rotated: shapes turn a quarter turn (clockwise unless the map says otherwise); text and pieces are placed at the
  // turned positions but drawn upright, and pieces stack in columns instead of rows.
  const rot = PORTRAIT.matches;
  const [vx, vy, vw, vh] = m.viewBox.split(/[\s,]+/).map(Number);
  // Most maps turn clockwise; a map can ask for counterclockwise (north on top) or 'none' (already upright).
  const turn = rot ? (m.portraitTurn ?? 'cw') : 'none';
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
  const next = s.end ? -1 : nextSlot(s);
  const nextRegion = next >= 0 ? s.order[next].region : -1;
  const fills = regionColors(m, paletteById(ui.setup.palette));
  if (ui.setup.schematic) return renderSchematic(ui, cl, rot, P, picked, nextRegion, fills);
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
  text.push(`<text x="${ox}" y="${oy}" class="offshore-name">${esc(m.offshore.name)}</text>`);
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
    const a11y = pickable ? ` role="button" tabindex="0" aria-label="${esc(`Pick ${r.name}`)}"` : '';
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
  // The next region's outline goes on top, so it stays visible even when that region is highlighted.
  if (nextRegion >= 0) {
    parts.push(`<g class="next-outline" aria-hidden="true">${m.regions[nextRegion].shape.map((p) => `<polygon points="${p}"/>`).join('')}</g>`);
  }
  if (turn !== 'none') parts.push('</g>');
  if (!rot) {
    const compass = pickCompassCorner(m, box);
    if (compass) parts.push(renderCompassRose(compass.x, compass.y, compass.r));
    parts.push(`<g class="cluster" style="transform-origin:${ox}px ${oy}px">`, ...text, '</g>');
  }
  const pieces = rot ? layoutPieces(s, P, R) : null;
  const labels = pieces ? placeRotatedLabels(m, pieces, box) : null;
  m.regions.forEach((r, i) => {
    const [x, y] = P(r.label.x, r.label.y);
    const homeFaction = m.factions.find((f) => f.home === r.id);
    const homeDot = homeFaction ? `<tspan class="home-mark" fill="${homeFaction.color}">◆ </tspan>` : '';

    // Name and pieces sit in one group that shrinks back toward the region's anchor when zoomed.
    parts.push(`<g class="cluster" style="transform-origin:${x}px ${y}px">`);
    // Region name (the order bar has the sequence); decorateLabels adds its backdrop once it's on the page.
    if (labels) {
      const l = labels[i];
      if (l) parts.push(`<g class="rlabel-g"><text x="${l.x}" y="${l.y}" class="rlabel" text-anchor="middle" style="font-size:${l.size.toFixed(1)}px">${homeDot}${esc(r.name)}</text></g>`);
    } else {
      const nm = r.nameAt ?? { x, y: y - CHIP_R - 6, anchor: 'middle' };
      parts.push(`<g class="rlabel-g"><text x="${nm.x}" y="${nm.y}" class="rlabel" text-anchor="${nm.anchor ?? 'middle'}">${homeDot}${esc(r.name)}</text></g>`);
    }
    const offs = (present: number[]) =>
      present.map((_, k): [number, number] => (pieces ? [pieces[i].c[0] - x + pieces[i].offs[k][0], pieces[i].c[1] - y + pieces[i].offs[k][1]] : [(k - (present.length - 1) / 2) * GAP, 0]));
    parts.push(regionPieces(ui, cl, i, x, y, offs, R, K, picked, rot));
    parts.push('</g>');
  });
  const choosing = cl.regions.size > 0 ? 'choosing' : s.end ? 'over' : '';
  return `<svg viewBox="${box.join(' ')}" data-box="${box.join(' ')}" class="map ${choosing} ${rot ? 'rot' : ''}" role="group" aria-label="${esc(m.name)} map">${parts.join('')}</svg>`;
}

/**
 * The schematic board: each region an equal tile, borders as links between tiles (see schematic.ts). Upright
 * phones get a tall grid instead of a turned one, and the invader stays off the board, as on the real map.
 */
function renderSchematic(ui: UI, cl: Clickables, rot: boolean, P: (x: number, y: number) => [number, number], picked: Set<string>, nextRegion: number, fills: string[]): string {
  const s = ui.state!;
  const m = s.map;
  const sc = layoutSchematic(m, rot, (i) => P(m.regions[i].label.x, m.regions[i].label.y));
  const { box, tiles } = sc;
  const R = rot ? 10 : CHIP_R;
  const LF0 = rot ? 9.5 : 12.5;
  const mid = (t: Tile): [number, number] => [t.x + t.w / 2, t.y + t.h / 2];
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
    parts.push(`<g class="cluster" style="transform-origin:${ox}px ${oy}px"><text x="${ox}" y="${oy - 8}" class="offshore-name">${esc(m.offshore.name)}</text>`);
    for (let k = 0; k < UNREST_LIMIT; k++) {
      const x = ox + (k - (UNREST_LIMIT - 1) / 2) * 30;
      const y = oy + 16;
      const fa = flashAttrs(ui, `u:${k}`);
      const ping = fa.cls ? `<circle class="ping" cx="${x}" cy="${y}" r="10"/>` : '';
      parts.push(`<g class="unrest-slot ${k < s.unrest ? 'on' : ''} ${fa.cls}" ${fa.style ? `style="${fa.style}"` : ''}>${ping}<circle cx="${x}" cy="${y}" r="10"/><text x="${x}" y="${y + 4}">✕</text></g>`);
    }
    parts.push('</g>');
  }
  const regionOrder = m.regions.map((_, i) => i).sort((a, b) => Number(cl.regions.has(a)) - Number(cl.regions.has(b)));
  const rect = (t: Tile) => `<rect x="${t.x}" y="${t.y}" width="${t.w}" height="${t.h}" rx="10"`;
  for (const i of regionOrder) {
    const r = m.regions[i];
    const st = s.regions[i];
    const pickable = cl.regions.has(i);
    const fa = flashAttrs(ui, `r:${i}`);
    const cls = ['region', pickable ? 'clickable' : '', st.marker !== null ? 'closed' : '', i === nextRegion ? 'next' : '', fa.cls].join(' ');
    const a11y = pickable ? ` role="button" tabindex="0" aria-label="${esc(`Pick ${r.name}`)}"` : '';
    parts.push(`<g class="${cls}" ${fa.style ? `style="${fa.style}"` : ''} data-act="region" data-n="${i}"${a11y}>${rect(tiles[i])} fill="${fills[i]}"/><title>${esc(r.name)}</title></g>`);
  }
  if (nextRegion >= 0) parts.push(`<g class="next-outline" aria-hidden="true">${rect(tiles[nextRegion])}/></g>`);
  m.regions.forEach((r, i) => {
    const t = tiles[i];
    // The name along the top of the tile (two lines if it's long on a phone), the pieces centered below it.
    const lines = wrapName(r.name, rot ? 11 : 20);
    // A long single word shrinks to fit inside the tile with breathing room at the edges.
    const LF = Math.min(LF0, (t.w - 12) / (0.66 * Math.max(...lines.map((l) => l.length))));
    const nameH = lines.length * LF * 1.15;
    const x = t.x + t.w / 2;
    const top = t.y + 6;
    const y = top + nameH + (t.h - 6 - nameH) / 2;
    const labelCls = isDarkFill(fills[i]) ? 'tlabel light' : 'tlabel';
    parts.push(`<g class="cluster" style="transform-origin:${x}px ${y}px">`);
    parts.push(
      `<text class="${labelCls}" x="${x}" y="${top + LF}" style="font-size:${LF.toFixed(1)}px">${lines.map((l, k) => `<tspan x="${x}" dy="${k ? LF * 1.15 : 0}">${esc(l)}</tspan>`).join('')}</text>`,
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
  const choosing = cl.regions.size > 0 ? 'choosing' : s.end ? 'over' : '';
  return `<svg viewBox="${box.join(' ')}" data-box="${box.join(' ')}" class="map schem ${choosing} ${rot ? 'rot' : ''}" role="group" aria-label="${esc(m.name)} map">${parts.join('')}</svg>`;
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
        `<title>${esc(fd.name)} ${TERMS.control}</title></g>`,
    );
  } else {
    const present = [0, 1, 2].filter((f) => st.followers[f] > 0);
    const at = offs(present);
    present.forEach((f, k) => {
      const n = st.followers[f];
      const [dx, dy] = at[k];
      const cx = x + dx;
      const cy = y + dy;
      const fd = m.factions[f];
      const key = `${i}:${f}`;
      const fa = flashAttrs(ui, `c:${i}:${f}`);
      const ccls = ['chip', cl.chips.has(key) ? 'clickable' : '', picked.has(key) ? 'picked' : '', fa.cls].join(' ');
      const desc = `${n} ${fd.name} in ${r.name}`;
      const a11y = cl.chips.has(key) ? ` role="button" tabindex="0" aria-label="${esc(`Pick ${desc}`)}"` : '';
      const ping = fa.cls ? `<circle class="ping" cx="${cx}" cy="${cy}" r="${R}"/>` : '';
      parts.push(
        `<g class="${ccls}" ${fa.style ? `style="${fa.style}"` : ''} data-act="chip" data-n="${i}" data-f="${f}"${a11y}>${ping}` +
          `<circle class="chip-drop" cx="${cx}" cy="${cy + 1.4 * K}" r="${R}"/>` +
          `<circle class="chip-base" cx="${cx}" cy="${cy}" r="${R}" fill="${fd.color}"/>` +
          `<circle class="chip-sheen" cx="${cx}" cy="${cy}" r="${(R - 0.6).toFixed(2)}" fill="url(#kid-chip-sheen)"/>` +
          `<text x="${cx}" y="${cy + 4.5 * K}" fill="${fd.ink}"${fs(15)}>${n}</text><title>${esc(desc)}</title></g>`,
      );
    });
  }
  return parts.join('');
}

/**
 * Where to put each region's name on the turned board. Names sit upright above (or below) the
 * region's pieces, clamped inside the viewBox and nudged sideways or scaled slightly if needed
 * to stay clear of neighboring pieces and labels.
 */
function placeRotatedLabels(m: MapDef, pieces: ReturnType<typeof layoutPieces>, box: number[]) {
  type Box = PieceBox;
  const hit = boxesHit;
  const pieceBox = pieces.map((p) => p.box);
  const placed: Box[] = [];
  const baseLF = rotSizes().LF;
  return m.regions.map((r, i) => {
    const [cx] = pieces[i].c;
    const pb = pieceBox[i];
    const inside = (b: Box) => b.x0 >= box[0] && b.x1 <= box[0] + box[2] && b.y0 >= box[1] && b.y1 <= box[1] + box[3];
    const clear = (b: Box) => inside(b) && !placed.some((p) => hit(p, b)) && !pieceBox.some((p, j) => j !== i && hit(p, b));
    for (const size of [baseLF, baseLF * 0.86, baseLF * 0.74]) {
      const w = r.name.length * size * 0.64 + size * 0.7;
      const label = (x: number, y: number): Box => ({ x0: x - w / 2, x1: x + w / 2, y0: y - size * 1.05, y1: y + size * 0.35 });
      const clampX = (x: number) => Math.min(Math.max(x, box[0] + w / 2 + 4), box[0] + box[2] - w / 2 - 4);
      const above = pb.y0 - size * 0.5;
      const below = pb.y1 + size * 1.3;
      const xs = [clampX(cx), clampX(cx - w * 0.4), clampX(cx + w * 0.4), clampX(cx - w * 0.7), clampX(cx + w * 0.7)];
      for (const y of [above, below]) {
        for (const x of xs) {
          const b = label(x, y);
          if (clear(b)) {
            placed.push(b);
            return { x, y, size };
          }
        }
      }
      // If a narrow gap still overlaps another region's pieces slightly, prefer staying clear of other labels.
      if (size < baseLF * 0.8) {
        for (const y of [below, above]) {
          for (const x of xs) {
            const b = label(x, y);
            if (inside(b) && !placed.some((p) => hit(p, b))) {
              placed.push(b);
              return { x, y, size };
            }
          }
        }
      }
    }
    const size = baseLF * 0.74;
    const w = r.name.length * size * 0.64 + size * 0.7;
    const x = Math.min(Math.max(cx, box[0] + w / 2 + 4), box[0] + box[2] - w / 2 - 4);
    const y = Math.min(Math.max(pb.y1 + size * 1.3, box[1] + size * 1.1), box[1] + box[3] - size * 0.4);
    placed.push({ x0: x - w / 2, x1: x + w / 2, y0: y - size * 1.05, y1: y + size * 0.35 });
    return { x, y, size };
  });
}

function renderEnd(s: GameState): string {
  const end = s.end!;
  const w = end.winners;
  const names = w.map((i) => (i === HUMAN ? 'You' : s.players[i].name));
  const title =
    w.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} share the win` : w[0] === HUMAN ? 'You win!' : `${s.players[w[0]].name} wins`;
  return `<section class="result" role="status" aria-live="polite">
    <h2>${esc(title)}</h2>
    ${end.explanation.map((l) => `<p>${esc(l)}</p>`).join('')}
    <div class="row"><button data-act="start" class="primary">Play again</button><button data-act="menu" class="ghost">Change setup</button></div>
  </section>`;
}

