// Pictures of holdouts from the inside out (draft 14): lit floors, a floor lost to the dead,
// gunfire on the stairs, SOS on the roof. Usage: node tools/shotsHold.cjs dist/index.html outdir
// STAGED=1 sets one holdout's state by hand (for the look); otherwise it shows what the sim made.
const { chromium } = require('playwright');
const path = require('path');
const file = path.resolve(process.argv[2] || 'dist/index.html');
const out = process.argv[3] || 'shots';
(async () => {
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  await p.goto('file://' + file + (process.env.Q || ''));
  await p.waitForTimeout(2500);
  await p.evaluate(() => lastPass.start('play'));
  await p.waitForTimeout(3000);
  await p.evaluate((t) => { lastPass.jump(t); lastPass.game.wasWindow = true; }, Number(process.env.T || 1200 + 3 * 5520 - 200));
  const info = await p.evaluate((staged) => {
    const L = lastPass.game.holds.list;
    const sum = L.map((h) => `${h.name.slice(0, 22)}:${h.state}${h.breached ? '!' : ''} p${Math.round(h.people)} f${h.lostFloors ?? 0}/${h.floors} L${h.lights}`);
    let h = L.filter((q) => q.state !== 'fallen' && q.people > 1 && (q.floors ?? 0) >= 4).sort((a, c) => (c.floors ?? 0) - (a.floors ?? 0))[0];
    if (staged && h) { h.breached = true; h.lostFloors = 2; h.fight = 0.9; h.lightsOutUntil = -1; h.lights = 1; }
    const s2 = L.find((q) => q !== h && q.state !== 'fallen' && q.people > 1 && (q.floors ?? 0) >= 2 && (q.floors ?? 0) <= 6);
    if (staged && s2) { s2.state = 'roof'; s2.sos = true; s2.lostFloors = s2.floors; s2.lights = 0; }
    const at = (q) => { const bx = lastPass.bldBox(q.bid); return bx ? { x: (bx[0] + bx[2]) / 2, y: (bx[1] + bx[3]) / 2, name: q.name, floors: q.floors, bid: q.bid } : { x: q.x, y: q.y, name: q.name }; };
    return { sum: sum.length, h: h && at(h), s2: s2 && at(s2) };
  }, !!process.env.STAGED);
  console.log(JSON.stringify(info, null, 1));
  const shots = [];
  if (info.h) shots.push([info.h, 0.25, 'hold_fight'], [info.h, 1.2, 'hold_block']);
  if (info.s2) shots.push([info.s2, 0.5, 'hold_sos']);
  for (const [q, d, name] of shots) {
    await p.evaluate(([x, y, d]) => lastPass.lookCell(x, y, d), [q.x, q.y, d]);
    await p.waitForTimeout(10000);
    await p.screenshot({ path: `${out}/${name}.png` });
  }
  await b.close();
})();
