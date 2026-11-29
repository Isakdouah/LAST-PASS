// Frame-time bot: where the time goes at each height. JS profile (self time by function),
// draw calls and triangles. Usage: node tools/perfbot.cjs <html> [out.json]
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const file = path.resolve(process.argv[2] || 'dist/index.html');
const wait = (p, ms) => p.waitForTimeout(ms);
(async () => {
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  await p.goto('file://' + file);
  await wait(p, 2500);
  await p.evaluate(() => lastPass.start('play'));
  await wait(p, 5000);
  await p.evaluate(() => { lastPass.jump(1200 + 5520 - 150); lastPass.game.wasWindow = true; });
  const f = await p.evaluate(() => lastPass.front());
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Profiler.enable');
  const out = [];
  for (const d of (process.env.HEIGHTS ? process.env.HEIGHTS.split(",").map(Number) : [20, 8, 3.6, 1.5, 0.6, 0.15])) {
    await p.evaluate(([x, y, d]) => lastPass.lookCell(x, y, d), [f.x, f.y, d]);
    await wait(p, 300);
    const arrive = await p.evaluate(() => lastPass.bench(240)); // the first 4 s at this height, at a true 60 a second
    await wait(p, 5000);
    await p.evaluate(() => lastPass.cpuWindow());
    await cdp.send('Profiler.start');
    await wait(p, 4000);
    const { profile } = await cdp.send('Profiler.stop');
    const self = new Map();
    const dt = profile.timeDeltas;
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    for (let i = 0; i < profile.samples.length; i++) {
      const n = byId.get(profile.samples[i]);
      const key = `${n.callFrame.functionName || '(anon)'}`;
      self.set(key, (self.get(key) || 0) + (dt[i] || 0) / 1000);
    }
    // Who calls the top few (parents), to find where the time really starts.
    const parent = new Map();
    for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n);
    const callers = {};
    for (let i = 0; i < profile.samples.length; i++) {
      const n = byId.get(profile.samples[i]);
      const fn = n.callFrame.functionName;
      if (!['blocked', 'tri', 'mergeColoured', 'field', 'stepStreet', 'texSubImage2D'].includes(fn)) continue;
      let q = parent.get(n.id), chain = [];
      for (let k = 0; k < 3 && q; k++) (chain.push(q.callFrame.functionName || '?'), (q = parent.get(q.id)));
      const key = fn + ' < ' + chain.join(' < ');
      callers[key] = (callers[key] || 0) + (dt[i] || 0) / 1000;
    }
    const total = [...self.values()].reduce((a, x) => a + x, 0); const busy = total - (self.get('(idle)') || 0) - (self.get('(program)') || 0);
    const top = [...self.entries()].filter(([k]) => k !== '(idle)' && k !== '(program)' && k !== '(root)').sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `${k} ${(100 * v / busy).toFixed(1)}%`);
    const info = await p.evaluate(() => ({ win: lastPass.cpuWindow(), fps: +lastPass.fps().toFixed(1), cpu: +lastPass.cpu().toFixed(1), sim: +lastPass.game.stepMs.toFixed(1), gpu: lastPass.gpu(), agents: lastPass.game.street ? lastPass.game.street.agents.length : 0, tiles: JSON.parse(JSON.stringify(lastPass.tileMs(), (k, v) => (typeof v === 'number' ? Math.round(v) : v))) }));
    const idle = ((self.get('(idle)') || 0) / total * 100).toFixed(0);
    const steady = await p.evaluate(() => lastPass.bench(240));
    const row = { d, arrive, steady, ...info, idlePct: idle, top, callers: Object.entries(callers).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k} ${Math.round(v)}ms`) };
    console.log(JSON.stringify(row));
    out.push(row);
  }
  if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(out, null, 1));
  // Goal (fixed): our code's time per frame, at a true 60 fps, averages under 12 ms and its
  // slowest 5% stay under 20 ms at every height (the rest of the 16.7 ms is the GPU's).
  const ok = out.every((r) => r.steady && r.steady.mean < 12 && r.steady.p95 < 20);
  console.log(out.map((r) => `${r.d} km: mean ${r.steady && r.steady.mean} ms, p95 ${r.steady && r.steady.p95} ms`).join(' | '), ok ? 'PASS' : 'NOT YET');
  await b.close();
})();
