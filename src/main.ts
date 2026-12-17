import * as THREE from 'three/webgpu';
import { readParams } from './core/params';
import { PRESETS } from './core/presets';
import { createRenderer, applyPixelRatio, TONE_MAPPINGS } from './core/renderer';
import { StatsOverlay } from './core/stats';
import { createPostPipeline, postOptionsFromPreset } from './post/pipeline';
import { buildTestScene } from './core/testScene';
import { buildTextureScene } from './core/textureScene';
import { bakeMaterialTextures, LAYER_COUNT, type MaterialTextures } from './materials/textures';
import { uniform } from 'three/tsl';
import { useAOVolume } from './materials/ao';
import { setProgress, finishLoading, failLoading } from './ui/loading';
import { Clock } from './core/loop';
import { LANDMARKS } from './core/params';
import { generateInWorker } from './gen/client';
import type { CityData, Viewpoint } from './gen/types';
import { buildCityScene } from './world/city';
import { createSky, createSkyEnvironment, FOG } from './lighting/sky';
import { LightPool } from './lighting/lightPool';
import { ClusteredCityLights } from './lighting/clustered';
import { CollisionWorld } from './player/collision';
import { PlayerController } from './player/controller';
import { Input } from './player/input';
import { createDebugPanel } from './ui/debugPanel';
import type { PostPipeline } from './post/pipeline';

interface Content {
  lightCount: number;
  setPom?: (on: boolean) => void;
  setPlanar?: (on: boolean) => void;
  lightsInView?: () => number;
  update(time: number, dt: number): void;
}

async function buildCity(
  params: ReturnType<typeof readParams>,
  preset: import('./core/presets').Preset,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  canvas: HTMLCanvasElement,
  post: () => PostPipeline,
  renderer: THREE.WebGPURenderer,
): Promise<Content & { city: CityData; bakeMs?: number; bakeWaitMs?: number }> {
  const t0 = performance.now();
  // Procedural material arrays (compute; WebGPU only), baked on the GPU while the worker generates the city.
  const bake = params.webgl
    ? Promise.resolve(null)
    : bakeMaterialTextures(renderer, preset.materialRes, Number(new URLSearchParams(location.search).get('aniso') ?? 8));
  const city = await generateInWorker({ seed: params.seed, backdropDensity: preset.backdropDensity, ao: params.webgl }, (f, label) =>
    setProgress(0.05 + f * 0.85, `generating: ${label}`),
  );
  const tGen = performance.now();
  setProgress(0.92, 'building scene');
  console.info(`city seed ${city.seed} hash ${city.hash} generated in ${(tGen - t0).toFixed(0)} ms`, city.stats);
  if (city.routeIssues.length) console.warn('route issues', city.routeIssues);
  const tex: MaterialTextures | null = await bake;
  /** Load time the bake adds on top of generation (it overlaps the worker). */
  const bakeWaitMs = Math.round(performance.now() - tGen);
  if (tex) console.info(`material bake ${tex.bakeMs} ms at ${tex.size}px x ${LAYER_COUNT} layers (waited ${bakeWaitMs} ms after generation)`);
  // AO layer (a): materials read occlusion / rain exposure from the baked volume (through src/materials/ao.ts).
  if (city.aoVolume && !params.webgl) useAOVolume(city.aoVolume);
  const simTime = uniform(0);
  const cs = buildCityScene(city, preset.planarReflection, tex, simTime, preset.pomSteps, new URLSearchParams(location.search).get('debugweather') === '1');
  scene.add(cs.group);
  scene.add(createSky());
  if (!params.webgl) {
    scene.environment = createSkyEnvironment(renderer);
    scene.environmentIntensity = 0.7; // cooler, lower fill so neon washes carry the contrast (Phase 1.5 review r2)
  }
  const fog = new THREE.FogExp2(FOG, 0.0045);
  scene.fog = fog;
  // Ambient: low overcast lit by city glow above (dim blue-mauve), blue-black bounce from below. The baked
  // AO x sky-visibility term (surf.y) takes it away in alleys and gaps, so light comes in pools from lamps.
  // With the sky environment map (WebGPU) the hemisphere only adds the blue-black ground bounce and a little fill.
  scene.add(new THREE.HemisphereLight(new THREE.Color(0.07, 0.075, 0.13), new THREE.Color(0.006, 0.01, 0.024), params.webgl ? 0.95 : 0.45));
  const clustered = preset.lighting === 'clustered' && !params.webgl;
  const pool = clustered ? null : new LightPool(city.lights, preset.maxLights, scene, 1);
  const cl = clustered ? new ClusteredCityLights(city.lights, scene, 1, Math.max(0, city.heroLights.length - 1)) : null;
  city.heroLights.forEach((h, i) => {
    const sp = new THREE.SpotLight(new THREE.Color(...h.color), h.intensity, h.distance, h.angle, h.penumbra, 2);
    sp.position.set(h.pos.x, h.pos.y, h.pos.z);
    sp.target.position.set(h.target.x, h.target.y, h.target.z);
    // Shadow budget: only the first hero light casts.
    sp.castShadow = preset.shadowMapSize > 0 && i === 0;
    sp.shadow.mapSize.set(preset.shadowMapSize, preset.shadowMapSize);
    sp.shadow.bias = -0.0004;
    sp.shadow.normalBias = 0.02;
    // Static scene: render the shadow map once (otherwise it re-renders for the reflector camera too).
    sp.shadow.autoUpdate = false;
    // Otherwise the shadow camera copies the layers of whichever camera triggers it first (possibly the
    // reflector's layer-0-only camera), and layer-1 chunks would never cast.
    sp.shadow.camera.layers.enableAll();
    sp.shadow.needsUpdate = true;
    scene.add(sp, sp.target);
  });
  // Reflection budget: the planar reflector's virtual camera only sees layer 0. Chunks far from the
  // courtyard and the backdrop go to layer 1 (main camera sees 0 and 1), so the mirror pass skips them.
  camera.layers.enable(1);
  const ct = city.layout.courtyard.rect;
  const ccx = (ct.x0 + ct.x1) / 2;
  const ccz = (ct.z0 + ct.z1) / 2;
  cs.group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || o.name === 'water' || o.name === 'sky') return;
    const bs = m.geometry.boundingSphere;
    const far = o.name === 'backdrop' || !bs || Math.hypot(bs.center.x - ccx, bs.center.z - ccz) - bs.radius > 30;
    if (far) o.layers.set(1);
  });

  const world = new CollisionWorld(city.collider);
  const player = new PlayerController(world);
  const vpByName = new Map<string, Viewpoint>(city.viewpoints.map((v) => [v.name, v]));
  const eyeV = new THREE.Vector3();
  /** Shot mode places the camera exactly at the viewpoint; walk mode drops the player on the ground below it. */
  let fixedCam: Viewpoint | null = null;
  const goTo = (vp: Viewpoint) => {
    player.teleport(vp.stand.x, vp.stand.y, vp.stand.z);
    player.yaw = vp.yaw;
    player.pitch = vp.pitch;
    camera.fov = vp.fov;
    camera.updateProjectionMatrix();
  };
  let start = vpByName.get(params.view ?? 'entry')!;
  // Debug framing: ?fwd=m moves the viewpoint along its view direction (close-ups of materials / windows),
  // ?cam=x,y,z,yawDeg,pitchDeg[,fov] replaces it.
  {
    const q = new URLSearchParams(location.search);
    const fwd = Number(q.get('fwd') ?? 0);
    const cam = (q.get('cam') ?? '').split(',').map(Number);
    if (cam.length >= 5 && cam.every(Number.isFinite)) {
      const [x, y, z, yd, pd, fov] = cam;
      start = { ...start, pos: { x, y, z }, stand: { x, y: y - 1.65, z }, yaw: (yd * Math.PI) / 180, pitch: (pd * Math.PI) / 180, fov: fov || start.fov };
    } else if (fwd) {
      const d = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(start.pitch, start.yaw, 0, 'YXZ')).multiplyScalar(fwd);
      const pos = { x: start.pos.x + d.x, y: start.pos.y + d.y, z: start.pos.z + d.z };
      start = { ...start, pos, stand: { x: pos.x, y: pos.y - 1.65, z: pos.z } };
    }
  }
  goTo(start);
  if (params.shot) fixedCam = start;

  let input: Input | null = null;
  if (!params.shot) {
    input = new Input(canvas);
    const hint = document.createElement('div');
    hint.id = 'hint';
    hint.textContent = 'click to walk · WASD / Shift / Space · 1-7 landmarks · F fly · H head bob';
    document.body.appendChild(hint);
    input.onKey = (code) => {
      const n = Number(code.replace('Digit', ''));
      if (code.startsWith('Digit') && n >= 1 && n <= LANDMARKS.length) goTo(vpByName.get(LANDMARKS[n - 1])!);
      if (code === 'KeyF') player.fly = !player.fly;
      if (code === 'KeyH') player.headBob = !player.headBob;
    };
  }
  if (params.debug && !params.shot) {
    createDebugPanel({
      seed: params.seed,
      exposure: preset.exposure,
      fog: fog.density,
      goTo: (v) => goTo(vpByName.get(v)!),
      setExposure: (v) => post().setExposure(v),
      setFog: (v) => (fog.density = v),
      player,
    });
  }
  const sens = 0.0022;
  return {
    city,
    lightCount: pool ? pool.lights.length : cl!.lights.length,
    lightsInView: () => (cl ? cl.countInView(camera) : pool!.lights.length),
    bakeMs: tex?.bakeMs,
    bakeWaitMs: tex ? bakeWaitMs : undefined,
    setPom: (on: boolean) => cs.setPom(on),
    setPlanar: (on: boolean) => cs.setPlanar(on),
    update(time: number, dt: number) {
      simTime.value = time;
      if (fixedCam) {
        camera.position.set(fixedCam.pos.x, fixedCam.pos.y, fixedCam.pos.z);
        camera.rotation.set(fixedCam.pitch, fixedCam.yaw, 0, 'YXZ');
      } else {
        if (input) {
          const [dx, dy] = input.look();
          player.yaw -= dx * sens;
          player.pitch = Math.max(-1.5, Math.min(1.5, player.pitch - dy * sens));
          player.update(dt, input.intent());
        }
        player.eye(eyeV);
        camera.position.copy(eyeV);
        camera.rotation.set(player.pitch, player.yaw, 0, 'YXZ');
      }
      pool?.update(camera, dt);
      cs.update(camera);
    },
  };
}

declare global {
  interface Window {
    __shot?: { ready: boolean; error?: string; info?: Record<string, unknown> };
  }
}

function reportError(msg: string): void {
  console.error(msg);
  failLoading(msg);
  if (window.__shot && !window.__shot.error) window.__shot.error = msg;
}

window.addEventListener('error', (e) => reportError(`error: ${e.message}`));
window.addEventListener('unhandledrejection', (e) => reportError(`unhandled rejection: ${String(e.reason)}`));

async function main(): Promise<void> {
  const params = readParams();
  const base = PRESETS[params.preset];
  const preset = {
    ...base,
    taa: params.overrides.taa ?? base.taa,
    bloom: params.overrides.bloom ?? base.bloom,
    planarReflection: params.overrides.refl ?? base.planarReflection,
    lighting: params.overrides.lights ?? base.lighting,
    ssr: params.overrides.ssr ?? base.ssr,
    gtao: params.overrides.gtao ?? base.gtao,
    pomSteps: params.overrides.pom ?? base.pomSteps,
  };
  if (params.shot) document.body.classList.add('shot');
  if (params.debug) document.body.classList.add('debug');
  window.__shot = { ready: false };

  const container = document.getElementById('app')!;
  setProgress(0.02, 'starting renderer');
  const { renderer, backend } = await createRenderer(params, preset, container);
  const defaultLost = renderer.onDeviceLost.bind(renderer);
  renderer.onDeviceLost = (info: { message: string }) => {
    defaultLost(info as never);
    reportError(`device lost: ${info.message}`);
  };

  const scene = new THREE.Scene();
  // far 1200: backdrop reaches ~520 m, sky dome radius 950 (tighter far = better cluster depth slices).
  const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.1, 1200);
  let content: Content;
  // eslint-disable-next-line prefer-const
  let post: PostPipeline;
  let info: Record<string, unknown> = {};
  if (params.scene === 'test') {
    const t = buildTestScene(scene, camera);
    content = { lightCount: t.lightCount, update: (time) => t.update(time) };
  } else if (params.scene === 'textures') {
    const tex = await bakeMaterialTextures(renderer, preset.materialRes, Number(new URLSearchParams(location.search).get('aniso') ?? 8));
    console.info(`material bake ${tex.bakeMs} ms at ${tex.size}px`);
    info = { bakeMs: tex.bakeMs };
    buildTextureScene(scene, camera, tex);
    content = { lightCount: 0, update: () => undefined };
  } else {
    const c = await buildCity(params, preset, scene, camera, renderer.domElement, () => post, renderer);
    content = c;
    info = { seed: c.city.seed, hash: c.city.hash, aoHash: c.city.aoHash, view: params.view ?? 'entry', bakeMs: c.bakeMs, bakeWaitMs: c.bakeWaitMs, ...c.city.stats };
  }

  // eslint-disable-next-line prefer-const
  post = createPostPipeline(renderer, scene, camera, postOptionsFromPreset(preset, TONE_MAPPINGS[params.tm]));
  const stats = params.debug ? new StatsOverlay(renderer, backend, preset.name) : null;
  // A/B keys (?debug=1): toggle one effect at a time and read its cost in the overlay's per-pass GPU breakdown.
  //   P POM   R SSR   G GTAO   M planar (mirror) reflection. Each key flips that effect; the overlay lists what is off.
  //   (Digits 1-7 stay the landmark teleports.)
  if (stats) {
    const ab = { pom: true, ssr: true, gtao: true, planar: true };
    const base = { ssr: post.options.ssr, gtao: post.options.gtao };
    const show = () => {
      const off = Object.entries(ab).filter(([, v]) => !v).map(([k]) => k);
      stats.extra.ab = off.length ? 'OFF: ' + off.join(' ') : 'all on (P POM, R SSR, G GTAO, M planar)';
    };
    show();
    window.addEventListener('keydown', (e) => {
      const c = content;
      if (e.code === 'KeyP' && c.setPom) { ab.pom = !ab.pom; c.setPom(ab.pom); }
      else if (e.code === 'KeyR') { ab.ssr = !ab.ssr; post.rebuild({ ssr: ab.ssr ? base.ssr : 0 }); }
      else if (e.code === 'KeyG') { ab.gtao = !ab.gtao; post.rebuild({ gtao: ab.gtao ? base.gtao : 0 }); }
      else if (e.code === 'KeyM' && c.setPlanar) { ab.planar = !ab.planar; c.setPlanar(ab.planar); }
      else return;
      stats.resetPasses();
      show();
    });
  }

  const onResize = () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    applyPixelRatio(renderer, preset, params.scale);
    renderer.setSize(window.innerWidth, window.innerHeight);
    post.resize();
  };
  let resizeQueued = false;
  window.addEventListener('resize', () => {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => {
      resizeQueued = false;
      onResize();
    });
  });
  // DPR changes (window moved to another display) do not fire resize everywhere.
  const watchDpr = () =>
    matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener(
      'change',
      () => {
        onResize();
        watchDpr();
      },
      { once: true },
    );
  watchDpr();

  // Explicit pipeline compile of the real scene pass (MRT targets), measured.
  const tCompile = performance.now();
  await post.compile();
  const compileMs = Math.round(performance.now() - tCompile);
  finishLoading();
  const timing = { t0: 0, first: 0, mid: 0, avg: 0, load: 0 };
  const clock = new Clock(params.shot && !params.motion, params.time, params.shot && params.motion ? 1 / 30 : 0);
  renderer.setAnimationLoop(() => {
    try {
      clock.tick();
      // Headless timing: first frame (pipeline/shader compile) and the average of the second half of the shot.
      const now = performance.now();
      if (clock.frame === 1) timing.t0 = now;
      if (clock.frame === 2) {
        timing.first = now - timing.t0;
        // D5 load target: page navigation start to the first rendered frame (generation, AO volume, material bake,
        // shader compile and the first frame's pipeline builds), <= 15 s on an M1 at Medium.
        timing.load = now;
        console.info(`load to first frame ${Math.round(now)} ms (D5 target <= 15000 ms at Medium on M1)`);
      }
      if (clock.frame === Math.ceil(params.frames / 2)) timing.mid = now;
      if (clock.frame === params.frames) timing.avg = (now - timing.mid) / Math.max(1, params.frames - Math.ceil(params.frames / 2));
      content.update(clock.time, clock.dt);
      post.render();
      stats?.frame(clock.frameMs, content.lightCount);
      if (stats && info.hash) stats.extra.seed = `${info.seed} (${info.hash})`;
      if (params.shot && clock.frame === params.frames && window.__shot && !window.__shot.ready) {
        // Stop rendering so every capture of this page sees the same frame, and wait for the GPU to finish
        // (a GPU stall then surfaces as a timeout here instead of a hung screenshot).
        renderer.setAnimationLoop(null);
        const shotInfo = {
          backend, preset: preset.name, frames: clock.frame, hash: info.hash, aoHash: info.aoHash, genMs: info.ms_total, bakeMs: info.bakeMs, bakeWaitMs: info.bakeWaitMs,
          tris: renderer.info.render.triangles, draws: renderer.info.render.drawCalls,
          lighting: params.webgl ? 'pool' : preset.lighting, lights: content.lightCount, lightsInView: content.lightsInView?.(),
          compileMs, firstFrameMs: Math.round(timing.first), loadMs: Math.round(timing.load), frameMs: Math.round(timing.avg),
        };
        const device = (renderer.backend as unknown as { device?: GPUDevice }).device;
        const idle = device ? device.queue.onSubmittedWorkDone() : Promise.resolve();
        const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error('GPU did not go idle within 180 s')), 180000));
        Promise.race([idle, timeout])
          .then(() => {
            window.__shot!.ready = true;
            window.__shot!.info = shotInfo;
          })
          .catch((e: unknown) => reportError(String(e)));
      }
    } catch (err) {
      renderer.setAnimationLoop(null);
      reportError(err instanceof Error ? err.message : String(err));
    }
  });
}

main().catch((err: unknown) => reportError(err instanceof Error ? err.message : String(err)));
