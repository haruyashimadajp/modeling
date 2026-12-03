#!/usr/bin/env node
// Render landmark viewpoints to images with headless Chromium.
//
//   npm run shoot -- --preset=low --seed=1 [--phase=1] [--views=entry,courtyard] [--scene=test]
//                    [--width=1280] [--height=720] [--frames=64] [--webgl] [--tm=neutral|agx|aces]
//                    [--extra='k=v&k2=v2'] [--pngdir=dir] [--url=http://localhost:5173]
//
// PNGs always go to tmp/shots/ (gitignored). With --phase=N, JPGs (<= ~300 KB) also go to docs/shots/phase-N/.
// Headless path: Chromium's WebGPU on the SwiftShader Vulkan adapter (software). --webgl uses the WebGL2 fallback.

import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, statSync, lstatSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function loadPlaywright() {
  try {
    return require('playwright');
  } catch {
    // Dev container ships a global playwright.
    return require('/opt/node-tools/node_modules/playwright');
  }
}

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? '1'] : [a, '1'];
  }),
);

const ALL_VIEWS = ['entry', 'market', 'stairwell', 'courtyard', 'collapse', 'rooftop', 'bridge'];
const preset = args.preset ?? 'low';
const seed = args.seed ?? '1';
const width = Number(args.width ?? 1280);
const height = Number(args.height ?? 720);
const frames = args.frames ?? '64';
const timeoutMs = Number(args.timeout ?? 900) * 1000;
const views = args.scene === 'test' || args.scene === 'textures' ? [args.scene] : (args.views ? args.views.split(',') : ALL_VIEWS);
const pngDir = resolve(root, args.pngdir ?? 'tmp/shots');
const jpgDir = args.phase ? resolve(root, `docs/shots/phase-${args.phase}`) : null;
mkdirSync(pngDir, { recursive: true });
if (jpgDir) mkdirSync(jpgDir, { recursive: true });

async function startServer() {
  if (args.url) return { url: args.url.replace(/\/$/, ''), close: async () => {} };
  const { createServer } = await import('vite');
  // A clean export (review) symlinks node_modules: give it its own dep-optimizer cache unless VITE_CACHE_DIR is set,
  // so concurrent renders from different trees don't invalidate each other's optimized deps.
  const shared = lstatSync(resolve(root, 'node_modules'), { throwIfNoEntry: false })?.isSymbolicLink();
  const cacheDir = process.env.VITE_CACHE_DIR ?? (shared ? resolve(root, 'tmp/.vite') : undefined);
  const server = await createServer({ root, logLevel: 'error', ...(cacheDir ? { cacheDir } : {}), server: { port: 0, host: '127.0.0.1' } });
  await server.listen();
  const addr = server.httpServer.address();
  return { url: `http://127.0.0.1:${addr.port}`, close: () => server.close() };
}

const { chromium } = loadPlaywright();
const launchArgs = args.webgl
  ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  : // WebGPU on SwiftShader. ANGLE must also run on Vulkan: with --use-angle=swiftshader the canvas
    // present path destroys the device on the first submit (verified in this container, Chromium 1243).
    ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader',
     '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=vulkan', '--disable-features=SkiaGraphite'];

// Console noise that is not a failure.
const BENIGN = [/GPU stall due to ReadPixels/, /\[vite\] (connecting|connected)/, /Failed to load resource.*favicon/];

/** Image stats + JPEG re-encode of one PNG buffer, in a blank page (so every JPEG is the same frame). */
async function analyse(browser, png, maxBytes) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(async ({ b64, maxBytes }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let sum = 0, max = 0;
      for (let i = 0; i < d.length; i += 4) { const l = (d[i] + d[i + 1] + d[i + 2]) / 3; sum += l; if (l > max) max = l; }
      const mean = sum / (d.length / 4);
      let jpeg = null;
      if (maxBytes) {
        for (const scale of [1, 0.85, 0.7]) {
          const o = document.createElement('canvas');
          o.width = Math.round(img.width * scale); o.height = Math.round(img.height * scale);
          o.getContext('2d').drawImage(img, 0, 0, o.width, o.height);
          for (const q of [0.9, 0.84, 0.78, 0.7, 0.6, 0.5]) {
            const url = o.toDataURL('image/jpeg', q);
            const b = url.slice(url.indexOf(',') + 1);
            jpeg = { b64: b, q, scale };
            if (b.length * 0.75 <= maxBytes) return { mean, max, jpeg };
          }
        }
      }
      return { mean, max, jpeg };
    }, { b64: png.toString('base64'), maxBytes });
  } finally {
    await page.close();
  }
}

// The browser worker must produce the same city as Node: structural hash, and on WebGPU the AO-volume hash too
// (the WebGL2 fallback bakes legacy per-vertex AO instead, which differs by +-1 LSB between BVH builds).
let expectedHash = null;
let expectedAoHash = null;
if (args.scene !== 'test' && args.scene !== 'textures' && !args.nohash) {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync('npx', ['tsx', 'tools/gen-hash.ts', String(seed), preset], { cwd: root, encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' } });
  [expectedHash, expectedAoHash] = ((r.stdout || '').trim().split('\n').pop() || '').split(' ');
  if (!expectedHash || !/^[0-9a-f]{8}$/.test(expectedHash)) {
    console.error(`could not compute the Node hash (pass --nohash to skip):\n${r.stderr}`);
    process.exit(1);
  }
  console.log(`node hash for seed ${seed} (${preset}): ${expectedHash} (AO volume ${expectedAoHash})`);
}

let server = null;
let browser = null;
let failures = 0;
try {
  server = await startServer();
  browser = await chromium.launch({ args: launchArgs, headless: true });
  for (const view of views) {
    const tag = `${view}${args.webgl ? '-webgl' : ''}`;
    const q = new URLSearchParams({ preset, seed, shot: '1', frames });
    if (view === 'test' || view === 'textures') q.set('scene', view);
    else q.set('view', view);
    if (args.webgl) q.set('webgl', '1');
    if (args.debug) q.set('debug', '1');
    if (args.time) q.set('time', args.time);
    if (args.scale) q.set('scale', args.scale);
    if (args.tm) q.set('tm', args.tm);
    if (args.extra) for (const kv of args.extra.split('&')) { const [k, v] = kv.split('='); q.set(k, v ?? '1'); }
    const url = `${server.url}/?${q}`;
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    const logs = [];
    const errors = [];
    // Fail fast: the first page error, console error or failed module request aborts the wait.
    let failFast;
    const failed = new Promise((_, reject) => { failFast = reject; });
    failed.catch(() => undefined);
    const fail = (line) => { errors.push(line); failFast(new Error(line)); };
    page.on('console', (m) => {
      const line = `[${m.type()}] ${m.text()}`;
      logs.push(line);
      if (m.type() === 'error' && !BENIGN.some((r) => r.test(line))) fail(line);
    });
    page.on('pageerror', (e) => { logs.push(`[pageerror] ${e.message}`); fail(`[pageerror] ${e.message}`); });
    page.on('requestfailed', (r) => fail(`[requestfailed] ${r.url()} ${r.failure()?.errorText ?? ''}`));
    page.on('response', (r) => { if (r.status() >= 400 && !/favicon/.test(r.url())) fail(`[http ${r.status()}] ${r.url()}`); });
    const t0 = Date.now();
    try {
      await page.goto(url);
      let state;
      try {
        await Promise.race([
          page.waitForFunction(() => window.__shot && (window.__shot.ready || window.__shot.error), null, {
            timeout: timeoutMs, polling: 500,
          }),
          failed,
        ]);
        state = await page.evaluate(() => window.__shot);
      } catch (e) {
        state = { ready: false, error: String(e) };
      }
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      if (!state.ready || state.error || errors.length) {
        throw new Error(`${state.error ?? 'console errors'} (${secs}s)\n  ${errors.slice(0, 6).join('\n  ')}`);
      }
      if (expectedHash && !state.info?.hash) throw new Error('page reported no city hash');
      if (expectedHash && state.info.hash !== expectedHash) {
        throw new Error(`determinism: browser hash ${state.info.hash} != node hash ${expectedHash}`);
      }
      if (expectedAoHash && !args.webgl && state.info?.aoHash && state.info.aoHash !== expectedAoHash) {
        throw new Error(`determinism: browser AO-volume hash ${state.info.aoHash} != node ${expectedAoHash}`);
      }
      const png = resolve(pngDir, `${tag}.png`);
      const buf = await page.screenshot({ path: png, type: 'png' });
      const a = await analyse(browser, buf, jpgDir ? 300 * 1024 : 0);
      if (a.max < 8) throw new Error(`frame is black (mean ${a.mean.toFixed(2)}, max ${a.max})`);
      let jpgInfo = '';
      if (jpgDir && a.jpeg) {
        const jpg = resolve(jpgDir, `${tag}.jpg`);
        writeFileSync(jpg, Buffer.from(a.jpeg.b64, 'base64'));
        const kb = Math.round(statSync(jpg).size / 1024);
        jpgInfo = ` + ${jpg.replace(root + '/', '')} (${kb} KB, q${a.jpeg.q}${a.jpeg.scale < 1 ? `, x${a.jpeg.scale}` : ''})`;
        if (kb > 300) console.warn(`  ! ${tag}: JPEG still ${kb} KB`);
      }
      console.log(`✓ ${tag}: ${png.replace(root + '/', '')}${jpgInfo} (${secs}s, mean ${a.mean.toFixed(1)}) ${JSON.stringify(state.info ?? {})}`);
    } catch (e) {
      failures++;
      console.error(`✗ ${tag}: ${e.message ?? e}`);
      await page.screenshot({ path: resolve(pngDir, `${tag}-failed.png`) }).catch(() => undefined);
    } finally {
      writeFileSync(resolve(pngDir, `${tag}.log`), logs.join('\n'));
      await page.close().catch(() => undefined);
    }
  }
} finally {
  if (browser) await browser.close();
  if (server) await server.close();
}
process.exit(failures ? 1 : 0);
