// Street level: near the camera, the people in an area become individuals.
// Most people are indoors (and late at night, asleep); only those outside are drawn, and
// the rest come out when their street goes into chaos, or are caught when the dead get in.
// Every person has a skill, maybe a gun, maybe something to swing, and a temper.
// Guns miss a lot (RAND: New York police hit 18-37% of shots); a hit is not a kill unless
// it is the head; body hits knock the dead down (they get up), and some become crawlers.
// Misses fly on and can hit the living.
// A catch is a sequence: the dead lunge, grab, and the pair go down together; the person
// struggles and may break free or be pulled free by friends; two of the dead on one person
// (three on the trained) is death; the bitten fall, convulse and rise fast in 8-15 s.
// People run to their cars and drive, until the road jams.
// Positions are in map cells (1 cell is about 79 m); speeds and ranges are set in metres
// and seconds of game time, so the street looks right at any zoom.
import { endNode, nearestRoad, pointAt, RoadNet, RoadPoint } from './roadnet';
import { at, buildNav, FieldJob, fieldRun, fieldStart, follow, Nav, sees, UNREACHED } from './nav';
import { CAR_SHARE, EVENING, Env, headShare, hitChance, outsideShare, rng, SKILL, World } from './outbreak';

export const enum Kind {
  Living = 0,
  Dead = 1,
  Fallen = 2,
}

export const enum Role {
  Civilian = 0,
  Police = 1,
  Hunter = 2,
  Soldier = 3,
  /** Firefighters: trained, an axe, a crew that sticks together. */
  Fire = 4,
}

export const enum Gun {
  None = 0,
  Handgun = 1,
  Shotgun = 2,
  Rifle = 3,
  AR15 = 4,
  AK = 5,
}

/**
 * The guns (our game numbers, guesses tuned for play, not ballistics):
 * aim = how much easier a hit is than with a handgun (two hands, a stock, sights);
 * range = metres they will shoot at; cool = seconds between aimed shots for someone trained
 * (people without training take longer); knock = seconds a body hit puts one of the dead down;
 * cripple = chance a body hit takes the legs; head = how much more often a hit is the head.
 * A shotgun is deadly close and poor past 25 m. A semi-automatic rifle in the hands of
 * someone who knows to aim for the head can stop a crowd.
 */
export const GUNS = [
  { name: 'none', aim: 0, range: 0, cool: 1, knock: 0, cripple: 0, head: 0 },
  { name: 'handgun', aim: 1, range: 60, cool: 0.6, knock: 1.5, cripple: 0.08, head: 1 },
  { name: '12-gauge shotgun', aim: 1.6, range: 35, cool: 1.0, knock: 3, cripple: 0.3, head: 1.1 },
  { name: 'hunting rifle', aim: 1.8, range: 150, cool: 1.8, knock: 2.5, cripple: 0.3, head: 1.35 },
  { name: 'AR-15', aim: 1.6, range: 120, cool: 0.35, knock: 2, cripple: 0.25, head: 1.3 },
  { name: 'AK-47 (semi-auto copy)', aim: 1.4, range: 110, cool: 0.35, knock: 2.5, cripple: 0.3, head: 1.15 },
];
/** How well a gun does at a distance (shotguns fall off fast). */
export function gunAim(gun: Gun, metres: number): number {
  const g = GUNS[gun] ?? GUNS[1];
  if (gun === Gun.Shotgun) return metres <= 15 ? 1.9 : metres <= 25 ? 1.2 : 0.8;
  return g.aim;
}
/** Which gun an armed person has, by the dice (guesses for Minnesota, 2009: a hunting state,
 *  most guns at home are handguns, shotguns and deer rifles; a few military-style rifles).
 *  Police: a duty handgun; some patrol cars carry a shotgun or a patrol rifle. */
export function pickGun(role: Role, r: () => number): Gun {
  const t = r();
  if (role === Role.Police) return t < 0.65 ? Gun.Handgun : t < 0.85 ? Gun.Shotgun : Gun.AR15;
  if (role === Role.Soldier) return Gun.AR15;
  if (role === Role.Hunter) return t < 0.55 ? Gun.Rifle : t < 0.85 ? Gun.Shotgun : Gun.AR15;
  return t < 0.5 ? Gun.Handgun : t < 0.75 ? Gun.Shotgun : t < 0.9 ? Gun.Rifle : t < 0.97 ? Gun.AR15 : Gun.AK;
}
/** Shooting range (map cells) for whatever they carry. */
const gunRange = (a: Agent) => m((GUNS[a.gun] ?? GUNS[1]).range);

/** Things people grab. Share = how many have it to hand (guess; many have nothing).
 *  kill = chance one swing puts one down for good (a blow to the head); knock = knocks it over. */
export const WEAPONS = [
  { name: 'bare hands', share: 0.45, kill: 0.01, knock: 0.08 },
  { name: 'kitchen knife', share: 0.15, kill: 0.1, knock: 0.04 },
  { name: 'baseball bat', share: 0.1, kill: 0.14, knock: 0.4 },
  { name: 'hockey stick', share: 0.1, kill: 0.06, knock: 0.35 },
  { name: 'crowbar', share: 0.08, kill: 0.18, knock: 0.35 },
  { name: 'frying pan', share: 0.05, kill: 0.05, knock: 0.3 },
  { name: 'hammer', share: 0.04, kill: 0.15, knock: 0.2 },
  { name: 'machete', share: 0.03, kill: 0.3, knock: 0.3 },
  // Firefighters carry one (a flat-head axe, from the truck). Nobody else draws it.
  { name: 'fire axe', share: 0, kill: 0.32, knock: 0.35 },
];
export const AXE = 8;

export interface Agent {
  x: number;
  y: number;
  /** Where they were at the start of the last step (the picture slides between). */
  px: number;
  py: number;
  vx: number;
  vy: number;
  kind: Kind;
  role: Role;
  /** 0..1, how scared; scared people run faster and shoot worse. */
  fear: number;
  /** Rounds left; 0 = no gun or out of ammo. */
  ammo: number;
  armed: boolean;
  gun: Gun;
  /** Base hit chance per shot (calm, close, good light). */
  skill: number;
  /** Index into WEAPONS: what they swing when it comes to that. */
  weapon: number;
  /** 0..1: knows to go for the head (learned, heard, or seen). */
  know: number;
  /** 0..1: fights rather than runs. */
  bold: number;
  hasCar: boolean;
  /** 0 on foot, 1 driving, 2 trying to get to their car. */
  car: number;
  /** Seconds the car has been stuck. */
  stuck: number;
  /** Driving on the road network: edge, metres from its start, direction (+1 / -1),
   *  speed (m/s), and the turn already chosen at the next junction (-1 = none yet). */
  road: number;
  along: number;
  dir: number;
  spd: number;
  nxt: number;
  nxtDir: number;
  nxtTurn: number;
  /** Stable number for this person (colours, names), never reused. */
  uid: number;
  /** Bitten: seconds until they turn (-1 = not bitten). They lie convulsing till then. */
  turn: number;
  /** The dead: who they have hold of. */
  hold: Agent | null;
  /** The living: seconds of struggle left while held (0 = free), and how many hold them. */
  grip: number;
  held: number;
  /** The dead: seconds left in a lunge (they crouch and leap). */
  lunge: number;
  /** The dead: seconds since they rose (fresh ones are fastest); -1 = not fresh. */
  fresh: number;
  /** The dead: seconds still knocked down. */
  down: number;
  /** The dead: legs gone, crawling. */
  crawl: boolean;
  /** Seconds until the next shot or swing. */
  cooldown: number;
  /** Frames left to draw a muzzle flash. */
  flash: number;
  /** Facing, radians (for drawing). */
  face: number;
  /** Cached nearest threat or prey, re-checked every few steps (saves time). */
  tgt: Agent | null;
  think: number;
  /** Left the area (drove off): removed at the end of the step. */
  gone: boolean;
  /** The living: passed over by the dead (see SPARED). */
  spared: boolean;
  /** Seconds in a row they wanted to move but could not (for the test bot: should stay low). */
  bump: number;
  /** One of the dead they can see and shoot at (re-checked every few steps). */
  aim: Agent | null;
  /** Seconds left settled in a group (they stay put rather than shuffling in and out). */
  rest: number;
  /** Fight (> 0) or flight (< 0): seconds left before they think again. */
  mind: number;
  /** Easing out of someone's footsteps: sign = which side, size = seconds left. */
  ease: number;
  /** Crew of a responder vehicle (its id), or -1. One drawn crew member is one real person. */
  unit: number;
}

export interface Bullet {
  x: number;
  y: number;
  dx: number; // cells per second
  dy: number;
  life: number; // seconds left
  px: number; // previous position, for the tracer streak
  py: number;
  /** Who it was aimed at, and whether the shot was true (decided when fired). */
  target: Agent | null;
  hit: boolean;
  head: boolean;
  gun: Gun;
  from: Agent | null;
}

export interface Mark {
  x: number;
  y: number;
  t: number; // seconds left
}

export interface StreetStats {
  shots: number;
  hits: number;
  heads: number;
  /** Bullets that hit a living person (missed shots and suspicion). */
  stray: number;
  /** The living killed on purpose by the living (someone they thought was bitten). */
  fights: number;
  /** The dead put down by hand. */
  melee: number;
  bites: number;
  /** Knocked-down dead that got back up: proof that only the head counts. */
  getUps: number;
  /** Grabs; people killed by a pile-on; people who broke free; pulled free by friends; turned. */
  grabs: number;
  eaten: number;
  freed: number;
  rescues: number;
  turned: number;
  crawlers: number;
  /** Cars that got out of the area. */
  drove: number;
  /** Cars that crashed, and cars left behind in a jam. */
  crashes: number;
  abandoned: number;
  /** People who came out of buildings, and people caught inside. */
  cameOut: number;
  caughtInside: number;
  /** Shots fired at something the shooter could not see (should be 0). */
  blind: number;
}

export interface Exit {
  x: number;
  y: number;
  armed: boolean;
  ammo: number;
}

export interface Wreck {
  x: number;
  y: number;
  face: number;
  /** Seconds it still burns (0 = not on fire, just dead or left). */
  burn: number;
  /** Crashed (true) or just left in a jam (false). */
  crashed: boolean;
  uid: number;
}

export interface Street {
  x0: number;
  y0: number;
  w: number;
  h: number;
  /** How many real people one drawn person stands for. */
  scale: number;
  agents: Agent[];
  bullets: Bullet[];
  /** Where shots were fired recently: the dead come to the noise. */
  noise: Mark[];
  /** Bullet impacts (puffs) and blood, for drawing. */
  puffs: Mark[];
  blood: { x: number; y: number }[];
  /** Shots fired in the last step (for sound). */
  shots: number;
  /** Real people indoors, per cell of the area (not drawn), with their guns. */
  indoor: Float32Array;
  indoorArmed: Float32Array;
  indoorAmmo: Float32Array;
  /** 0..1 per cell: how many indoors know (lights on, doors barricaded). */
  aware: Float32Array;
  /** Fractions of a drawn person waiting to come out / turn inside. */
  pendOut: Float32Array;
  pendDead: Float32Array;
  /** Cars that drove out of the area since the session last looked. */
  exits: Exit[];
  /** Crashed and abandoned cars: they stay where they stopped and block the lane. */
  wrecks: Wreck[];
  stats: StreetStats;
  /** Finding the way on foot (see nav.ts): the grid, and walking distance to the nearest
   *  living person, the nearest of the dead, and somewhere safe. Rebuilt twice a second. */
  nav?: Nav;
  fLive?: Uint16Array;
  fDead?: Uint16Array;
  fSafe?: Uint16Array;
  navT: number;
  /** A way-finding map is due (navWork). */
  navDue?: boolean;
  /** Steps so far (some checks take turns by step). */
  stepNo?: number;
  /** Where the wrecks are, by 2 m square (cached; wrecks do not move). */
  wreckB?: { key: string; map: Map<number, number[]>; box: number[] };
  /** The game spreads the way-finding search over frames (navWork between steps). */
  navAsync?: boolean;
  navJob?: { which: number; job: FieldJob };
  navSpare?: Uint16Array;
  navDanger?: Uint8Array;
  navK?: number;
}

export const M = 79; // metres per cell
/** Inside a building? (People walk around buildings; walls stop bullets.) */
export type Blocked = (x: number, y: number) => boolean;
const open: Blocked = () => false;
const anyRoad: Blocked = () => true;
const m = (metres: number) => metres / M;
/** Metres per second (game time). The dead are fast. */
export const SPEED = { walk: 1.4, run: 4.6, dead: 5.6, crawl: 0.8, car: 9 };
const SEE = m(120); // how far people notice the dead
const BITE = m(1.3); // contact distance
const HUNT = m(200); // how far the dead notice the living
const HEAR = m(450); // how far the dead hear gunfire
const BULLET_SPEED = m(170); // slowed down so you can see it (real bullets are invisible)
const BODY_R = m(0.6); // a stray bullet passing this close to someone may hit them
const STRAY_HIT = 0.35; // chance it does (one of the dead, coming at you)
const STRAY_LIVING = 0.08; // people duck, run, stand behind the shooter (guess)
const RALLY = m(300); // how far a scared person will run to reach someone armed
const TURN_RATE = 6; // radians per second a walker or runner can turn
const SWING = 0.9; // seconds between swings
const LUNGE = m(4.5); // the dead leap from this far
const LUNGE_T = 0.5; // seconds a lunge takes (you can see it coming)
/** Seconds until the bitten rise (ours, not the film's): 8 to 15. */
export const TURN = { min: 8, max: 15 };
const RISE = 1.2; // seconds getting up after turning
const FRESH = 120; // seconds a new one stays extra fast
/** How many of the dead holding someone kills them (trained people last longer). */
export const PILE = { civ: 2, trained: 3 };
/** Who the dead pass by (easy to switch off: share 0): the terminally ill, people dying of
 *  cancer, heart or kidney failure who can still walk (ISAK's call, 29 Nov 2026). About 1 in
 *  100 out on the street is a guess. They still fear the dead; the dead just ignore them. */
export const SPARED = { share: 0.01, why: 'terminal illness' };

export function emptyStats(): StreetStats {
  return { shots: 0, hits: 0, heads: 0, stray: 0, fights: 0, melee: 0, bites: 0, getUps: 0, grabs: 0, eaten: 0, freed: 0, rescues: 0, turned: 0, crawlers: 0, drove: 0, crashes: 0, abandoned: 0, cameOut: 0, caughtInside: 0, blind: 0 };
}

/** A new person or one of the dead. Old call shape kept: (x, y, kind, ammo, role). */
let nextUid = 1;
export function newAgent(x: number, y: number, kind: Kind, ammo = 0, role = Role.Civilian): Agent {
  const skill = role === Role.Police ? SKILL.police : role === Role.Hunter ? SKILL.hunter : role === Role.Soldier ? SKILL.soldier : SKILL.regular;
  return {
    x,
    y,
    px: x,
    py: y,
    vx: 0,
    vy: 0,
    kind,
    role,
    fear: 0,
    ammo,
    armed: ammo > 0,
    gun: ammo > 0 ? (role === Role.Hunter ? Gun.Rifle : Gun.Handgun) : Gun.None,
    skill,
    weapon: 0,
    know: 0,
    bold: 0.5,
    hasCar: false,
    car: 0,
    stuck: 0,
    road: -1,
    along: 0,
    dir: 1,
    spd: 0,
    nxt: -1,
    nxtDir: 1,
    nxtTurn: 0,
    uid: nextUid++,
    turn: -1,
    hold: null,
    grip: 0,
    held: 0,
    lunge: 0,
    fresh: -1,
    down: 0,
    crawl: false,
    cooldown: 0,
    flash: 0,
    face: 0,
    tgt: null,
    think: 0,
    gone: false,
    spared: false,
    bump: 0,
    aim: null,
    rest: 0,
    mind: 0,
    ease: 0,
    unit: -1,
  };
}

/** Give a civilian their kit by the dice: skill and gun if armed, something to swing, a car. */
export function equip(a: Agent, r: () => number, know = 0): Agent {
  if (a.kind !== Kind.Living) return a;
  if (a.armed && a.role === Role.Civilian) {
    const t = r();
    if (t < 0.3) a.skill = SKILL.untrained;
    else if (t < 0.75) a.skill = SKILL.regular;
    else (a.skill = SKILL.hunter), (a.role = Role.Hunter);
    a.gun = pickGun(a.role, r);
  } else if (a.armed && a.role === Role.Police && a.gun === Gun.Handgun) a.gun = pickGun(Role.Police, r);
  let w = r(), k = 0;
  while (k < WEAPONS.length - 1 && w >= WEAPONS[k].share) (w -= WEAPONS[k].share), k++;
  a.weapon = k;
  a.know = r() < know ? 1 : 0;
  a.bold = r();
  a.hasCar = a.role === Role.Civilian || a.role === Role.Hunter ? r() < CAR_SHARE * 0.75 : false; // can reach theirs
  return a;
}

export function newStreet(x0: number, y0: number, w: number, h: number, scale = 1): Street {
  const n = w * h;
  return {
    x0,
    y0,
    w,
    h,
    scale,
    agents: [],
    bullets: [],
    noise: [],
    puffs: [],
    blood: [],
    shots: 0,
    indoor: new Float32Array(n),
    indoorArmed: new Float32Array(n),
    indoorAmmo: new Float32Array(n),
    aware: new Float32Array(n),
    pendOut: new Float32Array(n),
    pendDead: new Float32Array(n),
    exits: [],
    wrecks: [],
    stats: emptyStats(),
    navT: 0,
  };
}

function spot(x: number, y: number, r: () => number, blocked: Blocked, centre = false): [number, number] {
  let ax = 0, ay = 0;
  for (let tries = 0; tries < 12; tries++) {
    ax = centre ? x + 0.5 + (r() - 0.5) * 0.5 : x + r();
    ay = centre ? y + 0.5 + (r() - 0.5) * 0.5 : y + r();
    if (!blocked(ax, ay)) return [ax, ay];
  }
  return outside(ax, ay, blocked);
}

/** The nearest spot not inside a building (rings of about 4 m, out to 120 m). */
export function outside(x: number, y: number, blocked: Blocked): [number, number] {
  if (!blocked(x, y)) return [x, y];
  const st = 0.05;
  for (let ring = 1; ring <= 30; ring++)
    for (let k = -ring; k <= ring; k++)
      for (const [dx, dy] of [[k, -ring], [k, ring], [-ring, k], [ring, k]]) {
        const px = x + dx * st, py = y + dy * st;
        if (!blocked(px, py)) return [px, py];
      }
  return [x, y];
}

/** Spawn individuals from the cell numbers of one area. `police` = cell indices of police
 *  stations. Only people outside (or on the road) are drawn; the rest stay indoors. */
export function enterStreet(
  world: World,
  x0: number,
  y0: number,
  w: number,
  h: number,
  maxAgents = 3000,
  seed = 1,
  police?: Set<number>,
  blocked: Blocked = open,
  env: Env = EVENING,
): Street {
  const r = rng(seed);
  const baseOut = outsideShare(env.hour);
  const outShare = (i: number) => {
    const hh = world.healthy[i];
    if (hh <= 0) return 0;
    if (police?.has(i)) return 1;
    return Math.min(1, baseOut + world.moving[i] / hh + 0.15 * world.aware[i] * Math.min(1, world.infected[i] / 3));
  };
  let people = 0;
  for (let y = y0; y < y0 + h; y++)
    for (let x = x0; x < x0 + w; x++) {
      const i = y * world.width + x;
      people += world.healthy[i] * outShare(i) + world.infected[i];
    }
  const s = newStreet(x0, y0, w, h, Math.max(1, people / maxAgents));
  const scale = s.scale;
  for (let y = y0; y < y0 + h; y++)
    for (let x = x0; x < x0 + w; x++) {
      const i = y * world.width + x;
      const li = (y - y0) * w + (x - x0);
      if (!world.land[i]) continue;
      const share = outShare(i);
      const out = world.healthy[i] * share;
      const living = Math.floor(out / scale + r());
      // What stays inside is what was not drawn, so nobody is lost to rounding.
      const drawnShare = world.healthy[i] > 0 ? Math.min(1, (living * scale) / world.healthy[i]) : 0;
      s.indoor[li] = Math.max(0, world.healthy[i] - living * scale);
      s.indoorArmed[li] = world.armed[i] * (1 - drawnShare);
      s.indoorAmmo[li] = world.ammo[i] * (1 - drawnShare);
      s.aware[li] = world.aware[i];
      const armedShare = world.healthy[i] > 0 ? world.armed[i] / world.healthy[i] : 0;
      // Rounds per armed person. Each drawn person is armed by chance, so small
      // shares are not rounded away when one dot stands for many people.
      const ammoEach = world.armed[i] > 0 ? world.ammo[i] / world.armed[i] : 0;
      const isStation = police?.has(i) ?? false;
      const moving = world.healthy[i] > 0 ? world.moving[i] / world.healthy[i] : 0;
      for (let k = 0; k < living; k++) {
        const ammo = ammoEach > 0 && r() < armedShare ? Math.max(1, Math.round(ammoEach)) : 0;
        // Police stand in a loose ring around their station.
        const role = isStation && ammo > 0 ? Role.Police : Role.Civilian;
        const a = equip(newAgent(...spot(x, y, r, blocked, role === Role.Police), Kind.Living, ammo, role), r, world.know[i]);
        a.spared = r() < SPARED.share;
        if (moving > 0 && r() < moving / Math.max(share, 1e-6)) (a.fear = 1), (a.car = a.hasCar ? 2 : 0);
        s.agents.push(a);
      }
      let dead = Math.floor(world.infected[i] / scale + r());
      const crawlShare = world.infected[i] > 0 ? world.crawl[i] / world.infected[i] : 0;
      while (dead-- > 0) {
        const z = newAgent(...spot(x, y, r, blocked), Kind.Dead);
        z.crawl = r() < crawlShare;
        s.agents.push(z);
      }
    }
  return s;
}

function isLand(world: World, x: number, y: number): boolean {
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  if (cx < 0 || cy < 0 || cx >= world.width || cy >= world.height) return false;
  return world.land[cy * world.width + cx] === 1;
}

/** One street-level step of `dt` game seconds. Mutates and returns the street.
 *  `onRoad` says where a car can drive (defaults to anywhere not blocked). */
export function stepStreet(s: Street, world: World, seed: number, dt = 0.25, blocked: Blocked = open, env: Env = EVENING, onRoad: Blocked = anyRoad, net?: RoadNet, wet: Blocked = open): Street {
  const stepNo = (s.stepNo = (s.stepNo ?? 0) + 1);
  const r = rng(seed);
  s.shots = 0;
  const st = s.stats;
  // Spatial buckets: half a cell each.
  const B = 2;
  const buckets = new Map<number, Agent[]>();
  // Smaller lists for the common searches: the dead, and the living with a gun.
  const deadB = new Map<number, Agent[]>();
  const gunB = new Map<number, Agent[]>();
  const key = (x: number, y: number) => Math.floor(y * B) * 100000 + Math.floor(x * B);
  const put = (m: Map<number, Agent[]>, k: number, a: Agent) => {
    let b = m.get(k);
    if (!b) m.set(k, (b = []));
    b.push(a);
  };
  for (const a of s.agents) {
    a.px = a.x;
    a.py = a.y;
    if (a.kind === Kind.Fallen) continue;
    const k = key(a.x, a.y);
    put(buckets, k, a);
    if (a.kind === Kind.Dead) put(deadB, k, a);
    else if (a.ammo > 0 && a.car !== 1) put(gunB, k, a);
  }
  /** Nearest agent passing `test`, searching outward ring by ring and stopping as soon as
   *  no further ring can hold anyone closer. */
  const nearest = (a: { x: number; y: number }, test: (o: Agent) => boolean, range: number, self?: Agent): Agent | null => {
    const m = test === isDead || test === isUp ? deadB : test === isGun ? gunB : buckets;
    let best: Agent | null = null;
    let bd = range * range;
    const R = Math.ceil(range * B);
    const cx = Math.floor(a.x * B), cy = Math.floor(a.y * B);
    for (let r = 0; r <= R; r++) {
      for (let dy = -r; dy <= r; dy++) {
        const edge = dy === -r || dy === r;
        for (let dx = -r; dx <= r; dx += edge ? 1 : 2 * r) {
          const b = m.get((cy + dy) * 100000 + cx + dx);
          if (b)
            for (const o of b) {
              if (o === self || !test(o)) continue;
              const d = (o.x - a.x) ** 2 + (o.y - a.y) ** 2;
              if (d < bd) {
                bd = d;
                best = o;
              }
            }
          if (r === 0) break;
        }
      }
      if (best && bd <= (r / B) ** 2) break;
    }
    return best;
  };
  const countNear = (a: Agent, test: (o: Agent) => boolean, range: number, cap = 6): number => {
    let n = 0;
    const R = Math.ceil(range * B);
    const r2 = range * range;
    for (let dy = -R; dy <= R; dy++)
      for (let dx = -R; dx <= R; dx++) {
        const b = buckets.get(key(a.x + dx / B, a.y + dy / B));
        if (!b) continue;
        for (const o of b) if (o !== a && test(o) && (o.x - a.x) ** 2 + (o.y - a.y) ** 2 < r2 && ++n >= cap) return n;
      }
    return n;
  };
  const isDead = (o: Agent) => o.kind === Kind.Dead;
  const isUp = (o: Agent) => o.kind === Kind.Dead && o.down <= 0;
  const isLiving = (o: Agent) => o.kind === Kind.Living && o.car !== 1;
  const isGun = (o: Agent) => o.kind === Kind.Living && o.ammo > 0 && o.car !== 1;
  const isCar = (o: Agent) => o.kind === Kind.Living && o.car === 1;
  const showing = (o: Agent) => o.kind === Kind.Living && o.turn >= 0 && o.turn < 25; // sweating, shaking, grey
  const d2 = (a: { x: number; y: number }, b: { x: number; y: number }) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
  const cellCalm = (a: Agent) => {
    const cx = Math.floor(a.x), cy = Math.floor(a.y);
    return cx >= 0 && cy >= 0 && cx < world.width && cy < world.height ? world.calm[cy * world.width + cx] : 0;
  };
  const trained = (p: Agent) => p.role === Role.Police || p.role === Role.Soldier || p.role === Role.Fire;

  // ---- Finding the way on foot (nav.ts) ----
  // One field is refreshed each sixth of a second, in turn: toward the living (the dead
  // follow it), toward the dead (police close in on it, the scared run up it), toward
  // safety (people with guns, avoiding the dead).
  if (!s.nav) s.nav = buildNav(s.x0, s.y0, s.w, s.h, M, (x, y) => blocked(x, y) || wet(x, y));
  const nav = s.nav;
  const sqM = nav.res * M; // metres per square
  s.navT -= dt;
  // A map due and nobody refreshed it between steps (navWork, on a frame of its own): do it now.
  while (!s.fLive || !s.fDead) navWork(s);
  if (s.navT <= 0) {
    s.navT += 1 / 4; // one of the three maps every quarter second (each is a big search)
    if (s.navT <= 0) s.navT = 1 / 4;
    // In the game the search runs between steps (navAsync); late, or in a test: now.
    if (s.navAsync) {
      while (s.navDue) navWork(s); // the last one is late: finish it now
      s.navDue = true; // the next one, between steps
    } else {
      s.navDue = true;
      navWork(s);
    }
  }
  /** Walking metres from a to the nearest source of field f (Infinity if out of reach). */
  const farM = (f: Uint16Array | undefined, a: { x: number; y: number }) => {
    if (!f) return Infinity;
    const v = at(nav, f, a.x, a.y);
    return v === UNREACHED ? Infinity : (v / 5) * sqM;
  };
  /** The way along a map, with each person keeping a little to their own side of it, so a
   *  crowd fills the street instead of walking in single file. */
  const way = (f: Uint16Array | undefined, a: { x: number; y: number; uid?: number }, down = true): [number, number] | null => {
    const d = f ? follow(nav, f, a.x, a.y, down) : null;
    if (!d) return null;
    const lane = ((((a.uid ?? 0) * 2654435761) >>> 0) / 4294967296 - 0.5) * 0.9;
    const x = d[0] - d[1] * lane, y = d[1] + d[0] * lane;
    const l = Math.hypot(x, y) || 1;
    return [x / l, y / l];
  };
  const seen = (a: { x: number; y: number }, b: { x: number; y: number }) => sees(nav, a.x, a.y, b.x, b.y);
  /** Let go of p: every one of the dead holding them. */
  const release = (p: Agent) => {
    for (const o of s.agents) if (o.hold === p) o.hold = null;
    p.grip = 0;
    p.held = 0;
  };
  const bitten = (p: Agent) => {
    if (p.turn < 0) {
      p.turn = TURN.min + r() * (TURN.max - TURN.min); // they fall, shake, and rise fast
      st.bites++;
      s.blood.push({ x: p.x, y: p.y });
    }
    release(p);
    p.vx = p.vy = 0;
  };
  /** The dead get hold of p (or join the ones already on them). */
  const grab = (z: Agent, p: Agent) => {
    z.hold = p;
    const ang = Math.atan2(z.y - p.y, z.x - p.x);
    z.x = p.x + Math.cos(ang) * m(0.45);
    z.y = p.y + Math.sin(ang) * m(0.45);
    z.lunge = 0;
    if (p.grip <= 0) (p.grip = 2 + r() * 4), st.grabs++;
    p.held++;
    p.vx = p.vy = 0;
  };
  const fire = (a: Agent, target: Agent, aimAtLiving: boolean) => {
    if (!seen(a, target)) st.blind++;
    const metres = Math.sqrt(d2(a, target)) * M;
    const p = Math.min(0.95, hitChance({ skill: a.skill, dark: env.dark, fear: a.fear, metres, know: a.know }) * gunAim(a.gun, metres));
    const hit = r() < p;
    const head = hit && !aimAtLiving && r() < Math.min(0.95, headShare(a.know) * (GUNS[a.gun] ?? GUNS[1]).head);
    // A miss goes off to one side; a hit goes true.
    const err = hit ? 0 : (r() < 0.5 ? -1 : 1) * (0.04 + r() * 0.2);
    const ang = Math.atan2(target.y - a.y, target.x - a.x) + err;
    const range = gunRange(a);
    // Shooting one of the dead off someone: a miss may hit the person it holds.
    const held = !hit && !aimAtLiving ? target.hold : null;
    if (held && held.kind === Kind.Living && r() < 0.35) {
      const ang2 = Math.atan2(held.y - a.y, held.x - a.x);
      s.bullets.push({ x: a.x, y: a.y, px: a.x, py: a.y, dx: Math.cos(ang2) * BULLET_SPEED, dy: Math.sin(ang2) * BULLET_SPEED, life: (range * 1.6) / BULLET_SPEED, target: held, hit: true, head: false, gun: a.gun, from: a });
    } else s.bullets.push({ x: a.x, y: a.y, px: a.x, py: a.y, dx: Math.cos(ang) * BULLET_SPEED, dy: Math.sin(ang) * BULLET_SPEED, life: (range * 1.6) / BULLET_SPEED, target, hit, head, gun: a.gun, from: a });
    a.ammo--;
    a.cooldown = (GUNS[a.gun] ?? GUNS[1]).cool * (a.role === Role.Police || a.role === Role.Soldier || a.role === Role.Hunter ? 1 : 1.8) * (0.8 + r() * 0.4);
    a.flash = 3;
    a.face = ang;
    s.shots++;
    st.shots++;
    s.noise.push({ x: a.x, y: a.y, t: 8 });
  };

  // ---- Cars on the real road network (when the session passes one in) ----
  // A car follows a road line in its own lane (right-hand side), slows for turns and for
  // whatever is ahead, and turns smoothly. It never leaves the road, so it never clips
  // into a building. Panicked drivers crash; a wreck stays put and blocks the lane.
  const pa: RoadPoint = { x: 0, y: 0, tx: 1, ty: 0 };
  const pb: RoadPoint = { x: 0, y: 0, tx: 1, ty: 0 };
  const pc: RoadPoint = { x: 0, y: 0, tx: 1, ty: 0 };
  const zoneCx = s.x0 + s.w / 2, zoneCy = s.y0 + s.h / 2;
  const wantDir = (a: Agent): [number, number] => {
    let wx = a.x - zoneCx, wy = a.y - zoneCy;
    const wl = Math.hypot(wx, wy) || 1;
    wx /= wl;
    wy /= wl;
    const z = a.tgt;
    if (z && z.kind === Kind.Dead) {
      const zl = Math.sqrt(d2(a, z)) || 1;
      wx += ((a.x - z.x) / zl) * 1.5;
      wy += ((a.y - z.y) / zl) * 1.5;
    }
    return [wx, wy];
  };
  /** Unit direction (cells) over the first or last 12 m of edge e, driven in direction dir. */
  const edgeDir = (e: number, dir: number, atEnd: boolean): [number, number] => {
    const N = net!, L = N.elen[e];
    const from = dir > 0 ? (atEnd ? Math.max(0, L - 12) : 0) : atEnd ? Math.min(L, 12) : L;
    pointAt(N, e, from, pa);
    pointAt(N, e, from + dir * 12, pb);
    const dx = pb.x - pa.x, dy = pb.y - pa.y, l = Math.hypot(dx, dy) || 1;
    return [dx / l, dy / l];
  };
  /** Choose the turn at the next junction: away from the dead and out of the area. */
  const plan = (a: Agent) => {
    const N = net!;
    const node = endNode(N, a.road, a.dir);
    const [ix, iy] = edgeDir(a.road, a.dir, true);
    const [wx, wy] = wantDir(a);
    let best = -1, bd = 1, bs = -Infinity;
    for (const e of N.adj[node])
      for (const d of [1, -1]) {
        if ((d > 0 ? N.ea[e] : N.eb[e]) !== node) continue;
        if (e === a.road && d === -a.dir) continue; // straight back the way it came
        const [ox, oy] = edgeDir(e, d, false);
        const score = ox * wx + oy * wy + (ox * ix + oy * iy) * 0.6 + N.ewid[e] / 30 + r() * 0.8 - N.covered[e] * 6;
        if (score > bs) (bs = score), (best = e), (bd = d);
      }
    if (best < 0) {
      // A dead end: turn round.
      a.nxt = a.road;
      a.nxtDir = -a.dir;
      a.nxtTurn = Math.PI;
      return;
    }
    const [ox, oy] = edgeDir(best, bd, false);
    a.nxt = best;
    a.nxtDir = bd;
    a.nxtTurn = Math.acos(Math.max(-1, Math.min(1, ox * ix + oy * iy)));
  };
  /** Metres to the nearest car or wreck ahead in this lane, and whether it is a wreck. */
  const gapAhead = (a: Agent, fx: number, fy: number): [number, boolean] => {
    let g = Infinity, wr = false;
    const look = (ox: number, oy: number, isW: boolean) => {
      const rx = (ox - a.x) * M, ry = (oy - a.y) * M;
      const ahead = rx * fx + ry * fy;
      if (ahead < 0.5 || ahead > 16) return;
      if (Math.abs(-rx * fy + ry * fx) > 2.2) return;
      if (ahead < g) (g = ahead), (wr = isW);
    };
    const R = Math.ceil(m(16) * B);
    for (let dy = -R; dy <= R; dy++)
      for (let dx = -R; dx <= R; dx++) {
        const b = buckets.get(key(a.x + dx / B, a.y + dy / B));
        if (b) for (const o of b) if (o !== a && isCar(o)) look(o.x, o.y, false);
      }
    for (const w of s.wrecks) if (Math.abs(w.x - a.x) < m(16) && Math.abs(w.y - a.y) < m(16)) look(w.x, w.y, true);
    return [g, wr];
  };
  /** Cars are solid. The first car or wreck that a car body at (x, y) facing `face` would
   *  overlap (boxes about 4.4 x 1.8 m), or null. `onlyAhead`: ignore cars behind (they yield). */
  const CAR_HL = 2.2, CAR_HW = 0.9;
  const bodyHit = (a: Agent, x: number, y: number, face: number, onlyAhead: boolean): Agent | Wreck | null => {
    const fx = Math.cos(face), fy = Math.sin(face);
    const test = (ox: number, oy: number, oface: number) => {
      const rx = (ox - x) * M, ry = (oy - y) * M;
      if (rx * rx + ry * ry > 36) return false;
      const along = rx * fx + ry * fy, lat = -rx * fy + ry * fx;
      const c = Math.abs(Math.cos(oface - face)), sn = Math.abs(Math.sin(oface - face));
      if (Math.abs(along) > CAR_HL + CAR_HL * c + CAR_HW * sn - 0.3) return false;
      if (Math.abs(lat) > CAR_HW + CAR_HL * sn + CAR_HW * c - 0.15) return false;
      return true;
    };
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const b = buckets.get(key(x + dx / B, y + dy / B));
        if (!b) continue;
        for (const o of b) {
          if (o === a || !isCar(o) || o.gone) continue;
          if (onlyAhead) {
            const along = ((o.x - x) * fx + (o.y - y) * fy) * M;
            if (along < -0.3 || (along < 0.3 && o.uid < a.uid)) continue;
          }
          if (test(o.x, o.y, o.face)) return o;
        }
      }
    for (const w of s.wrecks) if (Math.abs(w.x - x) < m(6) && Math.abs(w.y - y) < m(6) && test(w.x, w.y, w.face)) return w;
    return null;
  };
  /** The car stops for good: crashed, or left in a jam. The driver gets out (if they can). */
  const leaveCar = (a: Agent, crashed: boolean) => {
    if (a.car === 1) {
      s.wrecks.push({ x: a.x, y: a.y, face: a.face, burn: crashed && r() < 0.3 ? 40 + r() * 80 : 0, crashed, uid: a.uid });
      if (s.wrecks.length > 400) s.wrecks.shift();
      if (crashed) {
        st.crashes++;
        s.noise.push({ x: a.x, y: a.y, t: 10 });
      } else st.abandoned++;
    }
    a.car = 0;
    a.hasCar = false;
    a.road = -1;
    a.spd = 0;
    a.stuck = 0;
    a.vx = 0;
    a.vy = 0;
    if (crashed && r() < 0.2) {
      a.kind = Kind.Fallen; // did not walk away from it
      return;
    }
    // Out of the driver's door, a step to the side (if that is not a wall).
    const fx = Math.cos(a.face), fy = Math.sin(a.face);
    const ox = a.x - fy * m(2.2), oy = a.y + fx * m(2.2);
    if (!blocked(ox, oy)) (a.x = ox), (a.y = oy);
  };
  const drive = (a: Agent) => {
    const N = net!;
    if (a.think-- <= 0) (a.think = 4), (a.tgt = nearest(a, isDead, SEE));
    a.fear = 1;
    if (a.road < 0) {
      const h = nearestRoad(N, a.x, a.y, m(40));
      if (!h) {
        a.car = 0;
        return;
      }
      a.road = h.edge;
      a.along = h.along;
      a.spd = 0;
      pointAt(N, h.edge, h.along, pa);
      const [wx, wy] = wantDir(a);
      a.dir = pa.tx * wx + pa.ty * wy >= 0 ? 1 : -1;
      a.face = Math.atan2(pa.ty * a.dir, pa.tx * a.dir);
      a.nxt = -1;
      // The car pulls out right in its lane (no sliding across the road to get there), into
      // a gap: if the kerb is full of cars, they wait.
      const lane0 = m(Math.min(3, N.ewid[h.edge] / 4));
      let placed = false;
      for (const off of [0, 6, -6, 12, -12]) {
        const al = Math.max(0, Math.min(N.elen[h.edge], h.along + off));
        pointAt(N, h.edge, al, pa);
        const x = pa.x - pa.ty * a.dir * lane0, y = pa.y + pa.tx * a.dir * lane0;
        if (bodyHit(a, x, y, a.face, false)) continue;
        a.x = x;
        a.y = y;
        a.along = al;
        placed = true;
        break;
      }
      if (!placed) {
        a.car = 2;
        a.road = -1;
        return;
      }
    }
    if (a.nxt < 0) plan(a);
    const wid = N.ewid[a.road];
    const remain = a.dir > 0 ? N.elen[a.road] - a.along : a.along;
    let vMax = wid >= 18 ? SPEED.car * 1.5 : wid >= 13 ? SPEED.car * 1.2 : SPEED.car;
    // Slow down for the turn ahead: a corner at walking pace, a U-turn slower still.
    const vTurn = SPEED.car * (1 - (0.7 * a.nxtTurn) / Math.PI);
    if (remain < 16) vMax = Math.min(vMax, vTurn + (vMax - vTurn) * Math.max(0, (remain - 4) / 12));
    const fx = Math.cos(a.face), fy = Math.sin(a.face);
    const [gap, isWreck] = gapAhead(a, fx, fy);
    if (gap < 16) vMax = Math.min(vMax, Math.max(0, (gap - 5) * 1.2));
    a.spd = Math.max(0, a.spd + Math.max(-9 * dt, Math.min(3.5 * dt, vMax - a.spd)));
    a.stuck = a.spd < 0.5 ? a.stuck + dt : Math.max(0, a.stuck - 2 * dt);
    // A wreck across the lane: turn round. Stuck in a jam too long: get out and run.
    if (isWreck && gap < 9 && a.stuck > 2.5) {
      a.dir = -a.dir;
      a.nxt = -1;
      a.stuck = 0;
      plan(a);
    }
    // People sit in a jam a long while; with the dead close they give up much sooner.
    const z = a.tgt && a.tgt.kind === Kind.Dead && d2(a, a.tgt) < m(40) ** 2;
    if (a.stuck > (z ? 8 : 45)) {
      leaveCar(a, false);
      return;
    }
    const was = { road: a.road, dir: a.dir, along: a.along, nxt: a.nxt, nxtDir: a.nxtDir, nxtTurn: a.nxtTurn, x: a.x, y: a.y, face: a.face };
    let d = a.spd * dt;
    for (let guard = 0; d > 0 && guard < 8; guard++) {
      const rem = a.dir > 0 ? N.elen[a.road] - a.along : a.along;
      if (d <= rem) {
        a.along += a.dir * d;
        break;
      }
      d -= rem;
      a.road = a.nxt;
      a.dir = a.nxtDir;
      a.along = a.dir > 0 ? 0 : N.elen[a.road];
      a.nxt = -1;
      plan(a);
    }
    // Where the car should be: on the road line, shifted into the right-hand lane, using
    // the road's direction over a few metres so the lane bends round corners.
    pointAt(N, a.road, a.along, pc);
    pointAt(N, a.road, a.along - 4 * a.dir, pa);
    pointAt(N, a.road, a.along + 4 * a.dir, pb);
    let tx = pb.x - pa.x, ty = pb.y - pa.y;
    const tl = Math.hypot(tx, ty);
    if (tl < 1e-6) (tx = pc.tx * a.dir), (ty = pc.ty * a.dir);
    else (tx /= tl), (ty /= tl);
    const lane = m(Math.min(3, wid / 4));
    const gx = pc.x - ty * lane, gy = pc.y + tx * lane;
    // Ease toward it (no snapping), and turn the body at a car's pace.
    const k = 1 - Math.exp(-dt / 0.18);
    const mx = (gx - a.x) * k, my = (gy - a.y) * k;
    a.x += mx;
    a.y += my;
    a.vx = mx;
    a.vy = my;
    if (Math.hypot(mx, my) * M > 0.02) {
      let turn = Math.atan2(my, mx) - a.face;
      turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      const maxTurn = 3 * dt;
      a.face += Math.max(-maxTurn, Math.min(maxTurn, turn));
    }
    // Solid: never drive into the car (or wreck) in front. Too fast to stop: a pile-up.
    const o = bodyHit(a, a.x, a.y, a.face, true);
    if (o) {
      const fast = a.spd > 6;
      Object.assign(a, was);
      a.vx = a.vy = 0;
      if (fast && r() < 0.5) {
        leaveCar(a, true);
        if ('kind' in o && r() < 0.5) leaveCar(o, true);
        return;
      }
      a.spd = 0;
    }
    // Out of the area: they got away (from here, at least).
    if (a.x < s.x0 + 0.15 || a.y < s.y0 + 0.15 || a.x > s.x0 + s.w - 0.15 || a.y > s.y0 + s.h - 0.15) {
      a.gone = true;
      st.drove++;
      s.exits.push({ x: a.x, y: a.y, armed: a.ammo > 0, ammo: a.ammo });
      return;
    }
    if (a.spd > 3) {
      // The dead in the road: knocked flying, and sometimes the car comes off worse.
      const hitZ = nearest(a, isUp, m(2));
      if (hitZ) {
        hitZ.down = 2;
        if (r() < 0.3) hitZ.kind = Kind.Fallen;
        s.blood.push({ x: hitZ.x, y: hitZ.y });
        a.spd *= 0.6;
        if (r() < 0.04) return leaveCar(a, true);
      }
      // Another car coming across: a crash at the junction.
      const o = nearest(a, isCar, m(2.6), a);
      if (o && o.spd > 3) {
        const rel = Math.abs(Math.atan2(Math.sin(o.face - a.face), Math.cos(o.face - a.face)));
        if (rel > 0.6 && rel < 2.6 && r() < 0.25) {
          leaveCar(a, true);
          leaveCar(o, true);
        }
      }
    }
  };
  for (const w of s.wrecks) if (w.burn > 0) w.burn = Math.max(0, w.burn - dt);

  // Bodies take up room. A 1 m grid of everyone on their feet (or crawling), so a step that
  // would walk into someone is turned aside or held back: crowds pack, they do not merge.
  const SEP = 0.6; // metres between two people's centres, at the closest
  // Who holds whom: drop holds that no longer make sense, and count the holders.
  for (const a of s.agents) if (a.kind === Kind.Living) a.held = 0;
  for (const a of s.agents) {
    const p = a.hold;
    if (!p) continue;
    if (a.kind !== Kind.Dead || a.down > 0 || a.gone || p.kind !== Kind.Living || p.gone || p.turn >= 0 || p.car === 1) a.hold = null;
    else p.held++;
  }
  for (const a of s.agents) if (a.kind === Kind.Living && a.held === 0) a.grip = 0;
  // Locked pairs and people on the ground are not pushed around (no more shaking).
  const walker = (a: Agent) => !a.gone && a.kind !== Kind.Fallen && a.car !== 1 && !a.hold && a.held === 0 && !(a.kind === Kind.Living && a.turn >= 0);
  const G = 1000003;
  const CM = M / 2; // grid squares of 2 m
  const bodyGrid = new Map<number, Agent[]>();
  const walkers: Agent[] = [];
  for (const a of s.agents)
    if (walker(a)) {
      walkers.push(a);
      const k = Math.floor(a.y * CM) * G + Math.floor(a.x * CM);
      let b = bodyGrid.get(k);
      if (!b) bodyGrid.set(k, (b = []));
      b.push(a);
    }
  /** Would standing at (x, y) put `a` inside someone (closer than before)? */
  const bumps = (a: Agent, x: number, y: number): boolean => {
    const X = Math.floor(x * CM), Y = Math.floor(y * CM);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const b = bodyGrid.get((Y + dy) * G + X + dx);
        if (!b) continue;
        for (const o of b) {
          if (o === a || !walker(o)) continue;
          const nd = ((o.x - x) * M) ** 2 + ((o.y - y) * M) ** 2;
          if (nd >= SEP * SEP) continue;
          const od = ((o.x - a.x) * M) ** 2 + ((o.y - a.y) * M) ** 2;
          if (nd < od) return true;
        }
      }
    return false;
  };

  for (const a of s.agents) {
    if (a.kind === Kind.Fallen || a.gone) continue;
    if (a.flash > 0) a.flash--;
    if (a.cooldown > 0) a.cooldown -= dt;
    let tx = 0;
    let ty = 0;
    let speed = 0; // metres per second
    let wander = false; // just walking along (turns at walls instead of pushing at them)
    if (a.kind === Kind.Living) {
      // The bitten turn. Nobody can stop that.
      if (a.turn >= 0) {
        if (a.car === 1) leaveCar(a, false);
        a.car = 0;
        a.turn -= dt;
        a.vx = a.vy = 0;
        if (a.turn <= 0) {
          a.kind = Kind.Dead;
          a.ammo = 0;
          a.down = 0;
          a.fresh = 0;
          a.tgt = null;
          st.turned++;
        }
        continue; // on the ground, shaking
      }
      // Held: struggle. Two of the dead (three on the trained) is the end.
      if (a.held > 0) {
        if (a.held >= (trained(a) ? PILE.trained : PILE.civ)) {
          release(a);
          a.kind = Kind.Fallen;
          st.eaten++;
          for (let k = 0; k < 3; k++) s.blood.push({ x: a.x + (r() - 0.5) * 0.01, y: a.y + (r() - 0.5) * 0.01 });
          continue;
        }
        const wpn = WEAPONS[a.weapon];
        let breakFree = 0.03 + wpn.kill * 1.2 + wpn.knock * 0.2 + a.bold * 0.05 + (trained(a) ? 0.3 : 0);
        if (a.ammo > 0) breakFree += 0.2; // a shot point blank
        if (r() < breakFree * dt) {
          const z = s.agents.find((o) => o.hold === a);
          if (a.ammo > 0) a.ammo--;
          if (z) {
            z.down = 1.5;
            if (r() < (wpn.kill + (a.ammo > 0 ? 0.3 : 0)) * 0.5) (z.kind = Kind.Fallen), st.melee++;
          }
          st.freed++;
          if (r() < 0.4) bitten(a); // it got its teeth in first
          else release(a);
          continue;
        }
        a.grip -= dt;
        if (a.grip <= 0) bitten(a); // the bite lands; it lets go and looks for the next one
        continue;
      }
      if (a.car === 1 && net) {
        drive(a);
        continue;
      }
      if (a.car === 1) {
        // Driving: away from the dead, toward the edge of the area, on roads only.
        const z = a.think-- <= 0 ? ((a.think = 4), (a.tgt = nearest(a, isDead, SEE))) : a.tgt;
        const ex = a.x - (s.x0 + s.w / 2), ey = a.y - (s.y0 + s.h / 2);
        const el = Math.hypot(ex, ey) || 1;
        tx = ex / el;
        ty = ey / el;
        if (z && z.kind === Kind.Dead) {
          const zl = Math.sqrt(d2(a, z)) || 1;
          tx += ((a.x - z.x) / zl) * 1.5;
          ty += ((a.y - z.y) / zl) * 1.5;
        }
        // Keep going roughly the way the car points, so it follows the road.
        if (a.vx || a.vy) {
          const vl = Math.hypot(a.vx, a.vy);
          tx += (a.vx / vl) * 2;
          ty += (a.vy / vl) * 2;
        }
        // A car ahead and close: wait. That is how a jam starts.
        const ahead = nearest(a, (o) => isCar(o) && (o.x - a.x) * tx + (o.y - a.y) * ty > 0, m(7), a);
        speed = ahead ? 0 : SPEED.car;
        a.stuck = speed === 0 ? a.stuck + dt : Math.max(0, a.stuck - dt);
        a.fear = 1;
        // Out of the area: they got away (from here, at least).
        if (a.x < s.x0 + 0.15 || a.y < s.y0 + 0.15 || a.x > s.x0 + s.w - 0.15 || a.y > s.y0 + s.h - 0.15) {
          a.gone = true;
          st.drove++;
          s.exits.push({ x: a.x, y: a.y, armed: a.ammo > 0, ammo: a.ammo });
          continue;
        }
        if (speed > 0) {
          const step = m(speed) * dt;
          const len = Math.hypot(tx, ty) || 1;
          let vx = (tx / len) * step, vy = (ty / len) * step;
          const can = (x: number, y: number) => isLand(world, x, y) && !blocked(x, y) && !wet(x, y) && onRoad(x, y);
          if (!can(a.x + vx, a.y + vy)) {
            // Turn along the road: try the axes, then a random new heading.
            const base = Math.atan2(vy, vx);
            let found = false;
            for (const turn of [0.5, -0.5, 1.0, -1.0, 1.57, -1.57, 2.3, -2.3]) {
              const ang = base + turn * (r() < 0.5 ? 1 : -1);
              const ux = Math.cos(ang) * step, uy = Math.sin(ang) * step;
              if (can(a.x + ux, a.y + uy)) {
                vx = ux;
                vy = uy;
                found = true;
                break;
              }
            }
            if (!found) (vx = 0), (vy = 0);
          }
          if (vx || vy) {
            // Running into the dead: knocks them over (and sometimes worse).
            const hitZ = nearest({ x: a.x + vx, y: a.y + vy }, isUp, m(2));
            if (hitZ) {
              hitZ.down = 2;
              if (r() < 0.3) hitZ.kind = Kind.Fallen;
              s.blood.push({ x: hitZ.x, y: hitZ.y });
            }
            a.x += vx;
            a.y += vy;
            a.vx = vx;
            a.vy = vy;
            a.face = Math.atan2(vy, vx);
          }
        }
        continue;
      }

      const range = gunRange(a);
      if (--a.think <= 0 || (a.tgt && a.tgt.kind !== Kind.Dead)) {
        a.tgt = nearest(a, isDead, SEE);
        a.think = 3 + Math.floor(r() * 3);
        // Something to shoot at: the nearest one of the dead they can actually see.
        a.aim = a.ammo > 0 && a.tgt ? nearest(a, (o) => isUp(o) && seen(a, o), range) : null;
      }
      if (a.aim && (a.aim.kind !== Kind.Dead || a.aim.down > 0)) a.aim = null;
      const z = a.tgt;
      if (z) a.fear = Math.min(1, a.fear + 0.5);
      else a.fear = Math.max(0, a.fear - 0.03 * dt);

      // A friend in its grip, close by: pull it off or hit it (and risk being next).
      let helping = false;
      if (!a.ammo && a.mind >= 0 && (a.bold > 0.8 || (a.weapon > 0 && a.bold > 0.6)) && (a.mind > 0 || countNear(a, isUp, m(10), 3) <= 1)) {
        const v = nearest(a, (o) => o.kind === Kind.Living && o.held > 0 && o.held < PILE.civ, m(6), a);
        if (v) {
          const z = s.agents.find((o) => o.hold === v);
          if (z) {
            if (d2(a, z) > (BITE * 1.2) ** 2) {
              tx = z.x - a.x;
              ty = z.y - a.y;
              speed = SPEED.run;
            } else if (a.cooldown <= 0) {
              a.cooldown = SWING;
              const wpn = WEAPONS[a.weapon];
              const roll = r();
              if (roll < 0.08 + wpn.kill * 1.5 + wpn.knock * 0.4) {
                z.hold = null;
                if (roll < wpn.kill * 1.5) (z.kind = Kind.Fallen), st.melee++, s.blood.push({ x: z.x, y: z.y });
                else z.down = 1.2;
                st.rescues++;
                release(v);
              } else if (roll > 0.85 && !a.spared) {
                // It turns on the rescuer.
                z.hold = null;
                grab(z, a);
              }
            }
            if (speed > 0) {
              a.face = Math.atan2(ty, tx);
              helping = true;
              a.mind = Math.max(a.mind, 1.5); // committed: goes in to help
            } else {
              a.vx = a.vy = 0;
              continue;
            }
          }
        }
      }
      // Fear of the bitten: someone near you shows the signs. A scared person with a gun
      // may shoot them. A calm voice on the radio makes it rarer.
      if (a.ammo > 0 && a.fear > 0.5 && a.turn < 0 && a.cooldown <= 0 && r() < 0.04 * dt * (1 - 0.8 * cellCalm(a))) {
        const sick = nearest(a, (o) => showing(o) && seen(a, o), m(12), a);
        if (sick) {
          fire(a, sick, true);
          st.fights++;
          continue;
        }
      }

      // The way to the car: only if the kerb is in sight and the dead are not in between
      // (otherwise they run like everyone else, and try again in a moment).
      let carWay: { x: number; y: number; dist: number } | null = null;
      if (a.car === 2 && z && net) {
        const h = nearestRoad(net, a.x, a.y, m(30));
        if (!h) a.car = 0;
        else {
          pointAt(net, h.edge, h.along, pa);
          const rx = pa.x - a.x, ry = pa.y - a.y, rl = Math.hypot(rx, ry) || 1;
          const zx = z.x - a.x, zy = z.y - a.y, zl = Math.hypot(zx, zy) || 1;
          const towardDead = (rx * zx + ry * zy) / (rl * zl);
          // Once they go for it they keep going (a second and a half) unless one is right there.
          const go = a.stuck > 0 ? !(towardDead > 0.5 && zl < m(5)) : !(towardDead > 0.3 && zl < m(25)) && seen(a, pa);
          if (go) {
            if (a.stuck <= 0) a.stuck = 1.5;
            carWay = { x: rx / rl, y: ry / rl, dist: h.dist };
          } else a.stuck = 0;
          a.stuck = Math.max(0, a.stuck - dt);
        }
      }
      if (helping) {
        // On the way to help (direction set above).
      } else if (a.ammo > 0 && a.aim && d2(a, a.aim) < range * range) {
        // Stand and shoot (only at what they can see: walls stop bullets).
        const t = a.aim;
        a.face = Math.atan2(t.y - a.y, t.x - a.x);
        if (a.cooldown <= 0) {
          if (seen(a, t)) fire(a, t, false);
          else (a.aim = null), (a.think = 0);
        }
      } else if (carWay) {
        // Getting to the car, parked at the kerb: run to the street, then drive off.
        if (carWay.dist < m(4) && r() < 1.5 * dt) {
          a.car = 1;
          a.road = -1;
          drive(a);
          continue;
        }
        // At the kerb: stop and fumble with the keys (no running back and forth).
        if (carWay.dist >= m(4)) {
          tx = carWay.x;
          ty = carWay.y;
          speed = SPEED.run;
        } else a.face = Math.atan2(carWay.y, carWay.x);
      } else if (a.car === 2 && z && !net) {
        // Getting to the car: on a road now? Then drive.
        if (onRoad(a.x, a.y) && r() < 0.5 * dt) {
          a.car = 1;
          a.road = -1;
          a.vx = a.x - z.x;
          a.vy = a.y - z.y;
          continue;
        }
        tx = a.x - z.x;
        ty = a.y - z.y;
        speed = SPEED.run;
      } else if (z && a.ammo > 0 && (a.role !== Role.Civilian || a.bold > 0.6) && a.fear < 0.95 + (a.role !== Role.Civilian ? 1 : 0) && way(s.fDead, a)) {
        // Police, hunters and the bold close in, round the buildings, until they have a
        // clear shot (then they stop and shoot, above). Not straight at a wall.
        const w = way(s.fDead, a)!;
        if (farM(s.fDead, a) > m(12) * M) {
          tx = w[0];
          ty = w[1];
          speed = SPEED.walk * 1.8;
        } else a.face = Math.atan2(z.y - a.y, z.x - a.x);
      } else if (z && a.ammo > 0) {
        // Armed, the dead seen but not yet in range: hold, or close up with other guns.
        const g = nearest(a, (o) => isGun(o), m(40), a);
        if (!g && a.role !== Role.Police) {
          const g2 = nearest(a, (o) => isGun(o), RALLY, a);
          if (g2) {
            tx = g2.x - a.x;
            ty = g2.y - a.y;
            speed = SPEED.run;
          }
        }
        a.face = Math.atan2(z.y - a.y, z.x - a.x);
      } else if (z) {
        // The choice: fight with what they hold, run to a gun, run to the car, or just run.
        // Fight or flight: decided, then kept for a couple of seconds (no dithering).
        if (a.mind > 0) a.mind = Math.max(0, a.mind - dt);
        else if (a.mind < 0) a.mind = Math.min(0, a.mind + dt);
        if (a.mind === 0) {
          const close = d2(a, z) < m(15) ** 2;
          const few = close && countNear(a, isUp, m(15), 3) <= 2;
          const friends = countNear(a, isLiving, m(10), 2) >= 1;
          a.mind = few && friends && a.weapon > 0 && a.bold > 0.55 ? 2 + r() * 2 : -(1.5 + r() * 2);
        }
        // A fighter gives up if the dead pile in.
        if (a.mind > 0 && countNear(a, isUp, m(8), 4) >= 4) a.mind = -(2 + r());
        if (a.mind > 0 && a.turn < 0) {
          // Fight: go at it. The swing happens on contact (below).
          tx = z.x - a.x;
          ty = z.y - a.y;
          speed = SPEED.run;
          if (d2(a, z) < (BITE * 1.3) ** 2 && a.cooldown <= 0 && z.kind === Kind.Dead) {
            const wpn = WEAPONS[a.weapon];
            a.cooldown = SWING;
            const roll = r();
            if (roll < wpn.kill * (1 + 1.5 * a.know)) {
              z.kind = Kind.Fallen;
              st.melee++;
              a.know = Math.min(1, a.know + 0.2);
              s.blood.push({ x: z.x, y: z.y });
            } else if (roll < wpn.kill * (1 + 1.5 * a.know) + wpn.knock) {
              z.down = Math.max(z.down, 1.2);
            }
            speed = 0;
          }
        } else if (a.hasCar && a.car === 0 && a.fear > 0.8 && r() < 0.6 * dt) {
          a.car = 2;
        } else {
          // Run: toward someone armed (the safest way round, avoiding the dead), else away
          // from the dead along the streets (not into a wall).
          const safe = farM(s.fSafe, a);
          const w = safe < RALLY * M ? way(s.fSafe, a) : null;
          // There, or at the edge of the group gathered round them: stay put.
          if (a.rest > 0 && d2(a, z) > m(8) ** 2) (a.rest -= dt), (speed = 0);
          else if (safe < 2.5 || (safe < 15 && countNear(a, isLiving, m(1.6), 2) >= 2)) (speed = 0), (a.rest = 2 + r() * 2);
          else if (w) {
            tx = w[0];
            ty = w[1];
            speed = SPEED.run;
          } else {
            const u = way(s.fDead, a, false);
            if (u) (tx = u[0]), (ty = u[1]), (speed = SPEED.run);
            else if (a.bump < 0.3) (tx = a.x - z.x), (ty = a.y - z.y), (speed = SPEED.run);
            // Cornered (nowhere further from the dead): they freeze, or hide where they are.
          }
        }
      } else if (a.role !== Role.Police || a.fear < 0.5) {
        // Walking along: keep the way they face, a little drift; turn at walls (below).
        wander = a.role !== Role.Police && a.role !== Role.Fire && a.unit < 0;
        tx = Math.cos(a.face) + (r() - 0.5) * 0.3;
        ty = Math.sin(a.face) + (r() - 0.5) * 0.3;
        speed = !wander ? 0 : SPEED.walk + (SPEED.run - SPEED.walk) * a.fear;
      }
    } else {
      // The dead.
      if (a.down > 0) {
        a.down -= dt;
        if (a.down <= 0 && !a.crawl) st.getUps++;
        continue;
      }
      if (--a.think <= 0 || (a.tgt && (a.tgt.kind !== Kind.Living || a.tgt.gone || a.tgt.turn >= 0 || a.tgt.held > 0))) {
        // Someone free first; one already held only if nobody else is near (that is a pile-on).
        const old = a.tgt && a.tgt.kind === Kind.Living && !a.tgt.gone && a.tgt.turn < 0 && a.tgt.held === 0 && (a.tgt.car !== 1 || d2(a, a.tgt) < m(25) ** 2) ? a.tgt : null;
        // People on foot first (a car far off is not worth the chase); then anyone close by,
        // a car or someone already held (that is a pile-on).
        const cand = nearest(a, (o) => o.kind === Kind.Living && !o.gone && !o.spared && o.turn < 0 && o.held === 0 && o.car !== 1, HUNT) ?? nearest(a, (o) => o.kind === Kind.Living && !o.gone && !o.spared && o.turn < 0, m(25));
        // Locked on: they only switch to someone clearly closer (no swinging between two).
        a.tgt = old && cand && cand !== old && d2(a, cand) > 0.5 * d2(a, old) && d2(a, old) < HUNT * HUNT ? old : cand;
        a.think = 3 + Math.floor(r() * 3);
      }
      if (a.fresh >= 0) {
        a.fresh += dt;
        if (a.fresh < RISE) continue; // getting up
        if (a.fresh > FRESH) a.fresh = -1;
      }
      // Holding someone: stay locked on them, down on the ground together.
      if (a.hold) {
        const p = a.hold;
        const ang = Math.atan2(a.y - p.y, a.x - p.x);
        a.x = p.x + Math.cos(ang) * m(0.45);
        a.y = p.y + Math.sin(ang) * m(0.45);
        a.face = ang + Math.PI;
        a.vx = a.vy = 0;
        continue;
      }
      const p = a.tgt;
      const fast = (a.crawl ? SPEED.crawl : SPEED.dead) * (a.fresh >= 0 ? 1.15 : 1);
      let leap = false;
      if (a.lunge < 0) {
        a.lunge = Math.min(0, a.lunge + dt);
        continue;
      }
      if (a.lunge > 0) {
        a.lunge -= dt;
        leap = true;
        if (a.lunge <= 0) {
          a.lunge = 0;
          // Landed short: stumbles.
          if (p && d2(a, p) > (BITE + m(SPEED.dead * 1.6) * dt) ** 2) {
            a.lunge = -0.4; // stumbles (negative = getting its feet back)
            continue;
          }
        }
      }
      if (p) {
        tx = p.x - a.x;
        ty = p.y - a.y;
        const dd = tx * tx + ty * ty;
        // Far, or round a corner: follow the streets toward the living (they pour round
        // buildings like water). Close and in sight: straight at them.
        if (!leap && (dd > m(20) ** 2 || a.bump > 0.2 || !seen(a, p))) {
          const w = way(s.fLive, a);
          if (w) {
            // The way flips right round (someone else is now nearer the other way): keep
            // going a moment first, so the swarm does not dither on the spot.
            const hx = Math.cos(a.face), hy = Math.sin(a.face);
            if (w[0] * hx + w[1] * hy < -0.3 && a.rest < 1 && a.bump <= 0) (a.rest += dt), (tx = hx), (ty = hy);
            else {
              if (w[0] * hx + w[1] * hy > 0) a.rest = 0;
              tx = w[0];
              ty = w[1];
            }
          }
        }
        if (!leap && !a.crawl && p.car !== 1 && dd < LUNGE * LUNGE && dd > BITE * BITE && a.cooldown <= 0 && seen(a, p)) {
          a.lunge = LUNGE_T; // crouch and leap
          a.cooldown = 1.5;
          leap = true;
        }
        // Contact if it can reach them this step (no leaping straight past).
        const reach = BITE + m(leap ? fast * 1.6 : fast) * dt;
        if (dd < reach * reach) {
          if (p.car === 1) {
            // A car: they claw at it; a stopped car is a trap.
            if (p.stuck > 1 && r() < 0.15 * dt) {
              bitten(p);
              leaveCar(p, false);
            }
          } else if (p.held > 0) {
            grab(a, p); // piles on
            continue;
          } else if (p.turn < 0) {
            // Last chance: a swing with whatever they hold.
            const wpn = WEAPONS[p.weapon];
            const roll = r();
            if (roll < wpn.kill * (1 + 1.5 * p.know) * 0.6) {
              a.kind = Kind.Fallen;
              st.melee++;
              s.blood.push({ x: a.x, y: a.y });
              continue;
            } else if (roll < (wpn.kill * (1 + 1.5 * p.know) + wpn.knock) * 0.6) {
              a.down = 1;
              continue;
            }
            grab(a, p); // got hold: both go down
            continue;
          }
        }
        speed = leap ? fast * 1.6 : fast;
      } else {
        // No one in sight: go toward the nearest gunfire, else drift.
        let best: Mark | null = null;
        let bd = HEAR * HEAR;
        for (const n of s.noise) {
          const d = d2(a, n);
          if (d < bd) {
            bd = d;
            best = n;
          }
        }
        const w = way(s.fLive, a);
        if (w) {
          // Someone further off, round the buildings: the swarm finds them.
          tx = w[0];
          ty = w[1];
          speed = fast * 0.8;
        } else if (best) {
          tx = best.x - a.x;
          ty = best.y - a.y;
          speed = fast * 0.8;
        } else {
          wander = true;
          tx = Math.cos(a.face) + (r() - 0.5) * 0.4;
          ty = Math.sin(a.face) + (r() - 0.5) * 0.4;
          speed = Math.min(fast, SPEED.walk * 1.3);
        }
      }
      if (tx || ty) a.face = Math.atan2(ty, tx);
    }
    if (speed === 0) {
      a.vx = a.vy = 0;
      continue;
    }
    // Nobody walks in someone's footsteps: with a person right ahead going the same way,
    // ease out to the side (crowds spread across the street instead of single file).
    if (a.car !== 1 && a.lunge <= 0 && walker(a)) {
      const l = Math.hypot(tx, ty) || 1;
      const hx = tx / l, hy = ty / l;
      const X = Math.floor(a.x * CM), Y = Math.floor(a.y * CM);
      let ahead = 0, left = 0, right = 0;
      // A fresh look every third step (the chosen side holds a while anyway).
      const look = (a.uid + stepNo) % 3 === 0;
      if (look)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++)
          for (const o of bodyGrid.get((Y + dy) * G + X + dx) ?? []) {
            if (o === a) continue;
            const rx = (o.x - a.x) * M, ry = (o.y - a.y) * M;
            const along = rx * hx + ry * hy, lat = -rx * hy + ry * hx;
            if (along > 0.2 && along < 2.4 && Math.abs(lat) < 0.6 && (o.vx || o.vy) && o.vx * hx + o.vy * hy > 0)
              ahead = ahead || (lat > 0.05 ? -1 : lat < -0.05 ? 1 : (a.uid & 1) * 2 - 1);
            else if (along > -0.6 && along < 1.8 && Math.abs(lat) < 1.4) {
              if (lat > 0) right++;
              else left++;
            }
          }
      // Pick the side with room (keep last side if it still has room); none: stay in line.
      let side = 0;
      if (ahead) {
        const n = (sd: number) => (sd > 0 ? right : left);
        let pref = a.ease ? Math.sign(a.ease) : ahead;
        if (n(-pref) < n(pref)) pref = -pref;
        side = n(pref) <= 1 ? pref : 0;
      }
      // Keep to the chosen side a moment (no zigzag from one step to the next).
      if (side) a.ease = side * 1.2;
      else if (a.ease) {
        side = Math.sign(a.ease);
        if (look) a.ease = a.ease > 0 ? Math.max(0, a.ease - 3 * dt) : Math.min(0, a.ease + 3 * dt);
      }
      if (side) {
        // Only into open ground: a wall or water on that side means stay in line.
        const c = Math.cos(0.45 * side), sn = Math.sin(0.45 * side);
        const ex = hx * c - hy * sn, ey = hx * sn + hy * c;
        const px = a.x + (-hy * side) * (0.8 / M) + ex * (0.8 / M), py = a.y + (hx * side) * (0.8 / M) + ey * (0.8 / M);
        if (isLand(world, px, py) && !blocked(px, py) && !wet(px, py)) [tx, ty] = [ex, ey];
        else a.ease = 0;
      }
    }
    // Bodies have weight: a person turns at most about a full turn a second, and slows
    // to turn right round. No snapping back and forth from one step to the next.
    let want = Math.atan2(ty, tx);
    if (a.lunge <= 0) {
      const cur = a.vx || a.vy ? Math.atan2(a.vy, a.vx) : a.face;
      let dA = want - cur;
      dA = Math.atan2(Math.sin(dA), Math.cos(dA));
      const maxT = TURN_RATE * dt;
      if (Math.abs(dA) > maxT) want = cur + Math.sign(dA) * maxT;
      // Slow down into a sharp turn (to turn right round, nearly stop and pivot).
      speed *= Math.max(0.12, Math.cos(Math.min(Math.abs(dA), Math.PI / 2) * 0.9));
    }
    const step = m(speed) * dt;
    const vx = Math.cos(want) * step;
    const vy = Math.sin(want) * step;
    const nx = a.x + vx;
    const ny = a.y + vy;
    const inBox = nx >= s.x0 && ny >= s.y0 && nx < s.x0 + s.w && ny < s.y0 + s.h;
    // Walls and water stop you (unless you are already in them: then you may climb out).
    const free = (x: number, y: number) => isLand(world, x, y) && !blocked(x, y) && !wet(x, y);
    let ok = inBox && (free(nx, ny) || (isLand(world, nx, ny) && (blocked(a.x, a.y) || wet(a.x, a.y))));
    let mx = nx, my = ny;
    if (!ok && inBox) {
      // Slide along walls: try moving on one axis only.
      if (free(nx, a.y)) (ok = true), (my = a.y);
      else if (free(a.x, ny)) (ok = true), (mx = a.x);
    }
    let crowd = false;
    if (ok && a.car !== 1 && bumps(a, mx, my)) {
      // Someone in the way: step round them, or wait.
      ok = false;
      crowd = true;
      for (const turn of [0.6, -0.6, 1.1, -1.1]) {
        const c = Math.cos(turn), sn = Math.sin(turn);
        const ux = vx * c - vy * sn, uy = vx * sn + vy * c;
        if (free(a.x + ux, a.y + uy) && !bumps(a, a.x + ux, a.y + uy)) {
          (mx = a.x + ux), (my = a.y + uy), (ok = true);
          break;
        }
      }
    }
    if (ok) {
      a.x = mx;
      a.y = my;
      // Remember the way they meant to go (not the sidestep): the next turn starts from it.
      a.vx = vx;
      a.vy = vy;
      a.bump = 0;
      if (a.car !== 1 && Math.hypot(mx - a.px, my - a.py) > 1e-6) a.face = want; // walkers face where they mean to go
    } else {
      // Stopped by a wall or a crowd: stand still (no shaking on the spot). Someone just
      // walking along turns away; anyone going somewhere finds the way round next step.
      // (A walker turning away keeps the old heading as a trace, so the turn is gradual.)
      if (wander) (a.vx = vx * 1e-4), (a.vy = vy * 1e-4);
      else a.vx = a.vy = 0;
      if (crowd) a.bump = Math.max(0, a.bump - dt);
      else a.bump += dt;
      if (wander && (!crowd || a.bump <= 0)) a.face += (r() < 0.5 ? 1 : -1) * (crowd ? 0.5 + r() * 0.5 : 1.2 + r() * 1.2);
    }
  }

  // Push apart whoever still overlaps (never into a wall or the water), and out of cars.
  {
    const grid = bodyGrid;
    const canStand = (x: number, y: number) => isLand(world, x, y) && !blocked(x, y) && !wet(x, y);
    const nudge = (a: Agent, dx: number, dy: number) => {
      const x = a.x + dx / M, y = a.y + dy / M;
      if (canStand(x, y)) (a.x = x), (a.y = y);
      else if (canStand(x, a.y)) a.x = x;
      else if (canStand(a.x, y)) a.y = y;
    };
    for (let pass = 0; pass < 2; pass++)
      for (const a of walkers) {
        const X = Math.floor(a.x * CM), Y = Math.floor(a.y * CM);
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const b = grid.get((Y + dy) * G + X + dx);
            if (!b) continue;
            for (let q = 0; q < b.length && q < 40; q++) {
              const o = b[q];
              if (o.uid <= a.uid) continue; // each pair once
              let rx = (o.x - a.x) * M, ry = (o.y - a.y) * M;
              let d2 = rx * rx + ry * ry;
              if (d2 >= SEP * SEP) continue;
              if (d2 < 1e-6) (rx = r() - 0.5), (ry = r() - 0.5), (d2 = rx * rx + ry * ry);
              const d = Math.sqrt(d2), push = (SEP - d) * 0.3; // gently: a hard shove each step makes crowds shiver
              nudge(a, (-rx / d) * push, (-ry / d) * push);
              nudge(o, (rx / d) * push, (ry / d) * push);
            }
          }
      }
    // Out of car bodies (cars and wrecks are about 4.4 x 1.8 m).
    // Each car body goes into the 2 m squares it can reach; then each walker checks only
    // the bodies in its own square (far quicker than every car looking round itself).
    const addBody = (map: Map<number, number[]>, boxes: number[], cx: number, cy: number, face: number) => {
      const id = boxes.length / 4;
      boxes.push(cx, cy, Math.cos(face), Math.sin(face));
      const R = 2.7 / M; // half the length plus a little, in cells
      for (let Y = Math.floor((cy - R) * CM); Y <= Math.floor((cy + R) * CM); Y++)
        for (let X = Math.floor((cx - R) * CM); X <= Math.floor((cx + R) * CM); X++) {
          const k = Y * G + X;
          const l = map.get(k);
          if (l) l.push(id);
          else map.set(k, [id]);
        }
    };
    const carB = new Map<number, number[]>(), carBox: number[] = [];
    for (const a of s.agents) if (a.car === 1 && !a.gone && a.kind === Kind.Living) addBody(carB, carBox, a.x, a.y, a.face);
    // Wrecks stay put: their squares are worked out again only when the list changes.
    const wk = `${s.wrecks.length}:${s.wrecks[0]?.uid}:${s.wrecks[s.wrecks.length - 1]?.uid}`;
    if (!s.wreckB || s.wreckB.key !== wk) {
      const map = new Map<number, number[]>(), box: number[] = [];
      for (const w of s.wrecks) if (w.x >= s.x0 && w.y >= s.y0 && w.x < s.x0 + s.w && w.y < s.y0 + s.h) addBody(map, box, w.x, w.y, w.face);
      s.wreckB = { key: wk, map, box };
    }
    const sets: [Map<number, number[]>, number[]][] = [[carB, carBox], [s.wreckB.map, s.wreckB.box]];
    for (const [map, boxes] of sets)
      if (boxes.length)
      for (const a of walkers) {
        const l = map.get(Math.floor(a.y * CM) * G + Math.floor(a.x * CM));
        if (!l) continue;
        for (const id of l) {
          const cx = boxes[id * 4], cy = boxes[id * 4 + 1], fx = boxes[id * 4 + 2], fy = boxes[id * 4 + 3];
          const rx = (a.x - cx) * M, ry = (a.y - cy) * M;
          const al = rx * fx + ry * fy, la = -rx * fy + ry * fx;
          if (Math.abs(al) > 2.45 || Math.abs(la) > 1.15) continue;
          // Out the nearer side.
          if (2.45 - Math.abs(al) < 1.15 - Math.abs(la)) {
            const k = (Math.sign(al) || 1) * 2.45 - al;
            nudge(a, fx * k, fy * k);
          } else {
            const k = (Math.sign(la) || 1) * 1.15 - la;
            nudge(a, -fy * k, fx * k);
          }
        }
      }
  }

  // Bullets fly. A true shot hits its target when it gets there; anyone in the way, or
  // anyone a miss passes close to, may be hit instead: the dead or the living.
  const alive: Bullet[] = [];
  for (const b of s.bullets) {
    b.px = b.x;
    b.py = b.y;
    const nx = b.x + b.dx * dt;
    const ny = b.y + b.dy * dt;
    let hit: Agent | null = null;
    let ht = 2;
    let onTarget = false;
    const len2 = (nx - b.x) ** 2 + (ny - b.y) ** 2 || 1e-9;
    const R = Math.ceil(Math.sqrt(len2) * B) + 1;
    const cx = (b.x + nx) / 2;
    const cy = (b.y + ny) / 2;
    for (let dy = -R; dy <= R; dy++)
      for (let dx = -R; dx <= R; dx++) {
        const bucket = buckets.get(key(cx + dx / B, cy + dy / B));
        if (!bucket) continue;
        for (const o of bucket) {
          if (o === b.from || o.kind === Kind.Fallen || o.gone) continue;
          const t = Math.max(0, Math.min(1, ((o.x - b.x) * (nx - b.x) + (o.y - b.y) * (ny - b.y)) / len2));
          const qx = b.x + (nx - b.x) * t;
          const qy = b.y + (ny - b.y) * t;
          const dd = (o.x - qx) ** 2 + (o.y - qy) ** 2;
          if (t >= ht) continue;
          if (o === b.target && b.hit && dd < m(1.5) ** 2) (ht = t), (hit = o), (onTarget = true);
          else if (o !== b.target && dd < BODY_R * BODY_R && r() < (o.kind === Kind.Living ? STRAY_LIVING : STRAY_HIT * (o.down > 0 ? 0.3 : 1))) (ht = t), (hit = o), (onTarget = false);
        }
      }
    if (hit) {
      s.puffs.push({ x: hit.x, y: hit.y, t: 0.4 });
      s.blood.push({ x: hit.x, y: hit.y });
      if (hit.kind === Kind.Living) {
        hit.kind = Kind.Fallen; // the living: one bullet is usually enough
        if (!(onTarget && b.target && b.target.kind === Kind.Living && b.target === hit && hit.turn >= 0)) st.stray++;
      } else {
        st.hits++;
        const head = onTarget ? b.head : r() < 0.1;
        if (head) {
          hit.kind = Kind.Fallen;
          st.heads++;
          if (b.from) b.from.know = Math.min(1, b.from.know + 0.08); // they saw what works
        } else {
          const g = GUNS[b.gun] ?? GUNS[1];
          hit.down = Math.max(hit.down, g.knock * (0.7 + r() * 0.6));
          if (!hit.crawl && r() < g.cripple) (hit.crawl = true), st.crawlers++;
        }
      }
      continue;
    }
    b.x = nx;
    b.y = ny;
    b.life -= dt;
    if (b.life > 0 && isLand(world, nx, ny) && !blocked(nx, ny)) alive.push(b);
    else s.puffs.push({ x: nx, y: ny, t: 0.3 });
  }
  s.bullets = alive;

  // Indoors: people hear it, the dead break in, and when the street goes into chaos the
  // people inside come out running (to their cars if they can).
  const W = s.w;
  const deadIn = new Float32Array(s.w * s.h);
  for (const a of s.agents) {
    if (a.kind !== Kind.Dead || a.down > 0) continue;
    const cx = Math.floor(a.x) - s.x0, cy = Math.floor(a.y) - s.y0;
    if (cx >= 0 && cy >= 0 && cx < s.w && cy < s.h) deadIn[cy * W + cx]++;
  }
  const shotsIn = new Float32Array(s.w * s.h);
  for (const n of s.noise) {
    const cx = Math.floor(n.x) - s.x0, cy = Math.floor(n.y) - s.y0;
    if (cx >= 0 && cy >= 0 && cx < s.w && cy < s.h) shotsIn[cy * W + cx]++;
  }
  for (let li = 0; li < s.indoor.length; li++) {
    const ppl = s.indoor[li];
    if (ppl <= 0) continue;
    const cx = li % W, cy = (li / W) | 0;
    let zNear = deadIn[li];
    if (cx > 0) zNear += 0.5 * deadIn[li - 1];
    if (cx < W - 1) zNear += 0.5 * deadIn[li + 1];
    if (cy > 0) zNear += 0.5 * deadIn[li - W];
    if (cy < s.h - 1) zNear += 0.5 * deadIn[li + W];
    const zReal = zNear * s.scale;
    // Waking up: screams and shots. The asleep need more.
    s.aware[li] = Math.min(1, s.aware[li] + dt * (0.02 * Math.min(5, shotsIn[li]) + 0.01 * Math.min(10, zNear)));
    // Breaking in: the more of the dead, the faster; barricades (awareness) slow them.
    const caught = Math.min(ppl, ppl * Math.min(0.02, 0.0004 * zReal * (1 - 0.6 * s.aware[li])) * dt);
    // Coming out: once the block is in chaos.
    const chaos = s.aware[li] * Math.min(1, zReal / 20);
    const out = Math.min(ppl - caught, ppl * 0.004 * chaos * dt);
    const share = (caught + out) / ppl;
    s.indoorArmed[li] *= 1 - share;
    const am = s.indoorAmmo[li] * (out / ppl);
    s.indoorAmmo[li] *= 1 - share;
    s.indoor[li] = ppl - caught - out;
    st.caughtInside += caught;
    s.pendDead[li] += caught / s.scale;
    s.pendOut[li] += out / s.scale;
    const x = s.x0 + cx, y = s.y0 + cy;
    while (s.pendDead[li] >= 1) {
      s.pendDead[li]--;
      const [ax, ay] = spot(x, y, r, blocked);
      s.agents.push(newAgent(ax, ay, Kind.Dead));
    }
    while (s.pendOut[li] >= 1) {
      s.pendOut[li]--;
      st.cameOut += s.scale;
      const [ax, ay] = spot(x, y, r, blocked);
      const armed = s.indoorArmed[li] > 0 && r() < s.indoorArmed[li] / Math.max(1, s.indoor[li]);
      const a = equip(newAgent(ax, ay, Kind.Living, armed ? Math.max(1, Math.round(am / Math.max(1, out / s.scale))) : 0), r, 0);
      a.spared = r() < SPARED.share;
      a.fear = 1;
      if (a.hasCar) a.car = 2;
      s.agents.push(a);
    }
  }

  if (s.agents.some((a) => a.gone)) s.agents = s.agents.filter((a) => !a.gone);
  s.noise = s.noise.filter((n) => (n.t -= dt) > 0);
  if (s.noise.length > 60) s.noise = s.noise.slice(-60);
  s.puffs = s.puffs.filter((p) => (p.t -= dt) > 0);
  if (s.blood.length > 4000) s.blood = s.blood.slice(-4000);
  return s;
}

/** Write the street result back into the city numbers when the camera leaves. */
export function leaveStreet(s: Street, world: World): void {
  for (let y = s.y0; y < s.y0 + s.h; y++)
    for (let x = s.x0; x < s.x0 + s.w; x++) {
      const i = y * world.width + x;
      const li = (y - s.y0) * s.w + (x - s.x0);
      world.healthy[i] = s.indoor[li];
      world.armed[i] = s.indoorArmed[li];
      world.ammo[i] = s.indoorAmmo[li];
      world.aware[i] = s.aware[li];
      world.infected[i] = 0;
      world.crawl[i] = 0;
      world.moving[i] = 0;
    }
  for (const a of s.agents) {
    if (a.gone || (a.unit >= 0 && a.kind === Kind.Living)) continue; // crews go back to their vehicle (session)
    const i = Math.floor(a.y) * world.width + Math.floor(a.x);
    if (a.kind === Kind.Living) {
      // The bitten count as the dead now: they will turn soon anyway.
      if (a.turn >= 0) {
        world.infected[i] += s.scale;
        continue;
      }
      world.healthy[i] += s.scale;
      if (a.car > 0 || a.fear > 0.8) world.moving[i] += s.scale;
      if (a.ammo > 0) {
        world.armed[i] += s.scale;
        world.ammo[i] += a.ammo * s.scale;
      }
      if (a.know > 0.5) world.know[i] = Math.min(1, world.know[i] + 0.02);
    } else if (a.kind === Kind.Dead) {
      world.infected[i] += s.scale;
      if (a.crawl) world.crawl[i] += s.scale;
    } else world.fallen[i] += s.scale;
  }
  for (let i = 0; i < world.healthy.length; i++) if (world.moving[i] > world.healthy[i]) world.moving[i] = world.healthy[i];
}

/** Refresh the next way-finding map (toward the living, the dead, or safety). The game
 *  calls this between street steps with a time budget, so the big search is spread over
 *  frames and never lands on a step's frame; a step finishes it itself if it is late. */
export function navWork(s: Street, budgetMs = Infinity) {
  const nav = s.nav;
  if (!nav) return;
  const sqM = nav.res * M;
  if (!s.navJob) {
    const which = !s.fLive ? 0 : !s.fDead ? 1 : ((s.navK = ((s.navK ?? 0) + 1) % 3));
    const spare = s.navSpare;
    s.navSpare = undefined;
    if (which === 0) s.navJob = { which, job: fieldStart(nav, s.agents.filter((a) => a.kind === Kind.Living && !a.gone && a.car !== 1 && a.turn < 0 && !a.spared), (HUNT * M * 1.4) / sqM, undefined, spare) };
    else if (which === 1) s.navJob = { which, job: fieldStart(nav, s.agents.filter((a) => a.kind === Kind.Dead && !a.gone && a.down <= 0), (SEE * M * 1.4) / sqM, undefined, spare) };
    else {
      const guns = s.agents.filter((a) => a.kind === Kind.Living && !a.gone && a.car !== 1 && a.turn < 0 && a.ammo > 0 && a.held === 0);
      if (!guns.length) {
        if (s.fSafe) s.navSpare = s.fSafe;
        s.fSafe = undefined;
        s.navDue = false;
        return;
      }
      // Danger: squares within 25 m of the dead cost more to cross.
      const fd = s.fDead!;
      const danger = s.navDanger && s.navDanger.length === fd.length ? s.navDanger : (s.navDanger = new Uint8Array(fd.length));
      const near = 25 / sqM;
      for (let j = 0; j < fd.length; j++) {
        const d = fd[j] / 5;
        danger[j] = d < near ? Math.round(((near - d) / near) * 40) : 0;
      }
      s.navJob = { which, job: fieldStart(nav, guns, (RALLY * M) / sqM, danger, spare) };
    }
  }
  const { which, job } = s.navJob;
  if (!fieldRun(nav, job, budgetMs)) return;
  const old = which === 0 ? s.fLive : which === 1 ? s.fDead : s.fSafe;
  if (which === 0) s.fLive = job.dist;
  else if (which === 1) s.fDead = job.dist;
  else s.fSafe = job.dist;
  if (old && old !== job.dist) s.navSpare = old;
  s.navJob = undefined;
  s.navDue = false;
}
