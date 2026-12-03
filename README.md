# Ruined Micro-City

A small, extremely dense, ruined cyberpunk city block rendered in the browser with three.js WebGPU + TSL.
Everything is procedural. See `PLAN.md` for the full design and `PROGRESS.md` for what is built so far.

## Run it on your Mac

Requirements: Node 20+ (22 recommended), Chrome stable (primary) or Safari 26+ (WebGPU).

```
npm install
npm run dev
```

Open the URL Vite prints (default `http://localhost:5173/`).

### URL parameters

- `preset=low|medium|high` — quality preset (default `medium`). Photo mode is entered at runtime (Phase 7).
- `seed=N` — city seed (default `1`). The same seed always gives the same city.
- `view=entry|market|stairwell|courtyard|collapse|rooftop|bridge` — teleport to a canonical viewpoint.
- `debug=1` — stats overlay (fps, frame ms, GPU ms via timestamp queries, draw calls, triangles, lights) and a
  Tweakpane debug panel (seed + regenerate, viewpoint buttons, exposure, fog density, fly, head bob).
- `scene=test` — the Phase 0 renderer test scene instead of the city.
- `webgl=1` — force the WebGL2 fallback backend (only the Low preset is supported there).
- `scale=0.5` — override the internal resolution scale.
- `tm=neutral|neutral-stock|agx|aces` — tone mapping operator (default: soft-toe Neutral).
- `taa=0`, `bloom=0`, `refl=0` — switch individual features off (debugging / A-B comparisons).
- `lights=clustered|pool` — clustered lighting with every light live (default, WebGPU) or the old fixed pool of
  forward lights (WebGL2 always uses the pool).
- `scene=textures` — inspect the baked material texture arrays.
- `shot=1&time=12.5&frames=24` — screenshot mode: frozen simulation time, UI hidden, sets `window.__shot.ready`
  after `frames` frames (used by `tools/shoot.mjs`).

Examples:

```
http://localhost:5173/?preset=high&seed=1&view=courtyard&debug=1
http://localhost:5173/?preset=medium&seed=7
```

### Controls (walk mode)

Click to capture the mouse. `WASD` move, `Shift` run, `Space` jump, mouse look, `Esc` releases the mouse.
`H` toggles head bob. `F` toggles fly/noclip (`E`/`Q` up/down while flying). `1`–`7` jump to the landmark
viewpoints (entry, market, stairwell, courtyard, collapse, rooftop, bridge).

The walk to the rooftop: from the street, up the alley, through the market, along the courtyard rim to the green
stairwell door, up the stairs (the catwalk exit on a low floor looks at the collapse), out across the bridge on
the upper floor to the rooftop tower.

## Pinned versions

- three.js **0.187.0** (`three/webgpu`, TSL). TSL APIs move between releases; check `node_modules/three/examples/jsm`
  before relying on a node.
- three-mesh-bvh 0.10.0, tweakpane 4.0.5, Vite 8, TypeScript 7.

## Screenshots and headless verification

```
npm run shoot -- --preset=low --seed=1            # all seven viewpoints -> tmp/shots/*.png
npm run shoot -- --preset=low --seed=1 --phase=1  # also writes docs/shots/phase-1/*.jpg (<= 300 KB)
npm run shoot -- --scene=test                     # renderer test scene
npm run shoot -- --webgl                          # WebGL2 fallback instead of WebGPU
```

The shoot tool starts its own Vite server and drives Playwright's Chromium. In a GPU-less Linux container
it uses **real WebGPU on SwiftShader** (software Vulkan). The flags that work (Chromium 1243):

```
--enable-unsafe-webgpu --use-webgpu-adapter=swiftshader --enable-unsafe-swiftshader
--enable-features=Vulkan --use-vulkan=swiftshader --use-angle=vulkan --disable-features=SkiaGraphite
```

Note: `--use-angle=swiftshader` (the usual advice) gets an adapter but the device is destroyed on the first canvas
present; ANGLE must run on Vulkan too. WebGPU also needs a secure context (`http://localhost`, not `about:blank`).
The WebGL2 fallback (`--webgl`) uses `--use-angle=swiftshader`.

Other checks:

```
npm run typecheck
npm run test:gen -- --seeds=1,2,3   # generator tests in Node (see below)
npx tsx tools/plan.ts --seed=1 > tmp/plan.svg && node tools/svg2png.mjs tmp/plan.svg tmp/plan.png   # top-down plan
node tools/contact.mjs tmp/sheet.png tmp/shots/*.png --cols=2 --w=560                            # contact sheet
```

`test:gen` checks, per seed: the city hash is identical across two runs; all seven landmarks exist; 5-9 towers;
the route is walkable by a static capsule-width ray check **and** by the real first-person controller walking
from `entry` to `rooftop`; running+jumping from every elevated route point never falls; walk-mode teleports to
every viewpoint land on ground; enough lit sources sit in each viewpoint's frustum (and enough are reflected in
the courtyard flood); plus a full generation with the AO volume that must finish under 15 s and give the same AO
hash twice, and the forbidden-Math check over src/gen. `shoot.mjs` also checks that the browser worker produces
the same city hash and AO-volume hash as Node.
