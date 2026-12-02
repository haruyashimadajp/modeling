// Canonical viewpoints (PLAN.md §3.3), derived from the layout so every seed frames the same landmarks.
// `pos` is the exact shot camera; `stand` is a walkable feet position for walk mode.

import type { Circulation, Layout, Viewpoint } from './types';
import { EYE, FLOOR_H, HALF } from './types';
import { coreFrame } from './circulation';
import { datan2 } from './dmath';

const yawTo = (dx: number, dz: number) => datan2(-dx, -dz);

export function generateViewpoints(layout: Layout, circ: Circulation): Viewpoint[] {
  const S = layout.towers[layout.stairId];
  const R = layout.towers[layout.rooftopId];
  const C = layout.towers[layout.collapseId];
  const court = layout.courtyard;
  const pool = court.pool;
  const m = layout.market;
  const fr = coreFrame(circ.core);
  const sgn = circ.core.doorFace === 'E' ? 1 : -1;
  const route = circ.route;
  const mark = (k: string) => route[circ.routeMarks[k]];
  const vps: Viewpoint[] = [];

  // entry: on the near sidewalk at the alley mouth, pitched up into the stacked signs.
  {
    const p = mark('entry');
    const z = HALF + 1.2;
    vps.push({
      name: 'entry',
      pos: { x: p.x - sgn * 0.4, y: 0.12 + EYE, z },
      stand: { x: p.x - sgn * 0.4, y: 0.12, z },
      yaw: yawTo(sgn * 0.06, -1),
      pitch: 0.1,
      fov: 72,
    });
  }
  // market: south end of the market looking north between the stalls toward the courtyard.
  {
    const mx = (m.x0 + m.x1) / 2;
    vps.push({ name: 'market', pos: { x: mx + 0.4, y: EYE, z: m.z1 + 0.8 }, stand: { x: mx + 0.4, y: 0, z: m.z1 + 0.8 }, yaw: yawTo(-0.05, -1), pitch: 0.04, fov: 72 });
  }
  // stairwell: floor-1 landing, looking down the run and up the well.
  {
    const lane1c = (fr.lane1[0] + fr.lane1[1]) / 2;
    const lane2c = (fr.lane2[0] + fr.lane2[1]) / 2;
    const landZ = (fr.inner.z0 + fr.zLand) / 2;
    const x = lane2c + sgn * 0.25;
    const z = fr.inner.z0 + 0.35;
    vps.push({
      name: 'stairwell',
      pos: { x, y: FLOOR_H + EYE, z },
      stand: { x, y: FLOOR_H, z },
      yaw: yawTo(lane1c - lane2c, fr.zMid - landZ),
      pitch: 0.22,
      fov: 82,
    });
  }
  // courtyard: standing on the south rim, looking down the long diagonal across the flood toward the corner
  // where the stair core rises; the collapse and its rubble fill the opposite side of the frame.
  {
    const ledgeZ = (pool.z1 + court.rect.z1) / 2;
    const px = pool.x0 + (pool.x1 - pool.x0) * (sgn > 0 ? 0.68 : 0.32);
    // Aim across the water at the courtyard's north wall (layout guarantees a lit tower there), with the stair
    // tower's door face on the near side of the frame.
    const tx = (pool.x0 + pool.x1) / 2 - sgn * 1.5;
    const tz = court.rect.z0;
    vps.push({
      name: 'courtyard',
      pos: { x: px, y: EYE, z: ledgeZ },
      stand: { x: px, y: 0, z: ledgeZ },
      yaw: yawTo(tx - px, tz - ledgeZ),
      // Nearly level: the frame needs the sign stacks above and their mirror images in the flood below.
      pitch: -0.08,
      fov: 78,
    });
  }
  // collapse: end of the catwalk, looking across the courtyard at the cross-section.
  {
    const p = mark('collapse');
    const faceX = circ.core.doorFace === 'E' ? C.rect.x0 : C.rect.x1;
    const tz = (C.rect.z0 + C.rect.z1) / 2;
    vps.push({ name: 'collapse', pos: { x: p.x, y: p.y + EYE, z: p.z }, stand: { ...p }, yaw: yawTo(faceX - p.x, tz - p.z), pitch: 0.17, fov: 74 });
  }
  // rooftop: from the bridge landing, diagonally across the dead roof (antennas, collapsed tank) to the
  // outer corner and the distant city beyond.
  {
    const bw = circ.walkways.find((w) => w.kind === 'bridge' && w.route)!;
    const bx = (bw.rect.x0 + bw.rect.x1) / 2;
    const z = R.rect.z1 - 1.6;
    const y = R.height;
    const fx = sgn > 0 ? R.rect.x0 + 0.5 : R.rect.x1 - 0.5;
    vps.push({
      name: 'rooftop',
      pos: { x: bx, y: y + EYE, z },
      stand: { x: bx, y, z },
      yaw: yawTo(fx - bx, R.rect.z0 - 8 - z),
      pitch: 0.03,
      fov: 74,
    });
  }
  // bridge: leaning over the rail mid-span, looking down the long run of the gap (the bridge sits at its
  // courtyard end) so both facades converge toward the far end and the lights below.
  {
    const p = mark('bridge');
    const bw = circ.walkways.find((w) => w.kind === 'bridge' && w.route)!;
    const ex = sgn > 0 ? bw.rect.x0 - 0.05 : bw.rect.x1 + 0.05;
    // Toward the rooftop-tower rail, yawed ~20 degrees so the stair tower's gap face (with its lit sign stack)
    // rakes across the frame, pitched down to show the lamp-lit floor.
    const gz = (R.rect.z1 + S.rect.z0) / 2 - 0.4;
    vps.push({
      name: 'bridge',
      pos: { x: ex, y: p.y + EYE, z: gz },
      stand: { x: (bw.rect.x0 + bw.rect.x1) / 2, y: p.y, z: gz },
      yaw: yawTo(-sgn, 0.17),
      pitch: -0.62,
      fov: 78,
    });
  }
  return vps;
}
