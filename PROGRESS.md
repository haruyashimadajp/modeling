# PROGRESS

Handoff summary for planning: `docs/HANDOFF-phase-0-1.md`.

Phase log for PLAN.md. Newest phase last.

## Phase 0: Scaffold

Status: done.

- Vite 8 + TypeScript (strict) + three 0.187.0 (`three/webgpu`), tweakpane, three-mesh-bvh.
- `src/core`: URL params (`params.ts`), presets (`presets.ts`, Low/Medium/High + Photo stub), renderer creation
  (`renderer.ts`, AgX tone mapping, WebGL2 fallback via `?webgl=1`), clock (`loop.ts`, frozen time in shot mode),
  stats overlay (`stats.ts`, `?debug=1`, GPU ms via timestamp queries when available).
- `src/post/pipeline.ts`: RenderPipeline with scene pass MRT (colour + velocity) -> TRAA -> bloom -> AgX.
- `tools/shoot.mjs`: Playwright screenshot tool; headless WebGPU on SwiftShader proven (see README for flags).
- Test scene: `?scene=test`, screenshot in `docs/shots/phase-0/test.jpg`.

### Review round 1 (Phase 0)

Findings: Reviewer A (art) 1 critical, 5 major, 5 minor; Reviewer B (engineering) 5 major, 11 minor.
Fixed:
- AgX washing out neon -> Neutral default + `?tm=` switch + hue chart in the test scene.
- No dithering -> triangular ±1 LSB dither after tone mapping/sRGB.
- Bloom haze lifting blacks -> soft-knee threshold 0.9, weighted mips (tight core, faint tail), strength 0.35.
- TAA untested under motion/thin geometry -> test scene has a fan of thin catenary wires, a moving emissive bar
  and `?motion=1` (shot mode with running time + orbiting camera).
- Shots not converged -> default 64 frames.
- Low preset vs Phase 4 acceptance -> Low keeps a shadowed light and has ssr/gtao/grade/grain flags.
- Resolution model -> target pixel counts per preset.
- Post chain not extensible -> outputColorTransform off, explicit renderOutput, display stages, `rebuild()`.
- Silent shoot failures -> page reports window errors/unhandled rejections/device loss to `__shot.error`;
  shoot fails a view on console errors, page errors or an all-black frame; per-view try/finally; server
  teardown on launch failure.
- City views silently rendering the test scene -> error "city not implemented" until Phase 1.
- Two exposure controls -> one (`renderer.toneMappingExposure`). `?time=0` parsing. JPEG re-encoded from one PNG
  buffer (loop stops after ready, so every capture is the same frame). Loading overlay hidden in shot mode.
- Stats resolve render + compute timestamp pools; timestamps also tracked when dynamic resolution is on.
- Shadow-casting light in the test scene; High preset run as part of the checks. DPR change listener.
Deferred (logged under Known issues): dynamic resolution needs a TRAA fork; velocity attachment format;
per-pass GPU timing (Phase 8).

### Review round 2 (Phase 0)

Findings: Reviewer A 0 critical, 2 major, 5 minor; Reviewer B 0 critical, 2 major, 9 minor.
Fixed:
- Bloom radius depended on render resolution -> bloom runs at a fixed internal height (360 lines) via
  `BloomNode.setResolutionScale`, updated on resize.
- Stock Neutral crushed shadows / pastelised >2x -> custom soft-toe Neutral in TSL (toe 0.25x, desat 0.05) is the
  default (`?tm=neutral-stock|agx|aces` to compare). Emissive budget for authors: sign faces 1-4x, hot cores <= 8x.
- Shoot waited the full timeout on module-load errors -> waits race against first page error / console error /
  failed request / HTTP >= 400.
- `rebuild()` leaked render targets -> nodes owned by a build are disposed before the next build and on dispose.
- Minor: exposure applied in scene-linear before bloom (threshold exposure-independent, one control); bright pass
  on luminance/max-channel mix so magenta blooms like cyan; fixed dt 1/30 in motion shots; brighter sodium spot so
  shadows are visible; blue-black ambient and sick-green swatch; default onDeviceLost still called; narrower
  benign console filter; timestamps only with `?debug`; stats visible in debug shots; bloom strength via uniform;
  resize coalesced per frame; empty `?time=` uses the default.
Not re-reviewed by a dedicated Phase 0 round 3: the Phase 1 reviewers (fresh pair) review the whole tree including
the post chain; their findings on it are logged under Phase 1.
Commit hygiene: 0ff9977 accidentally included early Phase 1 `src/gen/*` files.

### Acceptance

- "A test scene screenshot is produced from the container": done (WebGPU backend and WebGL2 fallback both render).

## Phase 1: Blockout and walking

Status: done (see Acceptance).

### What was built

- `src/gen/` (pure, deterministic, worker + Node):
  - `rng.ts`: sfc32 with per-stage sub-streams (`Rng.forStage(seed, 'layout')`) so stages don't shift each other;
    stateless `hash3f` for per-element variation. No `Math.random()` anywhere in `src/gen/`.
  - `layout.ts` (stage 1): seeded template guarantees the landmarks. Open spine street -> alley (optional dogleg)
    -> market -> sunken courtyard; stair tower on one side of the courtyard, collapsed tower opposite, rooftop
    tower behind the stair tower across a 3.6-4.8 m gap; fillers packed by a maximal-empty-rectangle search on a
    0.6 m grid, then a growth pass that expands lots until each side hits a 1.2-3 m target gap. Mirrored in x for
    half the seeds. 9 towers (3 role + tall + fillers) plus low/mid-rise annexes.
  - `massing.ts` (stage 2): heights (tall tower 78-90 m), setbacks (tiers; the stair tower never sets back on its
    core faces), collapse profile (per-floor slab loss deepening upward, top floors gone).
  - `zones.ts`: alive(y, tower) gradient: height falloff, tower deadness, roof proximity.
  - `circulation.ts` (stage 3): switchback stair core (9 risers x 0.167 m, 0.3 m treads, 1.2 m lanes) from ground
    to roof, catwalk on the courtyard face (collapse viewpoint), bridge from the core to the rooftop tower's roof,
    decorative bridges between facing towers at several heights, and the route (feet positions) entry -> market ->
    courtyard -> stair core -> catwalk detour -> bridge -> rooftop.
  - `blockout.ts`: grey-box geometry for everything above: tower shells with slab bands and parapets, the stair
    core (walls with door/window openings, landings, steps + soffits, well railings, green fluorescent tubes),
    the collapse cross-section (ragged slabs, columns with rebar, partitions, hanging slab tips, rubble cone into
    the pool, loose cables), the flooded courtyard (pool, steps), market stalls with tarps and lanterns, walkways
    (decks, posts, rails, stringers/brackets), roof huts / tanks (some collapsed) / antenna forests / plant boxes,
    sign blanks on faces fronting open space, sodium street lamps, gap and squatter lights, a hero spot for the
    collapse.
  - `builder.ts`: merged geometry in 8 m chunks with packed per-vertex `surf` = [matId, ao, alive, variation]
    (unorm8x4); collider triangle soup builder.
  - `ao.ts`: per-vertex AO baked against the collider BVH (12 rays, 6 m, cached per position/normal).
  - `colliders.ts` (stage 9): static walkability check of the route (ground within step height, body clearance).
  - `landmarks.ts`: the seven canonical viewpoints derived from the layout.
  - `backdrop.ts`: near row across the street + three rings of distant blocks.
  - `generate.ts` / `worker.ts` / `client.ts`: pipeline with progress, FNV determinism hash, worker transfer.
- `src/player/`: `collision.ts` (capsule push-out + ground rays on three-mesh-bvh), `controller.ts` (eye 1.65 m,
  step-up 0.35 m, run, jump, head bob, fly), `input.ts` (pointer lock, WASD/Shift/Space, 1-7 landmarks, F, H).
- `src/world/`: `city.ts` (chunk meshes, flood water with planar reflection), `backdrop.ts` (instanced boxes with
  procedural lit-window pattern). `src/lighting/`: `sky.ts` (city-glow dome), `lightPool.ts` (fixed pool of point
  lights reassigned to the most relevant generated lights). `src/materials/blockout.ts`: single node material
  driven by the `surf` attribute (seed of the Phase 2 uber material). `src/ui/debugPanel.ts` (Tweakpane).
- Tools: `npm run test:gen` (determinism, landmarks, tower count, static + dynamic walk with the real controller,
  jump fuzz from elevated points, walk-mode teleports, lit sources per viewpoint frustum, AO-on generation time),
  `tools/plan.ts` + `tools/svg2png.mjs` (top-down plan), `tools/contact.mjs` (contact sheet), `tools/gen-hash.ts`
  (shoot.mjs checks that the browser worker's city hash equals Node's).

### Review round 1 (Phase 1)

Findings: Reviewer A (art) 3 critical, 5 major, 6 minor; Reviewer B (engineering) 1 critical, 8 major, 8 minor.
Fixed:
- [A crit] Courtyard shot had nothing to show -> camera at 1.65 m on the south rim looking down the long diagonal
  to the stair-core corner, pitched down; stacked sign blades on every face fronting the courtyard (20-50 lit
  sources in frame now, asserted by test:gen); water reflectance lowered (0.35-0.85 with Fresnel).
- [A crit] Rooftop shot showed no rooftop -> viewpoint at the bridge landing looking diagonally across the roof;
  dressing placed in the view cone (collapsed tank on buckled stilts, antenna forest, squatter shack); rooftop
  tower raised to 39-45 m.
- [A crit] Bridge shot didn't look down a gap -> camera above the rail, pitch -0.5, looking down the long run of
  the gap; lamps at the bottom and bulbs on wires up the far part of the gap; gap faces carry sign stacks to 30 m.
- [A maj] Plain extruded boxes -> massing adds cantilevered volumes (0.6-1.5 m, floors 2-10) on faces fronting
  alleys/market/courtyard, and squatter shacks on roofs.
- [A maj] Flat ambient wash -> AO bake now also measures long-range sky visibility (30 m upward rays, same ray
  budget); stored AO = shortAO x mix(0.22, 1, sky). Hemisphere -37% and bluer; lantern/tube falloff tightened.
- [A maj] Hero spot hot discs -> mounted 0.8 m beyond the catwalk, aimed higher, wide fully soft cone.
- [A maj] Entry wasted the bottom of the frame -> near sidewalk, pitch +0.2, blade stacks (85% blades on alleys).
- [A maj] Checkerboard per-quad variation -> +-4%.
- [A min] Strung tarps across the market aisle; stairwell soffit/landing wedge trimmed.
- [B crit] Jumping cleared rails and parapets -> capsule push-out applies only horizontal + downward components;
  climbing only via ground probes limited to step-up; rail/parapet colliders 2.6 m tall (chained jumps off roof
  boxes no longer clear them); kill plane respawns at the last grounded point. test:gen jump-fuzzes 16 headings
  from the catwalk, bridge and rooftop.
- [B maj] Outer ground had no collider -> added. Teleports fell through -> viewpoints carry a walkable `stand`
  position; settle ray casts from head height; test:gen teleports to every viewpoint.
- [B maj] Node vs browser hash differed (AO) -> AO channel excluded from the structural hash (`aoHash` separate);
  backdrop placement no longer uses trig; shoot.mjs fails a view if the browser hash differs from Node's.
- [B maj] Generation time hidden -> test:gen times an AO-on run (7.7 s in Node in this container; 6-7 s in the
  Chromium worker) and fails above 15 s. AO scaling for Phase 3 logged under Known issues.
- [B maj] Shadow map rendered twice per frame -> static (`autoUpdate = false`, one `needsUpdate`).
- [B maj] Reflector re-rendered everything -> chunks > 30 m from the courtyard and the backdrop live on layer 1,
  which the reflector's virtual camera doesn't render.
- [B maj] Too many draw calls -> chunks are 12 m x 24 m x 12 m (~115 chunks, was ~420).
- [B maj] Missing acceptance evidence -> this section + docs/shots/phase-1/.
- [B min] Step-up exactly 0.35 m; static route check uses capsule-width rays; light pool keeps slots and fades
  swaps; no per-frame allocations in controller/collision/input; dither seed in uint; near plane 0.1.
Not fixed / deferred (see Known issues): AO cost scaling (Phase 2/3), TRAA ghosting on reflections (Phase 2/4),
Safari float determinism, no-op preset flags.

### Review round 2 (Phase 1)

Findings: Reviewer A (art) 0 critical, 6 major, 5 minor; Reviewer B (engineering) 0 critical, 1 major, 7 minor.
(Both reviewers hit an API usage limit mid-run and were resumed after the reset.)
Fixed:
- [A maj] Browser vs Node hash differed on seeds 2 and 4 -> Math.atan2/hypot differ in the last ulp between Node's
  and Chromium's V8 (only viewpoint angles); floats in the hashed JSON are rounded to 1e-5. Adding raw normals
  to the hash exposed the same effect in geometry, so the hash now uses positions/colliders quantised to 0.1 mm
  and normals to 1e-3 (the city itself is unchanged; the contract is "identical to 0.1 mm").
- [A maj] Courtyard reflection worked only on seed 1 -> camera nearly level (pitch -0.08); courtyard faces get
  denser sign stacks starting at 2.8 m and all signs below 10 m are lit; test:gen now projects each source's
  mirror image and requires >= 6 inside the pool and the frame (19-36 on seeds 1-16).
- [A maj] Stairwell dark on seed 2 (dead tube in view) -> tubes on floors 0-2 never die.
- [A maj] Collapse spot hard disc / blown fixture -> replaced by two salvage floodlights on tripods 3 m in front
  of the cross-section, aimed up at the slabs (only the first casts shadows); the cones land on the section
  and only fall off softly on the neighbouring facades.
- [A maj] Entry ground dead -> sodium wall lamp on the alley-mouth corner, lit ground-floor shopfront panels in the
  first alley segment (placeholders for Phase 3 shopfronts), pitch +0.1.
- [A maj] Bridge without midground -> camera toward the rooftop-tower rail, yawed ~15 degrees, pitch -0.62; sign
  stacks on both gap faces spread evenly over the full canyon height (stair-tower face always lit), so the view
  reads as a canyon of signs receding to the lamp-lit floor.
- [A min] Sign blanks capped at ~2.5x so hues survive tone mapping; rooftop pitch +0.03.
- [B maj] Invisible 2.6 m rail/parapet colliders darkened the baked AO -> ColliderBuilder keeps a separate
  visible-occluder list (`invisible()` scope: boundary walls, parapet extensions, see-through rails); AO is baked
  against it. Bridge deck AO 44 -> 144/255; test:gen asserts >= 60.
- [B min] Shadow camera layers enableAll (static map no longer depends on which camera triggers it); jumpFuzz
  tracks the lowest height and kill-plane respawns from every elevated route point outside the core; shoot.mjs
  fails if the Node hash can't be computed or the page reports none, density read from PRESETS; light pool no
  longer duplicates a light during a fade, no Sets/closures per reselect; stair-well rail colliders 2 m and
  invisible (ends trimmed so they don't intrude on landings); chunk-size deviation logged; normals and water
  rects included in the hash.
Deferred (minor, later phases): stairwell khaki under green light (Phase 2 tile), bookcase-regular collapse floors
(Phase 6), flat walls away from lights (Phase 4 irradiance), sparse antennas on some seeds (Phase 6 overgrowth).

### Review round 3 (Phase 1, final)

Reviewer B (engineering): 0 critical, 1 major, 6 minor. Fixed:
- [maj] High stopped rendering (every generated light, ~110-130, became a forward point light: shader stall) ->
  High/Photo capped at 64 pool lights; shots now wait for the GPU queue to go idle before `ready`, so a stall
  shows as an error instead of a screenshot timeout. High verified on seed 4.
- [min] Engine-dependent trig/pow in src/gen -> `src/gen/dmath.ts` (max error 2e-14 vs Math.*); rubble profile uses
  k*sqrt(k) instead of k**1.3. Hash comments corrected (sin/cos/atan2/pow/tan differ between V8 builds; hypot and
  sqrt don't).
- [min] Low light pool wasted slots -> lights whose range sphere misses the frustum score 0; score uses distance
  beyond the light's range; reselect on 2 m movement or ~20 degree turn.
- [min] Floodlight tripods buried in rubble -> each foot is seated on the rubble/pool/ledge height.
- [min] Entry lamp missing on some seeds / clipping a sign -> lamp on the street face of the mouth tower (street
  faces carry no signs), fallback pole lamp; test:gen asserts it exists.
- [min] `invisible()` restores state in finally; PROGRESS deviations/acceptance/known issues updated.
Reviewer A (art): 0 critical, 2 major, 5 minor. Confirmed fixed across seeds 1/2/6: stairwell green, collapse
lighting (no hard disc), entry ground light, bridge midground. Fixed after round 3 (verified by re-running
test:gen on seeds 1-20 and re-shooting seeds 2 and 6; no further review round was allowed):
- [maj] Courtyard reflection only worked when the layout happened to close the courtyard's north side (4/12
  seeds), and the test counted occluded sources -> layout now always places a lived-in tower closing the
  courtyard's north side (1.2 m slot left at the collapse corner); courtyard and gap faces get no cantilevers and
  all their signs are lit; the camera aims across the water at that wall; the test raycasts eye -> water point
  -> source against the colliders (occlusion-checked count 6-12 on seeds 1-20).
- [maj] Market dark on some seeds -> the round-3 light-pool fix (frustum + range-aware score) plus lanterns at
  priority 3 / 5 m range; seed 6 market now reads (lit stalls, tarps).
- [min] Bridge yawed ~5 degrees further toward the gap; collapse pitched up 0.05 to show more of the ragged top.
Open (minor, later phases): rooftop foreground sparse on some seeds (Phase 3/6 dressing), stairwell frame very
similar across seeds (Phase 3), stairwell khaki cast (Phase 2), bookcase-regular collapse floors (Phase 6).

### Acceptance (Phase 1)

- Walk from `entry` to `rooftop`: **done**. `npm run test:gen` makes the real PlayerController (capsule + ground
  probes on the collision BVH, 1/30 s steps, no jumping) walk the generated route street -> alley -> market ->
  courtyard rim -> stair core (all floors) -> catwalk detour -> bridge -> rooftop, for every tested seed (1-24 in
  the last run), plus a static capsule-width ray check of every route segment.
- All seven viewpoint shots exist: **done**, `docs/shots/phase-1/*.jpg` (seed 1, Low preset, WebGPU/SwiftShader).
- Same seed gives the same result: **done**. Node run twice + browser worker vs Node hash checked by shoot.mjs on
  every shot. src/gen uses `dmath.ts` (sin/cos/atan2 from + - * / and sqrt only) instead of Math.sin/cos/atan2/pow,
  so no geometry or decision depends on engine-specific rounding; the hash additionally quantises positions to
  0.1 mm and rounds JSON floats to 1e-5. The baked AO channel can differ by +-1 LSB between three-mesh-bvh builds
  and is hashed separately. Safari is untested.
- Grey-box landmarks: all seven exist and read (stairwell, courtyard flood, collapse cross-section, rooftop,
  bridge gap, market, entry alley). Facades are still blank slabs: the detail rule is Phase 3's acceptance.
- Generation time: 6-7 s in the Chromium worker in this (slow, software) container, dominated by AO.

## Phase 1.5: audit fixes

Owner decisions on the Phase 0-1 handoff are recorded in PLAN.md (Changelog).

### Task 1: determinism
- `dhypot` added to `src/gen/dmath.ts`; all 13 `Math.hypot` calls in src/gen replaced.
- test:gen now fails if src/gen uses any Math member outside {sqrt, abs, floor, ceil, round, trunc, min, max, sign,
  fround, imul, PI} or the `**` operator (comments stripped; verified it catches a planted `Math.cos` and `**`).
- test:gen seeds 1-20 pass; browser worker hash == Node hash on seeds 1, 2, 4.

### Task 2: clustered lighting spike (r187 `examples/jsm/lighting/ClusteredLighting.js`)
Result: **works; now the default.** Every generated light is a live PointLight (145 on seed 1) shaded by
ClusteredLighting (Forward+, per-cluster light lists built in compute). The courtyard reflector's nested render
works (ClusteredLighting keeps a separate cluster grid per nesting level). The shadow-casting floodlight stays on
the default per-material path (ClusteredLightsNode skips `castShadow` lights). The pool remains as `?lights=pool`
and is used on the WebGL2 fallback by choice (ClusteredLightsNode has a WebGL2 transform-feedback path, but the
fallback is only for Low verification). No artefacts in side-by-side shots. ClusteredLighting was first sized
256 lights / 32 px tiles / 24 slices / 128 per cluster (measured peak ~50 per cluster); after the review-r1 light
pass (160-230 lights) it is 512 lights, 128 per cluster, and the tile size scales with internal height (~40 x 23
tiles at any resolution). The table below was measured with 145 lights.
If the pool fallback ever needs more lights, r187's `lighting/DynamicLighting.js` (uniform-array loop instead
of unrolled lights) is the drop-in to try.

Measured headless (Chromium, software WebGPU/SwiftShader, 1280x720, seed 1, 12-frame shots). These are software
rendering numbers for relative comparison only, not Mac performance:

| preset | lighting | live lights | lights touching entry view | compile (`compileAsync`) entry / courtyard | frame time entry / courtyard |
|---|---|---|---|---|---|
| Low | clustered | 145 | 129 | 175 / 161 ms | 2.73 / 2.20 s |
| Low | pool (24) | 24 | 24 | 330 / 442 ms | 2.59 / 2.39 s |
| High | clustered | 145 | 129 | 167 / 151 ms | 2.91 / 2.74 s |
| High | pool (64) | 64 | 64 | 978 / 1031 ms | 5.66 / 4.94 s |

### Task 3: reversed-Z
Result: **reversed-Z is on again** (WebGPU; the WebGL2 fallback keeps standard depth). The cause was r187's
ReflectorNode: its oblique near-plane clip replaces the projection's z row assuming standard depth (near plane at
clip z = 0). `src/world/ReflectorNodeRZ.js` is a vendored copy of r187's ReflectorNode with the clip rewritten for
reversed depth: near plane at clip z = w, so the z row becomes row4 − s·C, with s chosen so the far plane passes
through the far frustum corner opposite the clip plane. Fixed on the first attempt; courtyard and collapse shots
are identical to standard depth (reflection intact, floodlight shadow intact). The fallback rule "no thin offset
geometry for decals" is therefore not adopted. Note: the reflection pass uses an oblique projection, so its far
depths don't get reversed-Z's precision benefit; acceptable for the flood water.

### Task 4
PLAN.md updated with the owner's decisions (§5.1, §5.4, §5.5, §8, §10) and a Changelog; this file and
`docs/HANDOFF-phase-0-1.md` updated to match.

### Review round 1 (Phase 1.5)
Protocol per PLAN §8 (seed 1 all views at 64 frames, seeds 2/3 entry/courtyard/collapse at 24, one High shot),
rendered from a clean export of ed83b44.

Engineer (B): 0 critical, 1 major, minors.
- [B maj] The forbidden-Math check was a regex over stripped text and could be bypassed (`const M = Math; M.cos`,
  `Math['cos']`, files in subfolders) -> `tools/check-math.ts` parses every src/gen file (esbuild strips types,
  acorn + acorn-walk), recurses into subfolders, rejects aliasing and computed access, and holds dmath.ts to a
  tighter list {sqrt, abs, round, PI}.
- [B min] Reflector virtual camera did not carry `reversedDepth` -> copied from the main camera when the virtual
  camera is cloned (the main camera is already flagged then).
- [B min] ClusteredLighting constructed with defaults -> sized to the scene. Camera far 1000 clipped the sky
  sphere at some angles -> far 1200, sky radius 950. Light frustum count ignored the coordinate system -> fixed.
- [B min] First-frame compile stall -> scene pass warm-up `compileAsync` (with the reversed-Z depth type set first).

Art (A): 0 critical, 3 major, 4 minor. Verified reversed-Z causes no regression (courtyard vs Phase 1 shot mean
|Δ| 0.6/255) and the oblique-clip math.
- [A maj] Every light live but the image barely changed (mean |Δ| < 1/255 outside the courtyard back wall); neon
  doesn't paint its walls -> per-kind light pass: flat signs emit a point every ~1.6 m along the sign, 0.6 m off the
  wall, ~4x brighter; blade signs emit one point 0.5 m off each face, 2.2x brighter; range 7 m. Lights on seed 1:
  145 -> 214 (ClusteredLighting resized to 512).
- [A maj] Lights leak through walls onto the hero water, and the water double-counts highlights (mirror + GGX) ->
  flood water is now unlit (mirror + fresnel only); stair tubes range 4.6 -> 3.0 m; bridge-gap work lamp range
  16 -> 9 m (it was the glint's source); squatter lamps range 8 -> 5 m. Per-zone light gating through the AO
  volume stays open (known issue).
- [A maj] Collapse floodlight washed the cross-section flat and hid the squatter lamps -> cone 0.62 -> 0.42 rad,
  intensity 9 -> 4 (x dist²), slab albedo 0.82 -> 0.60, squatter lamps 2 -> 6.
- [A min] Low loses small emitters in the hero reflection -> Low planarReflection 0.5 -> 0.75.
- [A min] Clean exports shared the live tree's Vite cache (504 "Outdated Optimize Dep" under concurrent renders)
  -> `VITE_CACHE_DIR` env sets Vite's cacheDir; review exports use their own.
- [A min, deferred] Entry palette lacks blue-black on seeds 2/3 (s3 blank tan wall) -> Phase 2 material/fill pass
  and Phase 3 kitbash. s3 collapse framing and the bright collapse slab in the courtyard view -> slab darkening
  above addresses the slab; framing left for Phase 3 landmark pass.

### Review round 2 (Phase 1.5)
Same protocol, clean export of 1d4f855 (renders produced once by a background job from the export and shared by
both reviewers: software WebGPU needs ~13 min per 64-frame view, so two parallel protocol renders would have taken
~4 h).

Engineer (B): 0 critical, 0 major, 8 minor. test:gen seeds 1-3 pass; oblique clip checked numerically (points on
the plane at NDC z = 1, 200k visible points all inside [0,1]); TRAA/SSR/shadows/Frustum all reversed-Z aware;
cluster assignment simulated on the CPU: peak 55-77 lights per cluster at 720p, 89 at reflector resolution.
- [B min] Math checker: external library calls unchecked, template-literal computed keys, eval/Function, line
  numbers from esbuild output -> external value imports must be on an allow-list (three: Vector3, Ray,
  BufferGeometry, BufferAttribute, DoubleSide; three-mesh-bvh: MeshBVH); eval, Function, dynamic import and any
  non-literal computed key on globalThis/window/self are rejected; types stripped with Node's
  stripTypeScriptTypes (source positions kept).
- [B min] ClusteredLighting truncates silently and its memory grows with resolution -> warning above 512 lights;
  tile size scales with internal height.
- [B min] Docs stale (SSR "does nothing", 145 lights, 256 capacity, reflector reversedDepth wording) -> fixed.
- [B min] Pool frustum ignored coordinate system / reversed depth -> fixed.
- [B min] Blade-sign light could sit inside the next blade on dense courtyard faces -> blades keep >= 1.02 m apart.
- [B min] Clean exports share the Vite cache unless VITE_CACHE_DIR is set -> shoot.mjs uses `<export>/tmp/.vite`
  when node_modules is a symlink.
- [B min, not fixed] lightPool.ts duplicates r187's DynamicLighting / ClusteredLighting WebGL2 path; stats.ts
  overlaps r187's Inspector -> known issues (fallback is Low-only; Inspector belongs to Phase 8).

Art (A): 0 critical, 2 major, 3 minor. Verified fixed: signs paint their walls (courtyard back wall magenta,
entry cyan/magenta washes), flood water clean (no hidden-light glints, no doubled highlights), collapse slabs
level with neighbouring facades and lamp pools ~4.8:1 against slabs, Low reflection crisp; no leaks found.
- [A maj] "Phantom bulbs": point lights with no visible source became mirror pinpoints on shopfront glass
  (roughness 0.05), shutters and puddles -> the uber material's lighting model floors the roughness of analytic
  light speculars at 0.35 (`DIRECT_MIN_ROUGHNESS`, a cheap stand-in for sphere-light lobe widening); SSR, the
  planar reflector and the env map keep the real roughness. Shopfront spill lights moved inside the shops
  (0.5 m behind the facade, 2.4 m up), so N.L < 0 on the glass.
- [A maj] Neon points 0.5-0.6 m off glossy surfaces read as false emitters (dead blade faces, window panes, wet
  rubble) -> same roughness floor; dead sign faces use the rough metal material instead of glass.
- [A min] Collapse lamps few/small on some seeds -> floors stratified (one lamp per sixth of the section), placed
  0.3-1.2 m from the cut, 0.2 m shade; floodlights 4 -> 2.5.
- [A min] Tall blades lit as a round blob -> two lights per face above 2.5 m.
- [A min] Phase 2 fill warm and ~45% higher -> environment intensity 1.0 -> 0.7 (hemisphere stays blue-black).
- [A, Phase 2 notes] puddle GGX + SSR double highlights -> covered by the roughness floor; SSR showing backdrop
  windows on a vertical wall -> SSR weight on vertical non-glass surfaces scaled by 0.25.

## Phase 2: materials, weathering, wetness

### What was built
- **Compute-baked texture arrays** (`src/materials/textures.ts`): 11 layers (concrete, plaster, asphalt, paving,
  mosaic, painted metal, rust, corrugated, rubble, tarp, macro) baked at load by TSL compute into two
  StorageArrayTextures with mipmaps: albedo (rgb = sqrt albedo, a = roughness) and detail (rg normal, b height,
  a cavity). Periodic gradient noise / fbm / Worley written in TSL (r187's noise isn't tileable). 512 px at Low,
  1024 Medium/High/Photo (2048 for Photo would be ~490 MB resident; Phase 7 decides). `?scene=textures` shows the arrays.
- **Uber material** (`src/materials/uber.ts`): one MeshStandardNodeMaterial for all city geometry, material ID per
  vertex (`surf.x`) into a uniform table (layer, tile size, roughness, normal strength, tint, porosity, emissive,
  metalness). Box (dominant-axis) mapping on axis-aligned faces; true triplanar blend (world-space detail normals)
  only on oblique surfaces (rubble, tilted slabs, stair soffits), branch-gated. Anti-repetition: a second sample of the
  same tile at the same scale, shifted by a per-block offset that keeps grids aligned, picked by a 24 m macro mask;
  puddles from two incommensurate (one rotated) scales. Heavy selects are branchless (`pick()`), see review below.
- **Weathering** reads AO only through `src/materials/ao.ts`: grime in occluded areas, at wall bases and above
  storey lines; a soot band of varying depth below slab edges; rain streaks 8-30 cm wide that widen as they run,
  from slab-edge drip points and both ends of window sills plus a wash under the sill (own length each, denser
  and longer in dead zones; on every facade, on other walls only where the sky term reaches); tall water stains;
  per-bay paint fade; rust on metal from cavities/edges; per-face paint on metal; moss on up-facing surfaces,
  open roofs and wet streaks in dead zones (matte, no puddles on it); tide-marks on roofs, silt rings around
  puddles; weathered roller shutters (five paints, rust band on the bottom rail). Two-tone
  institutional paint in the stair core. `?debugweather=1` shows the masks.
- **Wetness and puddles**: wetness from sky visibility (rain exposure) plus street-level runoff; porosity
  darkening, roughness drop; puddles in low cavities on flat ground (not on rubble) with sparse animated rain
  ripples (`src/materials/rain.ts`, shared with the flood, where they wobble the planar reflection).
- **POM** at High (8 steps) and Photo (16): unrolled linear search on the detail height + secant step, relief per
  material (rubble 7 cm ... mosaic 4 mm), faded out past 12 m (`?pom=N` to override).
- **Interior mapping on every facade window** (per-vertex facade coordinates `fac`, ~1.2 m bays): rooms 2 bays x
  1 floor x 3.6 m, hashed wall colours, floor/ceiling, back-wall furniture and occasional silhouettes, one point
  lamp per room (tungsten / fluorescent / TV) with inverse-square falloff, Lambert and edge darkening; curtains and
  blinds in the glass plane; fluorescent tubes drawn on the ceiling; lit fraction from the zone's "alive" value;
  broken, boarded and shuttered states. Ground floors are shops or shutters; three shop kinds (shelving store,
  drinks shop with lit glass-door coolers, noodle bar with a high counter and a lit menu board), no curtains,
  blinds, silhouettes or TV light in shops. The Phase 1 placeholder shopfront panels are gone.
- **Reflections**: SSR (r187 SSRNode) for wet ground and glass outside the courtyard, driven by a per-pixel
  reflectivity/roughness MRT the uber material writes; the flood keeps the planar reflector (unlit mirror +
  fresnel). Sky environment map (PMREM of the sky dome) for glossy env reflections.
- **AO, three layers (PLAN §5.4)**: (a) coarse 3D AO + sky-visibility volume (1 m cells over the footprint, 0.5 m
  occupancy, 16 AO + 10 sky rays per cell) baked in the worker; (b) per-module-variant AO enters through the
  `surf.y` vertex channel (structure leaves it at 1; Phase 3 modules write it) and multiplies (a); (c) GTAO (r187
  GTAONode) at half resolution from the scene pass's own depth + normal MRT, applied in post to the lit result at
  65 % with a per-pixel weight from the material (0 on emitters and non-uber surfaces): night light is mostly local
  emitters, so indirect-only AO was invisible. `?gtao=0`, `?debugao=1`.
- **Direct-light roughness floor** (0.35) in the uber material's lighting model: point lights stand in for area
  sources and otherwise became sourceless pinpoints on glass/puddles (review finding).

### Measured (headless, software WebGPU in this container; seed 1; final commit 4be4d14)
- Material bake: Low 512 px **2.06-2.31 s**, High 1024 px **3.40-3.49 s**. It runs on the GPU while the worker
  generates (generation 1.09-1.26 s Low, 1.34-1.36 s High in these runs), so the load time it adds after
  generation is **0.05-0.06 s at Low, 1.26-1.38 s at High** (acceptance: <= 3 s). 3 runs Low, 2 High, idle
  machine. The same measurement at 6ef85cb (machine shared with a reviewer) gave 2.7-2.8 / 4.0-4.4 s bake and
  0.07-0.08 / 1.4-1.5 s added; the recipes changed little since, so most of that difference is machine load.
- AO volume bake (worker, part of generation): 1.0-1.4 s (earlier measurement; geometry since changed only on the
  rooftop); full generation 1.5-1.7 s.
- Lights: 286 on seed 1 (280 / 217 on seeds 2 / 3; review round 1 added the rooftop pole lamp, festoon and a second
  sign point). AO-volume hash on seed 1 is now 3f98f173 (cffb9373 at 83d883c).
- Frame cost here is dominated by software rasterisation and is meaningless for real GPUs. Relative only: after
  the shader-structure fix a 1280x720 Low frame takes ~6 s instead of ~12 s.

### Review round 3 (Phase 1.5, final) and Phase 2 review round 1
One fresh reviewer pair on commit 3acc858 covered both scopes with separate reports (shared protocol renders).

Engineer (B), Phase 1.5 part: 0 critical, 0 major, minors. Verified CityLightingModel matches r187's
PhysicalLightingModel.direct for a Standard material (applies to clustered and default light paths and the
reflector), lighting created after init/setSize is safe, tile sizes 32/48/64 at 720/1080/1440 lines.
- [B min] check-math bypasses: re-exports from three, aliasing `globalThis` -> re-exports follow the import rule,
  `export *` from outside src/gen rejected, global objects only usable as `globalThis.foo`. The esbuild fallback
  now warns (and builder.ts no longer uses parameter properties, so every src/gen file strips natively).
- [B min] CityLightingModel will drift on upgrade -> "re-check on a three upgrade" note.
- [B min] Stale docs (light counts, AO known issue, README) -> fixed. Capacity warning now counts the non-shadow
  hero spot.

Engineer (B), Phase 2 part: 0 critical, 2 major, 10 minor.
- [B maj] GTAO ran at full resolution (GTAONode sizes from the drawing buffer x resolutionScale, not its input)
  -> GTAO now reads the scene pass's own depth + normal MRT at `resolutionScale = o.gtao`, which also removes the
  depth/normal pre-pass (one geometry pass fewer: draws at the market 186 -> 127). Applied in post at 65 % on the
  lit result, weighted per pixel by the material (finding 6).
- [B maj] Texture-array memory (High ~123 MB + ~92 MB bake scratch; Photo ~492 + ~369 MB) -> the bake uses one
  single-layer scratch reused per layer (8 MB at 1024 px); Photo capped at 1024 px until Phase 7 decides.
- [B min] Load-time acceptance borderline at High if the AO volume counts -> PROGRESS/HANDOFF state both numbers
  and the overlap assumption.
- [B min] UberMaterial's per-pass MRT switch could share a program between the main pass and the reflector ->
  the vendored reflector renders under its own context node (contextNode.id is part of the render-object key),
  which also stops it inheriting the outer pass's context.
- [B min] Non-uber materials (unlit flood mirror, sky, backdrop) took the default GTAO weight -> default 0; the
  uber material opts in (0 on emitters).
- [B min] Implicit derivatives inside the triplanar branch and across POM hit edges -> explicit gradients
  (`.grad()`) from the un-parallaxed coordinates for the base, anti-repetition, POM and triplanar fetches.
- [B min] AO volume determinism untested -> test:gen compares aoHash across two runs; shoot.mjs compares the
  browser's AO-volume hash with Node's (match on seed 1: cffb9373).
- [B min, documented] sqrt-space albedo filtering slightly darkens distant surfaces (accepted); WebGL fallback
  material reads `surf.y` directly (fallback only); thin kitbash must stay out of the AO occluders (known issue);
  SSGINode not evaluated (known issue). POM in the reflector pass left on (the reflector renders at reduced
  resolution; revisit with Phase 8 profiling).

Art (A), Phase 1.5 part (verification of the round-2 art fixes): phantom bulbs, sourceless pools, neon false
emitters, collapse lamps and tall blades all verified fixed. Minors:
- [A min] Rooftop shack wash with its bulb hidden behind a roof box -> a pole work lamp and a festoon of bulbs from
  it to the shack's bracket put visible sources in front of the lit surfaces.
- [A min] Rooftop sign under-lit its surroundings -> two neon points along the panel at 6 (was one at 3).
- [A min, deferred] Soft pink lobes on glass next to magenta blades (the 0.35 punctual roughness floor turns a
  blade's points into round blobs): Phase 4 area-light lobes (see HANDOFF risk on the roughness floor).
- [A min, deferred] Collapse section's lowest third near-black: Phase 3/6 dress the section; logged.
- [A min, partly] Stairwell khaki cast: rain streaks are now gated by sky exposure (none indoors); the warm cast
  itself is left for Phase 4 colour grading.

Art (A), Phase 2 part: 2 critical, 5 major, 8 minor. Verdict on the renders: criterion 1 partial (wet: yes;
weathered: no; rooftop unreadable), criterion 2 pass, criterion 3 pass.
- [A crit] Weathering did not read (no visible rain streaks, clean identical shutters, clean pale walls) ->
  streaks rebuilt as narrow tracks (6 cm columns, 1.5-4 cm wide, own length each) hanging from window sills (fac
  cell) and slab edges, denser and longer in dead zones, sky-gated; soot band below slab edges, dirt above storey
  lines, tall water stains from the macro layer, per-bay paint fade on facades, moss in the wettest streaks of dead
  facades. Shutters: a colour per shop, analytic slat normals, rust from the bottom rail, street dirt, streaks.
  `?debugweather=1` shows the masks (r streaks, g grime, b stains).
- [A crit] Rooftop unreadable (mean luma 34, black props) -> city-glow fill on sky-exposed surfaces (proportional
  to the AO volume's sky term, stronger on vertical faces; alleys barely get it), the pole lamp + festoon, the
  stronger sign. Rooftop mean luma 34 -> ~50.
- [A maj] Cracks drew fbm isolines (meanders, closed rings, topographic look) and the anti-repetition sample
  magnified features 2.4x -> cracks are borders of a domain-warped Worley pattern (F2-F1) kept only in sparse
  patches, tapering and gapped, with depth mostly in albedo/cavity; the second sample is the same tile at the same
  scale, shifted by a per-block offset that keeps every layer's grid aligned (multiples of 1/2 x 1/4 tile).
  Concrete pores made shallower.
- [A maj] Rubble read as crazy paving -> two chunk scales (big pieces, small debris between them), domed by F1,
  border darkening 0.3, per-chunk material (grey, pale fracture, brick, dark), rebar ends.
- [A maj] Flood was black glass -> the puddles' rain ripples (now shared, `rain.ts`) offset the reflector lookup and
  add a faint crest sheen, faded over 6-32 m.
- [A maj] Ripples read as stamped rings -> 6 and 8.3 cells per metre, each cell live for ~35 % of its cycles,
  amplitude 0.35 -> 0.16, faded out by ~9 m; puddle thresholds slightly raised.
- [A maj] Shopfronts read as flat blue panels -> no TV rooms on ground floors (tungsten or fluorescent only),
  shelving with goods on back and side walls, a counter band, ground boost 1.5 -> 1.25, shopfront glass SSR weight
  0.25 -> 0.55.
- [A min] Fluorescent rooms read as lightboxes -> steeper falloff and the tube drawn on the ceiling.
- [A min] POM invisible -> per-material relief (rubble 7 cm, paving 1.5 cm, corrugated 2.5 cm, mosaic 4 mm, else
  2 cm), faded out past 12 m. Judging it needs a close High shot (owner check on the Mac).
- [A min] Wet rubble glitter -> no puddles on rubble, wet roughness floor 0.22, SSR weight on rubble x0.15.
- [A min, deferred] SSR breaks into confetti at Low (market): quality 0.75 means more ray steps per pixel and was
  not judged visually here; a roughness blur needs a mip chain. Phase 4 (reflections pass) with real-GPU numbers.
- [A min] Tarps plasticky -> larger creases and dirt (tile 2.4 m); sag shading and backlight need geometry
  (Phase 3).
- [A min] Moss not verifiable -> moss also grows in the wettest streak zones on dead facades; re-check on the
  rooftop/bridge in the next round.
- [A min] AO contact weak at the market -> re-check at HEAD (GTAO changed after these renders).
- [A min, out of scope] Backdrop near row reads as cardboard: Phase 3/4.

Found while fixing (not a reviewer finding, but the biggest change of the round): **the uber fragment shader had
duplicated itself.** TSL compiles `select()` into if/else blocks, and a shared node first built inside a branch is
regenerated in every branch and for every material output. Dumping the WGSL (`renderer.debug.getShaderAsync`)
showed 6.5k lines and 168 texture fetches at HEAD (12k lines / 340 fetches after the weathering additions) for ~15
distinct fetches. Heavy selects became branchless `pick()` (mix by a 0/1 weight) and the If-blocks no longer
reference heavy nodes: now 1.5k lines and 15 fetches; compile 1.9 s -> 1.0 s and the entry view renders ~1.5x
faster than HEAD in software (relative only; real-GPU cost unmeasured, but every output had been recomputing the
texture chain, so the gain should carry over). Rule recorded in uber.ts next to `pick()`.

### Phase 2 review round 2
Fresh pair on commit ce166bc (engineer on the code; art on a clean-export render set of the same commit, plus a
High market shot for POM).

Engineer (B): 0 critical, 2 major, 10 minor.
- [B maj] Rooftop festoon sagged to 1.72 m across the route on 4/8 seeds and crossed the collapsed tank on 5/8 (no
  collider; only the anchors were route-checked) -> anchors raised (pole 3.4 m, a mast on the shack to 3.2 m, sag
  0.4 m: bulbs stay above ~2.7 m) and the span is sampled against the route (2.3 m headroom within 0.9 m) and the
  tank's real footprint; the festoon is dropped if either fails (present on all 8 test seeds).
- [B maj] Round 1's "explicit gradients in uniform control flow" was not true for the triplanar fetches: TSL builds a
  node where it is first referenced, so the dFdx/dFdy landed inside the If -> declared as vars before the branch;
  verified in the dumped WGSL (every dpdx/dpdy/fwidth now at function scope).
- [B min, rejected] pick() should be r187's `select().uniformFlow()` (NaN-safe ternary): tried; it dropped the
  results of operands that contain Fn/If blocks (every surface rendered flat, mean luma 56 -> 36). pick() stays a
  0/1 mix; the reviewer traced every operand as finite. The texture bake (no Fn/If in its operands) does use
  `select().uniformFlow()` for its Worley selects (finding m4); the baked layers were checked visually.
- [B min] Ripples aliased (1.4-1.9 cm rings) and were cut at cell borders -> each ring layer fades by pixel
  footprint (fwidth, taken before the branch) and near its cell border. The distant flood, where rings are
  sub-pixel, is wobbled by two drifting mipmapped samples of the macro noise instead.
- [B min] Anti-repetition block borders formed a 7.2 m lattice; POM searched only sample 1's heights -> block rows
  staggered by 1.5 tiles; POM searches the dominant variant.
- [B min] Stale numbers (bake times, light counts, AO hash) -> re-measured below; texture-fetch count stated per
  preset (Low 15 incl. the shadow compare; High +8 and Photo +16 POM taps).
- [B min] Stale comments/docs (rotated sample, 3 cm relief, flood "for now", GTAO pre-pass, missing
  `?debugweather=1`) -> fixed. The shot harness's GPU-idle timeout went 60 -> 180 s (a full-res Low frame took
  ~25 s in software before the shader fix, and up to ~3 frames are in flight).
- [B min] `time` typed as `{ value }` (cast at the call) -> `UniformNode<'float', number>`; duplicate window-width
  node and a redundant select removed.
- [B min] `?debugweather=1` was still lit -> unlit (rough, non-metal), no SSR, no GTAO.

Art (A), on a clean-export set of 81e5d9f (round-2 engineering fixes included). Criteria: 1 PARTIAL, 2 PASS,
3 PASS. Grades: courtyard B, entry B-, market B-, stairwell B-, bridge C+, collapse C, rooftop C. 0 critical,
4 major (N1-N4) plus 5 round-1 items only partly fixed, 5 minor.
- [A maj, R1 partial] Rain streaks hairline and absent in the alleys; the soot band a ruled stripe; water stains
  invisible -> rebuilt: soot band depth varies along the wall (value noise every 25 cm); streaks 8-30 cm wide that
  widen as they run, from slab-edge drip points (one candidate per 45 cm column) and both ends of every window
  sill, plus a wash under the sill; broken up along their length; longer and denser in dead zones. The debug view
  showed the main courtyard facade had zero sky visibility in the voxel volume (deep courtyard), which gated every
  streak off -> facades always carry run-off; only non-facade walls are gated by the sky term. Stains narrower.
- [A maj, R1 partial] Shutters too dark and uniform, rust invisible -> five brighter paints (grey, green, blue,
  yellow, oxide red), a ragged rust band on the bottom rail plus rust blotches in two orange-brown tones; less
  streak and grime darkening.
- [A maj N1] Purple confetti in the entry foreground puddle. Ripple amplitude 0.16 -> 0.06 and rings fade below
  ~8 px did not change it: the speckle was SSR's roughness-blurred hit mask on rougher wet ground. -> SSR weight
  fades out between roughness 0.15 and 0.4 (the analytic specular still shows the wet sheen there). Mostly gone; a
  fringe remains at one puddle edge. (This entry first also claimed SSR/GTAO now trace a normal pulled 70 % back
  to the geometric one; round 3 found that had no effect, see below.)
- [A maj N2] Rooftop floor didn't read as a dead roof -> moss on sky-exposed flat roofs outside dead zones too,
  lighter and more saturated moss albedo, moss stays matte (no puddles on moss), dried ponding tide-marks and dirt
  on up faces, a silt ring around puddles. Under the roof's pink sign and warm lamps the moss reads as darker
  patches rather than green (correct for the light colour); judged again in round 3.
- [A maj N3] Rust a uniform cheese-grater of pits -> pits only in fbm clusters, each a different size, half as
  deep; orange run-off streaks down the sheet.
- [A maj N4] Painted metal polka-dot chips and pale paint -> chips sparser with frayed edges (fine noise), darker
  base paint, one paint colour per face (green, blue, oxide red, grey) applied in the uber material; the rust in the
  chips keeps its colour.
- [A min N5] Plaster flake blotches too contrasty -> paint 0.62/under 0.34 -> 0.56/0.43, softer edge.
- [A min N6] Every shop a bookshop; curtains and silhouettes in shops; few curtain hues -> three shop kinds
  (shelving store, drinks shop with lit glass-door coolers, noodle bar with high counter and lit menu board); no
  curtains, blinds or silhouettes on ground floors; six curtain hues. The first version's shop type was
  `fract(roomH * 41.7)` and rendered every shop in a view as a store; it is now an independent hash.
- [A min N7] Flood wobble stair-stepped; reflection ~70 % of the source -> wobble 0.004 -> 0.0025, reflectance
  0.35-0.85 -> 0.25-0.75 with fresnel.
- [A min N8] Asphalt bubble-wrap -> aggregate 56 -> 140 cells per tile, stone relief 0.3 -> 0.1.
- [A, cracks nearly absent] coverage concrete 0.18 -> 0.28, plaster 0.15 -> 0.22.
- [A, deferred] POM still imperceptible at High in software: relief is per material and faded beyond 12 m; whether
  it is worth its taps needs real hardware (owner check). Tarps unchanged (Known issues). N9 (seed 2 courtyard
  rubble a black mass, pre-existing): deferred to the Phase 3 lighting pass. Festoon bulbs reading as squares:
  minor, deferred (bulb geometry is Phase 3 props).
- Shader check after the fixes: 15 material texture fetches at Low (unchanged; ~1.5k lines for the whole fragment
  shader incl. lighting), every dpdx/dpdy/fwidth at function scope. `npm run test:gen` passes on all seeds.

### Phase 2 review round 3 (final)
Fresh pair on commit f0bd9d1 (engineer on the code; art on a clean-export render set of the same commit).

Engineer (B): 0 critical, 1 major, 9 minor. tsc clean; `test:gen` all 8 seeds pass, forbidden-Math check clean.
- [B maj] `ng` was `normalize(normalWorld)`, which in r187 is the material's shading normal outside the normal
  build, so the round-2 "trace normal pulled back to the geometric one" was the shading normal mixed with itself
  (the speckle fix came from the roughness fade alone), every "geometric" test (box/triplanar axis, puddle and rim
  flatness, fresnel, interior frame) followed the detail normal, and the chain depending on it was generated twice
  -> `ng = normalWorldGeometry` (also for the AO volume's 0.55 m offset in ao.ts).
- [B min] Puddle silt rim filled whole puddle disks where rubble or moss suppressed the puddle -> the rim uses the
  puddle's own field and the same pondable mask.
- [B min] Rust run-off remapped value noise as if it were signed (orange wash over ~85 % of the sheet) -> fixed;
  comment corrected.
- [B min] Streak break-up stepped at 45 cm column borders and sill-end streaks ran past their bay -> break-up
  blended across columns; sill-end width from its own hash bit, clamped to the window-end-to-bay-border gap.
  Sill streaks without a window above: fixed in the round-3 art pass below.
- [B min] Non-facade sky gate had become a near-step (stair-core walls by openings could streak) -> ramp 0.03-0.2
  and painted walls excluded.
- [B min] Roof tide-marks also hit open streets -> gated to above 2.5-5 m like the roof moss.
- [B min] MRT guard by attachment count -> `getMRT().has('refl')`.
- [B min] Asphalt aggregate at 140 cells/tile aliased in the 512 px bake -> 96.
- [B min] Every drinks shop showed the same bottles; sill streak presence and width from the same hash -> room
  term added; width from an independent hash bit.
- [B min] Stale docs (What was built, HANDOFF section 3, CONTINUE state; bake times labelled as final) -> updated;
  bake re-measured on the final commit below.

Art (A), on a clean-export set of f0bd9d1 (before the engineering fixes above). Criteria: 1 PARTIAL, 2 PASS (with a
caveat), 3 PASS. Grades: courtyard B, entry B-, market B-, stairwell B-, bridge B-, collapse C+, rooftop C.
0 critical, 2 major, 7 minor.
- Round-2 items: streaks now read on the bridge and collapse facades, soot hangs in fingers, still faint on the
  courtyard's main facade and the entry's left wall (partly); shutters show their own colours, wear doesn't show at
  Low (partly); entry puddle confetti gone, an SSR-miss hole remains (mostly); rooftop floor unchanged (not fixed);
  rust pits fixed; painted-metal chips mostly fixed; plaster fixed; shop variety fixed with a regression (major 2);
  flood wobble smooth (partly); asphalt fixed; cracks not visible at these distances; moss not reading as green.
- [A maj] Hard-edged dark rectangles under bays without a window (seed 3 entry): the round-2 sill wash was a
  boolean box under every sill position, not gated on the window -> wash removed; sill-end streaks gated on the
  window above with the same hash and threshold the window classification uses, and faded in below the sill.
  Verified on seed 3 entry.
- [A maj] Drinks shops and noodle bars blank from an alley (content only on the back wall; seed 1 entry's hero shop
  was an empty cyan box) -> coolers along the side walls too, noodle bars get the high counter on the side walls,
  a strip of posters and tungsten light; cooler backlight dimmed with dark shelf lips (the first version glowed like
  a light panel). Verified on seed 1 entry.
- [A min] Concrete reads as stucco under raking light -> detail normal eased to 55 % at grazing view angles.
- [A min] Flood still a clean mirror -> reflectance 0.25-0.75 -> 0.18-0.6 with fresnel. Scum/oil patches and a
  blurred reflection: Phase 4 (reflections).
- [A min] Rooftop floor featureless -> roof tide-marks stronger (threshold 0.5-0.78 -> 0.45-0.72, weight 0.85).
  Screed/membrane variant with seams: deferred to Phase 3 (roof modules).
- [A min, deferred] Shutter wear invisible at Low (trapezoid slat profile, dents, higher rust band); rust tank one
  colour (the run-off wash bug fixed above was part of it); SSR-miss black holes in near puddles (fallback to the
  environment: Phase 4); formwork joints on narrow collapse members read as a grid at 20-40 m; pristine stair
  treads. All in Known issues.
- Shader check after the fixes: 15 material texture fetches at Low (22 incl. lighting and shadows), ~1.5k lines,
  every dpdx/dpdy/fwidth at function scope.

### Owner audit (01f7443) and Phase 2 close (Part A)

The owner's audit found Phase 2 not closed (P1) and three look problems (P2-P4); owner decisions D1-D9 are recorded
in PLAN.md (sections and Changelog).
- A1, GPU timing (2abda58): the overlay's "gpu render" summed every frame since the last timestamp resolve; it is now
  per frame. `?debug=1` adds a per-pass GPU breakdown (scene, planar reflection, SSR, GTAO, bloom/TRAA, compute) and
  one-key A/B toggles: P = POM, R = SSR, G = GTAO, M = planar reflection.
- P2-P4 (db892ad): granite setts (~30-40 cm) with roughness variation and mirror wetness only in puddles and low
  runoff areas; a bitumen roof membrane (MAT.ROOF) with moss, ponding and debris; the collapsed tank is a cylinder;
  the entry shopfront glass shows its interior.
- D8 applied: POM off at High (see the final art review below); `?pom=8` turns it back on.

### Phase 2 final art review (audit round; no further round)
One fresh art reviewer, read-only, on a D6 render set of a clean db892ad export (960x540: seed 1 all seven views at
64 frames, seeds 2/3 entry/courtyard/collapse at 24 frames, High courtyard, and the POM A/B pair at High).
0 critical, 6 major, 7 minor. Grades (seed 1, Low): entry B-, market C+, stairwell C+, courtyard B-, collapse C,
rooftop C+ (was C), bridge B-. Seeds 2/3: entry B-, courtyard C+, collapse C-. High is visually identical to Low at
960x540.
- P2 partly fixed: the sett scale and the mirror extent are fixed; the setts read as clean concrete pavers (uniform
  rectangles, near-black joints, weak tone variance).
- P3 fixed for the deck (wet bitumen, laps, ponding, moss); the tank reads as a drum, not a tent, but intact,
  one-tone and faceted.
- P4 fixed in identity (reads as a shop interior), below the bar in quality (flat pastel products, no light falloff;
  every hero shop in the set is the shelving store).
- POM A/B: no visible difference at walking distance (mean 1.3-1.5/255 against a ~0.75 noise floor; ~1 px joint
  shifts) -> D8 applied: off at High.
- No critical findings, so nothing was required before the close. The majors and minors are in Known issues with
  their phase: facades read dry (rain only on the ground), the flood reads as black glass, shop interiors flat and
  always the same type, weak contact darkening, setts read as pavers, stairwell has no wear and an untextured landing;
  minors: faceted one-tone tank, painted-metal chips as polka dots, roof membrane bump reads hammered, concrete
  orange-peel at 1-3 m, SSR smears/black misses, bare stair-core window interiors, sterile shutters.

### Acceptance (Phase 2)

1. At Low, all seven views read as wet, weathered concrete, metal, tile and asphalt at night: **partial.** Material
   identity reads in all seven views and the wet ground is the strongest element (final review), but walls and
   structure read dry, the stairwell is unweathered and the setts read as pavers. Final shots: `docs/shots/phase-2/`
   (seed 1, Low, 1280x720, from db892ad).
2. Lit windows read as rooms: **pass** for upper floors; shops read as shops but flat (final review, P4).
3. No visible texture repetition at 5-30 m: **pass** (rounds 2 and 3, final review).
4. (Replaced by D5: page load to first frame <= 15 s on an M1 at Medium.) Headless measurement: see the Phase 3
   section (`loadMs` in the shot stats and `load to first frame` in the console since the Phase 2 close).

## Decisions

- Headless path is real WebGPU (SwiftShader Vulkan) rather than the WebGL2 fallback, so compute and storage
  buffers can be exercised in the container. WebGL2 fallback is still kept working for Low.
- No MSAA: TRAA does anti-aliasing (MSAA multiplies tile memory on Apple GPUs).
- Tone mapping: **Neutral** by default (`?tm=agx|aces` to compare). On the emissive hue chart in the test scene
  AgX (no look) turns cyan/magenta/amber neon into pastels; Neutral keeps the §3.4 palette saturated.
- `outputColorTransform = false`: tone mapping runs explicitly via `renderOutput()` so display-referred stages
  (blue-black lift now, LUT/grain/vignette/CA later, dither last) run after it.
- Presets are defined by a target internal pixel count (Medium ~1080p, High ~1440p), not a DPR multiplier.
- Low preset is the headless key-art check preset (PLAN Phase 4 is judged at Low): it keeps one shadowed light
  (1024) and will enable SSR/GTAO once they exist; it drops froxel fog and particle counts instead.
- Reversed-Z depth on WebGPU (off on the WebGL2 fallback).
- Shots default to 64 frames (TRAA Halton cycle converged; 24 frames left stair-stepping on edges).

## Deviations

- Added `src/world/` (scene assembly: chunk meshes, water, backdrop) which PLAN §7 does not list; `core/` is kept
  to renderer/loop/presets/params/stats as specified.
- Spatial chunks are 12 m x 24 m (y) x 12 m instead of ~8 m cubes (PLAN §5.1): ~115 chunks instead of ~420, so
  draw calls stay ~150 at the entry view at Low (incl. reflection + shadow passes) on tile-based GPUs. Phase 8
  culling may split them again or move to BatchedMesh.
- `src/world/ReflectorNodeRZ.js` is a vendored copy of three r187's ReflectorNode (MIT) with the oblique clip
  fixed for reversed depth; re-check it when three is upgraded.
- Phase 1 includes things PLAN schedules later, as blockout placeholders: emissive sign blanks (Phase 4 replaces
  them with SDF neon signs), lit shopfront panels at the entry (Phase 3 shopfronts), a planar reflection on the
  flood water (Phase 2/4 add ripples + SSR elsewhere), a point-light pool (Phase 4 clustered lighting replaces
  it), and two floodlight spot lights at the collapse (only the first casts shadows).
- (Resolved in Phase 1.5) The 64-light cap is gone: ClusteredLighting shades every generated light.

- `tools/shoot.mjs` writes PNGs to `tmp/shots/` (gitignored) and only writes `docs/shots/phase-N/*.jpg` when
  `--phase=N` is passed (PLAN §8 implies it writes to docs directly). Reason: keep review iterations out of git.

## Review

(see per-phase sections)

## Known issues

- Dynamic resolution (Phase 8): TRAANode doesn't support a scaled pass, but r187 ships
  `tsl/display/TAAUNode.js` (temporal AA + upscaling for inputs rendered with `PassNode.setResolutionScale`).
  Use it instead of forking TRAA (audit A2).
- The velocity MRT attachment inherits RGBA16F (8 B/px for 2 channels); try RG16F when tuning bandwidth (Phase 8).
- Per-pass GPU timings are not broken out yet (Phase 8).
- (Resolved in Phase 2) AO: the three layers exist (volume, `surf.y` module hook, GTAO); the per-vertex BVH bake
  only runs for the WebGL2 fallback. Keep thin kitbash (cables, rails) out of the AO-volume occluders in Phase 3:
  the max-pooled 1.5 m sky grid would over-occlude.
- GTAO is upsampled bilinearly from half resolution (TRAA softens the edges); r187's `depthAwareBlend` targets
  additive effects, not a multiplicative AO term. Revisit if halos show on real hardware.
- r187's `SSGINode` (PLAN §5.8, High/Photo) also produces AO; not evaluated yet (Phase 4/8).
- TRAA: the flood water's velocity describes the surface, not the reflected content, so reflections can ghost
  under fast camera motion. Revisit with SSR/ripples (Phase 2/4).
- Determinism on Safari is unverified. Expected to hold: src/gen uses only IEEE-exact Math members (hypot was
  replaced too in Phase 1.5) and test:gen enforces it.
- Preset flags `volumetricFog`, `grain` and `dynamicResolution` exist but do nothing yet (`ssr` and `gtao` are live
  since Phase 2); `PHOTO` is not reachable until Phase 7.
- `src/lighting/lightPool.ts` (WebGL2 / `?lights=pool` fallback) could be retired for r187's
  `lighting/DynamicLighting.js` or ClusteredLighting's WebGL2 path; kept while the fallback is Low-only.
- Per-pass GPU timings: r187's `examples/jsm/inspector/Inspector.js` provides them; use it in Phase 8 instead of
  extending `src/core/stats.ts`.
- ClusteredLighting's tile size is chosen once at start-up from the internal height; a large window resize keeps
  the old tile size (more clusters, more memory) until reload.
- Phase 2 look, left after review round 3 (see the round logs):
  - POM is imperceptible in software renders; whether it earns its 8/16 taps needs real hardware.
  - Weathering is weak on the rooftop floor, shutters (no visible wear at Low), market stalls and the stair core
    (pristine treads); cracks don't show at 5-30 m; moss doesn't read as green under the coloured lights.
  - Flood still reads as a clean dark mirror (scum, oil, blurred reflection: Phase 4). Near puddles show black
    holes where SSR misses (environment fallback: Phase 4). SSR stair-steps on the market paving.
  - Rust tank is one colour (two-tone scale + paint remnants wanted). Formwork joints on narrow collapse members
    read as a grid at 20-40 m.
  - Black rubble masses (seed 2/3 courtyard, seed 1 courtyard right) and the near-black lower collapse on seeds
    2/3 (mean luma 17-20): lighting and dressing, Phase 3/6.
  - Tarps unchanged since Phase 1; festoon bulbs read as squares; market stalls are plain boxes (Phase 3 props).
  - Noodle bars are still sparse inside (counter, posters, menu board only).
- Phase 2 final art review leftovers (audit round), by phase:
  - Phase 5 (weather): facades and slab cuts read dry; wall wetness follows `ao.sky` (low in alleys) -> drive it
    from rain exposure with dry shadows under overhangs and wet bands below drip lines.
  - Phase 4 (light and atmosphere, reflections): flood reads as
    black glass: shallow-edge transmission, rain-ring normals that drive the reflector offset, debris/oil mask,
    distance blur. SSR smears on upper glass and black misses in near puddles (confidence fade, sky-glow fallback).
    Contact darkening weak at object-ground junctions (GTAO weight on up-facing receivers, or a finer near-ground
    AO layer). Shop interiors flat: in-room light pool and falloff, product depth, glass reflection, per-seed shop
    type bias.
  - Phase 3 (props/dressing): stairwell landing untextured and treads pristine; rooftop tank faceted, one-tone,
    intact; stair-core windows seen from the courtyard show bare planes.
  - Phase 6 (decay pass): setts read as concrete pavers (vary length per course, tone/hue variance, crown
    darkening, lighter silt joints, chips); painted-metal chips evenly scattered (edge/AO mask, clusters); roof
    membrane bump reads hammered; concrete orange-peel at 1-3 m; shutters sterile (slat sheen reads as a radiator).
