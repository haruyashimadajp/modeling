import * as THREE from 'three/webgpu';
import { readParams } from './core/params';
import { PRESETS } from './core/presets';
import { createRenderer, applyPixelRatio } from './core/renderer';
import { StatsOverlay } from './core/stats';
import { createPostPipeline } from './post/pipeline';
import { buildTestScene } from './core/testScene';
import { setProgress, finishLoading, failLoading } from './ui/loading';
import { Clock } from './core/loop';

declare global {
  interface Window {
    __shot?: { ready: boolean; error?: string; info?: Record<string, unknown> };
  }
}

async function main(): Promise<void> {
  const params = readParams();
  const preset = PRESETS[params.preset];
  if (params.shot) document.body.classList.add('shot');
  window.__shot = { ready: false };

  const container = document.getElementById('app')!;
  setProgress(0.02, 'starting renderer');
  const { renderer, backend } = await createRenderer(params, preset, container);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 2000);
  const lightCount = buildTestScene(scene, camera);

  const post = createPostPipeline(renderer, scene, camera, preset);
  const stats = params.debug ? new StatsOverlay(renderer, backend, preset.name) : null;

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    applyPixelRatio(renderer, preset, params.scale);
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  finishLoading();
  const clock = new Clock(params.shot, params.time);
  renderer.setAnimationLoop(() => {
    clock.tick();
    post.render();
    stats?.frame(clock.frameMs, lightCount);
    if (params.shot && clock.frame === params.frames && window.__shot) {
      window.__shot.ready = true;
      window.__shot.info = { backend, preset: preset.name };
    }
  });
}

main().catch((err: unknown) => {
  console.error(err);
  const msg = err instanceof Error ? err.message : String(err);
  failLoading(msg);
  window.__shot = { ready: false, error: msg };
});
