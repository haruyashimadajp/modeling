# Continuing the build in a new session

For a new implementation session taking over from where the previous one stopped: what is done, what is still open,
how to run the review loop, and the traps hit so far. `PROGRESS.md` has the full review logs; `docs/HANDOFF-*.md`
are the reports for the planning session; `PLAN.md` is the spec (owner decisions D1-D9 are in its Changelog).
**Keep this file current at every milestone.**

Branch: `ccr-10568e85-q1jczq` (push only there; no PRs unless the owner asks). three.js is pinned at 0.187.0.

## 1. Where things stand

- **Phases 0-2 and 1.5**: done and closed (`docs/HANDOFF-phase-0-1.md`, `docs/HANDOFF-phase-2.md`).
- **Owner audit of Phases 1.5-2** (reply after commit 01f7443): decisions D1-D9 recorded in `PLAN.md`.
- **Part A (close Phase 2)**: done. A1 per-pass timing + P/R/G/M keys (2abda58); P2-P4 (db892ad); final art review
  on a D6 set of db892ad (0 critical; majors in Known issues by phase); D8 applied (POM off at High, `?pom=8` for
  the owner's check); D5 load timer (`loadMs`, console `load to first frame`); acceptance in PROGRESS.md; HANDOFF
  sections 1, 6, 7 updated. Final shots `--phase=2` at 1280x720 are rendered from the db892ad export (scratch
  `rv7`) and copied into `docs/shots/phase-2/` (check the commit log; if missing, re-render from a db892ad export).
- **Part B (Phase 3)**: in progress.
  - D7 done (13cd77d): `src/gen/facade.ts` plans every face (cells with state/shop/style, irregular bays, extension
    storeys); the shader reads per-vertex `fac`/`win`/`wab`; real window geometry within 20 m of the route.
    Infilled balconies: not done yet.
  - Module library + dressing + cables (d16db3e): `src/gen/modules.ts` (templates with baked local AO into surf.y),
    `src/gen/dressing.ts` (per-cell modules, pipes, clutter, cables, poles). Detail layer = separate per-chunk
    meshes on layer 1, hidden beyond 30 m, no shadows.
  - Reflection pass (6fdd772, 58be138): skipped while the pool is occluded (three's `occlusionTest` +
    `renderer.isOccluded` in the vendored reflector); its virtual camera draws layer 0 only (before, `clone()`
    copied the main camera's mask and the old layer-1 budget never applied). Entry, seed 1, Low: 647k -> 356k tris.
  - Near-field kit (79cf472 + later): `MAT.PAPER` (procedural print layout in uber.ts), posters/flyers on street-
    level walls and closed shutters, litter, denser junction boxes/conduits; `tools/detail-rule.ts` counts the
    §3.4 rule (objects within 5 m, in frame, line of sight). Counts were far below 30 at first (entry 7).
  - Still open: detail-rule density for every view (stairwell, rooftop, collapse, bridge, market, courtyard need
    their own sets), register blockout props (signs, stalls, tarps, lamps) in `mb.obj`, infilled balconies, known
    issues (tarp sag/backlight, festoon bulbs, backdrop near row, dark lower collapse, seed 2 rubble), test:gen
    enforcement, D5/D9 numbers, then reviews.

## 2. Owner's standing instructions (still in force)

- Before planning or implementing anything, list `node_modules/three/examples/jsm` (lighting/, tsl/display/,
  tsl/lighting/ ...) and check whether three already ships it. Reviewers flag re-implementations.
- `src/gen` may use only Math sqrt, abs, floor, ceil, round, trunc, min, max, sign, fround, imul, PI; everything
  else goes through `dmath`. Never `Math.random()`. `npm run test:gen` enforces this (tools/check-math.ts).
- AO is read only through `src/materials/ao.ts` (three layers: volume, `surf.y` module hook, GTAO in post).
- Never report a performance number that was not measured. Software WebGPU numbers are relative only.
- Work autonomously; the bar is finished key art. Visual loop: shoot, Read the PNGs, critique, fix.
- Commit after each logical step; push at the end of each phase. Commit messages end with the two trailer lines
  the harness gives (Co-Authored-By / Claude-Session). No model IDs in repo files or commit messages.
- **Review protocol** per round: two fresh reviewers in parallel (engineer + art), effort "high", read-only,
  prioritized findings with severity, evidence and fix. Engineer also checks the forbidden-Math rule and
  re-implemented three features. Renders come from a clean export of HEAD: seed 1 all seven views at 64 frames;
  seeds 2 and 3 entry/courtyard/collapse at 24 frames; one High shot (courtyard; add High market to judge POM).
  Fix all critical and major findings plus cheap minors; log rejected findings with the reason under the round in
  `PROGRESS.md`. Up to 3 rounds per phase; leftovers go to "Known issues".
- **Before finishing Phase 2**: honest acceptance status in `PROGRESS.md`; final shots in `docs/shots/phase-2/`
  (JPG ≤ ~300 KB); `docs/HANDOFF-phase-2.md` complete (same format as the Phase 0-1 handoff, incl. clustered
  lighting + reversed-Z results and measured bake time); push; a short final report to the owner: what was built,
  review rounds, what was cut or is weak, owner checks with exact URLs, decisions needed.

Phase 3 acceptance (owner's Part B):
1. §3.4 detail rule at every viewpoint: ≥ 30 distinct readable objects within 5 m; no blank wall > ~2 m² near the
   route. Automated count in test:gen.
2. Towers read as a dense self-built vertical slum (not modern blocks) from every landmark view, seeds 1-3.
3. Windows near the route have real depth; modules and window states never contradict.
4. D5 holds in the headless measurement, extrapolated honestly.
5. Triangles and draw calls per view reported with the D9 impact estimate.

## 3. Next steps

1. Detail-rule density per view (see section 1), then enforce it in test:gen.
2. Infilled balconies; Phase 3 known issues; render all views on seeds 1-3 and judge the "slum" read.
3. D5 (`loadMs` at Medium, headless) and tris/draws per view at Medium.
4. Phase 3 review rounds per D6 (fresh engineer + art pair, up to 3), acceptance, `docs/shots/phase-3/`,
   `docs/HANDOFF-phase-3.md` (D5 load time, tris/draws per view, Mac check steps with URLs and the P/R/G/M keys),
   push, short report.

## 4. How to run things

- `npm install`, `npm run dev` (port 5173). `npx tsc --noEmit -p .` for types. `npm run test:gen` (8 seeds,
  determinism incl. AO-volume hash, forbidden-Math check, walk simulation; ~3 min).
- Shots: `node tools/shoot.mjs --preset=low --seed=1 --frames=16 --views=entry,courtyard --pngdir=tmp/x [--width=640
  --height=360] [--nohash] [--extra='k=v']`. PNGs land in `tmp/` (gitignored). Each prints mean luma and an info
  JSON (genMs, bakeMs, bakeWaitMs, draws, lights). Views: entry, courtyard, collapse, market, stairwell, bridge,
  rooftop. `--scene=textures` shows the baked layers.
- Timing in this container (software WebGPU, 4 cores): ~6 s per 1280x720 Low frame; a full protocol set ~45 min
  at 1280x720 **if nothing else uses the CPU** (less at the D6 review size, 960x540). Any other render or test running at
  the same time roughly doubles it. Run the set in the background and don't render or test meanwhile.
- Clean-export render set (what the previous session used; adjust paths):

      S=<scratch>/rvN; mkdir -p $S/out
      git archive HEAD | tar -x -C $S && ln -s "$PWD/node_modules" $S/node_modules
      # $S/run.sh:
      cd "$(dirname "$0")"; export VITE_CACHE_DIR="$PWD/.vite-cache"; O=$PWD/out
      W="--width=960 --height=540"   # D6 review size; final shots stay 1280x720 (--phase=N)
      node tools/shoot.mjs --preset=low --seed=1 --frames=64 $W --pngdir=$O/s1 > $O/s1.log 2>&1
      node tools/shoot.mjs --preset=low --seed=2 --frames=24 $W --views=entry,courtyard,collapse --pngdir=$O/s2 > $O/s2.log 2>&1
      node tools/shoot.mjs --preset=low --seed=3 --frames=24 $W --views=entry,courtyard,collapse --pngdir=$O/s3 > $O/s3.log 2>&1
      node tools/shoot.mjs --preset=high --seed=1 --frames=24 $W --views=courtyard --pngdir=$O/high > $O/high.log 2>&1
      echo done > $O/DONE

- Debug overlay (`?debug=1`): per-frame GPU time and a per-pass breakdown (scene, shadow, planar refl, ssr, gtao,
  bloom, traa, output, compute) from an InspectorBase subclass in `src/core/stats.ts`; A/B keys P (POM), R (SSR),
  G (GTAO), M (planar reflection). `tmp/stats.mjs`-style Playwright scripts can read `#stats` headless.
- Load time (D5): page load to first frame = generation + AO volume + material bake + shader compile; the shot info
  JSON has genMs, bakeMs, bakeWaitMs, compileMs, firstFrameMs.
- Bake time: run a cheap view 3x at Low and 2x at High (`--views=rooftop --frames=2 --width=640 --height=360`)
  and read `bakeMs` / `bakeWaitMs` from the info JSON, on an otherwise idle machine.
- Shader inspection (do this after any uber-material change): temporarily expose
  `renderer.debug.getShaderAsync(scene, camera, cs.meshes[0])` from `src/main.ts` on `window`, load a shot page
  with Playwright, write `fragmentShader` to a file and check the size and the number of `textureSample` calls
  (currently ~1.5k lines in the whole fragment shader, 15 material texture fetches at Low; the other ~7 are lighting, shadows and the environment) and that every `dpdx`/`dpdy`/`fwidth` sits at function scope, not in an
  `if`. Remove the hook afterwards.

## 5. Traps the previous session hit

- **TSL `select()` compiles to if/else, and `If` bodies regenerate what they reference.** A heavy node first built
  inside a branch is regenerated in every branch and for every material output. Before the fix the uber shader had
  168 texture fetches in code (340 after new weathering) for ~15 distinct ones, and software frames were 2x
  slower. Rule (documented next to `pick()` in `src/materials/uber.ts`): selects with heavy operands use `pick()`
  (a mix by a 0/1 weight; operands must stay finite); If bodies only reference cheap nodes; apply heavy factors
  outside the Fn.
- **Do not replace `pick()` with r187's `select().uniformFlow()`.** It was tried: operands containing Fn/If blocks
  (triplanar, interior mapping) lost their results and every surface rendered flat. The texture bake does use
  `select().uniformFlow()` (no Fn/If in its operands).
- **Derivatives inside branches**: TSL builds a node where it is first referenced, so `dFdx/dFdy/fwidth` declared
  in JS outside an `If` still end up inside it. Declare them with `.toVar()` in the Fn before the `If` (see the
  triplanar `grads()` and the ripple footprint).
- **Rooftop dressing has no collider.** Anything spanning the route (wires, festoons) must be checked against the
  route and props over its whole length (see `rooftopSet` in `src/gen/blockout.ts`).
- The shot harness waits up to 180 s for the GPU to go idle after the last frame (raised from 60 s when frames
  were ~25 s); a timeout there usually means the shader got much heavier, not a hang.
- Reviewer subagents can hit usage limits mid-run; their partial work is lost. Keep prompts self-contained so a
  fresh reviewer can be restarted.

## 6. Open items already known (do not rediscover)

Deferred with reasons in `PROGRESS.md`: soft round lobes on glass next to blade signs (roughness floor, Phase 4
area lights); dark lower third of the collapse section (Phase 3/6 dressing); SSR confetti at Low on the market
(Phase 4 reflections pass); stairwell warm cast (Phase 4 grade); tarp sag/backlight (needs Phase 3 geometry);
backdrop near row reads as cardboard (Phase 3/4); moss visibility to re-check now that the rooftop reads; market
AO contact to re-check at HEAD (`?debugao=1`). Changes after `ce166bc` that the next art review should look at:
festoon at 3.2-3.4 m anchors, ripple rings fading by pixel footprint (distant rings gone; the distant flood gets a
filtered noise wobble instead), staggered anti-repetition blocks, POM searching the dominant variant.
