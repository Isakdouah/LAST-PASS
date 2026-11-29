// Preppers: small networks of households who planned for a bad night long before this one.
// Guns, rounds, food, a ham radio, a plan. When the news turns (or the dead turn up on the
// street) they do what they planned: drive to one house (link up), hold it while everyone
// gets there, then go. Most planned to leave the city; some planned to go and help hold a
// precinct, a fire station or a block of flats. All by math, like the holdouts: one step per
// game minute, numbers per group.
//
// The player never moves them. You can only watch (and later, patch them to a holdout).
// All numbers are guesses to be checked in play.
import type { World } from '../sim/outbreak';
import type { Holdouts } from './holdouts';

export type PrepPlan = 'leave' | 'hold';
export type PrepPhase = 'home' | 'linking' | 'together' | 'moving' | 'out' | 'joined' | 'lost';

export interface PrepNet {
  id: number;
  name: string;
  plan: PrepPlan;
  /** Where they link up (the house with the most guns), map cells. */
  rally: { x: number; y: number };
  /** Households still on their way to the rally house: where from, how many, minutes left. */
  coming: { x: number; y: number; people: number; armed: number; ammo: number; eta: number }[];
  /** The group (at the rally house or on the road). */
  x: number;
  y: number;
  people: number;
  armed: number;
  ammo: number;
  /** Everyone they started with. */
  start: number;
  /** Their home cells (to compare with the neighbours who stayed). */
  homes: number[];
  phase: PrepPhase;
  /** Minutes together at the rally house. */
  held: number;
  /** Where they are going: an exit or a holdout. */
  goal: { x: number; y: number; name: string; hold: number };
  path: { x: number; y: number }[];
  at: number;
  downed: number;
  /** A holdout you asked them to help (and they agreed), or undefined. */
  target?: number;
  /** When they act (news 0..1) and how long they sit tight once together (minutes). */
  nerve: number;
  sit: number;
  /** What happened, for the watch card. */
  log: { t: number; text: string }[];
}

export interface Preppers {
  list: PrepNet[];
}

/** Neighbourhoods the networks live in (approximate centres, read off a map; the networks
 *  themselves are made up). */
const HOMES: { name: string; lat: number; lon: number }[] = [
  { name: 'Northeast ham radio net', lat: 45.01, lon: -93.255 },
  { name: 'Longfellow family plan', lat: 44.94, lon: -93.218 },
  { name: 'Golden Valley church group', lat: 44.995, lon: -93.345 },
  { name: 'Richfield range club', lat: 44.88, lon: -93.28 },
  { name: 'Roseville 2-metre net', lat: 45.01, lon: -93.16 },
  { name: 'Columbia Heights deer camp', lat: 45.045, lon: -93.245 },
  { name: 'Highland Park neighbours', lat: 44.915, lon: -93.18 },
  { name: 'Maplewood hunting club', lat: 44.985, lon: -93.04 },
  { name: 'West St. Paul ham net', lat: 44.905, lon: -93.09 },
  { name: 'Robbinsdale family plan', lat: 45.03, lon: -93.335 },
  { name: 'Phillips block watch', lat: 44.955, lon: -93.262 },
  { name: "St. Anthony Park co-op", lat: 44.985, lon: -93.19 },
];

/** Tuning (guesses). */
export const PREP = {
  /** Share of networks that planned to leave the city (the rest go to a holdout). */
  leave: 0.6,
  /** News level (0..1) at which they act, if the dead have not come first. */
  news: 0.3,
  /** Head-hit share per shot: they practise, and they know to aim for the head. */
  aim: 0.5,
  /** Cells a minute on the road (cars on city streets, slowed by the dead). */
  speed: 3,
  /** Longest they wait at the rally house for the last household (minutes). */
  wait: 40,
  /** Once together they sit tight (bug in) until the dead press the house, the news says
   *  the city is lost, or this many minutes pass (guesses). */
  sitTight: 150,
  /** Each network's nerve differs: they act at news from this to this, and sit tight from
   *  this many minutes to this many (guesses, so they do not all move at once). */
  newsRange: [0.15, 0.75] as [number, number],
  sitRange: [40, 320] as [number, number],
  press: 12,
  lostNews: 2, // off: the news alone does not move them once they are together
};

export type Route = (a: { x: number; y: number }, b: { x: number; y: number }) => { x: number; y: number }[];
const straight: Route = (a, b) => {
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)));
  return Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n }));
};

function rng(seed: number) {
  // Mixed first: nearby seeds (one a minute) must not give nearby first numbers.
  let s = Math.imul((seed ^ 0x9e3779b9) >>> 0, 2654435761) >>> 0 || 1;
  const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  r();
  return r;
}

/** Map cells from lat/lon (the game map: 45.06 N to 44.87 N, 93.36 W to 93.00 W). */
export const toCell = (lat: number, lon: number, w: World) => ({ x: ((lon + 93.36) / 0.36) * w.width, y: ((45.06 - lat) / 0.19) * w.height });

/** 8 to 12 networks, households drawn from the people living in those blocks. */
export function createPreppers(w: World, seed: number, homes = HOMES): Preppers {
  const r = rng(seed);
  const pool = homes.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const n = Math.min(pool.length, 8 + Math.floor(r() * 5));
  const list: PrepNet[] = [];
  const holds = Math.round(n * (1 - PREP.leave));
  for (let k = 0; k < n; k++) {
    const c = toCell(pool[k].lat, pool[k].lon, w);
    const net: PrepNet = {
      id: k, name: pool[k].name, plan: k < holds ? 'hold' : 'leave', rally: { x: 0, y: 0 }, coming: [], x: 0, y: 0,
      people: 0, armed: 0, ammo: 0, start: 0, homes: [], phase: 'home', held: 0, goal: { x: 0, y: 0, name: '', hold: -1 }, path: [], at: 0, downed: 0, log: [], nerve: PREP.newsRange[0] + r() * (PREP.newsRange[1] - PREP.newsRange[0]), sit: PREP.sitRange[0] + r() * (PREP.sitRange[1] - PREP.sitRange[0]),
    };
    const houses = 3 + Math.floor(r() * 4);
    let most = -1;
    for (let h = 0; h < houses; h++) {
      let x = 0, y = 0, i = 0;
      for (let tries = 0; tries < 12; tries++) {
        x = Math.max(1, Math.min(w.width - 2, Math.floor(c.x + (r() - 0.5) * 10)));
        y = Math.max(1, Math.min(w.height - 2, Math.floor(c.y + (r() - 0.5) * 10)));
        i = y * w.width + x;
        if (w.land[i] && w.healthy[i] >= 6) break;
      }
      if (!w.land[i]) continue;
      const people = Math.min(w.healthy[i], 2 + Math.floor(r() * 4));
      if (people < 1) continue;
      const armed = Math.min(people, 1 + Math.floor(r() * 3));
      const ammo = 150 + Math.floor(r() * 450);
      // They come out of the block's numbers (nobody is counted twice).
      w.healthy[i] -= people;
      w.moving[i] = Math.min(w.moving[i], w.healthy[i]);
      w.armed[i] = Math.max(0, w.armed[i] - armed);
      net.coming.push({ x: x + 0.5, y: y + 0.5, people, armed, ammo, eta: -1 });
      net.homes.push(i);
      net.start += people;
      if (armed * 1000 + ammo > most) (most = armed * 1000 + ammo), (net.rally = { x: x + 0.5, y: y + 0.5 });
    }
    net.x = net.rally.x;
    net.y = net.rally.y;
    if (net.start > 0) list.push(net);
  }
  list.forEach((p, i) => (p.id = i));
  return { list };
}

/**
 * A fight in the open: a group against `dead` of the dead, for one minute. Returns what is
 * left of the dead and how many of the group were bitten (they turn later; here they are
 * counted as lost). `dark` 0..1 makes it harder to see.
 */
export function skirmish(g: { people: number; armed: number; ammo: number }, dead: number, dark: number, r: () => number): { left: number; bitten: number; shots: number } {
  const shots = Math.min(g.ammo, g.armed * 4);
  const p = PREP.aim * (1 - 0.3 * dark);
  const kills = Math.min(dead, shots * p);
  const left = dead - kills;
  // Each one still on its feet has a small chance a minute to get hold of someone.
  let bitten = 0;
  const reach = Math.min(left, g.people * 3);
  for (let k = 0; k < Math.ceil(reach); k++) if (r() < 0.025 * Math.min(1, reach - k)) bitten++;
  bitten = Math.min(g.people, bitten);
  g.ammo -= shots;
  g.people -= bitten;
  g.armed = Math.min(g.armed, g.people);
  return { left, bitten, shots };
}

/** Living in prepper groups right now (not yet out of the city or inside a holdout). */
export function prepAlive(P: Preppers): number {
  let n = 0;
  for (const p of P.list) {
    if (p.phase === 'out' || p.phase === 'joined' || p.phase === 'lost') continue;
    n += p.people;
    for (const c of p.coming) n += c.people;
  }
  return n;
}

/**
 * One game minute. `exits` = ways out (cells), `route` = street path between two points.
 * `say` gets their radio traffic (they are on the ham bands).
 */
export function stepPreppers(P: Preppers, w: World, H: Holdouts, t: number, dark: number, news: number, seed: number, exits: { x: number; y: number; name: string }[], route: Route = straight, say: (who: string, text: string) => void = () => {}) {
  const r = rng(seed);
  const W = w.width;
  const cell = (x: number, y: number) => Math.floor(y) * W + Math.floor(x);
  const note = (p: PrepNet, text: string, loud = false) => {
    p.log.push({ t, text });
    if (loud) say(p.name, text);
  };
  // Dead near a point (cells around it), and taking some of them out of the map to fight.
  const near = (x: number, y: number, rad: number) => {
    let z = 0;
    for (let dy = -rad; dy <= rad; dy++)
      for (let dx = -rad; dx <= rad; dx++) {
        const xx = Math.floor(x) + dx, yy = Math.floor(y) + dy;
        if (xx >= 0 && yy >= 0 && xx < W && yy < w.height) z += w.infected[yy * W + xx];
      }
    return z;
  };
  const fight = (p: PrepNet, share: number) => {
    const i = cell(p.x, p.y);
    const dead = w.infected[i] * share;
    if (dead < 0.5) return;
    const res = skirmish(p, dead, dark, r);
    const killed = dead - res.left;
    w.infected[i] -= killed;
    w.fallen[i] += killed;
    w.noise[i] += res.shots;
    w.stats.shots += res.shots;
    p.downed += killed;
    // The bitten: they turn, among the dead in this block.
    w.infected[i] += res.bitten;
    if (res.bitten > 0) note(p, `Lost ${res.bitten} near ${p.phase === 'moving' ? 'the road' : 'the rally house'}.`);
  };
  for (const p of P.list) {
    if (p.phase === 'out' || p.phase === 'joined' || p.phase === 'lost') continue;
    // 1. At home until the news turns or the dead show up near the rally house.
    if (p.phase === 'home') {
      if (news < p.nerve && near(p.rally.x, p.rally.y, 3) < 3) continue;
      p.phase = 'linking';
      for (const c of p.coming) c.eta = Math.ceil(Math.hypot(c.x - p.rally.x, c.y - p.rally.y) / PREP.speed) + 2;
      note(p, `"This is it. Everyone to the rally house, now. Bring the bags."`, true);
    }
    // 2. Households drive over; the dead in their own block can stop them.
    if (p.phase === 'linking' || p.phase === 'together') {
      for (const c of p.coming) {
        if (c.people <= 0) continue;
        if (c.eta > 0) {
          c.eta--;
          const i = cell(c.x, c.y);
          if (w.infected[i] > 4 && r() < Math.min(0.15, w.infected[i] * 0.004)) {
            const lost = Math.max(1, Math.round(c.people * 0.5));
            c.people -= lost;
            c.armed = Math.min(c.armed, c.people);
            w.infected[i] += lost;
            note(p, `A family was caught leaving home: ${lost} lost.`);
          }
          continue;
        }
        p.people += c.people;
        p.armed += c.armed;
        p.ammo += c.ammo;
        c.people = 0;
      }
      p.coming = p.coming.filter((c) => c.people > 0);
      p.phase = 'together';
      p.held++;
      // 3. Hold the house while they gather (they keep the lights off and shoot only when they must).
      fight(p, 0.3);
      if (p.people < 1 && !p.coming.length) {
        p.phase = 'lost';
        note(p, `No answer from the rally house.`, true);
        continue;
      }
      const gathered = !p.coming.length || p.held >= PREP.wait;
      const press = near(p.x, p.y, 1);
      if (p.people >= 1 && gathered && p.held < p.sit && press < PREP.press && news < PREP.lostNews) {
        if (!p.coming.length && !p.log.some((l) => l.text.startsWith('"All here'))) note(p, `"All here. ${Math.round(p.people)} of us. Lights off, we sit tight and listen."`, true);
        continue;
      }
      if (p.people >= 1 && gathered) {
        // 4. Go: out of the city, or to the holdout they planned to help.
        let goal = { x: 0, y: 0, name: '', hold: -1 }, best = Infinity;
        const asked = p.target !== undefined ? H.list[p.target] : undefined;
        if (asked && asked.state !== 'fallen') goal = { x: asked.x, y: asked.y, name: asked.name, hold: asked.id };
        else if (p.plan === 'hold') {
          for (const h of H.list) {
            if (h.state === 'fallen') continue;
            const d = Math.hypot(h.x - p.x, h.y - p.y);
            const sc = d + (h.kind === 'precinct' || h.kind === 'station' ? 0 : 6);
            if (sc < best) (best = sc), (goal = { x: h.x, y: h.y, name: h.name, hold: h.id });
          }
        }
        if (goal.hold < 0)
          for (const e of exits) {
            const d = Math.hypot(e.x - p.x, e.y - p.y);
            if (d < best) (best = d), (goal = { x: e.x, y: e.y, name: e.name, hold: -1 });
          }
        p.goal = goal;
        p.path = route({ x: p.x, y: p.y }, goal);
        if (p.path.length < 2) p.path = straight({ x: p.x, y: p.y }, goal);
        p.at = 0;
        p.phase = 'moving';
        note(p, goal.hold >= 0 ? `"Rolling to ${goal.name}. ${Math.round(p.people)} of us, ${Math.round(p.armed)} guns. Tell them not to shoot."` : `"Bugging out. ${Math.round(p.people)} of us, heading for ${goal.name}."`, true);
      }
      continue;
    }
    // 5. On the road: slower through the dead; they stop to fight when they must.
    if (p.phase === 'moving') {
      const i0 = cell(p.x, p.y);
      const speed = PREP.speed / (1 + w.infected[i0] / 25);
      let go = speed;
      const passed = new Set<number>();
      while (go > 0 && p.at < p.path.length - 1) {
        const a = p.path[p.at], b = p.path[p.at + 1];
        const seg = Math.hypot(b.x - a.x, b.y - a.y) || 0.01;
        const done = Math.hypot(p.x - a.x, p.y - a.y);
        const step = Math.min(go, seg - done);
        const f = (done + step) / seg;
        p.x = a.x + (b.x - a.x) * f;
        p.y = a.y + (b.y - a.y) * f;
        go -= step;
        passed.add(cell(p.x, p.y));
        if (f >= 0.999) p.at++;
      }
      // The dead in the blocks they drive through come after the cars.
      const here = cell(p.x, p.y);
      for (const j of passed) {
        if (j === here) continue;
        const d = w.infected[j] * 0.12;
        w.infected[j] -= d;
        w.infected[here] += d;
      }
      fight(p, 0.25);
      if (p.people < 1) {
        p.phase = 'lost';
        note(p, `Their last call cut off on the way to ${p.goal.name}.`, true);
        continue;
      }
      if (p.at >= p.path.length - 1) {
        if (p.goal.hold >= 0) {
          const h = H.list[p.goal.hold];
          if (h.state === 'fallen') {
            // Too late: on to the nearest way out.
            p.phase = 'together';
            p.held = PREP.wait;
            p.plan = 'leave';
            note(p, `${h.name} had already fallen when they got there.`, true);
            continue;
          }
          h.know = (h.know * h.people + 0.9 * p.people) / (h.people + p.people);
          h.people += p.people;
          h.armed += p.armed;
          h.ammo += p.ammo;
          if (h.state === 'open' && h.people >= 15) h.state = 'holding';
          p.phase = 'joined';
          note(p, `Made it into ${h.name}: ${Math.round(p.people)} people, ${Math.round(p.armed)} guns, ${Math.round(p.ammo)} rounds.`, true);
        } else {
          w.stats.escaped += p.people;
          p.phase = 'out';
          note(p, `Out of the city by ${p.goal.name}: ${Math.round(p.people)} of ${p.start}.`, true);
        }
      }
    }
  }
}
