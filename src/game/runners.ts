// Runners and factions. Some people with a terminal illness (cancer, heart or kidney
// failure) find the dead walk past them, as if they were already counted. A few of them,
// the ones who can still walk, choose to use it: they carry rounds, word and medicine from
// one holdout to the next. They tire; each trip costs them, and in the end they stop.
// (ISAK's call, 29 Nov 2026, knowing the idea is close to a film's twist.)
//
// Holdouts linked by runners (or by preppers on the ham bands) become one group: a faction.
// Factions are only named in the dawn report. All by math; numbers are guesses.
import type { World } from '../sim/outbreak';
import type { Holdout, Holdouts } from './holdouts';
import type { Preppers } from './preppers';

export const ILLNESS = ['cancer', 'heart failure', 'kidney failure', 'cancer', 'lung disease'] as const;

export interface Runner {
  id: number;
  /** What they are dying of (shown in the log, plainly). */
  illness: (typeof ILLNESS)[number];
  /** Where they set out from (holdout id), and where they are going (-1 resting). */
  home: number;
  from: number;
  to: number;
  x: number;
  y: number;
  /** 0..1 strength left: each trip and each hour costs some. */
  strength: number;
  /** Rounds they carry. */
  cargo: number;
  trips: number;
  phase: 'resting' | 'running' | 'done' | 'lost';
  rest: number;
  log: { t: number; text: string }[];
}

export interface Runners {
  list: Runner[];
  /** Pairs of holdout ids that know of each other and help each other. */
  links: Set<string>;
}

export const RUN = {
  /** Share of a hospital's people who are terminally ill and can still walk (guess). */
  share: 0.006,
  most: 3,
  /** Map cells a minute (a slow walk, about 50 m a minute). */
  speed: 0.6,
  /** Strength each trip costs, and each hour on top (guesses). */
  tripCost: 0.22,
  hourCost: 0.04,
  /** Furthest they will go (cells, about 2 km). */
  reach: 25,
  /** Chance a trip ends at a frightened holdout door with a shot (guess). */
  doorShot: 0.03,
  /** Most rounds one person carries. */
  carry: 180,
};

export function createRunners(): Runners {
  return { list: [], links: new Set() };
}

export const linkKey = (a: number, b: number) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Holdouts in the same group as `id` (linked directly or through others). */
export function factionOf(R: Runners, id: number): number[] {
  const seen = new Set([id]);
  const todo = [id];
  while (todo.length) {
    const a = todo.pop()!;
    for (const k of R.links) {
      const [x, y] = k.split('|').map(Number);
      const o = x === a ? y : y === a ? x : -1;
      if (o >= 0 && !seen.has(o)) seen.add(o), todo.push(o);
    }
  }
  return [...seen];
}

/** Every group of two or more holdouts still holding, with a name from its strongest member. */
export function factions(R: Runners, H: Holdouts): { name: string; members: Holdout[]; people: number }[] {
  const done = new Set<number>();
  const out: { name: string; members: Holdout[]; people: number }[] = [];
  for (const h of H.list) {
    if (done.has(h.id)) continue;
    const ids = factionOf(R, h.id);
    ids.forEach((i) => done.add(i));
    const members = ids.map((i) => H.list[i]).filter((q) => q.state !== 'fallen' && q.people >= 1);
    if (members.length < 2) continue;
    members.sort((a, b) => b.people - a.people);
    const lead = members[0];
    const short = lead.name.replace(/^Apartments near /, '').replace(/ \(2009\)$/, '');
    out.push({ name: `the ${short} group`, members, people: members.reduce((a, q) => a + q.people, 0) });
  }
  return out.sort((a, b) => b.people - a.people);
}

/**
 * One game minute. Hospitals that hold send out the ones who volunteer; runners carry
 * rounds from the holdout with the most per gun to the one with the fewest, and the word
 * on aiming for the head. Prepper networks that went into holdouts link them by radio.
 */
export function stepRunners(R: Runners, H: Holdouts, w: World, t: number, seed: number, P?: Preppers, say: (text: string) => void = () => {}) {
  // Mixed first: nearby seeds (one a minute) must not give nearby first numbers.
  let s = Math.imul((seed ^ 0x9e3779b9) >>> 0, 2654435761) >>> 0 || 1;
  const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  r();
  const alive = (q: Holdout) => q.state !== 'fallen' && q.people >= 1;
  // Preppers inside holdouts talk on the ham bands: their holdouts know of each other.
  if (P) {
    const ins = P.list.filter((p) => p.phase === 'joined' && p.goal.hold >= 0 && alive(H.list[p.goal.hold])).map((p) => p.goal.hold);
    for (let i = 0; i < ins.length; i++) for (let j = i + 1; j < ins.length; j++) if (ins[i] !== ins[j]) R.links.add(linkKey(ins[i], ins[j]));
  }
  // New volunteers at hospitals that hold.
  for (const h of H.list) {
    if (h.kind !== 'hospital' || !alive(h) || h.people < 40) continue;
    const have = R.list.filter((q) => q.home === h.id).length;
    const could = Math.min(RUN.most, Math.floor(h.people * RUN.share));
    if (have >= could || r() > 0.05) continue;
    h.people -= 1;
    const ill = ILLNESS[Math.floor(r() * ILLNESS.length)];
    R.list.push({ id: R.list.length, illness: ill, home: h.id, from: h.id, to: -1, x: h.x, y: h.y, strength: 0.6 + r() * 0.4, cargo: 0, trips: 0, phase: 'resting', rest: 0, log: [] });
    say(`${h.name}: "One of our patients, ${ill}, says the dead walk right past them. They want to carry for us."`);
  }
  for (const q of R.list) {
    if (q.phase === 'done' || q.phase === 'lost') continue;
    q.strength -= RUN.hourCost / 60;
    if (q.phase === 'resting') {
      if (q.rest-- > 0) continue;
      const at = H.list[q.from];
      if (q.strength < RUN.tripCost * 0.5) {
        q.phase = 'done';
        if (alive(at)) at.people += 1;
        else w.healthy[Math.floor(q.y) * w.width + Math.floor(q.x)] += 1;
        q.log.push({ t, text: `Too weak to go on after ${q.trips} trips. Stays at ${at.name}.` });
        continue;
      }
      // Where the help is needed: the holdout nearby with the fewest rounds per gun.
      const near = H.list.filter((o) => o.id !== q.from && alive(o) && Math.hypot(o.x - q.x, o.y - q.y) <= RUN.reach);
      if (!near.length) {
        q.rest = 30;
        continue;
      }
      const per = (o: Holdout) => o.ammo / Math.max(1, o.armed);
      near.sort((a, b) => per(a) - per(b));
      const to = near[0];
      // Pick up rounds where they are, if this place has more to spare than the other.
      if (alive(at) && per(at) > per(to) * 1.5 && at.ammo > 100) {
        const take = Math.min(RUN.carry, at.ammo * 0.15);
        at.ammo -= take;
        q.cargo = take;
      }
      q.to = to.id;
      q.phase = 'running';
      continue;
    }
    // Running: the dead pass them by. Slow, and slower as they tire.
    const to = H.list[q.to];
    const dx = to.x - q.x, dy = to.y - q.y, d = Math.hypot(dx, dy);
    const v = RUN.speed * (0.5 + q.strength * 0.5);
    if (d > v) {
      q.x += (dx / d) * v;
      q.y += (dy / d) * v;
      continue;
    }
    q.x = to.x;
    q.y = to.y;
    q.trips++;
    q.strength -= RUN.tripCost;
    const from = H.list[q.from];
    if (!alive(to)) {
      // Too late. Back to where they came from, cargo and all.
      q.log.push({ t, text: `${to.name} had fallen when they got there.` });
      q.to = from.id;
      q.from = to.id;
      if (!alive(from)) {
        q.phase = 'done';
        w.healthy[Math.floor(q.y) * w.width + Math.floor(q.x)] += 1;
        w.ammo[Math.floor(q.y) * w.width + Math.floor(q.x)] += q.cargo;
        q.cargo = 0;
      }
      continue;
    }
    if (r() < RUN.doorShot) {
      // Frightened people at a dark door, someone walking calmly up through the dead.
      q.phase = 'lost';
      w.fallen[Math.floor(q.y) * w.width + Math.floor(q.x)] += 1;
      to.ammo += q.cargo;
      q.log.push({ t, text: `Shot at the door of ${to.name} by someone who thought they were one of the dead.` });
      say(`${to.name}: "Oh God. That was one of the runners. Nobody told us."`);
      q.cargo = 0;
      R.links.add(linkKey(from.id, to.id));
      continue;
    }
    to.ammo += q.cargo;
    // The word travels with them: aim for the head; keep the lights off.
    to.know = Math.max(to.know, Math.min(from.know, 0.9) * 0.9);
    R.links.add(linkKey(from.id, to.id));
    q.log.push({ t, text: `Reached ${to.name} from ${from.name}${q.cargo >= 1 ? ` with ${Math.round(q.cargo)} rounds` : ''}.` });
    q.cargo = 0;
    q.from = to.id;
    q.to = -1;
    q.phase = 'resting';
    q.rest = 20 + Math.floor(r() * 30);
  }
}

/** Runners still carrying (living, not counted in any holdout). */
export function runnersAlive(R: Runners): number {
  return R.list.filter((q) => q.phase === 'running' || q.phase === 'resting').length;
}
