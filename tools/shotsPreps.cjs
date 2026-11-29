// Picture of a prepper network on the move (draft 14). Usage: node tools/shotsPreps.cjs dist/index.html outdir
const { chromium } = require('playwright');
const path = require('path');
const file = path.resolve(process.argv[2] || 'dist/index.html');
const out = process.argv[3] || 'shots';
(async () => {
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  await p.goto('file://' + file);
  await p.waitForTimeout(2500);
  await p.evaluate(() => lastPass.start('play'));
  await p.waitForTimeout(3000);
  await p.evaluate((t) => { lastPass.jump(t); lastPass.game.wasWindow = true; }, Number(process.env.T || 1200 + 2 * 5520 - 120));
  const info = await p.evaluate(() => lastPass.game.preps.list.map((q) => `${q.name}: ${q.phase} ${Math.round(q.people)}`));
  console.log(info.join('\n'));
  await p.waitForTimeout(1500);
  // Press "Watch preppers" on the calls board.
  await p.locator('[data-act="preps"]').first().dispatchEvent('pointerdown');
  await p.waitForTimeout(5000);
  await p.screenshot({ path: `${out}/preps_watch.png` });
  await b.close();
})();
