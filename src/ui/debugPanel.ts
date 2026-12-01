// Debug panel (?debug=1, not in shot mode): seed / view navigation, exposure, fog, fly and head bob.
// Photo-mode controls are Phase 7 (src/ui/photoPanel.ts).

import { Pane } from 'tweakpane';
import { LANDMARKS } from '../core/params';

export interface DebugHooks {
  seed: number;
  exposure: number;
  fog: number;
  goTo(view: string): void;
  setExposure(v: number): void;
  setFog(v: number): void;
  player: { fly: boolean; headBob: boolean };
}

export function createDebugPanel(h: DebugHooks): Pane {
  const pane = new Pane({ title: 'debug', expanded: true });
  const state = { seed: h.seed, exposure: h.exposure, fog: h.fog };
  pane.addBinding(state, 'seed', { step: 1, min: 0 });
  pane.addButton({ title: 'regenerate (reload with seed)' }).on('click', () => {
    const q = new URLSearchParams(window.location.search);
    q.set('seed', String(state.seed));
    window.location.search = q.toString();
  });
  const views = pane.addFolder({ title: 'viewpoints', expanded: false });
  for (const v of LANDMARKS) views.addButton({ title: v }).on('click', () => h.goTo(v));
  pane.addBinding(state, 'exposure', { min: 0.2, max: 4 }).on('change', (e) => h.setExposure(e.value));
  pane.addBinding(state, 'fog', { min: 0, max: 0.03 }).on('change', (e) => h.setFog(e.value));
  pane.addBinding(h.player, 'fly');
  pane.addBinding(h.player, 'headBob');
  return pane;
}
