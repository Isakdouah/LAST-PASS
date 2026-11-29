import { describe, expect, it } from 'vitest';
import { count, createWorld } from '../sim/outbreak';
import { createHoldouts, sheltered } from './holdouts';
import { createRunners, factions, linkKey, RUN, runnersAlive, stepRunners } from './runners';

function city() {
  const w = createWorld(40, 40);
  w.land.fill(1);
  const H = createHoldouts([{ x: 10, y: 10, kind: 'hospital', name: 'Hospital' }, { x: 22, y: 10, kind: 'police', name: 'Precinct' }, { x: 10, y: 24, kind: 'fire', name: 'Station' }, { x: 38, y: 38, kind: 'fire', name: 'Far station' }], w, 0);
  for (const h of H.list) (h.people = 80), (h.state = 'holding'), (h.armed = 10);
  H.list[0].people = 500;
  H.list[0].ammo = 3000;
  H.list[0].know = 0.8;
  H.list[1].ammo = 20;
  H.list[2].ammo = 40;
  // The streets between are full of the dead: the runners walk through anyway.
  w.infected.fill(30);
  return { w, H };
}

describe('runners (the terminally ill the dead pass by)', () => {
  it('a hospital that holds sends a few out; they carry rounds to where they are short', () => {
    const { w, H } = city();
    const R = createRunners();
    for (let m = 0; m < 240; m++) stepRunners(R, H, w, m * 60, m + 1);
    expect(R.list.length).toBeGreaterThan(0);
    expect(R.list.length).toBeLessThanOrEqual(RUN.most);
    expect(H.list[1].ammo + H.list[2].ammo).toBeGreaterThan(200);
    // The word on aiming for the head goes with them.
    expect(Math.max(H.list[1].know, H.list[2].know)).toBeGreaterThan(0.5);
  });
  it('they tire: after a few trips they stop', () => {
    const { w, H } = city();
    const R = createRunners();
    for (let m = 0; m < 1440; m++) stepRunners(R, H, w, m * 60, m + 3);
    expect(R.list.every((q) => q.phase === 'done' || q.phase === 'lost')).toBe(true);
    expect(Math.max(...R.list.map((q) => q.trips))).toBeLessThan(8);
  });
  it('places they link become one group; one too far away stays alone', () => {
    const { w, H } = city();
    const R = createRunners();
    for (let m = 0; m < 300; m++) stepRunners(R, H, w, m * 60, m + 5);
    const f = factions(R, H);
    expect(f.length).toBe(1);
    expect(f[0].members.map((q) => q.name)).toContain('Hospital');
    expect(f[0].members.map((q) => q.name)).not.toContain('Far station');
    expect(f[0].name).toBe('the Hospital group');
  });
  it('nobody and no rounds appear or vanish', () => {
    const { w, H } = city();
    const R = createRunners();
    const people = () => count(w.healthy) + count(w.fallen) + sheltered(H) + runnersAlive(R);
    const rounds = () => count(w.ammo) + H.list.reduce((a, h) => a + h.ammo, 0) + R.list.reduce((a, q) => a + q.cargo, 0);
    const p0 = people(), a0 = rounds();
    for (let m = 0; m < 600; m++) stepRunners(R, H, w, m * 60, m + 9);
    expect(Math.abs(people() - p0)).toBeLessThan(0.01);
    expect(Math.abs(rounds() - a0)).toBeLessThan(0.5);
    expect(linkKey(3, 1)).toBe(linkKey(1, 3));
  });
});
