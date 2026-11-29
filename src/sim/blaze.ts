// Fire, building by building. A house catches (from fighting, a crash, a stove left on),
// grows for a few minutes, burns flat out, then falls in (wooden houses and garages) or
// stands as a gutted shell (brick and anything tall). While it burns it heats the
// buildings next to it: close ones catch fast (NIST: a house 1.8 m away caught in under
// 80 seconds), and embers blow downwind (from the west tonight) onto roofs further off.
// Firefighters cool the buildings where they work. Only buildings burn: the street
// between them does not glow.
//
// The city numbers still want one fire value per map cell (people flee or die in a
// burning block, engines pick the worst block): that is worked out from the buildings.
import type { Shapes } from '../map/detail';
import { rng } from './outbreak';

export const BURN = { none: 0, burning: 1, fallen: 2, shell: 3, out: 4 } as const;

export interface Blaze {
  /** Per building: BURN state. */
  state: Uint8Array;
  /** Per building: 0..1 how hard it burns now. */
  heat: Float32Array;
  /** Per building: 0..1 how much is burnt (black walls, then gone). */
  char: Float32Array;
  /** Per building: minutes since it caught. */
  age: Float32Array;
  /** Buildings burning now. */
  active: number[];
  /** Something changed that the picture should show. */
  dirty: boolean;
  /** Cached per building: neighbours within reach and the gap to each (metres). */
  near: Map<number, { k: number; gap: number; dx: number; dy: number }[]>;
  /** Cached per map cell: buildings whose centre is in it. */
  inCell: Map<number, number[]>;
  /** Totals for the dawn report. */
  caught: number;
  lost: number;
}

/** Tuning. Sourced numbers say so; the rest are guesses to be checked in play. */
export const BLAZE = {
  /** Minutes to grow from a small fire to fully involved (flashover in 3-5 min is typical; guess 4). */
  grow: 4,
  /** Minutes flat out for a house; bigger buildings longer (guess). */
  full: 12,
  /** Minutes to die down. */
  decay: 10,
  /** Catch rate per minute from a neighbour burning flat out, 0 m apart (guess, fitted so
   *  1.8 m catches within about 3 minutes; the NIST test house caught in 80 s). */
  contact: 2.0,
  /** Metres over which the heat from a burning wall falls off (guess). */
  reach: 1.2,
  /** Ember catch rate per minute just downwind, and the metres it falls off over (guess). */
  ember: 0.01,
  emberReach: 30,
  /** Furthest neighbour looked at (metres). */
  look: 60,
  /** Tallest a wooden house or garage can be (metres); taller burns out as a shell. */
  wood: 10,
  /** How much harder a brick or concrete building is to set alight than a wooden one (guess). */
  masonry: 0.15,
} as const;

export function createBlaze(n: number): Blaze {
  return {
    state: new Uint8Array(n),
    heat: new Float32Array(n),
    char: new Float32Array(n),
    age: new Float32Array(n),
    active: [],
    dirty: false,
    near: new Map(),
    inCell: new Map(),
    caught: 0,
    lost: 0,
  };
}

export interface BlazeMap {
  shapes: Shapes;
  /** Metres per map cell. */
  cellX: number;
  cellY: number;
  /** Buildings whose box touches the rectangle (map cells). */
  query: (x0: number, y0: number, x1: number, y1: number) => number[];
}

const area = (s: Shapes, k: number, cx: number, cy: number) => {
  const o = s.off[k], n = s.off[k + 1] - o;
  let a = 0;
  for (let j = 0, i = n - 1; j < n; i = j++) a += s.xy[(o + i) * 2] * s.xy[(o + j) * 2 + 1] - s.xy[(o + j) * 2] * s.xy[(o + i) * 2 + 1];
  return Math.abs(a / 2) * cx * cy;
};
const centre = (s: Shapes, k: number) => [(s.box[k * 4] + s.box[k * 4 + 2]) / 2, (s.box[k * 4 + 1] + s.box[k * 4 + 3]) / 2];

/** Gap between two buildings' boxes in metres (0 if they touch). */
function gapM(s: Shapes, a: number, b: number, cx: number, cy: number) {
  const gx = Math.max(0, s.box[b * 4] - s.box[a * 4 + 2], s.box[a * 4] - s.box[b * 4 + 2]) * cx;
  const gy = Math.max(0, s.box[b * 4 + 1] - s.box[a * 4 + 3], s.box[a * 4 + 1] - s.box[b * 4 + 3]) * cy;
  return Math.hypot(gx, gy);
}

function neighbours(B: Blaze, m: BlazeMap, k: number) {
  let l = B.near.get(k);
  if (l) return l;
  const s = m.shapes;
  const rx = BLAZE.look / m.cellX, ry = BLAZE.look / m.cellY;
  const [x, y] = centre(s, k);
  l = [];
  for (const j of m.query(s.box[k * 4] - rx, s.box[k * 4 + 1] - ry, s.box[k * 4 + 2] + rx, s.box[k * 4 + 3] + ry)) {
    if (j === k || s.meta[j] < 1) continue;
    const gap = gapM(s, k, j, m.cellX, m.cellY);
    if (gap > BLAZE.look) continue;
    const [jx, jy] = centre(s, j);
    l.push({ k: j, gap, dx: (jx - x) * m.cellX, dy: (jy - y) * m.cellY });
  }
  B.near.set(k, l);
  return l;
}

/** Buildings whose centre is in map cell (cx, cy). */
export function buildingsInCell(B: Blaze, m: BlazeMap, cx: number, cy: number, width: number): number[] {
  const key = cy * width + cx;
  let l = B.inCell.get(key);
  if (l) return l;
  l = [];
  for (const k of m.query(cx, cy, cx + 1, cy + 1)) {
    const [x, y] = centre(m.shapes, k);
    if (Math.floor(x) === cx && Math.floor(y) === cy && m.shapes.meta[k] >= 1) l.push(k);
  }
  B.inCell.set(key, l);
  return l;
}

export function ignite(B: Blaze, k: number) {
  if (B.state[k] !== BURN.none) return false;
  B.state[k] = BURN.burning;
  B.heat[k] = 0.05;
  B.age[k] = 0;
  B.active.push(k);
  B.caught++;
  B.dirty = true;
  return true;
}

const isWood = (s: Shapes, k: number) => s.meta[k] <= BLAZE.wood;

/** Minutes this building burns flat out. */
function fullFor(m: BlazeMap, k: number) {
  const a = area(m.shapes, k, m.cellX, m.cellY);
  return Math.min(60, BLAZE.full * Math.sqrt(Math.max(0.3, a / 120)));
}

/**
 * One step of `minutes`. `wind` = unit direction the wind blows toward (x east, y south).
 * Returns the buildings that caught this step.
 */
export function stepBlaze(B: Blaze, m: BlazeMap, minutes: number, seed: number, wind: [number, number] = [1, 0]): number[] {
  const r = rng(seed);
  const s = m.shapes;
  const caught: number[] = [];
  const still: number[] = [];
  const list = B.active.slice();
  for (const k of list) {
    if (B.state[k] !== BURN.burning) continue;
    B.age[k] += minutes;
    const age = B.age[k];
    const full = fullFor(m, k);
    // Grow, burn flat out, die down. (Crews may have cooled it: it then only regrows slowly.)
    if (age < BLAZE.grow) B.heat[k] = Math.min(1, B.heat[k] + minutes / BLAZE.grow);
    else if (age < BLAZE.grow + full) B.heat[k] = Math.min(1, B.heat[k] + minutes / BLAZE.grow / 2);
    else B.heat[k] = Math.max(0, B.heat[k] - minutes / BLAZE.decay);
    B.char[k] = Math.min(1, B.char[k] + (B.heat[k] * minutes) / (BLAZE.grow + full));
    if (B.heat[k] <= 0) {
      // Burnt out: a wooden house falls in, brick and tall buildings stand gutted.
      B.state[k] = B.char[k] > 0.5 ? (isWood(s, k) ? BURN.fallen : BURN.shell) : BURN.out;
      if (B.state[k] !== BURN.out) B.lost++;
      B.dirty = true;
      continue;
    }
    still.push(k);
    // Heat and embers on the neighbours.
    const h = B.heat[k];
    if (h < 0.3) continue;
    for (const n of neighbours(B, m, k)) {
      if (B.state[n.k] !== BURN.none) continue;
      // Brick, stone and concrete (anything taller than a wooden house) hold out far better.
      let rate = BLAZE.contact * h * Math.exp(-n.gap / BLAZE.reach) * (isWood(s, n.k) ? 1 : BLAZE.masonry);
      const d = Math.hypot(n.dx, n.dy) || 1;
      const down = (n.dx * wind[0] + n.dy * wind[1]) / d;
      if (down > 0.5) rate += BLAZE.ember * h * down * Math.exp(-d / BLAZE.emberReach);
      if (r() < 1 - Math.exp(-rate * minutes)) {
        ignite(B, n.k);
        caught.push(n.k);
      }
    }
  }
  B.active = still.concat(caught);
  if (B.active.length || caught.length) B.dirty = true;
  return caught;
}

/** Firefighters on a cell: cool what burns there (amount ~ 0.3 a minute for one engine). */
export function douse(B: Blaze, m: BlazeMap, cx: number, cy: number, width: number, amount: number) {
  let any = false;
  for (const k of buildingsInCell(B, m, cx, cy, width)) {
    if (B.state[k] !== BURN.burning) continue;
    B.heat[k] = Math.max(0, B.heat[k] - amount);
    if (B.heat[k] < 0.05) {
      B.heat[k] = 0;
      B.state[k] = B.char[k] > 0.6 ? (isWood(m.shapes, k) ? BURN.fallen : BURN.shell) : BURN.out;
    }
    any = true;
    B.dirty = true;
  }
  return any;
}

/**
 * Per map cell: how hard the block burns (share of its built area on fire, 0..1) and what
 * is left to burn (share not yet burnt). Only cells with burning or burnt buildings are
 * touched; `fire` is cleared first for the cells listed last time (`was`).
 */
export function blazeCells(B: Blaze, m: BlazeMap, width: number, fire: Float32Array, fuel: Float32Array, was: Set<number>): Set<number> {
  const s = m.shapes;
  for (const i of was) fire[i] = 0;
  const now = new Set<number>();
  const sum = new Map<number, number>();
  for (const k of B.active) {
    const [x, y] = centre(s, k);
    const i = Math.floor(y) * width + Math.floor(x);
    sum.set(i, (sum.get(i) ?? 0) + B.heat[k] * area(s, k, m.cellX, m.cellY));
  }
  // Cells burning now, and the ones that burnt last time (their fuel is final now).
  for (const i of was) if (!sum.has(i)) sum.set(i, 0);
  for (const [i, hs] of sum) {
    const cx = i % width, cy = Math.floor(i / width);
    let total = 0, burnt = 0;
    for (const k of buildingsInCell(B, m, cx, cy, width)) {
      const a = area(s, k, m.cellX, m.cellY);
      total += a;
      burnt += a * B.char[k];
    }
    if (total <= 0) continue;
    // A few houses alight already makes a block dangerous to be in.
    fire[i] = Math.min(1, (hs / total) * 3);
    fuel[i] = Math.max(0, 1 - burnt / total);
    if (hs > 0) now.add(i);
  }
  return now;
}

/** Light a building in a cell where fighting is going on (a house, if there is one). */
export function igniteInCell(B: Blaze, m: BlazeMap, cx: number, cy: number, width: number, pick: number): number {
  const l = buildingsInCell(B, m, cx, cy, width).filter((k) => B.state[k] === BURN.none);
  if (!l.length) return -1;
  const k = l[Math.floor(pick * l.length) % l.length];
  ignite(B, k);
  return k;
}
