# Continuing Phase 2 in a new session

For a new implementation session taking over from where the previous one stopped. It covers what is done, what is
still open, how to run the review loop, and the traps the previous session hit. `PROGRESS.md` has the full review
logs; `docs/HANDOFF-phase-2.md` is the (draft) report for the planning session; `PLAN.md` is the spec.

Branch: `ccr-10568e85-q1jczq` (push only there; no PRs unless the owner asks). three.js is pinned at 0.187.0.
State at the time of writing: last commit before this file `244d9df`; working tree clean, everything pushed.

## 1. Where things stand

- **Phase 1.5** (determinism, clustered lighting, reversed-Z, docs): done; three review rounds closed it
  (`PROGRESS.md`, "Phase 1.5" and "Review round 3 (Phase 1.5, final) and Phase 2 review round 1").
- **Phase 2** (materials, weathering, wetness, POM, interior mapping, SSR + planar flood, three-layer AO): built.
  - Review round 1 (engineer + art): done, all critical/major findings fixed (commits `83d883c`, `ce166bc`).
  - Review round 2, **engineer**: done, both majors and most minors fixed (`59ca64e`, `6ef85cb`), logged in
    `PROGRESS.md` "Phase 2 review round 2".
  - Review round 2, **art**: **not done.** The reviewer was started on renders of `ce166bc` and was cut off by a
    usage limit before reporting. Nothing from it exists. Redo it (section 3).
  - Bake times and light counts were re-measured on the round-2 code (`PROGRESS.md` "Measured").
- Acceptance status for Phase 2 has **not** been written into `PROGRESS.md` yet, final shots have **not** been
  taken, and `docs/HANDOFF-phase-2.md` still has two placeholders (`REVIEW_STATUS_PLACEHOLDER`,
  `DECISIONS_PLACEHOLDER`).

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

Phase 2 acceptance (judged on the renders):
1. At Low, all seven views read as wet, weathered concrete, metal, tile and asphalt at night.
2. Lit windows read as rooms.
3. No visible texture repetition at 5-30 m.
4. Load-time baking adds ≤ 3 s on a headless run (measured: 0.07-0.08 s Low, 1.4-1.5 s High after generation;
   holds only because the bake overlaps generation, see HANDOFF).

Round-1 art verdict was: criterion 1 partial (weathering, rooftop), 2 pass, 3 pass. Round-1 fixes were checked by
the previous session on 16-frame renders only, not by a reviewer.

## 3. Next steps, in order

1. **Phase 2 review round 2, art** (round 2's engineer half is done). Make a fresh protocol render set from a clean
   export of HEAD (the `ce166bc` renders predate the round-2 engineering fixes) and start a fresh art reviewer on
   it. Give it: PLAN.md, the round-1 art findings in PROGRESS (R1-x / R2-1..R2-15 with what was done), and ask for
   fixed/partly/not fixed per finding, new findings with severity, a verdict per acceptance criterion and a
   per-view grade. Keep the reviewer read-only and tell it not to render.
2. Fix its critical/major findings (+ cheap minors), log them. If majors remain, run round 3 with a fresh pair
   (engineer + art); that is the last round. Leftovers go to "Known issues".
3. Write the Phase 2 acceptance status in `PROGRESS.md` (per criterion, honest).
4. Final shots: `node tools/shoot.mjs --preset=low --seed=1 --frames=64 --phase=2` (writes
   `docs/shots/phase-2/*.jpg`; check sizes ≤ ~300 KB). Also refresh `docs/shots` only through `--phase`.
5. Fill the HANDOFF placeholders:
   - `REVIEW_STATUS_PLACEHOLDER`: rounds run per phase, what passed, what is left (from PROGRESS).
   - `DECISIONS_PLACEHOLDER`, candidates: box mapping vs full triplanar (deviation 4.1); GTAO applied to the lit
     result at 65 % (4.2); the 0.35 direct-light roughness floor vs area-light lobes in Phase 4; Photo material
     resolution 1024 vs 2048 (~490 MB); whether the AO volume counts toward the load-time budget (and the High
     bake is over budget without overlap); facade ownership in Phase 3 (procedural windows in the material vs
     window/frame modules aligned to the ~1.2 m bay / 3 m floor grid); shared review renders and combined review
     rounds (deviation 4.7).
6. Push, then the short final report to the owner.

## 4. How to run things

- `npm install`, `npm run dev` (port 5173). `npx tsc --noEmit -p .` for types. `npm run test:gen` (8 seeds,
  determinism incl. AO-volume hash, forbidden-Math check, walk simulation; ~3 min).
- Shots: `node tools/shoot.mjs --preset=low --seed=1 --frames=16 --views=entry,courtyard --pngdir=tmp/x [--width=640
  --height=360] [--nohash] [--extra='k=v']`. PNGs land in `tmp/` (gitignored). Each prints mean luma and an info
  JSON (genMs, bakeMs, bakeWaitMs, draws, lights). Views: entry, courtyard, collapse, market, stairwell, bridge,
  rooftop. `--scene=textures` shows the baked layers.
- Timing in this container (software WebGPU, 4 cores): ~6 s per 1280x720 Low frame now; a 64-frame view ~6-8 min,
  a full protocol set (15 shots) ~1-1.5 h **if nothing else uses the CPU**. Any other render or test running at
  the same time roughly doubles it. Run the set in the background and don't render or test meanwhile.
- Clean-export render set (what the previous session used; adjust paths):

      S=<scratch>/rvN; mkdir -p $S/out
      git archive HEAD | tar -x -C $S && ln -s "$PWD/node_modules" $S/node_modules
      # $S/run.sh:
      cd "$(dirname "$0")"; export VITE_CACHE_DIR="$PWD/.vite-cache"; O=$PWD/out
      node tools/shoot.mjs --preset=low --seed=1 --frames=64 --pngdir=$O/s1 > $O/s1.log 2>&1
      node tools/shoot.mjs --preset=low --seed=2 --frames=24 --views=entry,courtyard,collapse --pngdir=$O/s2 > $O/s2.log 2>&1
      node tools/shoot.mjs --preset=low --seed=3 --frames=24 --views=entry,courtyard,collapse --pngdir=$O/s3 > $O/s3.log 2>&1
      node tools/shoot.mjs --preset=high --seed=1 --frames=24 --views=courtyard,market --pngdir=$O/high > $O/high.log 2>&1
      echo done > $O/DONE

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
