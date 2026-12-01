// Render an SVG file to PNG with headless Chromium:  node tools/svg2png.mjs in.svg out.png
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
let pw;
try { pw = require('playwright'); } catch { pw = require('/opt/node-tools/node_modules/playwright'); }
const [inp, outp] = process.argv.slice(2);
const svg = readFileSync(inp, 'utf8');
const w = Number(svg.match(/width="(\d+)/)[1]);
const h = Number(svg.match(/height="(\d+)/)[1]);
const b = await pw.chromium.launch();
const p = await b.newPage({ viewport: { width: w, height: h } });
await p.setContent(`<body style="margin:0">${svg}</body>`);
await p.screenshot({ path: outp });
await b.close();
