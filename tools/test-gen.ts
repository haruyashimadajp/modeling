// Generator tests (Node): determinism, landmark existence, static walkability (ray checks in the generator)
// and dynamic walkability: the real PlayerController (capsule + ground probes on the collision BVH) walks the
// route from `entry` to `rooftop` with fixed 1/30 s steps.
//   npm run test:gen [-- --seeds=1,2,3]

import { generateCity } from '../src/gen/generate';
import { CollisionWorld } from '../src/player/collision';
import { PlayerController } from '../src/player/controller';
import { LANDMARKS } from '../src/core/params';
import type { CityData } from '../src/gen/types';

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

let fail = 0;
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
  const tag = problems.length ? 'FAIL' : 'ok  ';
  console.log(`${tag} seed ${seed}: hash ${a.hash}, towers ${a.stats.towers}+${a.stats.annexes}, tris ${a.stats.triangles}, chunks ${a.stats.chunks}, gen ${a.stats.ms_total} ms, walk ${w.seconds.toFixed(0)} s sim: ${w.msg}`);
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
