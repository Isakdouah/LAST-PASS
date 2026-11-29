// Holdouts: places where people gather to wait for daylight, pool their guns and shells,
// and hold the doors. All by math (numbers per place, one step per game minute).
//
// What makes a place hold (ISAK, 26 Nov 2026): a precinct or a fire station beats an ordinary
// apartment block, and a really crowded place is worst. So each place has:
//  - fort: how hard it is to get into (brick, steel doors, few windows on the ground floor);
//  - cap: how many it can shelter before crowding makes it weaker;
//  - screen: how well they check newcomers for bites (police and firefighters do; a hospital
//    takes the bitten in on purpose, which is why it goes bad from the inside).
// All numbers are guesses, chosen so the order above comes out of the math, not a script.
import type { NamedPlace } from '../map/places';
import type { World } from '../sim/outbreak';

export type HoldKind = 'precinct' | 'station' | 'apartments' | 'hospital';
export type HoldState = 'open' | 'holding' | 'roof' | 'fallen';

export interface Holdout {
  id: number;
  name: string;
  kind: HoldKind;
  x: number;
  y: number;
  fort: number;
  cap: number;
  screen: number;
  /** People inside (living). */
  people: number;
  armed: number;
  ammo: number;
  /** Of the people inside: bitten, not turned yet (nobody knows how many). */
  hidden: number;
  /** The dead inside the walls. */
  inside: number;
  /** 0..1: boards on the windows, cars across the door; grows while it is quiet. */
  boards: number;
  /** 0..1: share who know to aim for the head. */
  know: number;
  state: HoldState;
  fellAt: number;
  /** Most people it ever held. */
  peak: number;
  /** Until this game time, people further away are told to come here (your radio call). */
  routedUntil: number;
  /** Game time you last looked at it (telescope low over it during a pass). */
  seenAt: number;
  /** What it looked like then (what you know). */
  seen: { people: number; state: HoldState; pressure: number; ammo: number; lost?: number; floors?: number; lights?: number; sos?: boolean } | null;
  /** The dead put down from the walls. */
  downed: number;
  // Inside the building (Draft 14). Optional so old saves and tests still work.
  /** Storeys (from the map building; 3 if unknown). */
  floors?: number;
  /** Which map building it is (for the picture), -1 if none. */
  bid?: number;
  /** 0..1 lights on inside now. */
  lights?: number;
  /** Until this game time they keep the lights off (your advice, if they took it). */
  lightsOutUntil?: number;
  /** The door is broken: the dead come up the stairs. */
  breached?: boolean;
  /** Floors the dead hold, from the ground up. */
  lostFloors?: number;
  /** 0..1 how far the dead are into the floor being fought for. */
  push?: number;
  /** 0..1 how hard the fighting inside is right now (muzzle flashes in the windows). */
  fight?: number;
  /** On the roof, signalling for help. */
  sos?: boolean;
}

export interface Holdouts {
  list: Holdout[];
  /** Everyone who ever got inside one. */
  arrived: number;
}

/** Fort, room and screening by kind (guesses). */
/** door = how far past their room they let people in (police and firefighters shut the doors). */
export const KINDS: Record<HoldKind, { fort: number; cap: number; screen: number; pull: number; door: number; label: string }> = {
  precinct: { fort: 0.9, cap: 160, screen: 0.8, pull: 1.2, door: 1.05, label: 'precinct' },
  station: { fort: 0.75, cap: 90, screen: 0.7, pull: 1, door: 1.05, label: 'fire station' },
  apartments: { fort: 0.45, cap: 350, screen: 0.25, pull: 0.8, door: 1.3, label: 'apartment block' },
  hospital: { fort: 0.3, cap: 500, screen: 0, pull: 1.6, door: 1.6, label: 'hospital' },
};

const nbr8 = [-1, 0, 1];

/** Indoor fighting (guesses, to be checked in play). Close range in a hallway is easier to hit
 *  than a running shape in a dark street; in the dark inside it is worse; trained police and
 *  firefighters do better; and the last floor or the roof, with nowhere left to go, best. */
export const INDOOR = {
  /** Head-hit share per shot, lights on / lights off. */
  lit: 0.45,
  dark: 0.3,
  /** Added for police and firefighters. */
  trained: 0.1,
  /** Added on the last floor or the roof (a final stand: steady, close, every shot counts). */
  final: 0.15,
  /** How many of the dead the stairwell lets at the defenders at once. */
  stairs: 6,
  /** Most shooters who can hold one stairwell. */
  shooters: 8,
  /** How many come through the roof door at once. */
  roofDoor: 3,
};

/** Will they keep the lights off when you tell them to? (Guesses: police and firefighters
 *  listen; a hospital needs its lights for the patients.) */
export const LIGHTS_TAKE: Record<HoldKind, number> = { precinct: 0.9, station: 0.85, apartments: 0.6, hospital: 0.3 };

/** SPEAK: "turn the lights off." Their call; `roll` 0..1. Returns whether they took it. */
export function adviseLightsOut(h: Holdout, t: number, roll: number, minutes = 60): boolean {
  if (h.state === 'fallen' || roll >= LIGHTS_TAKE[h.kind]) return false;
  h.lightsOutUntil = t + minutes * 60;
  return true;
}

/** Are the lights on in there now (0..1)? People keep them on until the dead are close;
 *  police and firefighters put them out first; a hospital keeps its lights for the patients. */
export function lightsFor(h: Holdout, z: number, t: number): number {
  if ((h.lightsOutUntil ?? -1) > t) return 0;
  if (h.kind === 'hospital') return 1;
  if (h.kind === 'apartments') return z > 30 ? 0.35 : 0.85;
  return z > 8 ? 0 : 1;
}

/** The places that can become holdouts: every precinct, fire station and hospital, and the
 *  densest blocks of flats (from the census numbers), spaced apart. */
export function createHoldouts(places: NamedPlace[], w: World, flats = 10): Holdouts {
  const list: Holdout[] = [];
  const add = (kind: HoldKind, x: number, y: number, name: string) => {
    const k = KINDS[kind];
    list.push({ id: list.length, name, kind, x: Math.floor(x) + 0.5, y: Math.floor(y) + 0.5, fort: k.fort, cap: k.cap, screen: k.screen, people: 0, armed: 0, ammo: 0, hidden: 0, inside: 0, boards: 0, know: 0, state: 'open', fellAt: -1, peak: 0, routedUntil: -1, seenAt: -1, seen: null, downed: 0 });
  };
  for (const p of places) {
    if (p.x < 1 || p.y < 1 || p.x >= w.width - 1 || p.y >= w.height - 1) continue;
    if (!w.land[Math.floor(p.y) * w.width + Math.floor(p.x)]) continue;
    add(p.kind === 'police' ? 'precinct' : p.kind === 'fire' ? 'station' : 'hospital', p.x, p.y, p.name || p.kind);
  }
  // The densest blocks of flats, at least 10 cells (about 800 m) from any other holdout.
  const cells = [...w.healthy.keys()].filter((i) => w.land[i]).sort((a, b) => w.healthy[b] - w.healthy[a]);
  let made = 0;
  for (const i of cells) {
    if (made >= flats) break;
    const x = (i % w.width) + 0.5, y = Math.floor(i / w.width) + 0.5;
    if (list.some((h) => Math.hypot(h.x - x, h.y - y) < 10)) continue;
    let near = '', nd = 1e9;
    for (const p of places) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < nd) (nd = d), (near = p.name || '');
    }
    add('apartments', x, y, `Apartments near ${near.replace(/ \(2009\)$/, '')}`);
    made++;
  }
  return { list, arrived: 0 };
}

export const cellOf = (h: Holdout, w: World) => Math.floor(h.y) * w.width + Math.floor(h.x);

/** The dead pressing on the doors: in the cell, and half of those next door. */
export function pressure(h: Holdout, w: World): number {
  const cx = Math.floor(h.x), cy = Math.floor(h.y);
  let z = 0;
  for (const dy of nbr8)
    for (const dx of nbr8) {
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= w.width || y >= w.height) continue;
      z += w.infected[y * w.width + x] * (dx || dy ? 0.5 : 1);
    }
  return z;
}

/** How hard the place is to break into right now. Crowding past the room it has makes it
 *  weaker (people in the hallways, doors opened for one more family, no one in charge). */
export function defence(h: Holdout): number {
  const crowd = h.people / h.cap;
  const crowdK = crowd > 1 ? 1 / (crowd * crowd) : 1;
  const shooters = Math.min(h.armed, h.ammo / 4);
  return (h.fort * (1 + h.boards) * 40 + shooters * 2.5 * (0.5 + h.know)) * crowdK * (h.people > 0 ? 1 : 0);
}

export interface HoldEvents {
  fell: Holdout[];
  /** New people let in this minute, by holdout id. */
  joined: Map<number, number>;
}

/**
 * One game minute. `t` = game seconds; `dark` 0..1; `say` gets the odd radio line.
 * People come from nearby blocks when they know the dead are close; the routed place pulls
 * from further away. The armed pool their rounds. The dead at the door are shot from the
 * windows (noise: it draws more). If the dead outnumber what the place can stand, it can
 * break, and the bitten inside can turn and open it from within.
 */
export function stepHoldouts(H: Holdouts, w: World, t: number, dark: number, seed: number, say: (text: string) => void = () => {}, news = 1): HoldEvents {
  // Early on nobody thinks "hole up": it is a riot, a drug, an accident. Once the news is
  // out, people start to gather (news 0..1, from the TV and phones).
  const ready = Math.min(1, news * 1.2);
  let s = seed >>> 0 || 1;
  const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const ev: HoldEvents = { fell: [], joined: new Map() };
  const W = w.width;
  for (const h of H.list) {
    if (h.state === 'fallen') continue;
    const k = KINDS[h.kind];
    const ci = cellOf(h, w);
    const z = pressure(h, w);

    // 1. People arrive: those who know the dead are about, from the blocks around it.
    //    Routed by your call: from further off, and more of them believe it.
    const routed = h.routedUntil > t;
    const reach = routed ? 5 : 2;
    const room = Math.max(0, h.cap * k.door - h.people); // some keep letting people in past "full"
    let came = 0;
    const cx = Math.floor(h.x), cy = Math.floor(h.y);
    for (let dy = -reach; dy <= reach && room - came > 0.5; dy++)
      for (let dx = -reach; dx <= reach; dx++) {
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= W || y >= w.height) continue;
        const i = y * W + x;
        const hh = w.healthy[i];
        if (!w.land[i] || hh < 0.5) continue;
        const dist = Math.hypot(dx, dy);
        if (dist > reach + 0.5) continue;
        let near = 0.3 * z;
        for (const ey of nbr8)
          for (const ex of nbr8) {
            const xx = x + ex, yy = y + ey;
            if (xx >= 0 && yy >= 0 && xx < W && yy < w.height) near += w.infected[yy * W + xx] * (ex || ey ? 0.5 : 1);
          }
        const danger = near / (near + 0.05 * hh + 3);
        // On their own: the aware, when the dead are close. Told on the radio: some go before
        // the dead come (more of those who already know something is wrong).
        const own = w.aware[i] * danger * 0.12 * k.pull * ready;
        const told = routed ? 0.025 * (0.3 + w.aware[i]) : 0;
        const share = Math.min(0.25, (own + told) / (1 + dist * 0.6));
        const go = Math.min(hh * share, room - came);
        if (go <= 0) continue;
        const part = go / hh;
        const a = w.armed[i] * part, am = w.ammo[i] * part;
        w.healthy[i] -= go;
        w.armed[i] -= a;
        w.ammo[i] -= am;
        w.moving[i] = Math.max(0, Math.min(w.healthy[i], w.moving[i] * (1 - part)));
        // Some of them are bitten and say nothing; the screened places turn some away.
        const bitten = go * Math.min(0.25, (w.infected[i] / (hh + w.infected[i] + 1)) * 0.6) * (1 - h.screen);
        h.know = (h.know * h.people + w.know[i] * go) / (h.people + go);
        h.people += go;
        h.armed += a;
        h.ammo += am;
        h.hidden += bitten;
        came += go;
      }
    if (came > 0) {
      ev.joined.set(h.id, came);
      H.arrived += came;
      if (h.state === 'open' && h.people >= 15) {
        h.state = 'holding';
        say(`${h.name}: "We've got ${Math.round(h.people)} people in here. Doors are shut."`);
      }
    }
    h.peak = Math.max(h.peak, h.people);
    if (h.people < 1) continue;

    // Lights: lit windows in a dark city draw the dead from the streets around (and noise).
    const lit = (h.lights = lightsFor(h, z, t));
    if (lit > 0 && dark > 0.3) {
      const pull = 0.04 * lit * dark;
      for (const dy of nbr8)
        for (const dx of nbr8) {
          if (!dx && !dy) continue;
          const x = cx + dx, y = cy + dy;
          if (x < 0 || y < 0 || x >= W || y >= w.height) continue;
          const j = y * W + x;
          if (!w.land[j]) continue;
          const d = w.infected[j] * pull;
          w.infected[j] -= d;
          w.infected[ci] += d;
        }
    }
    let fight = 0;

    // 2. Boards go up while it is quiet enough to work.
    h.boards = Math.min(1, h.boards + (z < 5 ? 0.03 : 0.008) * Math.min(1, h.people / 20));

    // 3. Shooting from the windows: pooled rounds, the armed take turns.
    if (z > 0 && h.armed > 0 && h.ammo > 0 && !h.breached) {
      const shooters = Math.min(h.armed, 12 + h.armed * 0.2); // only so many windows
      const shots = Math.min(h.ammo, shooters * 3);
      const p = Math.max(0.05, (0.35 - 0.15 * dark) * (0.7 + 0.6 * h.know));
      const kills = Math.min(w.infected[ci] + 0.5 * z, shots * p * (0.25 + 0.6 * h.know));
      const here = Math.min(w.infected[ci], kills);
      w.infected[ci] -= here;
      w.fallen[ci] += here;
      // The rest from the street next door.
      let left = kills - here;
      for (const dy of nbr8)
        for (const dx of nbr8) {
          if (left <= 0 || (!dx && !dy)) continue;
          const x = cx + dx, y = cy + dy;
          if (x < 0 || y < 0 || x >= W || y >= w.height) continue;
          const j = y * W + x;
          const d = Math.min(w.infected[j], left);
          w.infected[j] -= d;
          w.fallen[j] += d;
          left -= d;
        }
      h.downed += kills - left;
      h.ammo -= shots;
      w.noise[ci] += shots; // and it draws more of them
      w.stats.shots += shots;
      h.know = Math.min(1, h.know + 0.01 * (1 - h.know));
      fight = Math.min(0.5, shots / 80);
    }

    // 4. The bitten turn (about an hour after the bite), among the living.
    if (h.hidden > 0) {
      const turn = h.hidden * 0.03;
      h.hidden -= turn;
      h.people -= turn;
      h.inside += turn;
    }

    // 5. Does the door break? The dead at the door against what the place can stand.
    const def = defence(h);
    const breakIn = z > def ? Math.min(0.5, ((z - def) / (def + 10)) * 0.3) : 0;
    if (!h.breached && r() < breakIn) {
      h.breached = true;
      say(`${h.name}: "They're through the door! Everyone upstairs, hold the stairs!"`);
    }
    if (h.breached) {
      // They come in through the broken door, as many as are pushing at it.
      const come = Math.min(w.infected[ci], 2 + 0.15 * w.infected[ci]);
      w.infected[ci] -= come;
      h.inside += come;
    }

    // 6. Inside: floor by floor. The stairwell lets only a few at the defenders at once.
    if (h.inside > 0.01) fight = Math.max(fight, indoorFight(h, w, ci, say));
    h.fight = fight;
    if (h.people < 1) {
      fall(h, w, ci, t, !h.breached, say);
      ev.fell.push(h);
      continue;
    }
    // Quiet again inside: they shut the door, and later take the floors back.
    if (h.inside < 0.5) {
      w.fallen[ci] += h.inside;
      h.inside = 0;
      if (h.breached && z < def * 0.5) h.breached = false;
      if (!h.breached && (h.lostFloors ?? 0) > 0 && r() < 0.05) {
        h.lostFloors = (h.lostFloors ?? 0) - 1;
        if (h.state === 'roof') (h.state = 'holding'), (h.sos = false);
      }
    }
  }
  return ev;
}

/** One minute of the fight inside. Returns how hard it was (0..1). */
function indoorFight(h: Holdout, w: World, ci: number, say: (text: string) => void): number {
  const floors = Math.max(1, h.floors ?? 3);
  const lost = h.lostFloors ?? 0;
  const roof = h.state === 'roof';
  const final = roof || lost >= floors - 1;
  const trained = h.kind === 'precinct' || h.kind === 'station';
  const p = ((h.lights ?? 1) > 0.5 ? INDOOR.lit : INDOOR.dark) * (0.7 + 0.6 * h.know) + (trained ? INDOOR.trained : 0) + (final ? INDOOR.final : 0);
  // Packed into the floors still held: panic in the hallways, nobody can swing or aim.
  const crowd = Math.min(3, Math.max(1, h.people / Math.max(1, (h.cap * Math.max(1, floors - lost)) / floors)));
  // On the roof only the one door: a few at a time, until it gives way.
  const door = roof && (h.push ?? 0) < 1;
  const front = Math.min(h.inside, door ? INDOOR.roofDoor : INDOOR.stairs * crowd);
  const sh = Math.max(0, Math.min(h.armed, h.ammo / 3, INDOOR.shooters));
  const shots = sh * 3;
  const shot = Math.min(front, shots * Math.min(0.95, p) * 0.5);
  // Everyone else with what they have: bats, axes, a fire extinguisher.
  const hands = Math.min(front - shot, Math.max(0, h.people - sh) * 0.02 * (0.5 + h.know) * (final ? 1.5 : 1) / crowd);
  const kills = shot + hands;
  h.inside -= kills;
  w.fallen[ci] += kills;
  h.downed += kills;
  h.ammo = Math.max(0, h.ammo - shots);
  w.stats.shots += shots;
  // The ones not stopped bite.
  const left = front - kills;
  const bites = Math.min(h.people, left * 0.3 * crowd);
  h.people -= bites;
  h.inside += bites;
  h.armed = Math.min(h.armed, h.people);
  h.hidden = Math.min(h.hidden, h.people);
  // They take the floor when they are not stopped; the living go up one.
  const before = h.push ?? 0;
  h.push = before + (left / (12 + sh * 3 + Math.min(h.people, 200) * 0.1)) * (roof ? 0.4 : 1);
  if (h.push >= 1 && !roof) {
    h.push = 0;
    h.lostFloors = lost + 1;
    if (h.lostFloors >= floors) {
      h.state = 'roof';
      h.sos = true;
      say(`${h.name}: "We're on the roof. ${Math.round(h.people)} of us. SOS, SOS, anyone who hears this-"`);
    } else say(`${h.name}: "They've got floor ${h.lostFloors}. We're holding the stairs to ${h.lostFloors + 1}."`);
  } else if (roof) {
    // The roof door does not hold for ever: tired arms, a hinge bending.
    h.push = Math.min(1, h.push + 0.015);
    if (before < 1 && h.push >= 1) say(`${h.name}: "The door's going! The door's-"`);
  }
  return Math.min(1, shots / 24 + left / 8);
}

function fall(h: Holdout, w: World, ci: number, t: number, fromInside: boolean, say: (text: string) => void) {
  // Most are caught in there; some get out into the street; some go down fighting.
  const caught = h.people * 0.6, ran = h.people * 0.3, lost = h.people * 0.1;
  w.infected[ci] += caught + h.inside; // the hidden bitten are among the people
  w.healthy[ci] += ran;
  w.moving[ci] += ran;
  w.armed[ci] += Math.min(h.armed, ran) * 0.5;
  w.fallen[ci] += lost;
  w.aware[ci] = 1;
  say(h.state === 'roof' ? `${h.name}: "They're on the roof. Tell my-" (static)` : fromInside ? `${h.name}: "Someone turned in here, they're inside, they're-" (static)` : `${h.name}: "They're on the stairs! Get up, get-" (static)`);
  h.people = 0;
  h.armed = 0;
  h.hidden = 0;
  h.inside = 0;
  h.state = 'fallen';
  h.fellAt = t;
  h.sos = false;
  h.fight = 0;
  h.breached = false;
}

/** Living people sheltering in holdouts right now. */
export function sheltered(H: Holdouts): number {
  let n = 0;
  for (const h of H.list) if (h.state !== 'fallen') n += h.people;
  return n;
}
/** The dead inside holdout walls (they count with the dead). */
export function insideDead(H: Holdouts): number {
  let n = 0;
  for (const h of H.list) if (h.state !== 'fallen') n += h.inside;
  return n;
}
