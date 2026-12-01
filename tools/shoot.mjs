#!/usr/bin/env node
// Render landmark viewpoints to images with headless Chromium.
//
//   npm run shoot -- --preset=low --seed=1 [--phase=1] [--views=entry,courtyard] [--scene=test]
//                    [--width=1280] [--height=720] [--frames=24] [--webgl] [--url=http://localhost:5173]
//
// PNGs always go to tmp/shots/ (gitignored). With --phase=N, JPGs (<= ~300 KB) also go to docs/shots/phase-N/.
// Headless path: Chromium's WebGPU on the SwiftShader Vulkan adapter (software). --webgl uses the WebGL2 fallback.

import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, statSync } from 'node:fs';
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
const frames = args.frames ?? '24';
const timeoutMs = Number(args.timeout ?? 900) * 1000;
const views = args.scene === 'test' ? ['test'] : (args.views ? args.views.split(',') : ALL_VIEWS);
const pngDir = resolve(root, args.pngdir ?? 'tmp/shots');
const jpgDir = args.phase ? resolve(root, `docs/shots/phase-${args.phase}`) : null;
mkdirSync(pngDir, { recursive: true });
if (jpgDir) mkdirSync(jpgDir, { recursive: true });

async function startServer() {
  if (args.url) return { url: args.url.replace(/\/$/, ''), close: async () => {} };
  const { createServer } = await import('vite');
  const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } });
  await server.listen();
  const addr = server.httpServer.address();
  return { url: `http://127.0.0.1:${addr.port}`, close: () => server.close() };
}

const { chromium } = loadPlaywright();
const server = await startServer();
const launchArgs = args.webgl
  ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  : // WebGPU on SwiftShader. ANGLE must also run on Vulkan: with --use-angle=swiftshader the canvas
    // present path destroys the device on the first submit (verified in this container, Chromium 1243).
    ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader',
     '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=vulkan', '--disable-features=SkiaGraphite'];
const browser = await chromium.launch({ args: launchArgs, headless: true });
let failures = 0;
try {
  for (const view of views) {
    const q = new URLSearchParams({ preset, seed, shot: '1', frames });
    if (view === 'test') q.set('scene', 'test');
    else q.set('view', view);
    if (args.webgl) q.set('webgl', '1');
    if (args.debug) q.set('debug', '1');
    if (args.time) q.set('time', args.time);
    if (args.scale) q.set('scale', args.scale);
    if (args.extra) for (const kv of args.extra.split('&')) { const [k, v] = kv.split('='); q.set(k, v ?? '1'); }
    const url = `${server.url}/?${q}`;
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    const logs = [];
    page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
    page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
    const t0 = Date.now();
    await page.goto(url);
    let state;
    try {
      await page.waitForFunction(() => window.__shot && (window.__shot.ready || window.__shot.error), null, {
        timeout: timeoutMs, polling: 500,
      });
      state = await page.evaluate(() => window.__shot);
    } catch (e) {
      state = { ready: false, error: String(e) };
    }
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    const tag = `${view}${args.webgl ? '-webgl' : ''}`;
    writeFileSync(resolve(pngDir, `${tag}.log`), logs.join('\n'));
    if (!state.ready) {
      failures++;
      console.error(`✗ ${tag}: ${state.error} (${secs}s)\n  ${logs.slice(-8).join('\n  ')}`);
      await page.screenshot({ path: resolve(pngDir, `${tag}-failed.png`) });
      await page.close();
      continue;
    }
    const png = resolve(pngDir, `${tag}.png`);
    await page.screenshot({ path: png, type: 'png' });
    let jpgInfo = '';
    if (jpgDir) {
      const jpg = resolve(jpgDir, `${tag}.jpg`);
      for (const quality of [88, 80, 72, 64, 55, 45]) {
        await page.screenshot({ path: jpg, type: 'jpeg', quality });
        if (statSync(jpg).size <= 300 * 1024) break;
      }
      jpgInfo = ` + ${jpg.replace(root + '/', '')} (${Math.round(statSync(jpg).size / 1024)} KB)`;
    }
    console.log(`✓ ${tag}: ${png.replace(root + '/', '')}${jpgInfo} (${secs}s) ${JSON.stringify(state.info ?? {})}`);
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
process.exit(failures ? 1 : 0);
