import { describe, expect, it } from 'vitest';
import { count, createWorld } from '../sim/outbreak';
import { createHoldouts } from './holdouts';
import { createPreppers, prepAlive, skirmish, stepPreppers } from './preppers';

const homes = Array.from({ length: 12 }, (_, k) => ({ name: `Net ${k}`, lat: 45.06 - (0.19 * (10 + (k % 4) * 10)) / 60, lon: -93.36 + (0.36 * (10 + Math.floor(k / 4) * 15)) / 60 }));

function town() {
  const w = createWorld(60, 60);
  w.land.fill(1);
  w.healthy.fill(60);
  return w;
}

describe('preppers', () => {
  it('8 to 12 networks; about 60% plan to leave, the rest to help a holdout', () => {
    for (let s = 1; s < 20; s++) {
      const P = createPreppers(town(), s, homes);
      expect(P.list.length).toBeGreaterThanOrEqual(8);
      expect(P.list.length).toBeLessThanOrEqual(12);
      const leave = P.list.filter((p) => p.plan === 'leave').length / P.list.length;
      expect(leave).toBeGreaterThan(0.5);
      expect(leave).toBeLessThan(0.7);
    }
  });

  it('four armed with rounds beat twenty of the dead in the open most of the time', () => {
    let won = 0;
    for (let s = 0; s < 200; s++) {
      let st = (s * 2654435761) >>> 0 || 1;
      const r = () => ((st = (st * 1664525 + 1013904223) >>> 0) / 4294967296);
      const g = { people: 6, armed: 4, ammo: 300 };
      let dead = 20;
      for (let m = 0; m < 30 && dead > 0.5 && g.people >= 1; m++) dead = skirmish(g, dead, 0.8, r).left;
      if (dead <= 0.5 && g.people >= 5) won++;
    }
    expect(won / 200).toBeGreaterThan(0.6);
  });

  it('they wait for the news, link up, then leave the city', () => {
    const w = town();
    const H = createHoldouts([], w, 0);
    const P = createPreppers(w, 3, homes);
    const exits = [{ x: 59, y: 30, name: 'east road' }];
    for (let m = 0; m < 30; m++) stepPreppers(P, w, H, m * 60, 0.8, 0, m, exits);
    expect(P.list.every((p) => p.phase === 'home')).toBe(true);
    for (let m = 30; m < 450; m++) stepPreppers(P, w, H, m * 60, 0.8, 1, m, exits);
    const out = P.list.filter((p) => p.plan === 'leave' && p.phase === 'out').length;
    expect(out).toBe(P.list.filter((p) => p.plan === 'leave').length);
  });

  it('the ones who planned to help bring people, guns and rounds into a holdout', () => {
    const w = town();
    const H = createHoldouts([{ x: 30, y: 30, kind: 'police', name: 'Precinct' }], w, 0);
    const P = createPreppers(w, 5, homes);
    const before = { p: H.list[0].people, a: H.list[0].armed };
    for (let m = 0; m < 450; m++) stepPreppers(P, w, H, m * 60, 0.8, 1, m, [{ x: 59, y: 30, name: "east" }]);
    const helpers = P.list.filter((p) => p.plan === 'hold');
    expect(helpers.every((p) => p.phase === 'joined')).toBe(true);
    expect(H.list[0].people).toBeGreaterThan(before.p + 10);
    expect(H.list[0].armed).toBeGreaterThan(before.a + 5);
  });

  it('nobody appears or vanishes', () => {
    const w = town();
    for (let i = 0; i < 60; i++) w.infected[30 * 60 + i] = 8;
    const H = createHoldouts([{ x: 30, y: 20, kind: 'fire', name: 'Station' }], w, 0);
    const sum = () => count(w.healthy) + count(w.infected) + count(w.fallen) + H.list[0].people + prepAlive(P) + w.stats.escaped;
    const P = createPreppers(w, 9, homes);
    const before = sum();
    for (let m = 0; m < 200; m++) stepPreppers(P, w, H, m * 60, 0.8, 1, m, [{ x: 59, y: 50, name: 'south-east' }]);
    expect(Math.abs(sum() - before)).toBeLessThan(0.5);
  });

  it('they live through the night far more often than the neighbours they left behind', () => {
    // The dead sweep through every block; ordinary people stay put and lose a third an hour.
    const w = town();
    const H = createHoldouts([], w, 0);
    const P = createPreppers(w, 11, homes);
    const start = P.list.reduce((a, p) => a + p.start, 0);
    for (let m = 0; m < 240; m++) {
      for (let i = 0; i < w.healthy.length; i++) {
        const bit = w.healthy[i] * 0.006;
        w.healthy[i] -= bit;
        w.infected[i] += bit;
      }
      stepPreppers(P, w, H, m * 60, 0.8, m > 20 ? 1 : 0, m, [{ x: 59, y: 30, name: 'east' }]);
    }
    const neighbours = count(w.healthy) / (60 * 60 * 60);
    const preppers = (prepAlive(P) + w.stats.escaped) / start;
    expect(preppers).toBeGreaterThan(neighbours * 2);
  });
});
