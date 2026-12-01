// Stage 3: circulation. Stair core in the stair tower, the catwalk facing the collapse,
// the bridge to the rooftop tower, decorative walkways between other towers, and the route
// (feet positions) from the street entrance to the rooftop that the walk test follows.

import { Rng } from './rng';
import type { Circulation, Dir, Layout, Rect, StairCore, Tower, Vec3, Walkway } from './types';
import { FLOOR_H, rectW, rectD } from './types';

export const CORE = {
  w: 3.0, // across the flights (x)
  l: 6.0, // along the flights (z)
  wall: 0.25,
  landing: 1.5, // floor landing depth (north end)
  lane: 1.2, // flight width
  risers: 9,
  tread: 0.3,
  doorW: 1.2,
  doorH: 2.3,
};

export interface CoreFrame {
  inner: Rect;
  /** Lane rects (x ranges) for the first flight (inner side) and second flight (door side). */
  lane1: [number, number];
  lane2: [number, number];
  /** z where flights start (south edge of floor landing) and end (north edge of mid landing). */
  zLand: number;
  zMid: number;
  /** z range of doors on the door face (at the floor landing). */
  doorZ: [number, number];
  /** x range of the bridge door on the north wall. */
  bridgeX: [number, number];
  doorX: number; // x of the door-face wall plane (outer)
}

export function coreFrame(core: StairCore): CoreFrame {
  const inner = core.inner;
  const doorE = core.doorFace === 'E';
  const laneA: [number, number] = [inner.x0, inner.x0 + CORE.lane];
  const laneB: [number, number] = [inner.x1 - CORE.lane, inner.x1];
  const zLand = inner.z0 + CORE.landing;
  const zMid = zLand + CORE.risers * CORE.tread;
  const cx = (inner.x0 + inner.x1) / 2;
  return {
    inner,
    lane1: doorE ? laneA : laneB,
    lane2: doorE ? laneB : laneA,
    zLand,
    zMid,
    doorZ: [inner.z0 + 0.15, inner.z0 + 0.15 + CORE.doorW],
    bridgeX: [cx - 0.65, cx + 0.65],
    doorX: doorE ? core.rect.x1 : core.rect.x0,
  };
}

export function generateCirculation(layout: Layout): Circulation {
  const rng = Rng.forStage(layout.seed, 'circulation');
  const S = layout.towers[layout.stairId];
  const R = layout.towers[layout.rooftopId];
  const court = layout.courtyard;
  const doorFace: Dir = (court.rect.x0 + court.rect.x1) / 2 > (S.rect.x0 + S.rect.x1) / 2 ? 'E' : 'W';
  const bridgeFloor = R.floors;
  const catwalkFloor = rng.int(4, Math.min(6, bridgeFloor - 3));

  const rect: Rect =
    doorFace === 'E'
      ? { x0: S.rect.x1 - CORE.w, z0: S.rect.z0, x1: S.rect.x1, z1: S.rect.z0 + CORE.l }
      : { x0: S.rect.x0, z0: S.rect.z0, x1: S.rect.x0 + CORE.w, z1: S.rect.z0 + CORE.l };
  const inner: Rect = { x0: rect.x0 + CORE.wall, z0: rect.z0 + CORE.wall, x1: rect.x1 - CORE.wall, z1: rect.z1 - CORE.wall };
  const core: StairCore = {
    towerId: S.id,
    rect,
    inner,
    wall: CORE.wall,
    topFloor: S.floors,
    runDir: 'S',
    doorFace,
    bridgeFace: 'N',
    catwalkFloor,
    bridgeFloor,
  };
  const fr = coreFrame(core);
  const sgn = doorFace === 'E' ? 1 : -1;

  const walkways: Walkway[] = [];
  // Catwalk on the courtyard face of the stair tower, looking at the collapse.
  const cwZ1 = Math.min(S.rect.z1, court.rect.z1 - 1.2) - 0.3;
  const cwX = doorFace === 'E' ? [S.rect.x1, S.rect.x1 + 1.4] : [S.rect.x0 - 1.4, S.rect.x0];
  const catwalk: Walkway = {
    kind: 'catwalk',
    rect: { x0: cwX[0], z0: S.rect.z0 + 0.1, x1: cwX[1], z1: cwZ1 },
    y: catwalkFloor * FLOOR_H,
    rails: [doorFace, 'N', 'S'],
    route: true,
  };
  walkways.push(catwalk);
  // Bridge from the core's north wall to the rooftop tower's roof.
  const bridge: Walkway = {
    kind: 'bridge',
    rect: { x0: fr.bridgeX[0] - 0.1, z0: R.rect.z1 - 1.2, x1: fr.bridgeX[1] + 0.1, z1: S.rect.z0 },
    y: bridgeFloor * FLOOR_H,
    rails: ['E', 'W'],
    route: true,
  };
  walkways.push(bridge);

  // Decorative bridges between facing towers at several heights.
  const towers = layout.towers.filter((t) => t.role !== 'annex');
  let extra = 0;
  for (let i = 0; i < towers.length && extra < 7; i++) {
    for (let j = i + 1; j < towers.length && extra < 7; j++) {
      const a = towers[i];
      const b = towers[j];
      if ((a === S && b === R) || (a === R && b === S)) continue;
      const w = facingSpan(a, b);
      if (!w || !rng.chance(0.55)) continue;
      const top = Math.min(a.height, b.height) - FLOOR_H * 2;
      if (top < FLOOR_H * 3) continue;
      const f = rng.int(2, Math.floor(top / FLOOR_H));
      walkways.push({ kind: 'bridge', rect: w.rect, y: f * FLOOR_H, rails: w.rails, route: false });
      extra++;
    }
  }

  // --- route ---------------------------------------------------------------------------------
  const route: Vec3[] = [];
  const marks: Record<string, number> = {};
  const P = (x: number, y: number, z: number) => route.push({ x, y, z });
  const lastAlley = layout.alleys[layout.alleys.length > 1 ? 1 : 0];
  const ax = (lastAlley.x0 + lastAlley.x1) / 2;
  marks.entry = route.length;
  P(ax, 0, layout.street.z0 + 5);
  P(ax, 0, layout.street.z0 - 1);
  if (layout.alleys.length > 1) {
    const jog = layout.alleys[2];
    const a0 = layout.alleys[0];
    const jz = (jog.z0 + jog.z1) / 2;
    P(ax, 0, jz);
    P((a0.x0 + a0.x1) / 2, 0, jz);
  }
  const m = layout.market;
  const mx = (m.x0 + m.x1) / 2;
  P(route[route.length - 1].x, 0, m.z1 - 0.5);
  marks.market = route.length;
  P(mx, 0, (m.z0 + m.z1) / 2);
  // Into the courtyard along the south ledge, then the ledge on the stair tower side.
  const ledgeZ = (court.pool.z1 + court.rect.z1) / 2;
  const ledgeX = doorFace === 'E' ? (court.rect.x0 + court.pool.x0) / 2 : (court.pool.x1 + court.rect.x1) / 2;
  P(mx, 0, ledgeZ);
  marks.courtyard = route.length;
  P(ledgeX, 0, ledgeZ);
  const doorZc = (fr.doorZ[0] + fr.doorZ[1]) / 2;
  P(ledgeX, 0, doorZc);
  // Through the ground door into the core.
  const lane1c = (fr.lane1[0] + fr.lane1[1]) / 2;
  const lane2c = (fr.lane2[0] + fr.lane2[1]) / 2;
  const landZ = (fr.inner.z0 + fr.zLand) / 2;
  const midZ = (fr.zMid + fr.inner.z1) / 2;
  P(fr.doorX + sgn * 0.6, 0, doorZc);
  P(lane2c, 0, landZ);
  marks.stairwell = route.length - 1;
  for (let f = 0; f < bridgeFloor; f++) {
    const y = f * FLOOR_H;
    P(lane1c, y, landZ);
    P(lane1c, y, fr.zLand + 0.1);
    P(lane1c, y + 1.5, fr.zMid - 0.1);
    P(lane1c, y + 1.5, midZ);
    P(lane2c, y + 1.5, midZ);
    P(lane2c, y + 1.5, fr.zMid - 0.1);
    P(lane2c, y + 3, fr.zLand - 0.1);
    P(lane2c, y + 3, landZ);
    if (f + 1 === catwalkFloor) {
      // Detour onto the catwalk to the collapse viewpoint and back.
      const yc = catwalkFloor * FLOOR_H;
      const cx = (catwalk.rect.x0 + catwalk.rect.x1) / 2;
      P(fr.doorX + sgn * 0.7, yc, doorZc);
      P(cx, yc, doorZc);
      marks.collapse = route.length;
      P(cx, yc, catwalk.rect.z1 - 0.8);
      P(cx, yc, doorZc);
      P(fr.doorX - sgn * 0.5, yc, doorZc);
      P(lane2c, yc, landZ);
    }
  }
  const yb = bridgeFloor * FLOOR_H;
  const bx = (fr.bridgeX[0] + fr.bridgeX[1]) / 2;
  P(bx, yb, landZ);
  P(bx, yb, S.rect.z0 - 0.3);
  marks.bridge = route.length;
  P(bx, yb, (R.rect.z1 + S.rect.z0) / 2);
  P(bx, yb, R.rect.z1 - 2.0);
  // Out to the far corner of the rooftop, looking at the distant city.
  const rx = doorFace === 'E' ? R.rect.x0 + 2.2 : R.rect.x1 - 2.2;
  marks.rooftop = route.length;
  P((bx + rx) / 2, yb, R.rect.z0 + 2.0);

  return { core, walkways, route, routeMarks: marks };
}

/** If two towers face each other across a 1.2-6 m gap with enough overlap, return a bridge rect. */
function facingSpan(a: Tower, b: Tower): { rect: Rect; rails: Dir[] } | null {
  const A = a.rect;
  const B = b.rect;
  const ox0 = Math.max(A.x0, B.x0);
  const ox1 = Math.min(A.x1, B.x1);
  const oz0 = Math.max(A.z0, B.z0);
  const oz1 = Math.min(A.z1, B.z1);
  const gapZ = Math.max(B.z0 - A.z1, A.z0 - B.z1);
  const gapX = Math.max(B.x0 - A.x1, A.x0 - B.x1);
  if (ox1 - ox0 >= 2.4 && gapZ >= 1.2 && gapZ <= 6) {
    const cx = (ox0 + ox1) / 2;
    const z0 = Math.min(A.z1, B.z1);
    const z1 = Math.max(A.z0, B.z0);
    return { rect: { x0: cx - 0.6, z0, x1: cx + 0.6, z1 }, rails: ['E', 'W'] };
  }
  if (oz1 - oz0 >= 2.4 && gapX >= 1.2 && gapX <= 6) {
    const cz = (oz0 + oz1) / 2;
    const x0 = Math.min(A.x1, B.x1);
    const x1 = Math.max(A.x0, B.x0);
    return { rect: { x0, z0: cz - 0.6, x1, z1: cz + 0.6 }, rails: ['N', 'S'] };
  }
  return null;
}

export function walkwayLength(w: Walkway): number {
  return Math.max(rectW(w.rect), rectD(w.rect));
}
