// A short clip, frame by frame at a steady 15 frames a second whatever the machine's speed
// (the page clock is stepped by hand, then ffmpeg joins the frames).
// Usage: node tools/clip.cjs dist/index.html out.mp4
// Scenes: a street on fire (smoke, flames), then a holdout fighting floor by floor with an
// SOS on a roof nearby. STAGED=1 sets the holdout's state by hand for the look.
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const file = path.resolve(process.argv[2] || 'dist/index.html');
const outFile = path.resolve(process.argv[3] || 'clip.mp4');
const tmp = fs.mkdtempSync('/tmp/clip-');
const FPS = 15;
(async () => {
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  await p.goto('file://' + file);
  await p.waitForTimeout(2500);
  await p.evaluate(() => lastPass.start('play'));
  await p.waitForTimeout(3000);
  await p.evaluate((t) => { lastPass.jump(t); lastPass.game.wasWindow = true; }, 1200 + 2 * 5520 - 200);
  const f = await p.evaluate(() => lastPass.fire(0, true));
  const hold = await p.evaluate((staged) => {
    const L = lastPass.game.holds.list;
    const h = L.filter((q) => q.state !== 'fallen' && q.people > 1 && q.kind !== 'hospital' && (q.floors ?? 0) >= 3 && (q.floors ?? 0) <= 9).sort((a, c) => (c.floors - a.floors) || (c.people - a.people))[0];
    if (!h) return null;
    if (staged) Object.assign(h, { breached: true, lostFloors: 1, fight: 0.95, lightsOutUntil: -1, lights: 1 });
    const bx = lastPass.bldBox(h.bid);
    return { x: (bx[0] + bx[2]) / 2, y: (bx[1] + bx[3]) / 2, name: h.name };
  }, !!process.env.STAGED);
  console.log('fire', JSON.stringify(f), 'hold', JSON.stringify(hold));
  // Close the 'since your last pass' report (it would cover the picture).
  await p.waitForTimeout(500);
  await p.evaluate(() => document.getElementById('report')?.classList.remove('open'));
  let n = 0;
  const shoot = async (frames) => {
    for (let k = 0; k < frames; k++) {
      await p.clock.runFor(Math.round(1000 / FPS));
      await p.screenshot({ path: `${tmp}/f${String(n++).padStart(4, '0')}.png` });
    }
  };
  const scenes = [];
  if (f) scenes.push([f.x, f.y, 0.4]);
  if (hold) scenes.push([hold.x, hold.y, 0.3]);
  // Take over the clock first, then let the pass begin and the pop-ups settle.
  await p.clock.install();
  for (let k = 0; k < 30; k++) await p.clock.runFor(100);
  await p.evaluate(() => document.getElementById('report')?.classList.remove('open'));
  for (const [x, y, d] of scenes) {
    await p.evaluate(([x, y, d]) => lastPass.lookCell(x, y, d), [x, y, d]);
    for (let k = 0; k < 30; k++) await p.clock.runFor(100);
    await p.waitForTimeout(4000); // tiles build in workers / idle time
    for (let k = 0; k < 15; k++) await p.clock.runFor(100);
    await p.evaluate(() => document.getElementById('report')?.classList.remove('open'));
    await shoot(FPS * 3);
    console.log('scene done', n);
  }
  await b.close();
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', `${tmp}/f%04d.png`, '-vf', 'scale=1280:720:flags=neighbor', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', outFile]);
  console.log('wrote', outFile, n, 'frames');
})();
