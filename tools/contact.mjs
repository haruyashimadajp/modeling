// Tile screenshots into one contact sheet:  node tools/contact.mjs out.png a.png b.png ...  [--cols=2 --w=640]
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
const require = createRequire(import.meta.url);
let pw;
try { pw = require('playwright'); } catch { pw = require('/opt/node-tools/node_modules/playwright'); }
const opts = Object.fromEntries(process.argv.filter((a) => a.startsWith('--')).map((a) => a.slice(2).split('=')));
const files = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const out = files.shift();
const cols = Number(opts.cols ?? 2);
const w = Number(opts.w ?? 640);
const h = Math.round((w * 9) / 16);
const rows = Math.ceil(files.length / cols);
const imgs = files.map((f) => `<div style="position:relative;width:${w}px;height:${h}px"><img src="data:image/png;base64,${readFileSync(f).toString('base64')}" style="width:100%;height:100%"><span style="position:absolute;left:4px;top:2px;color:#0ff;font:12px monospace;background:#000a">${basename(f)}</span></div>`);
const b = await pw.chromium.launch();
const p = await b.newPage({ viewport: { width: w * cols, height: h * rows } });
await p.setContent(`<body style="margin:0;display:grid;grid-template-columns:repeat(${cols},${w}px);background:#000">${imgs.join('')}</body>`);
await p.screenshot({ path: out });
await b.close();
