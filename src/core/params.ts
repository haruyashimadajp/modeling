// URL parameters. Everything the owner or the shoot tool can control from the address bar.

export type PresetName = 'low' | 'medium' | 'high';

export const LANDMARKS = ['entry', 'market', 'stairwell', 'courtyard', 'collapse', 'rooftop', 'bridge'] as const;
export type LandmarkName = (typeof LANDMARKS)[number];

export interface AppParams {
  preset: PresetName;
  seed: number;
  view: LandmarkName | null;
  debug: boolean;
  /** Screenshot mode: fixed simulation time, no pointer lock prompt, signals readiness on window.__shot. */
  shot: boolean;
  /** Force the WebGL2 fallback backend (Low preset only is supported there). */
  webgl: boolean;
  /** Simulation time in seconds used in shot mode (deterministic flicker/rain). */
  time: number;
  /** Frames to accumulate before a shot is considered ready (TAA convergence). */
  frames: number;
  /** Optional override of the internal resolution scale. */
  scale: number | null;
  /** 'city' (default), 'test' (Phase 0 renderer test scene) or 'textures' (baked material arrays). */
  scene: 'city' | 'test' | 'textures';
  /** Tone mapping operator: neutral (soft-toe custom, default), neutral-stock, agx, aces. */
  tm: 'neutral' | 'neutral-stock' | 'agx' | 'aces';
  /** Shot mode only: let simulation time run (to check TAA under motion). */
  motion: boolean;
  /** Debug overrides of preset features: ?taa=0, ?bloom=0, ?refl=0, ?ssr=0, ?gtao=0, ?pom=N, ?lights=pool. */
  overrides: { taa?: boolean; bloom?: boolean; refl?: number; lights?: 'pool' | 'clustered'; ssr?: boolean; gtao?: boolean; pom?: number };
}

function parseIntSafe(v: string | null, fallback: number): number {
  if (v === null) return fallback;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

export function readParams(search: string = window.location.search): AppParams {
  const q = new URLSearchParams(search);
  const presetRaw = (q.get('preset') ?? 'medium').toLowerCase();
  const preset: PresetName = presetRaw === 'low' || presetRaw === 'high' ? presetRaw : 'medium';
  const viewRaw = q.get('view');
  const view = (LANDMARKS as readonly string[]).includes(viewRaw ?? '') ? (viewRaw as LandmarkName) : null;
  const flag = (k: string) => {
    const v = q.get(k);
    return v !== null && v !== '0' && v !== 'false';
  };
  const scaleRaw = q.get('scale');
  const scale = scaleRaw !== null && Number.isFinite(Number(scaleRaw)) ? Math.min(2, Math.max(0.1, Number(scaleRaw))) : null;
  return {
    preset,
    seed: parseIntSafe(q.get('seed'), 1) >>> 0,
    view,
    debug: flag('debug'),
    shot: flag('shot'),
    webgl: flag('webgl'),
    time: q.get('time') && Number.isFinite(Number(q.get('time'))) ? Number(q.get('time')) : 12.5,
    frames: Math.max(1, parseIntSafe(q.get('frames'), 64)),
    scale,
    scene: q.get('scene') === 'test' ? 'test' : q.get('scene') === 'textures' ? 'textures' : 'city',
    tm: (['neutral-stock', 'agx', 'aces'] as const).find((t) => t === q.get('tm')) ?? 'neutral',
    motion: flag('motion'),
    overrides: {
      ...(q.has('taa') ? { taa: flag('taa') } : {}),
      ...(q.has('bloom') ? { bloom: flag('bloom') } : {}),
      ...(q.has('ssr') ? { ssr: flag('ssr') } : {}),
      ...(q.has('gtao') ? { gtao: flag('gtao') } : {}),
      ...(q.has('pom') ? { pom: Math.max(0, Math.min(32, Number(q.get('pom')) | 0)) } : {}),
      ...(q.has('refl') ? { refl: Number(q.get('refl')) || 0 } : {}),
      ...(q.get('lights') === 'pool' || q.get('lights') === 'clustered' ? { lights: q.get('lights') as 'pool' | 'clustered' } : {}),
    },
  };
}
