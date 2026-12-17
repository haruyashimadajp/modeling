# PLAN: Ruined Cyberpunk Micro-City (Browser)

This plan is for the agent who will build this project. Read all of it before writing code.

## 1. Goal

Find the limit of what a browser can render. The subject is a **small, extremely dense, ruined cyberpunk city block** that you explore on foot in first person. Rain, neon, decay.

The priority is **how good a screenshot looks**. Real-time frame rate comes second. We need a walk mode that feels good enough to explore and frame shots, and a photo mode that renders the best frame the machine can produce.

### Fixed decisions (agreed with the owner)

- **Target hardware:** Apple Silicon Mac (M1 to M4 class). Primary browser: Chrome stable. Secondary: Safari (WebGPU).
- **Camera:** first-person walking, with collision. Photo mode can detach into a free camera.
- **Decay type:** mixed. Some parts are still lived in, some are abandoned (see §3.2).
- **Priority:** screenshot quality over fps.

### Non-goals

- Characters or people. At most, silhouettes behind lit windows.
- Gameplay, sound (stretch only), mobile support, VR.
- External 3D models or texture packs. Everything is procedural (one exception: fonts, §5.6).
- Recreating any specific film, game, or real place. No real brand names or logos.

## 2. Tech stack

- Vite + TypeScript (strict).
- `three` with `three/webgpu` (WebGPURenderer) and TSL node materials. Pin the latest stable release at Phase 0 and record the version in the README.
  - TSL APIs and node names change between releases. Check the pinned version's own `examples/webgpu_*` before you rely on memory: post nodes, tiled lighting, volumetrics, indirect draw.
- `three-mesh-bvh` for CPU collision and picking against a separate collision mesh.
- `tweakpane` or `lil-gui` for the debug and photo-mode panels.
- Playwright (already installed in the dev container) for automated screenshots.
- Web Workers for procedural generation. Results come back as transferable typed arrays.

Use WebGPU-only features (compute, storage buffers, indirect draw, timestamp queries) freely. WebGPURenderer's WebGL2 fallback only has to support the **Low** preset, for headless verification.

## 3. The scene

### 3.1 Footprint and scale

- Playable footprint about **48 m × 48 m**, built up to about **90 m** high. Floor height 3 m, facade bay grid 1.2 m.
- Five to nine towers of varying height, packed with gaps of 1–3 m. Alleys at ground level. Bridges, catwalks, and pipe runs between towers at several heights.
- **Backdrop outside the footprint:** a cheap distant city. Instanced boxes or impostor cards with emissive window patterns, a few giant holographic billboards, a hazy skyline lost in fog. The block must never look like it floats in a void.
- Fixed time: **night, rain**. A low overcast sky lit from below by city glow (sodium orange shading into magenta).

### 3.2 How the decay is laid out

The decay follows a vertical gradient, plus one dead tower:

- **Ground level and lower third: alive.** Lit shop signs, market stalls under tarps, laundry on poles, steam from vents and food stalls, fluorescent stairwells, AC units dripping water, piles of trash.
- **Middle floors: mixed.** Some units are boarded up or shuttered, signs only partly lit, a few windows lit at random.
- **Upper floors and rooftops: dead.** Dark windows, broken glass, rusted cages, vines and moss, collapsed water tanks, a forest of bent antennas, one or two signs still flickering on their own.
- **One collapsed tower.** The facade is sheared off, exposing the floor slabs as a cross-section. Rebar sticks out, rubble cones pile up at the base, cables hang loose, and rain pours through.

### 3.3 Landmarks (these are also the canonical screenshot viewpoints)

1. `entry`: the main alley seen from the street entrance. Wet ground, signs stacked overhead.
2. `market`: the stalls under tarps, with steam and hanging lanterns.
3. `stairwell`: inside a stairwell tower lit by green fluorescent tubes.
4. `courtyard`: a sunken, flooded courtyard that reflects the neon. This is the hero reflection shot.
5. `collapse`: the cross-section of the collapsed tower, seen from a catwalk.
6. `rooftop`: the dead rooftop with antennas and overgrowth, looking out at the distant city.
7. `bridge`: a catwalk between towers, looking down into the cable-choked gap.

The generator must guarantee that each landmark exists and that you can walk from `entry` to `rooftop` using stairs and catwalks.

### 3.4 Art direction

- **Palette:** blue-black shadows; neon in cyan, magenta, and amber; sodium-vapour orange street lamps; sick green fluorescent tubes; rare warm tungsten from inhabited windows.
- **Signs:** a mix of Japanese, Chinese, and English made-up shop names (noodles, pawn shop, clinic, karaoke, repairs, hotel). Vertical and horizontal, with broken letters and dead tubes.
- **Surfaces:** stained concrete, small mosaic tiles, painted metal with chips and rust, corrugated sheet, dirty glass, plastic, wet asphalt.
- **Detail rule:** at any eye-level viewpoint, there must be **at least 30 distinct readable objects within 5 m** (pipes, conduits, junction boxes, cable bundles, meters, posters, cans, puddles, grilles, and so on). No blank wall larger than about 2 m² anywhere near the walkable path.

## 4. Quality presets

- **Low:** for headless verification on software rendering. Small internal resolution, no volumetrics, few particles, may use the WebGL2 fallback.
- **Medium:** M1/M2 base. 30 fps target in walk mode with dynamic resolution.
- **High:** M-series Pro/Max. 30 fps target at about 1440p internal resolution with dynamic resolution.
- **Photo:** no fps target. Everything at maximum quality, plus offline accumulation (§5.9).

Select with `?preset=low|medium|high`. Photo mode is entered at runtime.

- **Material resolution** (D4): 512 px at Low, 1024 px at Medium and High. Photo uses 2048 px, baked when photo mode
  is entered (Phase 7), not at load.
- **Budgets from Phase 3 on** (D9), checked by the owner at each handoff: Medium has no dropped frames at 60 Hz in
  `entry` and `market` (frame time ≤ 16.7 ms); High reaches ≥ 30 fps in `courtyard` without dynamic resolution. If
  High misses it after Phase 3, propose which effect to scale down at High (POM steps, SSR resolution, reflection
  resolution) from per-pass numbers. TAAU dynamic resolution is not pulled forward to hide cost (Phase 8).

## 5. Systems

### 5.1 Generation pipeline (worker, deterministic)

- Seeded PRNG (sfc32 or similar). `?seed=N` picks the seed. The same seed must give the same city.
- Stages:
  1. Layout: tower footprints, alleys, courtyard, landmark placement.
  2. Massing: heights, setbacks, floor slabs, the collapse cut.
  3. Circulation: stairs, catwalks, bridges, plus a walkability check.
  4. Facade per floor and bay (D7, see §5.2): the generator owns the layout.
  5. Kitbash props.
  6. Cables.
  7. Signage.
  8. Decay and clutter.
  9. Colliders.
- Each stage reads the zone gradient from §3.2 (an "alive" value from 0 to 1, by height and tower).
- Output is split into **spatial chunks** of 12 m × 24 m (height) × 12 m (changed from ~8 m cubes, see Changelog). Each chunk is merged geometry with per-vertex material ID, AO, and weathering attributes. Instanced props are separate.
- Show a progress bar. **Load target** (D5, replaces the separate 3 s bake criterion): from page load to the first
  frame (generation, AO volume, material bake and shader compile together) ≤ 15 s on an M1 at Medium. Measure the
  headless equivalent at every phase and report it.

### 5.2 Kitbash module library (code-generated)

- **Structure:** window frames (several styles), iron balcony cages, shutters, AC units with brackets, water tanks, vertical pipes and drains, conduit runs, junction boxes, meters, ladders, fire escapes, railings, corrugated awnings, scaffolding, tarps, antennas, satellite dishes.
- **Clutter:** crates, bins, bags, cans, bottles, buckets, a few scooters, signs lying on the ground, rubble chunks, rebar, broken glass.
- Each module has a few parametric variants. Prefer instancing or BatchedMesh for repeated modules.
- **Facade ownership** (D7): the generator decides, for every face, a grid of cells (bays × floors) and assigns each
  cell, in priority order: (1) sign reservations (composition-critical; Phase 1 placement logic), (2) windows with
  their state (lit / dark / broken / boarded / shuttered / shop type), (3) modules (AC units, cages, pipes …),
  (4) plain wall. The shader does not invent windows from its own hash: it reads the generator's per-cell data
  (vertex attribute or per-face data texture), so geometry modules and the material never disagree and the layout
  stays deterministic under the dmath rule. The grid itself breaks the "modern block" look: per-tower bay widths,
  irregular floor heights where towers were extended, infilled balconies, mismatched window sizes within a face.
  Within ~20 m of the walk route windows get real geometry (recessed opening, frame, sill, a glass plane carrying
  the interior mapping); further away the flush procedural window is the LOD.

### 5.3 Cables

- Thousands of catenary wires between attachment points: facade-to-facade across alleys, along walls, bundled at poles, hanging loose in dead zones.
- Low-segment tubes, merged per chunk. This is cheap and adds huge density, so be generous.

### 5.4 Materials

- **One uber TSL material.** A per-vertex material ID indexes texture arrays. This keeps draw calls low.
- Procedural textures (albedo, normal, roughness, height) are **baked once at load** with compute shaders into texture arrays. Do not evaluate heavy noise per pixel every frame.
- World-space mapping so generated geometry needs no UVs (D1): box mapping on axis-aligned faces, true triplanar
  only on oblique surfaces.
- **AO has three layers** (must be in place before Phase 3 starts):
  1. Large-scale sky visibility and occlusion: a coarse 3D volume (about 1 m cells) over the footprint, baked at load (CPU or compute), sampled in the material. Its cost doesn't depend on vertex count. (The per-vertex structural bake may stay while the volume is built.)
  2. Local AO for kitbash modules: baked once per module variant in the module's local space and carried by its instances. Cost scales with variant count, not instance count.
  3. Contact detail: GTAO in screen space. (D2) It is applied to the lit result at 65 % with a per-material weight
     (0 on emitters), not to indirect light only: an artistic choice for a night scene lit by local emitters.
  From Phase 2 on, materials read AO through **one abstraction** (a single node/function), so the source can change without touching the weathering code.
- Weathering masks combine AO (through that abstraction), an up-facing term, height, and the zone value to drive:
  - streaks under windows and AC units
  - rust on metal edges
  - grime at the base of walls
  - moss and green growth on up-facing surfaces in dead zones
- **Wetness:** everything exposed to rain is darker, with lower roughness. Puddle masks on the ground (from noise plus low points) are mirror-smooth and carry animated ripple normals.
- Parallax occlusion mapping (D8): always on at Photo (16 steps). At High (8 steps) it stays only if the per-pass GPU
  numbers show it costs ≤ ~10 % of the High frame or an A/B shot pair (`?pom=0` vs default, market and entry) shows a
  visible difference at walking distance; otherwise it is turned off at High. `?pom=0` keeps working.
  Applied (Phase 2 close): the A/B pair shows no visible difference (final art review: 1.3-1.5/255 mean, ~1 px joint
  shifts only), so POM is **off at High** by default. If the owner's per-pass numbers (`?preset=high&pom=8`, key P)
  show it costs ≤ ~10 %, it can go back on (`pomSteps` in presets.ts).
- **Interior mapping** (fake rooms seen through windows) on all windows. Rooms are lit or dark by zone, and some have curtains or silhouettes. This matters a lot for facades.

### 5.5 Lighting

- **Hundreds of lights.** Use r187's `examples/jsm/lighting/ClusteredLighting.js` (Forward+ clustered shading, handles the reflector's nested render). Every generated light is live; the old fixed light pool is only a fallback (`?lights=pool`, and the WebGL2 path). Neon signs are emissive meshes, each approximated by one or more point lights or line lights.
- **Direct-light roughness floor** (D3): the uber lighting model clamps roughness to ≥ 0.35 for punctual lights (they
  stand in for area sources) until Phase 4. Phase 4 adds proper specular for area and line lights
  (representative-point or LTC) for neon and tubes, then removes the floor.
- Only a few lights cast shadows: street lamps, one sweeping searchlight in the distant sky, and a hero light per landmark. Everything else relies on AO.
- **Sky and ambient:** the city-glow sky dome, and a low-resolution irradiance volume or probes baked at load so emissive colour bleeds into the surroundings. If there is no time for this, use per-zone ambient tints.
- Flicker: sign tubes and fluorescent lights flicker at random, and some are dead.

### 5.6 Signage

- Bundle an OFL-licensed CJK font subset (for example Noto Sans JP and Noto Serif JP, subset to the glyphs used). This is the only external asset.
- Build a glyph atlas at load, then generate an SDF in compute (jump flood). Neon tubes then get a proper tube cross-section plus glow, and broken segments are possible.
- Sign types: vertical blade signs, horizontal box signs, bare tube signs, light boxes, LED panels with scrolling text, holographic signs (scanlines, jitter).

### 5.7 Atmosphere and weather

- **Froxel volumetric fog** that scatters local lights. Neon halos and light shafts are the key look. Density varies with height (thicker low down), plus steam plumes.
- **GPU rain:** compute particles (about 1 M or more in High) rendered as motion-blurred streaks.
  - **Rain occlusion:** render a top-down depth map once, so no rain falls under awnings or bridges.
  - Splash particles where drops hit the ground.
  - Drip streams off edges, AC units, and cables.
  - Waterfalls through the collapsed tower.
- Steam and smoke from vents and stalls (billboard particles, lit by the clustered lights).
- Simple vertex wind on laundry, tarps, and loose cables.

### 5.8 Post-processing

- TAA or TRAA (required: it also hides dithering and noise), GTAO, SSR (critical for wet ground and the courtyard), bloom, AgX or Neutral tone mapping, LUT grading, film grain, vignette, slight chromatic aberration.
- Photo mode adds: physically based depth of field, anamorphic streaks on bright neon, and optional lens dirt.
- If the pinned three version has a usable screen-space GI node, enable it in High and Photo.

### 5.9 Photo mode (the most important deliverable)

- Toggle with `P`. Simulation can be frozen or slowed, the UI hides, and the camera can detach to free-fly.
- **Panel:**
  - camera: FOV/focal length, aperture, focus (click to pick the focus point), exposure
  - weather: rain amount, fog density
  - look: grade preset, grain amount
  - output: resolution multiplier (1×, 2×, 4×)
- **Render button:** accumulate N frames (64–1024) with subpixel jitter, DOF aperture sampling, and the stochastic effects re-seeded every frame. Use tiled rendering for output above the size the GPU allows. Save as PNG.
- **Stretch:** a progressive path tracer for photo mode (WebGPU compute, BVH built at load on a simplified scene).

### 5.10 First-person controller

- Pointer lock. WASD, Shift to run, Space to jump (optional). Eye height 1.65 m. Capsule collision against a dedicated collision mesh via three-mesh-bvh. Step-up 0.35 m so stairs work. Light head bob that can be turned off.
- Spawn at `entry`. `?view=<landmark>` teleports to a canonical viewpoint with a fixed camera direction.

## 6. Performance strategy

- Chunk-level frustum culling. Occlusion matters a lot in a city this dense. Start with coarse portal or visibility logic (alleys block a lot), and move to GPU Hi-Z culling with indirect draw as a stretch goal.
- LOD for props and cables by distance. Fade out clutter beyond about 30 m.
- Dynamic resolution driven by GPU frame time (timestamp queries if available).
- Apple GPUs are tile-based: avoid fat G-buffers and many full-resolution passes, and prefer half-resolution for volumetrics and SSR in walk mode.
- On-screen stats overlay with `?debug=1`: fps, GPU ms per pass, draw calls, triangles, light count.

## 7. Project structure

```
src/
  main.ts
  core/       renderer, loop, presets, url params, stats
  gen/        rng, layout, massing, circulation, facade, modules/, cables, signs, decay, colliders, worker
  materials/  bake (compute), uber material, weathering, interior mapping
  lighting/   clusters, neon, sky, irradiance, flicker
  fx/         rain, splashes, drips, steam, fog
  post/       pipeline, photo accumulation, tiled export
  player/     controller, collision
  ui/         debug panel, photo panel
tools/
  shoot.mjs   Playwright: render every landmark viewpoint to PNG
docs/
  shots/      per-phase screenshots (small JPGs)
PROGRESS.md   phase log: what was done, what was cut, known issues
```

## 8. Verification

The building agent works in a cloud container **without a GPU**.

- Phase 0 must establish a working headless path. Try Chromium flags for software WebGPU (SwiftShader/Dawn); if that fails, use the WebGL2 fallback at the Low preset. Document whatever works in the README.
- `npm run shoot -- --preset=low --seed=1` renders all seven viewpoints to `docs/shots/<phase>/`. Look at every screenshot yourself after each phase and fix what looks wrong before moving on.
- Real performance and High/Photo quality are judged by the owner on a Mac. Keep every expensive feature behind a preset flag so a regression can be switched off.
- **Review protocol** (independent art + engineering reviewers after each phase; D6):
  - Review render sets at 960×540: seed 1 all seven views at 64 frames; seeds 2 and 3 entry, courtyard and collapse
    at 24 frames; one High-preset shot every round. Final phase shots stay at 1280×720.
  - Rendered once from a clean export of HEAD (`git archive HEAD`), never the live working tree; both reviewers
    judge the same set.
  - Review rounds may be combined (e.g. the last round of one phase and the first of the next), as long as each
    reviewer's report is logged separately in `PROGRESS.md`.

## 9. Phases

Each phase ends with: a commit, screenshots in `docs/shots/`, and an updated `PROGRESS.md`.

**Phase 0: Scaffold**
- Vite + TS + three/webgpu, render loop, presets, URL params, stats overlay.
- Basic post chain: tone mapping, bloom, TAA.
- Playwright shoot script, with the headless path proven.
- Done when: a test scene screenshot is produced from the container.

**Phase 1: Blockout and walking**
- Layout, massing, circulation, zones, collision, controller, all seven landmarks as grey boxes.
- Done when: you can walk from `entry` to `rooftop`, all viewpoint shots exist, and the same seed gives the same result.

**Phase 2: Materials**
- Baked texture arrays, uber material, triplanar mapping, weathering masks, wetness, puddles, interior mapping.
- Done when: the blockout already reads as wet, weathered concrete and metal at night.

**Phase 3: Kitbash density**
- Facade generator, module library, cables, pipes, cages, clutter.
- Done when: every viewpoint meets the §3.4 detail rule.

**Phase 4: Light and atmosphere**
- Signage with SDF neon, clustered lights, flicker, sky, froxel fog, irradiance.
- Done when: the `entry` and `courtyard` shots look like finished key art at the Low preset (minus fog).

**Phase 5: Weather and motion**
- Rain with occlusion, splashes, drips, waterfalls, steam, wind.

**Phase 6: Decay pass**
- Collapsed tower, overgrowth, posters and graffiti, broken signs, rubble, a final clutter pass.

**Phase 7: Photo mode**
- Accumulation renderer, DOF, panel, tiled high-resolution export.

**Phase 8: Optimisation**
- Culling, LOD, dynamic resolution, per-pass GPU timings. Hit the §4 targets.

**Phase 9: Stretch, in this order**
1. Path-traced photo mode
2. GPU-driven culling
3. Drones and flying vehicles in the distance
4. Ambient sound

## 10. Rules for the building agent

- Don't leave placeholders and call them done. If a feature can't reach quality, cut it, put it behind a flag, and write the reason in `PROGRESS.md`.
- Keep generation deterministic. Never use `Math.random()` in `gen/`.
- **Determinism across JS engines:** `src/gen` may only use these `Math` members: `sqrt, abs, floor, ceil, round, trunc, min, max, sign, fround, imul, PI`, and no `**` operator. Everything else (sin, cos, atan2, pow, hypot, …) goes through `src/gen/dmath.ts`, which is built from IEEE-exact operations. `npm run test:gen` enforces this.
- **Before planning or implementing a feature,** list what the pinned three version ships under `node_modules/three/examples/jsm` (lighting/, tsl/display/, tsl/lighting/, …) and use it when it fits.
- If the pinned three version lacks a node this plan assumes, write it yourself in TSL or WGSL. Don't downgrade the visual target without writing it down.
- Commit at least once per phase. Keep binary files small (JPG screenshots, at most about 300 KB each).

## Changelog

Changes after the Phase 0-1 handoff, as decided by the owner:

- §5.1: spatial chunks are 12 m × 24 m × 12 m instead of ~8 m cubes (draw calls on tile GPUs).
- §5.4: three-layer AO design (coarse 3D volume, per-module-variant AO, GTAO) and a single AO abstraction for
  materials from Phase 2 on.
- §5.5: clustered lighting via r187's ClusteredLighting with every light live; the light pool is a fallback only.
- §8: review protocol (seed/view/frame budget, one High shot per round, reviewers render a clean HEAD export).
- §10: determinism rule (allowed Math members, dmath for everything else, enforced by test:gen) and the rule to
  check the pinned three version's shipped addons before planning or implementing.
- Accepted without a PLAN text change: planar reflection for the courtyard flood water (SSR for other wet ground).
  Reversed-Z depth is on again (Phase 1.5 fixed the reflector for reversed depth), so the fallback rule "no thin
  offset geometry for decals" is not needed.

After the Phase 1.5-2 audit (owner decisions D1-D9):

- D1 (§5.4): box mapping with triplanar only on oblique surfaces, accepted.
- D2 (§5.4): GTAO on the lit result at 65 % with a per-material weight, accepted (artistic choice for the night scene).
- D3 (§5.5): the 0.35 direct-light roughness floor stays until Phase 4, which adds area/line-light specular
  (representative point or LTC) and then removes it.
- D4 (§4): material resolution 1024 px at Medium/High; Photo 2048 px, baked on entering photo mode (Phase 7).
- D5 (§5.1): one load target replaces the 3 s bake criterion: page load to first frame ≤ 15 s on an M1 at Medium;
  the headless equivalent is measured and reported every phase.
- D6 (§8): review renders at 960×540, final shots at 1280×720; shared render sets and combined rounds accepted with
  separately logged reports.
- D7 (§5.1, §5.2): the generator owns the facade layout (cell grid with sign reservations, windows + state, modules,
  wall); the shader reads per-cell data; irregular grids; real window geometry within ~20 m of the route.
- D8 (§5.4): POM always on at Photo; at High decided from per-pass GPU numbers and an A/B shot pair. Applied at
  the Phase 2 close: off at High (no visible difference in the A/B pair), pending the owner's per-pass check.
- D9 (§4): performance budgets from Phase 3 on (Medium 60 Hz without drops in entry/market, High ≥ 30 fps in
  courtyard without dynamic resolution); TAAU stays in Phase 8.
