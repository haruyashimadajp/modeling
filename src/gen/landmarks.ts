// Canonical viewpoints (PLAN.md §3.3), derived from the layout so every seed frames the same landmarks.

import type { Circulation, Layout, Viewpoint } from './types';
import { EYE, FLOOR_H } from './types';
import { coreFrame } from './circulation';

const yawTo = (dx: number, dz: number) => Math.atan2(-dx, -dz);

export function generateViewpoints(layout: Layout, circ: Circulation): Viewpoint[] {
  const S = layout.towers[layout.stairId];
  const C = layout.towers[layout.collapseId];
  const court = layout.courtyard;
  const m = layout.market;
  const fr = coreFrame(circ.core);
  const sgn = circ.core.doorFace === 'E' ? 1 : -1;
  const route = circ.route;
  const mark = (k: string) => route[circ.routeMarks[k]];
  const vps: Viewpoint[] = [];

  // entry: on the street, looking up the alley; slight upward pitch for the signs overhead.
  {
    const p = mark('entry');
    vps.push({ name: 'entry', pos: { x: p.x - sgn * 0.6, y: EYE + 0.12, z: p.z + 1.5 }, yaw: yawTo(sgn * 0.08, -1), pitch: 0.1, fov: 70 });
  }
  // market: south end of the market looking north between the stalls toward the courtyard.
  {
    const mx = (m.x0 + m.x1) / 2;
    vps.push({ name: 'market', pos: { x: mx + 0.4, y: EYE, z: m.z1 + 0.8 }, yaw: yawTo(-0.05, -1), pitch: 0.04, fov: 72 });
  }
  // stairwell: floor-1 landing, looking down the run and up the well.
  {
    const lane1c = (fr.lane1[0] + fr.lane1[1]) / 2;
    const lane2c = (fr.lane2[0] + fr.lane2[1]) / 2;
    const landZ = (fr.inner.z0 + fr.zLand) / 2;
    const y = FLOOR_H + EYE;
    vps.push({
      name: 'stairwell',
      pos: { x: lane2c + sgn * 0.25, y, z: fr.inner.z0 + 0.35 },
      yaw: yawTo(lane1c - lane2c, fr.zMid - landZ),
      pitch: 0.22,
      fov: 82,
    });
  }
  // courtyard: low, on the steps by the water, looking across the flood at the stair tower and the collapse.
  {
    const pool = court.pool;
    const mcx = (m.x0 + m.x1) / 2;
    // Look diagonally across the water toward the stair tower's lit windows and the far corner.
    const tx = sgn > 0 ? pool.x0 + (pool.x1 - pool.x0) * 0.3 : pool.x1 - (pool.x1 - pool.x0) * 0.3;
    const tz = pool.z0;
    const px = mcx;
    const pz = pool.z1 - 1.05;
    vps.push({ name: 'courtyard', pos: { x: px, y: court.waterY + 0.75, z: pz }, yaw: yawTo(tx - px, tz - pz), pitch: 0.04, fov: 78 });
  }
  // collapse: end of the catwalk, looking across the courtyard at the cross-section.
  {
    const p = mark('collapse');
    const faceX = circ.core.doorFace === 'E' ? C.rect.x0 : C.rect.x1;
    const tz = (C.rect.z0 + C.rect.z1) / 2;
    vps.push({ name: 'collapse', pos: { x: p.x, y: p.y + EYE, z: p.z }, yaw: yawTo(faceX - p.x, tz - p.z), pitch: 0.12, fov: 72 });
  }
  // rooftop: far corner of the dead roof, looking out at the distant city.
  {
    const p = mark('rooftop');
    vps.push({ name: 'rooftop', pos: { x: p.x, y: p.y + EYE, z: p.z + 1.0 }, yaw: yawTo(-sgn * 0.55, -1), pitch: 0.03, fov: 72 });
  }
  // bridge: mid-span, looking along the gap toward the courtyard side and down into it.
  {
    // Stand at the stair-tower end, look along the deck and down into the gap toward the courtyard side.
    // Lean on the courtyard-side rail mid-span; look down the gap toward the courtyard end.
    const p = mark('bridge');
    const bw = circ.walkways.find((w) => w.kind === 'bridge' && w.route)!;
    // Camera right above the rail line (leaning over it) so the rail runs along the frame edge.
    const ex = sgn > 0 ? bw.rect.x1 + 0.05 : bw.rect.x0 - 0.05;
    const gz = (bw.rect.z0 + S.rect.z0) / 2 + 0.6;
    vps.push({ name: 'bridge', pos: { x: ex, y: p.y + EYE, z: gz }, yaw: yawTo(sgn, 0.15), pitch: -0.95, fov: 80 });
  }
  return vps;
}
