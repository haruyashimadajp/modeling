# PROGRESS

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

### Acceptance

- "A test scene screenshot is produced from the container": done (WebGPU backend and WebGL2 fallback both render).

## Decisions

- Headless path is real WebGPU (SwiftShader Vulkan) rather than the WebGL2 fallback, so compute and storage
  buffers can be exercised in the container. WebGL2 fallback is still kept working for Low.
- No MSAA: TRAA does anti-aliasing (MSAA multiplies tile memory on Apple GPUs).
- Tone mapping: AgX (renderer output transform at the end of the RenderPipeline).

## Deviations

(none yet)

## Review

(see per-phase sections)

## Known issues

(none yet)
