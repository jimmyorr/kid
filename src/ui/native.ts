// What differs when the site runs inside the iOS app (Capacitor) instead of a browser. The plugin calls
// themselves are in nativeShell.ts, which only the app loads.

import type { SoundCue } from './sound';

/** Where the game lives on the web: links people share must point here, not at the app's own address. */
export const WEB_URL = 'https://king.cowneck.com/';

/** True inside the iOS app: Capacitor adds `window.Capacitor` before the page loads. Browsers never have it. */
export function isApp(): boolean {
  const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return cap?.isNativePlatform?.() === true;
}

type Shell = typeof import('./nativeShell');

/** Runs a plugin call in the app; does nothing in a browser. */
function inApp(run: (shell: Shell) => Promise<unknown>): void {
  if (isApp()) void import('./nativeShell').then(run).catch(() => {});
}

/** Call once the first screen is drawn: sets up the keyboard and lifts the launch screen. */
export function appReady(): void {
  if (!isApp()) return;
  // iOS only shows :active styles on pages that listen for touches.
  document.addEventListener('touchstart', () => {}, { passive: true });
  initSheetDrag();
  inApp((s) => s.ready());
}

/** Matches the status bar text to the game's theme, which can differ from the phone's. */
export const syncStatusBar = (dark: boolean) => inApp((s) => s.setStatusBar(dark));

/** The light tick iOS controls make when tapped. */
export const tapHaptic = () => inApp((s) => s.tap());

/** A stronger tap for moments that change the game, whoever caused them. */
export const cueHaptic = (cue: SoundCue) => inApp((s) => s.cue(cue));

/** Sends an event to Firebase Analytics. */
export const logAppEvent = (name: string, params: Record<string, string | number>) =>
  inApp((s) => s.logEvent(name, params));

/** Opens the iOS share sheet. */
export const shareInApp = (content: { text?: string; url?: string }) => inApp((s) => s.share(content));

// ---------------------------------------------------------------- sheets

const SHEET_MS = 320;
let sheetKey: string | null = null;
let sheetAt = 0;

/** Every render rebuilds the page, so opening and closing a dialog has to be animated from outside it. */
export function animateSheet(root: HTMLElement, before: HTMLElement | null, key: string | null): void {
  if (!isApp()) return;
  const now = performance.now();
  const overlay = root.querySelector<HTMLElement>(':scope > .overlay');
  if (key !== sheetKey) {
    if (key && !sheetKey) sheetAt = now;
    if (!key && before) {
      before.classList.remove('opening');
      before.classList.add('closing');
      before.removeAttribute('data-act');
      before.setAttribute('inert', '');
      document.body.appendChild(before);
      window.setTimeout(() => before.remove(), SHEET_MS);
    }
    sheetKey = key;
  }
  // A render partway through picks the animation up where it was.
  if (overlay && now - sheetAt < SHEET_MS) {
    overlay.classList.add('opening');
    overlay.style.setProperty('--sheet-delay', `${Math.round(sheetAt - now)}ms`);
  }
}

/** How a dragged sheet ends: a long pull or a quick flick down closes it, as in Counters. Speed is in px per ms. */
export const sheetCloses = (dy: number, speed: number) => dy > 100 || (dy > 28 && speed > 0.55);

/** Drag a sheet down by its top bar to close it. */
function initSheetDrag(): void {
  let sheet: HTMLElement | null = null;
  let id = -1;
  let startY = 0;
  let lastY = 0;
  let lastT = 0;
  let speed = 0;
  const end = (e: PointerEvent, cancelled: boolean) => {
    if (!sheet || e.pointerId !== id) return;
    const el = sheet;
    sheet = null;
    el.classList.remove('dragging');
    const dy = e.clientY - startY;
    if (!cancelled && sheetCloses(dy, speed)) {
      el.style.setProperty('--sheet-from', `${dy}px`);
      el.querySelector<HTMLElement>('[data-act$="-close"]')?.click();
    } else {
      el.style.transform = '';
    }
  };
  document.addEventListener('pointerdown', (e) => {
    const head = (e.target as Element).closest?.('.overlay .rules-head');
    if (!head || (e.target as Element).closest('button') || !matchMedia('(max-width: 700px)').matches) return;
    sheet = head.closest<HTMLElement>('.end');
    id = e.pointerId;
    startY = lastY = e.clientY;
    lastT = e.timeStamp;
    speed = 0;
    sheet?.classList.add('dragging');
  });
  document.addEventListener('pointermove', (e) => {
    if (!sheet || e.pointerId !== id) return;
    const dy = e.clientY - startY;
    const dt = e.timeStamp - lastT;
    if (dt > 0) speed = speed * 0.4 + ((e.clientY - lastY) / dt) * 0.6;
    lastY = e.clientY;
    lastT = e.timeStamp;
    // Pulling up only stretches a little.
    sheet.style.transform = `translateY(${dy > 0 ? dy : -Math.sqrt(-dy)}px)`;
  });
  document.addEventListener('pointerup', (e) => end(e, false));
  document.addEventListener('pointercancel', (e) => end(e, true));
}
