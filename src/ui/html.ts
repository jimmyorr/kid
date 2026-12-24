// Small HTML building blocks shared by the views.

import type { Card, GameState } from '../engine/types';
import { t } from '../i18n';
import { localizeFaction } from '../i18n/format';

/** A row of toggle buttons that acts as a single-choice control (radio group). `art` is trusted SVG shown above a label. */
export function seg(label: string, act: string, n: number, options: { id: string; label: string; art?: string }[], value: string, cls = ''): string {
  return `<div class="seg ${cls}" role="radiogroup" aria-label="${esc(label)}">${options
    .map(
      (o) =>
        `<button type="button" role="radio" aria-checked="${o.id === value}" tabindex="${o.id === value ? 0 : -1}" class="${o.id === value ? 'on' : ''}" data-act="${act}" data-n="${n}" data-v="${esc(o.id)}">${o.art ?? ''}${esc(o.label)}</button>`,
    )
    .join('')}</div>`;
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Bespoke 3-jewel crown crest whose jewels echo the three factions (Red, Yellow, Blue). */
export function crownCrestSvg(size = 34): string {
  const h = Math.round(size * 0.74);
  return `<svg class="crown-crest" width="${size}" height="${h}" viewBox="0 0 46 34" aria-hidden="true">
    <path d="M5 27 L3 11 L14 18 L23 6 L32 18 L43 11 L41 27 Z" fill="var(--gold)" fill-opacity="0.14" stroke="var(--gold)" stroke-width="2.1" stroke-linejoin="round"/>
    <line x1="6" y1="31" x2="40" y2="31" stroke="var(--gold)" stroke-width="2" stroke-linecap="round"/>
    <circle cx="3" cy="10" r="2.7" fill="var(--f-red)" stroke="var(--paper)" stroke-width="0.9"/>
    <circle cx="23" cy="5" r="3.1" fill="var(--f-yellow)" stroke="var(--paper)" stroke-width="0.9"/>
    <circle cx="43" cy="10" r="2.7" fill="var(--f-blue)" stroke="var(--paper)" stroke-width="0.9"/>
  </svg>`;
}

const GEAR = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" class="ico"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="M10.21 5.34L10.35 2.64L13.65 2.64L13.79 5.34A6.9 6.9 0 0 1 16.88 7.12L19.28 5.89L20.93 8.75L18.66 10.21A6.9 6.9 0 0 1 18.66 13.79L20.93 15.25L19.28 18.11L16.88 16.88A6.9 6.9 0 0 1 13.79 18.66L13.65 21.36L10.35 21.36L10.21 18.66A6.9 6.9 0 0 1 7.12 16.88L4.72 18.11L3.07 15.25L5.34 13.79A6.9 6.9 0 0 1 5.34 10.21L3.07 8.75L4.72 5.89L7.12 7.12A6.9 6.9 0 0 1 10.21 5.34Z"/><circle cx="12" cy="12" r="2.9" fill="none" stroke="currentColor" stroke-width="1.9"/></svg>`;
const icon = (d: string) => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" class="ico"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="${d}"/></svg>`;
export const ICONS = {
  undo: icon('M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11'),
  help: icon('M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.6-3 4.5M12 18.2v.1M12 2.8a9.2 9.2 0 1 0 0 18.4 9.2 9.2 0 0 0 0-18.4z'),
  newGame: icon('M12 5v14M5 12h14'),
};

export const settingsButton = () => `<button data-act="settings" class="ghost icon-btn" title="${esc(t('Settings'))}" aria-label="${esc(t('Settings'))}">${GEAR}</button>`;

/** Compact SVG diagram illustrating a card's action so cards read at a glance. */
export function cardIcon(s: GameState, c: Card, liveSupply = false): string {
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

export function factionDot(s: GameState, f: number, n?: number, cls = '', opts: { title?: string; style?: string } = {}): string {
  const fd = s.map.factions[f];
  return `<span class="dot ${cls}" style="--fc:${fd.color};--fi:${fd.ink};${opts.style ?? ''}" title="${esc(opts.title ?? localizeFaction(s, f))}">${n ?? ''}</span>`;
}
