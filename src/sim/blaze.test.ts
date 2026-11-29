import { describe, expect, it } from 'vitest';
import type { Shapes } from '../map/detail';
import { BURN, blazeCells, createBlaze, douse, ignite, stepBlaze, type BlazeMap } from './blaze';

// Rectangles in metres (x, y, w, h, height) on 80 m map cells.
function town(rects: [number, number, number, number, number][]): BlazeMap {
  const n = rects.length, C = 80;
  const off = new Uint32Array(n + 1), xy = new Float32Array(n * 8), box = new Float32Array(n * 4), meta = new Uint8Array(n);
  rects.forEach(([x, y, w, h, ht], k) => {
    off[k] = k * 4;
    const pts = [x, y, x + w, y, x + w, y + h, x, y + h].map((v) => v / C);
    xy.set(pts, k * 8);
    box.set([x / C, y / C, (x + w) / C, (y + h) / C], k * 4);
    meta[k] = ht;
  });
  off[n] = n * 4;
  const shapes: Shapes = { count: n, off, xy, meta, box, tiles: new Map() };
  const query = (x0: number, y0: number, x1: number, y1: number) => {
    const out: number[] = [];
    for (let k = 0; k < n; k++) if (!(box[k * 4 + 2] < x0 || box[k * 4] > x1 || box[k * 4 + 3] < y0 || box[k * 4 + 1] > y1)) out.push(k);
    return out;
  };
  return { shapes, cellX: C, cellY: C, query };
}
const run = (B: ReturnType<typeof createBlaze>, m: BlazeMap, minutes: number, seed: number) => {
  for (let t = 0; t < minutes; t++) stepBlaze(B, m, 1, seed * 1000 + t);
};

describe('fire, building by building', () => {
  it('a fire runs down a row of houses close together, and they fall in', () => {
    // Ten wooden houses, 10 m wide, 2 m apart (narrow Minneapolis lots).
    const m = town(Array.from({ length: 10 }, (_, i) => [i * 12, 20, 10, 10, 7] as [number, number, number, number, number]));
    const B = createBlaze(10);
    ignite(B, 0);
    run(B, m, 240, 1);
    const fallen = [...B.state].filter((s) => s === BURN.fallen).length;
    expect(fallen).toBeGreaterThanOrEqual(8);
  });

  it('a wide gap stops it upwind; embers carry it downwind more often', () => {
    // Burning house in the middle; one house 25 m to the west (upwind), one 25 m east.
    let west = 0, east = 0;
    for (let seed = 0; seed < 40; seed++) {
      const m = town([[100, 20, 10, 10, 7], [65, 20, 10, 10, 7], [135, 20, 10, 10, 7]]);
      const B = createBlaze(3);
      ignite(B, 0);
      run(B, m, 60, seed);
      if (B.state[1] !== BURN.none) west++;
      if (B.state[2] !== BURN.none) east++;
    }
    expect(west).toBeLessThanOrEqual(1);
    expect(east).toBeGreaterThan(west);
  });

  it('wooden houses fall in; tall brick buildings stand as gutted shells', () => {
    const m = town([[0, 0, 10, 10, 7], [200, 0, 30, 30, 25]]);
    const B = createBlaze(2);
    ignite(B, 0);
    ignite(B, 1);
    run(B, m, 200, 3);
    expect(B.state[0]).toBe(BURN.fallen);
    expect(B.state[1]).toBe(BURN.shell);
  });

  it('firefighters on the block put a young fire out before it is lost', () => {
    const m = town([[10, 10, 10, 10, 7]]);
    const B = createBlaze(1);
    ignite(B, 0);
    run(B, m, 2, 4);
    for (let t = 0; t < 6 && B.state[0] === BURN.burning; t++) {
      douse(B, m, 0, 0, 10, 0.3);
      stepBlaze(B, m, 1, t);
    }
    expect(B.state[0]).toBe(BURN.out);
  });

  it('the block value follows its buildings: on fire while one burns, fuel goes down after', () => {
    const m = town([[10, 10, 10, 10, 7], [40, 10, 10, 10, 7], [200, 10, 10, 10, 7]]);
    const B = createBlaze(3);
    const fire = new Float32Array(100), fuel = new Float32Array(100).fill(1);
    ignite(B, 0);
    run(B, m, 8, 5);
    let was = blazeCells(B, m, 10, fire, fuel, new Set());
    expect(fire[0]).toBeGreaterThan(0.2);
    expect(fire[2]).toBe(0); // the street next door does not burn
    run(B, m, 200, 6);
    was = blazeCells(B, m, 10, fire, fuel, was);
    expect(fire[0]).toBe(0);
    expect(fuel[0]).toBeLessThan(0.6);
  });
});
