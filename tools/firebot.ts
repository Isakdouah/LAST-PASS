// Fire bot: plays the night with no drawing and reports how fire behaves, building by
// building. Usage: npx vite-node tools/firebot.ts
// Goals (guesses to check against ISAK's play): fires start where the fighting is, a few
// spread house to house, crews stop most of them; by dawn somewhere between 0.2% and 5%
// of the city's buildings are lost (whole blocks, not the whole city).
import { Session, det } from '../src/game/session';
import { passCentre, PASSES } from '../src/game/clock';
import { BURN } from '../src/sim/blaze';

const quiet = { start() {}, hush() {}, setStatic() {}, say() {}, shot() {}, muted: true } as never;
const g = new Session(quiet);
g.reset('play');
g.say = () => {};
const n = det.buildings.count;
const rows: Record<string, number | string>[] = [];
for (let k = 0; k <= PASSES; k++) {
  const t0 = k < PASSES ? passCentre(k) : passCentre(PASSES - 1) + 5520;
  const ms0 = performance.now();
  while (g.t < t0) g.skipMinute();
  const B = g.blaze;
  let fallen = 0, shell = 0, out = 0;
  for (let i = 0; i < n; i++) (B.state[i] === BURN.fallen ? fallen++ : B.state[i] === BURN.shell ? shell++ : B.state[i] === BURN.out ? out++ : 0);
  const cells = [...g.fires.fire].filter((v) => v > 0).length;
  rows.push({ at: k < PASSES ? `pass ${k + 1}` : 'dawn', burning: B.active.length, caught: B.caught, fallen, shell, putOut: out, lostPct: +((100 * (fallen + shell)) / n).toFixed(2), cellsOnFire: cells, engineFires: g.resp.units.filter((u) => u.kind === 'fire').reduce((a, u) => a + u.fires, 0), ms: Math.round(performance.now() - ms0) });
}
console.table(rows);
const last = rows[rows.length - 1];
const pass = (last.lostPct as number) >= 0.2 && (last.lostPct as number) <= 5 && (last.caught as number) > 20;
console.log(pass ? 'PASS' : 'NOT YET');
