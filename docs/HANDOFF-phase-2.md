# Handoff: Phases 1.5 and 2 → planning

For the planning session: what was built, how it differs from PLAN.md, what later phases have to plan around, and
which decisions need the owner. `PROGRESS.md` has the details and the per-round review logs; this file is the
summary.

Branch `ccr-10568e85-q1jczq`. three.js is pinned at 0.187.0. Commit at the time of writing: see the git log (the
last commit is the doc update itself).

## 1. Status

- **Phase 1.5**: done; closed after three review rounds (the third shared with Phase 2 round 1).
- **Phase 2**: done; three review rounds (fresh engineer + art pair each round, art on a clean-export render set).
  Round 3 had no critical findings; its two art majors (window-less sill washes, blank shop side walls) and the
  engineering major (the "geometric" normal was the shading normal) were fixed and checked with re-renders.
  Remaining minors are in PROGRESS.md under Known issues.
- **Acceptance (Phase 2)**:
  1. Wet, weathered materials in all seven views at Low: **partial**. Material identity and wetness read
     everywhere; weathering is still weak on the rooftop floor, shutters, market stalls and stair core.
  2. Lit windows read as rooms: **pass**.
  3. No visible texture repetition at 5-30 m: **pass**.
  4. Load-time bake ≤ 3 s headless: **pass with the overlap** (0.05-0.06 s Low / 1.26-1.38 s High after
     generation; see section 3).
- Final shots: `docs/shots/phase-2/*.jpg` (seed 1, Low, 64 frames, commit 4be4d14 code).

Everything was verified only on software WebGPU (SwiftShader) in a 4-core container, mostly at the Low preset,
with High rendered once per review round. **No performance number has been measured on real hardware.**

## 2. Phase 1.5 results (owner decisions applied)

- **Clustered lighting works and is the default.** r187's `ClusteredLighting` shades every generated light: 286
  on seed 1 after the review light passes (280 on seed 2, 217 on seed 3). It handles the planar reflector's nested
  render; the shadow-casting floodlight stays on the normal path. Spike numbers (software rendering, relative only,
  145 lights at the time): Low compile 175 ms vs 330 ms for the 24-light pool, frame time about equal; High compile
  167 ms vs 978 ms for the 64-light pool, frame time 2.9 s vs 5.7 s. Capacity is 512 lights at 128 per cluster.
  The tile size scales with resolution, so light-index memory stays around 11 MB. A CPU simulation of the cluster
  assignment gives peaks of 55-77 lights per cluster at 720p. The pool remains as `?lights=pool` and on WebGL2.
- **Reversed-Z is back on.** The cause was r187's ReflectorNode oblique clip, which assumes standard depth.
  `src/world/ReflectorNodeRZ.js` is a vendored copy with the clip rewritten (checked numerically: 200k visible
  points all inside NDC [0,1]). Re-check it when three is upgraded. Fallback rule "no thin offset geometry" not
  needed.
- **Determinism**: `dhypot` added; `test:gen` runs an AST checker over src/gen (allowed Math members only, no
  `**`, no aliasing or computed access, no eval/Function, external imports on an allow-list) on every run.
- **Light pass** (review): neon signs emit several points 0.5-0.6 m off the wall, so the walls take their colour;
  the flood water is an unlit mirror (no hidden-light glints); collapse lamps and floodlights were re-balanced.
- **Direct-light roughness floor (0.35)** in the uber material: the point lights stand in for area sources, and
  without the floor every hidden light made a sourceless pinpoint on glass and puddles. Mirror detail comes from
  SSR, the planar reflector and the env map, which keep the real roughness. Phase 4 can replace this with proper
  sphere/line-light lobes if signs need sharp highlights.

## 3. Phase 2: what exists

- Compute-baked texture arrays: 11 procedural layers (512 px Low, 1024 Medium/High/Photo), albedo+roughness and
  normal+height+cavity, mipmapped. `?scene=textures` shows them.
- Uber material: one material, per-vertex material ID → uniform table. Box mapping on axis-aligned faces, triplanar
  blend on oblique surfaces only (deviation, see 4.1). Anti-repetition: a grid-aligned shifted second sample picked
  by a macro mask; aperiodic puddle layout.
- Weathering: grime (AO, wall bases, storey lines), a soot band below slab edges, rain streaks (8-30 cm, widening)
  from slab-edge drip points and window-sill ends, tall water stains, per-bay paint fade, rust, per-face metal
  paint, moss in dead zones and on open roofs, roof tide-marks, puddle silt rings, weathered roller shutters
  (`?debugweather=1` shows the masks). Wetness from sky visibility, puddles with sparse rain ripples (shared with
  the flood, where they wobble the planar reflection), POM at High (8 steps) / Photo (16).
- Interior mapping on every facade window: rooms with a lamp model, curtains/blinds, silhouettes, fluorescent
  tubes, lit fraction by zone, broken / boarded / shuttered states. Ground-floor shops come in three kinds:
  shelving store, drinks shop (lit coolers), noodle bar (lit menu board).
- SSR (r187 SSRNode) for wet ground and glass, driven by a reflectivity MRT from the material; planar reflector on
  the flood.
- AO: (a) 3D AO + sky volume baked in the worker; (b) `surf.y` vertex channel multiplied in (Phase 3 modules write
  it); (c) GTAO at half resolution from the scene pass's depth/normal MRT, applied in post. Layers (a)/(b) are read
  through `src/materials/ao.ts`; (c) is screen space by nature.
- **Measured bake times** (headless, software WebGPU, seed 1, final commit 4be4d14, 3 runs Low / 2 High, idle
  machine): material bake 2.06-2.31 s at Low and 3.40-3.49 s at High. It runs on the GPU while the worker
  generates (generation 1.1-1.4 s), so it adds **0.05-0.06 s (Low) / 1.26-1.38 s (High)** to load time after
  generation (acceptance: ≤ 3 s). The AO volume adds 1.0-1.4 s inside generation (earlier measurement). If the AO
  volume is counted as load-time baking too, Low adds ~1.1-1.5 s and High ~2.3-2.8 s; standalone (no overlap) the
  High material bake alone (3.4-3.5 s) is over budget. So the acceptance holds only with the overlap, and real-GPU
  numbers will differ.

## 4. Deviations from PLAN.md (need acknowledgement)

1. **Box mapping instead of full triplanar.** Almost all city faces are axis-aligned, where a 3-way blend costs 3x
   the samples for no visible gain. Oblique fragments (rubble, tilted slabs, soffits) do get the true triplanar
   blend, inside a branch.
2. **GTAO is applied to the lit result in post (65 %, per-pixel weight from the material: 0 on emitters and
   non-uber surfaces), not to indirect light inside the material.** At night almost all light is direct from local
   emitters, so physically correct indirect-only AO was invisible (mean change < 0.4/255). It reads the scene pass's
   own depth + normal MRT (shared with SSR) at half resolution, so it adds no geometry pass.
3. **Direct-light roughness floor** (section 2). A deliberate non-physical choice.
4. **AO layer (b)** exists only as the hook (`surf.y`, multiplied into the volume). Per-variant baking belongs with
   the Phase 3 module library; instanced modules will need an instance attribute feeding the same function.
5. **POM applies to every material with a meaningful normal map** (not only ground/brick/tile), with a relief per
   material (rubble 7 cm, paving 1.5 cm, corrugated 2.5 cm, mosaic 4 mm, else 2 cm), faded out past 12 m.
6. **Vertex AO bake** now runs only for the WebGL2 fallback; the WebGPU path uses the volume.
7. **Review renders are shared**: software WebGPU needs ~13 min per 64-frame view, so the protocol renders are
   produced once from a clean export and both reviewers judge the same images (re-rendering extras if needed).
   From Phase 2 on, one reviewer pair covered both the final Phase 1.5 round and Phase 2 round 1 on the same
   commit (separate reports).

## 5. Risks and open questions for upcoming phases

1. **Shader cost on real GPUs is unknown.** The uber fragment shader has 15 texture fetches at Low (base + anti-
   repetition 4, triplanar 6 in a branch, macro 1, puddles 2, AO volume 1, shadow compare 1) + the clustered light
   loop (up to ~60 lights per cluster) + interior mapping in a branch; POM adds 8 (High) / 16 (Photo) taps. It is
   the first thing to measure on the Mac (`?debug=1`, compare `?gtao=0`, `?ssr=0`, `?pom=0`).
   **Shader-structure rule for later phases:** TSL's `select()` compiles to if/else and an `If` body regenerates
   any heavy node it references; before the Phase 2 fix the shader had 168-340 fetches in code and every material
   output recomputed the texture chain. Use `pick()` (uber.ts) for selects with heavy operands, keep If bodies
   cheap, and check `renderer.debug.getShaderAsync()` after material changes.
2. **Light count grows in Phase 4** (signage). Capacity is 512; ClusteredLighting truncates silently above that
   (we warn). 128 per cluster is the other ceiling.
3. **Facade ownership (Phase 3)**: windows are procedural in the material (from `fac` bay/floor coordinates), signs
   are geometry. Phase 3 facade modules (frames, cages, AC units) must line up with the material's bay grid
   (~1.2 m bays, 3 m floors) or replace the procedural windows; plan which.
4. **Interior mapping is procedural per material**; if Phase 3 adds real window geometry, the room shader should
   move to a glass material on those modules.
5. **Headless review cost**: a protocol render set takes ~45 min on an idle machine and up to ~2 h when anything
   else runs (renders, tests, a reviewer running test:gen). Budget review rounds accordingly.
6. **ClusteredLighting tile size** is chosen at start-up from the internal resolution; a large window resize keeps
   the old size until reload.

## 6. Owner checks on a real Mac

`npm install`, `npm run dev`, then:

- `http://localhost:5173/?preset=medium&seed=1&view=entry&debug=1`: fps, GPU ms, draw calls with everything on.
  Then add `&gtao=0`, `&ssr=0` to see what each costs.
- `http://localhost:5173/?preset=high&seed=1&view=courtyard&debug=1`: High with POM, GTAO, SSR 0.75.
  Add `&pom=0` to see POM's cost.
- `http://localhost:5173/?preset=medium&seed=1&view=market`: materials at walking distance (walk with WASD after
  clicking): wet paving, puddles with ripples, interior-mapped windows.
- `http://localhost:5173/?preset=medium&seed=1&scene=textures`: the baked layers.
- Load time: the stats overlay / console reports `generated in … ms` and `material bake … ms (waited … ms after
  generation)`.

## 7. Decisions requested

1. **Box mapping instead of full triplanar** (deviation 1): accept, or ask for full triplanar everywhere (3x the
   base/detail samples).
2. **GTAO on the lit result** (deviation 2) instead of indirect-only AO: accept as the night-scene rule, or keep it
   physically correct and accept that it is invisible.
3. **Direct-light roughness floor 0.35** (deviation 3): accept, or replace with real area lights later (Phase 4).
4. **Photo material resolution**: 1024 px now; 2048 px would hold ~490 MB of texture arrays. Decide in Phase 7.
5. **Load budget accounting**: does the AO volume bake count toward "bake adds ≤ 3 s"? With it, High is ~2.3-2.8 s
   on software WebGPU and only fits because the material bake overlaps generation. Measure on the Mac first.
6. **Facade ownership in Phase 3**: Phase 3 modules either align to the material's procedural bay grid (~1.2 m
   bays, 3 m floors) or replace the procedural windows with geometry plus a glass/room material (risk 3/4).
7. **Shared review renders and combined rounds** (deviation 7): keep for later phases?
8. **POM**: keep at High/Photo, or drop it if the Mac check shows it costs more than it shows (it was
   imperceptible in every software review render).

## 8. Where things are

- Materials: `src/materials/textures.ts` (bake), `uber.ts` (material, lighting model), `rain.ts` (ripples), `ao.ts` (AO abstraction),
  `blockout.ts` (WebGL2 fallback palette). AO volume: `src/gen/aovolume.ts`. Post: `src/post/pipeline.ts` (SSR,
  GTAO, TRAA, bloom, tone mapping). Lights: `src/lighting/clustered.ts`.
- URL overrides: `?lights=pool`, `?gtao=0`, `?ssr=0`, `?pom=N`, `?refl=0`, `?debugao=1`, `?debugweather=1`, `?fwd=m` (move the
  viewpoint forward), `?cam=x,y,z,yawDeg,pitchDeg[,fov]`, `?scene=textures`.
- Shots: `docs/shots/phase-2/*.jpg` (seed 1, Low, 64 frames).
