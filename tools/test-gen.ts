// Generator tests (Node): determinism, landmark existence, static walkability (ray checks in the generator)
// and dynamic walkability: the real PlayerController (capsule + ground probes on the collision BVH) walks the
// route from `entry` to `rooftop` with fixed 1/30 s steps.
//   npm run test:gen [-- --seeds=1,2,3]

import { generateCity } from '../src/gen/generate';
import { CollisionWorld } from '../src/player/collision';
import { PlayerController } from '../src/player/controller';
import { LANDMARKS } from '../src/core/params';
import type { CityData } from '../src/gen/types';
import { DoubleSide, Ray, Vector3 } from 'three';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = process.argv.find((a) => a.startsWith('--seeds='));
const seeds = arg ? arg.slice(8).split(',').map(Number) : [1, 2, 3, 4, 5, 6, 7, 8];

function walk(city: CityData): { ok: boolean; msg: string; seconds: number } {
  const world = new CollisionWorld(city.collider);
  const p = new PlayerController(world);
  p.headBob = false;
  const route = city.circulation.route;
  p.teleport(route[0].x, route[0].y, route[0].z);
  const dt = 1 / 30;
  let t = 0;
  for (let i = 1; i < route.length; i++) {
    const w = route[i];
    let tw = 0;
    let best = Infinity;
    let stuckFor = 0;
    for (;;) {
      const dx = w.x - p.pos.x;
      const dz = w.z - p.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.3 && Math.abs(p.pos.y - w.y) < 0.8) break;
      p.yaw = Math.atan2(-dx, -dz);
      p.update(dt, { forward: Math.min(1, d / 0.5 + 0.2), right: 0, run: false, jump: false });
      t += dt;
      tw += dt;
      if (d < best - 0.01) {
        best = d;
        stuckFor = 0;
      } else stuckFor += dt;
      if (stuckFor > 4 || tw > 40) {
        return {
          ok: false,
          seconds: t,
          msg: `stuck before waypoint ${i} (${w.x.toFixed(2)}, ${w.y.toFixed(2)}, ${w.z.toFixed(2)}) at (${p.pos.x.toFixed(2)}, ${p.pos.y.toFixed(2)}, ${p.pos.z.toFixed(2)})`,
        };
      }
    }
  }
  const R = city.layout.towers[city.layout.rooftopId];
  const onRoof = Math.abs(p.pos.y - R.height) < 0.2 && p.pos.x > R.rect.x0 && p.pos.x < R.rect.x1 && p.pos.z > R.rect.z0 && p.pos.z < R.rect.z1;
  return { ok: onRoof, seconds: t, msg: onRoof ? `reached rooftop (y ${p.pos.y.toFixed(2)})` : `ended off the rooftop at ${p.pos.toArray().map((v) => v.toFixed(2))}` };
}

/**
 * From every elevated route point outside the stair core (catwalk, bridge, roof), run+jump in 16 directions for
 * 3 s: the lowest height reached must never be more than a storey below the start, and no kill-plane respawn.
 */
function jumpFuzz(city: CityData): string | null {
  const world = new CollisionWorld(city.collider);
  const core = city.circulation.core.rect;
  const starts = city.circulation.route.filter(
    (p) => p.y > 1 && !(p.x > core.x0 - 0.1 && p.x < core.x1 + 0.1 && p.z > core.z0 - 0.1 && p.z < core.z1 + 0.1),
  );
  for (const st of starts) {
    for (let k = 0; k < 16; k++) {
      const p = new PlayerController(world);
      p.headBob = false;
      p.teleport(st.x, st.y, st.z);
      p.yaw = (k / 16) * Math.PI * 2;
      let low = p.pos.y;
      for (let t = 0; t < 90; t++) {
        const before = p.pos.y;
        p.update(1 / 30, { forward: 1, right: 0, run: true, jump: true });
        low = Math.min(low, p.pos.y);
        if (p.pos.y > before + 5) return `respawned (kill plane) from (${st.x.toFixed(1)}, ${st.y}, ${st.z.toFixed(1)}) heading ${k}/16`;
      }
      if (low < st.y - 3.1) return `fell from (${st.x.toFixed(1)}, ${st.y}, ${st.z.toFixed(1)}) heading ${k}/16 to y ${low.toFixed(1)}`;
    }
  }
  return null;
}

/** Mean baked AO (0-255) on the up-facing deck of the route bridge: walkways must not read as trenches. */
function bridgeDeckAO(city: CityData): number {
  const b = city.circulation.walkways.find((w) => w.kind === 'bridge' && w.route)!;
  let sum = 0;
  let n = 0;
  for (const c of city.chunks) {
    for (let i = 0; i < c.position.length / 3; i++) {
      const x = c.position[i * 3], y = c.position[i * 3 + 1], z = c.position[i * 3 + 2];
      if (c.normal[i * 3 + 1] < 0.9 || Math.abs(y - b.y) > 0.01) continue;
      if (x < b.rect.x0 || x > b.rect.x1 || z < b.rect.z0 || z > b.rect.z1) continue;
      sum += c.surf[i * 4 + 1];
      n++;
    }
  }
  return n ? sum / n : 0;
}

/** Walk-mode teleport to every viewpoint must land on ground near the stand height and stay there. */
function teleports(city: CityData): string | null {
  const world = new CollisionWorld(city.collider);
  for (const v of city.viewpoints) {
    const p = new PlayerController(world);
    p.teleport(v.stand.x, v.stand.y, v.stand.z);
    for (let t = 0; t < 60; t++) p.update(1 / 30, { forward: 0, right: 0, run: false, jump: false });
    if (Math.abs(p.pos.y - v.stand.y) > 0.4 || !p.grounded) return `${v.name}: stand y ${v.stand.y.toFixed(2)} -> ${p.pos.y.toFixed(2)} grounded ${p.grounded}`;
  }
  return null;
}

/** Lit sources inside each viewpoint frustum (16:9, within 60 m; no occlusion test). */
function emissivesInView(city: CityData): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of city.viewpoints) {
    const fy = Math.tan((v.fov * Math.PI) / 360);
    const fx = fy * (16 / 9);
    const cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), cp = Math.cos(v.pitch), sp = Math.sin(v.pitch);
    let n = 0;
    for (const l of city.lights) {
      const dx = l.pos.x - v.pos.x, dy = l.pos.y - v.pos.y, dz = l.pos.z - v.pos.z;
      if (dx * dx + dy * dy + dz * dz > 60 * 60) continue;
      // camera space: rotate by -yaw around y, then -pitch around x (camera looks -z)
      const x1 = cy * dx - sy * dz;
      const z1 = sy * dx + cy * dz;
      const y2 = cp * dy + sp * z1;
      const z2 = -sp * dy + cp * z1;
      if (z2 >= -0.1) continue;
      if (Math.abs(x1 / -z2) < fx && Math.abs(y2 / -z2) < fy) n++;
    }
    out[v.name] = n;
  }
  return out;
}

/**
 * Lit sources whose mirror image in the courtyard flood lands inside the pool and inside the courtyard frame,
 * with clear lines of sight eye -> water point and water point -> source (collider raycasts).
 */
function reflectedInCourtyard(city: CityData): number {
  const bvh = new CollisionWorld(city.collider).bvh;
  const ray = new Ray();
  const clear = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, slack: number) => {
    const d = new Vector3(bx - ax, by - ay, bz - az);
    const len = d.length();
    ray.set(new Vector3(ax, ay, az), d.normalize());
    const hit = bvh.raycastFirst(ray, DoubleSide, 0, len);
    return !hit || hit.distance > len - slack;
  };
  const v = city.viewpoints.find((x) => x.name === 'courtyard')!;
  const pool = city.layout.courtyard.pool;
  const wy = city.layout.courtyard.waterY;
  const fy = Math.tan((v.fov * Math.PI) / 360);
  const fx = fy * (16 / 9);
  const cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), cp = Math.cos(v.pitch), sp = Math.sin(v.pitch);
  let n = 0;
  for (const l of city.lights) {
    const my = 2 * wy - l.pos.y; // mirrored source
    const dx = l.pos.x - v.pos.x, dy = my - v.pos.y, dz = l.pos.z - v.pos.z;
    if (dx * dx + dz * dz > 40 * 40) continue;
    const x1 = cy * dx - sy * dz;
    const z1 = sy * dx + cy * dz;
    const y2 = cp * dy + sp * z1;
    const z2 = -sp * dy + cp * z1;
    if (z2 >= -0.1 || Math.abs(x1 / -z2) > fx || Math.abs(y2 / -z2) > fy) continue;
    // where the eye->mirror ray crosses the water
    const t = (v.pos.y - wy) / (v.pos.y - my);
    const hx = v.pos.x + dx * t;
    const hz = v.pos.z + dz * t;
    if (!(hx > pool.x0 && hx < pool.x1 && hz > pool.z0 && hz < pool.z1)) continue;
    // eye -> water point, then water point -> source (the light sits ~0.1-0.6 m in front of its sign).
    if (!clear(v.pos.x, v.pos.y, v.pos.z, hx, wy + 0.01, hz, 0.05)) continue;
    if (!clear(hx, wy + 0.01, hz, l.pos.x, l.pos.y, l.pos.z, 0.7)) continue;
    n++;
  }
  return n;
}

const MIN_EMISSIVE: Record<string, number> = { entry: 8, market: 6, courtyard: 8, collapse: 3, bridge: 1, stairwell: 1, rooftop: 1 };

/**
 * Determinism rule (PLAN §10): src/gen may only use these Math members and no `**` operator; everything else
 * goes through src/gen/dmath.ts. Comments are stripped before scanning.
 */
function forbiddenMath(): string[] {
  const allowed = new Set(['sqrt', 'abs', 'floor', 'ceil', 'round', 'trunc', 'min', 'max', 'sign', 'fround', 'imul', 'PI']);
  const out: string[] = [];
  const dir = join(dirname(fileURLToPath(import.meta.url)), '../src/gen');
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.ts') || f === 'dmath.ts') continue;
    const src = readFileSync(join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    src.split('\n').forEach((line, i) => {
      for (const m of line.matchAll(/\bMath\.([A-Za-z0-9_]+)/g)) if (!allowed.has(m[1])) out.push(`${f}:${i + 1} Math.${m[1]}`);
      if (/\*\*/.test(line)) out.push(`${f}:${i + 1} ** operator`);
    });
  }
  return out;
}

let fail = 0;
{
  const bad = forbiddenMath();
  if (bad.length) {
    console.log(`FAIL forbidden Math in src/gen (use dmath):\n  ${bad.join('\n  ')}`);
    fail++;
  } else console.log('forbidden-Math check: clean');
}
// One AO-on run: generation time budget (PLAN §5.1 target is < 15 s on an M1; this container is slower).
{
  const t0 = Date.now();
  const c = generateCity({ seed: seeds[0], backdropDensity: 1, ao: true });
  const ms = Date.now() - t0;
  const deck = bridgeDeckAO(c);
  console.log(`AO-on generation seed ${seeds[0]}: ${ms} ms (ao ${c.stats.ms_ao} ms, ${c.stats.vertices} verts), aoHash ${c.aoHash}, bridge deck AO ${deck.toFixed(1)}`);
  if (deck < 60) {
    console.log('FAIL bridge deck AO below 60/255 (invisible colliders occluding?)');
    fail++;
  }
  if (ms > 15000) {
    console.log('FAIL generation over 15 s');
    fail++;
  }
}
for (const seed of seeds) {
  const a = generateCity({ seed, backdropDensity: 1, ao: false });
  const b = generateCity({ seed, backdropDensity: 1, ao: false });
  const problems: string[] = [];
  if (a.hash !== b.hash) problems.push(`non-deterministic: ${a.hash} vs ${b.hash}`);
  const names = new Set(a.viewpoints.map((v) => v.name));
  for (const l of LANDMARKS) if (!names.has(l)) problems.push(`missing landmark ${l}`);
  if (a.stats.towers < 5 || a.stats.towers > 9) problems.push(`tower count ${a.stats.towers}`);
  if (a.routeIssues.length) problems.push(`static route issues: ${JSON.stringify(a.routeIssues.slice(0, 3))}`);
  const w = walk(a);
  if (!w.ok) problems.push(`walk: ${w.msg}`);
  const jf = jumpFuzz(a);
  if (jf) problems.push(`jump: ${jf}`);
  const tp = teleports(a);
  if (tp) problems.push(`teleport: ${tp}`);
  const em = emissivesInView(a);
  for (const [k, n] of Object.entries(em)) if (n < (MIN_EMISSIVE[k] ?? 0)) problems.push(`only ${n} lit sources in the ${k} view`);
  if (!a.lights.some((l) => l.kind === 'sodium' && Math.abs(l.pos.y - 4.2) < 0.05 && l.pos.z > 18 && l.pos.z < 26.5)) problems.push('no entry lamp at the alley mouth');
  const refl = reflectedInCourtyard(a);
  em.reflected = refl;
  if (refl < 6) problems.push(`only ${refl} lit sources reflected in the courtyard pool`);
  const tag = problems.length ? 'FAIL' : 'ok  ';
  console.log(`${tag} seed ${seed}: hash ${a.hash}, towers ${a.stats.towers}+${a.stats.annexes}, tris ${a.stats.triangles}, chunks ${a.stats.chunks}, gen ${a.stats.ms_total} ms, walk ${w.seconds.toFixed(0)} s sim: ${w.msg}; lit in view ${JSON.stringify(em)}`);
  for (const pr of problems) console.log('     ' + pr);
  if (problems.length) fail++;
}
// Different seeds must give different cities.
const h = new Set(seeds.map((s) => generateCity({ seed: s, backdropDensity: 1, ao: false }).hash));
if (h.size !== seeds.length) {
  console.log('FAIL distinct seeds produced identical hashes');
  fail++;
}
console.log(fail ? `${fail} failure(s)` : 'all passed');
process.exit(fail ? 1 : 0);
