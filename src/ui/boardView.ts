// Draws the board: the real map, the schematic, and the pieces on them.

import { nextSlot, UNREST_LIMIT } from '../engine/game';
import type { GameState } from '../engine/types';
import { t } from '../i18n';
import { localizeFaction, localizeMapName, localizeOffshore } from '../i18n/format';
import { paletteById, regionColors } from '../maps/palettes';
import { isStackedPortrait, layoutPieces, placeRotatedLabels, portraitSupplyPoints, rotSizes, rotatedBox } from './boardLayout';
import { mapDefs, pickBoardExtras, renderCoastBathymetry, renderCompassRose } from './cartography';
import { flashAttrs } from './highlights';
import { esc } from './html';
import { PORTRAIT, SMALL_PHONE } from './media';
import { renderMoveFxSvg } from './moveFx';
import { layoutSchematic, SCHEMATIC_BORDERS, wrapName, type Tile } from './schematic';
import { chipKey, stagedGatherDelta, stagedSupplyUsed } from './selection';
import type { Clickables, UI } from './state';

const CHIP_R = 11;
const CHIP_GAP = 24;

/** Schematic board in effect: the player's own choice once they've made one, else on for small phones only. */
export function schematicOn(ui: UI): boolean {
  return ui.setup.schematic ?? (ui.state ? (ui.autoSchematic ?? SMALL_PHONE.matches) : SMALL_PHONE.matches);
}

let layoutMemo: { key: string; pieces: ReturnType<typeof layoutPieces>; labels: ReturnType<typeof placeRotatedLabels> } | null = null;

/** Relative luminance of a #rrggbb color, used to pick light vs. dark label ink on schematic tiles. */
function isDarkFill(hex: string): boolean {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const L = 0.2126 * ch(((n >> 16) & 255) / 255) + 0.7152 * ch(((n >> 8) & 255) / 255) + 0.0722 * ch((n & 255) / 255);
  return L < 0.28;
}

/** Gives each region name a soft backdrop, sized to the text as drawn once it's on the page. */
export function decorateLabels(root: HTMLElement) {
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

export function renderMap(ui: UI, cl: Clickables): string {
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
