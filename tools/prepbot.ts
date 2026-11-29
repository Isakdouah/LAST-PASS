// Prepper and runner bot: plays one night with no drawing and checks the networks, the
// runners and the groups of holdouts at dawn. Usage: npx vite-node tools/prepbot.ts
// Goals (fixed, not to be loosened):
//  - 8 to 12 prepper networks; they set off across at least 3 different passes (not all at once);
//  - at least half of all preppers are alive at dawn (they planned for this);
//  - runners make at least 5 trips in the night, and at least one group of holdouts forms.
import { Session } from '../src/game/session';
import { nightOver, passIndex } from '../src/game/clock';
import { factions } from '../src/game/runners';

const quiet = { start() {}, hush() {}, setStatic() {}, say() {}, shot() {}, muted: true } as never;
const g = new Session(quiet);
g.reset('play');
g.say = () => {};
const t0 = Date.now();
const left = new Map<number, number>();
while (!nightOver(g.t)) {
  g.skipMinute();
  for (const p of g.preps.list) if (p.phase === 'moving' && !left.has(p.id)) left.set(p.id, passIndex(g.t));
}
for (const p of g.preps.list) console.log(`${p.name.padEnd(28)} plan ${p.plan.padEnd(5)} ${p.phase.padEnd(8)} ${Math.round(p.people)}/${p.start}  ${p.log.length ? p.log[p.log.length - 1].text.slice(0, 70) : ''}`);
const L = g.preps.list;
const start = L.reduce((a, p) => a + p.start, 0);
const alive = L.reduce((a, p) => a + (p.phase === 'lost' || (p.phase === 'joined' && g.holds.list[p.goal.hold].state === 'fallen') ? 0 : p.people + p.coming.reduce((b, c) => b + c.people, 0)), 0);
const passes = new Set(left.values()).size;
const trips = g.runners.list.reduce((a, q) => a + q.trips, 0);
const F = factions(g.runners, g.holds);
console.log('runners:', g.runners.list.map((q) => `${q.illness} (${q.phase}, ${q.trips} trips)`).join('; '));
console.log('groups at dawn:', F.map((f) => `${f.name}: ${f.members.length} places, ${Math.round(f.people)} people`).join('; ') || 'none');
const res = { networks: L.length, leftOverPasses: passes, alivePct: Math.round((100 * alive) / start), runnerTrips: trips, groups: F.length, ms: Date.now() - t0 };
const pass = L.length >= 8 && L.length <= 12 && passes >= 3 && alive >= start * 0.5 && trips >= 5 && F.length >= 1;
console.log(JSON.stringify(res), pass ? 'PASS' : 'NOT YET');
