# Handoff: Phases 0-1 → planning

For the planning session. What was built, what differs from PLAN.md, what later phases must plan around, and
which decisions need the owner. Details and per-round review logs are in `PROGRESS.md`; this file is the summary.

Branch `ccr-10568e85-q1jczq`, last commit at time of writing `faf6b74`. three.js pinned at 0.187.0.

> **Status after Phase 1.5 (owner decisions applied):**
> - Light cap: resolved. r187's ClusteredLighting shades every generated light (145 on seed 1 at the spike;
>   214 after the Phase 1.5 review light pass, ~200 touch the entry view). The pool is a fallback (`?lights=pool`, WebGL2).
> - Reversed-Z: on again. The reflector was fixed for reversed depth (vendored `src/world/ReflectorNodeRZ.js`).
> - Dynamic resolution: use r187's `TAAUNode` (no TRAA fork needed).
> - Determinism: `Math.hypot` replaced by `dhypot`; test:gen enforces the allowed-Math list.
> - AO: three-layer design decided (PLAN §5.4); due before Phase 3.
> - All six decisions are recorded in PLAN.md (Changelog). Items below are kept as originally written.

## 1. Status

| Phase | Acceptance | Status |
|---|---|---|
| 0 Scaffold | test-scene screenshot from the container | done |
| 1 Blockout | walk entry → rooftop | done: the real controller walks it in `npm run test:gen` (seeds 1-20) |
| 1 Blockout | all viewpoint shots exist | done: `docs/shots/phase-1/*.jpg` (seed 1, Low) |
| 1 Blockout | same seed → same city | done: Node ×2 and browser worker vs Node hash, checked on every shot |

Everything was verified only at the Low preset on software WebGPU (SwiftShader). **No performance number has been
measured on real hardware.** Medium/High/Photo code paths exist; High was confirmed to render, nothing more.

Review: Phase 0 had 2 rounds, Phase 1 had 3 rounds (art + engineering reviewer each). All critical/major findings were
fixed. The round-3 Phase 1 fixes were verified by tests and re-shoots, not by a fourth reviewer (limit of 3 rounds).

## 2. Deviations from PLAN.md (need acknowledgement)

1. **High and Photo are capped at 64 forward point lights** (PLAN §5.5 wants hundreds). three r187 unrolls every point
   light into each lit shader (main pass + reflection pass); at ~110 lights the shader stalls even headless. A light
   pool assigns the 64 (Low: 24) slots to the most relevant lights each time the camera moves or turns.
   → **Phase 4 must deliver clustered/tiled lighting** before light counts can grow; this is now a hard dependency.
2. **Courtyard water uses a planar reflection**, not SSR (PLAN §5.8 says SSR is critical). Flat flood water is the case
   where planar beats SSR (off-screen signs still reflect). Recommendation: keep planar for the flood, add SSR for wet
   ground elsewhere in Phase 2/4. The reflection pass re-renders the scene (far chunks and the backdrop are excluded
   via layers), so it is a cost line item for Phase 8.
3. **Reversed-Z depth is off.** r187's ReflectorNode builds an oblique near plane that assumes standard depth; with
   reversed Z the reflection renders empty. Revisit if precision problems (z-fighting on decals) show up in Phase 3.
4. **Spatial chunks are 12 m × 24 m (y) × 12 m**, not ~8 m cubes (PLAN §5.1): ~115 chunks instead of ~420, to keep
   draw calls down on tile GPUs (~150 at the entry view incl. reflection + shadow passes). Phase 8 culling may split.
5. **`src/world/`** was added (scene assembly: chunk meshes, water, backdrop); PLAN §7 doesn't list it.
6. **Phase 1 contains placeholders that later phases must replace or absorb:**
   - emissive sign blanks on every face fronting open space, in vertical stacks (→ Phase 4 SDF neon signs; keep the
     placement logic, the compositions depend on it);
   - lit shopfront panels at the entry (→ Phase 3 shopfronts);
   - market lanterns, bare bulbs in the bridge gap, squatter lamps in the collapse (→ Phase 4 lights);
   - two floodlight spot lights on tripods at the collapse, only the first casts shadows (→ Phase 4 hero lights);
   - point-light pool (→ Phase 4 clustered lighting);
   - flat-palette material driven by the per-vertex `surf` attribute (→ Phase 2 uber material).
7. **Shot tool output**: PNGs go to `tmp/shots/` (gitignored); JPGs go to `docs/shots/phase-N/` only with `--phase=N`.

## 3. Decisions taken during implementation (planning should know)

- **Headless path is real WebGPU on SwiftShader**, so compute and storage buffers can be tested in the container. The
  flags that work are in the README (ANGLE must run on Vulkan; the commonly advised `--use-angle=swiftshader` loses
  the device on the first present). WebGL2 fallback also works for Low.
- **Low preset = "headless key-art check"**: Phase 4 acceptance is judged at Low, so Low keeps one shadowed light and
  has slots for SSR/GTAO; it drops froxel fog and particle counts instead.
- **Tone mapping: custom soft-toe Neutral** (stock Neutral crushed night shadows; AgX turned neon pastel). Display
  stages run after tone mapping (lift, dither; LUT/grain/vignette/CA go there later). **Emissive budget for authors:
  sign faces ≤ ~2.5×, hot cores ≤ 8×**, otherwise hues clip to white.
- **Layout is a seeded template**, not free packing: it guarantees the seven landmarks and the walk route.
  Role towers: stair tower beside the courtyard, collapsed tower opposite, rooftop tower behind the stair tower
  across a 3.6-4.8 m gap (the bridge spans it), and a lived-in tower closing the courtyard's far side (the hero
  reflection needs a lit wall across the water). The rest is packed with 1.2-3 m gaps; half the seeds are mirrored.
- **Determinism contract** (please add to PLAN §10): src/gen must not use `Math.sin/cos/tan/atan2/pow/exp/log`.
  These differ in the last bit between JS engines (measured between Node's and Chromium's V8). Use `src/gen/dmath.ts`
  (built from + − × ÷ and `sqrt`, which are exact). The hash also quantises geometry to 0.1 mm. The baked AO channel
  is excluded from the hash (it differs by ±1/255 between three-mesh-bvh's ESM and CJS builds).
- **Collision**: rails and parapets have invisible 2.6 m colliders (jumping can't clear them) that are excluded from
  the AO bake via `ColliderBuilder.invisible()`. Any later prop that blocks the player but is see-through must be
  emitted the same way, or the AO goes dark around it.
- **Tests encode composition, not just correctness**: `test:gen` asserts lit-source counts per viewpoint frustum and
  occlusion-checked reflections in the courtyard pool. Later phases can extend this pattern (e.g. the §3.4 detail
  rule as an automated count).

## 4. Risks and open questions for upcoming phases

1. **AO bake will break the 15 s generation target in Phase 3.** It is CPU, 12 rays per vertex, ~5-7 s for 200k
   vertices in this container. Facades, kitbash and cables will multiply vertex counts. Phase 3 planning must pick:
   bake only structural geometry (props get GTAO + a per-instance term), or move the bake to a GPU compute pass at
   load. **Decide before Phase 3 starts.**
2. **Dynamic resolution (Phase 8) needs a forked TRAA node**: r187's TRAANode computes jitter from the drawing-buffer
   size and resets history on resize, so neither `setPixelRatio` nor `PassNode.setResolutionScale` works with it.
3. **TRAA can ghost the flood reflection** under fast camera motion (the water's velocity describes the surface, not
   the reflected content). Revisit with ripples (Phase 5) or SSR.
4. **Phase 3 facade generator** should consume `openFaces()` (`src/gen/massing.ts`): faces fronting alleys, market,
   courtyard, bridge gap, with cantilevers already decided there. Courtyard and gap faces deliberately get no
   cantilevers (they carry the reflected / canyon sign stacks). Sign placement and facade modules will compete for the
   same wall area; plan who owns it.
5. **Headless review cost is high**: ~2 min per view at 64 frames (~15 min for the seven views), ~45 s at 24 frames.
   Reviewers in this session also hit an API usage limit mid-review once. Budget review rounds accordingly.
6. **Review process lessons**: reviewers must render several seeds (problems on seed 1 were fixed while seeds 2/4/6
   still failed), must render from a clean export of HEAD when the tree is being edited (Vite hot-reloads mid-shot),
   and every review should include one High-preset shot (the High hang was only found in round 3).
7. **Safari**: determinism and rendering untested. Expected to hold for determinism (dmath), unknown for rendering.

## 5. Owner checks on a real Mac

`npm install`, `npm run dev`, then:

- `http://localhost:5173/?preset=medium&seed=1&view=courtyard&debug=1`: fps, GPU ms, draw calls at the default preset.
- `http://localhost:5173/?preset=high&seed=1&view=bridge&debug=1`: High compiles in reasonable time and holds a frame
  rate (64 point lights + reflection pass).
- `http://localhost:5173/?preset=medium&seed=7`: walk entry → rooftop by hand (route: alley → market → courtyard rim
  → green stairwell door → stairs → bridge on the upper floor → rooftop). Keys 1-7 jump to viewpoints, F fly, H bob.
- The same URLs in Safari; compare the seed hash in the stats overlay with Chrome's.

## 6. Decisions requested

1. Accept the 64-light cap until Phase 4, and make clustered lighting a Phase 4 must-have.
2. Accept planar reflection for the flood water (SSR elsewhere), and reversed-Z off for now.
3. Accept 12 × 24 × 12 m chunks.
4. Add the "no `Math` trig/pow in src/gen, use dmath" rule to PLAN §10.
5. Choose the AO strategy for Phase 3 (structure-only CPU bake vs GPU compute bake).
6. Whether reviews should require ≥ 3 seeds and one High shot per round.

## 7. Where things are

- `PLAN.md` (unchanged), `PROGRESS.md` (phase log, review rounds, deviations, known issues), `README.md` (how to run,
  URL parameters, headless flags).
- Generator: `src/gen/` (`layout`, `massing`, `circulation`, `blockout`, `landmarks`, `ao`, `colliders`, `dmath`,
  `generate`, `worker`). Player: `src/player/`. Post: `src/post/pipeline.ts`. Presets: `src/core/presets.ts`.
- Tools: `npm run test:gen -- --seeds=1,2,3`, `npm run shoot -- --preset=low --seed=1 [--phase=N]`,
  `npx tsx tools/plan.ts --seed=1` (top-down plan SVG), `node tools/contact.mjs` (contact sheet).
