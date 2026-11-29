// Pictures of fire, building by building (draft 14). Usage: node tools/shotsFire.cjs dist/index.html outdir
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
  await p.evaluate(() => { lastPass.jump(1200 + 2 * 5520 - 200); lastPass.game.wasWindow = true; });
  const f = await p.evaluate(() => lastPass.fire(0, true));
  console.log('fire', JSON.stringify(f));
  if (!f) return b.close();
  const views = [[0.35, 'fire_close'], [0.9, 'fire_block'], [3, 'fire_high']];
  for (const [d, name] of views) {
    await p.evaluate(([x, y, d]) => lastPass.lookCell(x, y, d), [f.x, f.y, d]);
    await p.waitForTimeout(12000);
    await p.screenshot({ path: `${out}/${name}.png` });
  }
  await b.close();
})();
