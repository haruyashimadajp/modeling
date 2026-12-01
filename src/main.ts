import * as THREE from 'three/webgpu';
import { readParams } from './core/params';
import { PRESETS } from './core/presets';
import { createRenderer, applyPixelRatio, TONE_MAPPINGS } from './core/renderer';
import { StatsOverlay } from './core/stats';
import { createPostPipeline, postOptionsFromPreset } from './post/pipeline';
import { buildTestScene } from './core/testScene';
import { setProgress, finishLoading, failLoading } from './ui/loading';
import { Clock } from './core/loop';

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
  const preset = PRESETS[params.preset];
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
  const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 2000);
  if (params.scene !== 'test') {
    throw new Error('city not implemented yet (use ?scene=test)');
  }
  const content = buildTestScene(scene, camera);

  const post = createPostPipeline(renderer, scene, camera, postOptionsFromPreset(preset, TONE_MAPPINGS[params.tm]));
  const stats = params.debug ? new StatsOverlay(renderer, backend, preset.name) : null;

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

  finishLoading();
  const clock = new Clock(params.shot && !params.motion, params.time, params.shot && params.motion ? 1 / 30 : 0);
  renderer.setAnimationLoop(() => {
    try {
      clock.tick();
      content.update(clock.time);
      post.render();
      stats?.frame(clock.frameMs, content.lightCount);
      if (params.shot && clock.frame >= params.frames && window.__shot && !window.__shot.ready) {
        // Stop rendering so every capture of this page sees the same frame.
        renderer.setAnimationLoop(null);
        window.__shot.ready = true;
        window.__shot.info = { backend, preset: preset.name, frames: clock.frame };
      }
    } catch (err) {
      renderer.setAnimationLoop(null);
      reportError(err instanceof Error ? err.message : String(err));
    }
  });
}

main().catch((err: unknown) => reportError(err instanceof Error ? err.message : String(err)));
