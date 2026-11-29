import { Session } from '../src/game/session';
import { nightOver } from '../src/game/clock';
const quiet = { start() {}, hush() {}, setStatic() {}, say() {}, shot() {}, muted: true } as never;
const g = new Session(quiet);
g.reset('play');
g.say = () => {};
const t0 = Date.now();
let m = 0;
const seen = new Map<number, number>();
while (!nightOver(g.t)) { g.skipMinute(); m++; for (const p of g.preps.list) if (p.phase === 'moving' || p.phase === 'together') { const i = Math.floor(p.y) * g.world.width + Math.floor(p.x); seen.set(p.id, Math.max(seen.get(p.id) ?? 0, g.world.infected[i])); } if (m % 120 === 0) console.log(m, g.preps.list.map((p) => p.phase[0] + Math.round(p.people)).join(' ')); }
for (const p of g.preps.list) console.log(p.name, p.plan, p.phase, `${Math.round(p.people)}/${p.start}`, p.goal.name, Math.round(p.nerve*100), Math.round(p.sit), p.log.map((l) => Math.round(l.t / 60) + ":" + l.text.slice(0, 25)).join(' | ').slice(0, 300));
console.log('max dead met', [...seen.values()].map(Math.round).join(' '));
console.log('ms', Date.now() - t0);
