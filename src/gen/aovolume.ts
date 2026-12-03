// AO layer (a) of PLAN §5.4: a coarse 3D volume of large-scale ambient occlusion and sky visibility over the
// footprint, baked at load in the worker. Cost depends on the volume size, not on vertex count.
//
//   1. Voxelize the visible occluders (ColliderBuilder.occ) into a 0.5 m occupancy grid (point-triangle distance).
//   2. Max-pool it to 1.5 m for the long sky rays.
//   3. For every 1 m cell: 16 short rays (6 m, fine grid) -> ambient occlusion; 10 cosine-weighted upward rays
//      (first 2 m fine, then coarse to 36 m) -> sky visibility. Cells far above the local geometry skip the rays.
// Output: RG8 (ao, sky) in x-fastest order, sampled by the material through src/materials/ao.ts.
// Deterministic: only + - * /, sqrt and the dmath trig (PLAN §10).

import { dcos, dsin } from './dmath';

export interface AOVolume {
  origin: [number, number, number];
  cell: number;
  dims: [number, number, number];
  /** 2 bytes per cell: ao, sky (0..255). */
  data: Uint8Array;
}

const X0 = -30;
const Y0 = -2;
const Z0 = -30;
const SX = 60;
const SY = 96;
const SZ = 60;
const FINE = 0.5;
const POOL = 3; // 1.5 m coarse cells
const CELL = 1;

export function bakeAOVolume(tris: Float32Array): AOVolume {
  // ---- 1. occupancy (0.5 m) ----
  const fx = SX / FINE;
  const fy = SY / FINE;
  const fz = SZ / FINE;
  const occ = new Uint8Array(fx * fy * fz);
  const fidx = (x: number, y: number, z: number) => x + y * fx + z * fx * fy;
  const R2 = 0.3 * 0.3;
  const p = [0, 0, 0];
  for (let t = 0; t < tris.length; t += 9) {
    const ax = tris[t], ay = tris[t + 1], az = tris[t + 2];
    const bx = tris[t + 3], by = tris[t + 4], bz = tris[t + 5];
    const cx = tris[t + 6], cy = tris[t + 7], cz = tris[t + 8];
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - 0.3 - X0) / FINE));
    const i1 = Math.min(fx - 1, Math.floor((Math.max(ax, bx, cx) + 0.3 - X0) / FINE));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by, cy) - 0.3 - Y0) / FINE));
    const j1 = Math.min(fy - 1, Math.floor((Math.max(ay, by, cy) + 0.3 - Y0) / FINE));
    const k0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - 0.3 - Z0) / FINE));
    const k1 = Math.min(fz - 1, Math.floor((Math.max(az, bz, cz) + 0.3 - Z0) / FINE));
    if (i0 > i1 || j0 > j1 || k0 > k1) continue;
    for (let k = k0; k <= k1; k++) {
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const id = fidx(i, j, k);
          if (occ[id]) continue;
          p[0] = X0 + (i + 0.5) * FINE;
          p[1] = Y0 + (j + 0.5) * FINE;
          p[2] = Z0 + (k + 0.5) * FINE;
          if (distSqPointTri(p, ax, ay, az, bx, by, bz, cx, cy, cz) <= R2) occ[id] = 1;
        }
      }
    }
  }
  // Column tops (highest occupied fine voxel per x,z) for the early-out above the skyline.
  const top = new Int16Array(fx * fz).fill(-1);
  for (let k = 0; k < fz; k++)
    for (let i = 0; i < fx; i++)
      for (let j = fy - 1; j >= 0; j--)
        if (occ[fidx(i, j, k)]) {
          top[i + k * fx] = j;
          break;
        }

  // ---- 2. coarse occupancy (1.5 m, max-pooled) ----
  const cxn = Math.ceil(fx / POOL);
  const cyn = Math.ceil(fy / POOL);
  const czn = Math.ceil(fz / POOL);
  const coarse = new Uint8Array(cxn * cyn * czn);
  for (let k = 0; k < fz; k++)
    for (let j = 0; j < fy; j++)
      for (let i = 0; i < fx; i++)
        if (occ[fidx(i, j, k)]) coarse[((i / POOL) | 0) + ((j / POOL) | 0) * cxn + ((k / POOL) | 0) * cxn * cyn] = 1;

  const fineAt = (x: number, y: number, z: number): number => {
    const i = Math.floor((x - X0) / FINE);
    const j = Math.floor((y - Y0) / FINE);
    const k = Math.floor((z - Z0) / FINE);
    if (i < 0 || j < 0 || k < 0 || i >= fx || k >= fz) return 0;
    if (j >= fy) return 0;
    return occ[fidx(i, j, k)];
  };
  const coarseAt = (x: number, y: number, z: number): number => {
    const i = Math.floor((x - X0) / (FINE * POOL));
    const j = Math.floor((y - Y0) / (FINE * POOL));
    const k = Math.floor((z - Z0) / (FINE * POOL));
    if (i < 0 || j < 0 || k < 0 || i >= cxn || k >= czn || j >= cyn) return 0;
    return coarse[i + j * cxn + k * cxn * cyn];
  };

  // ---- 3. rays ----
  const aoDirs: number[][] = [];
  for (let n = 0; n < 16; n++) {
    // Fibonacci sphere
    const y = 1 - (2 * (n + 0.5)) / 16;
    const r = Math.sqrt(1 - y * y);
    const phi = n * 2.399963229728653;
    aoDirs.push([r * dcos(phi), y, r * dsin(phi)]);
  }
  const skyDirs: number[][] = [];
  for (let n = 0; n < 10; n++) {
    // cosine-weighted upper hemisphere
    const u = (n + 0.5) / 10;
    const r = Math.sqrt(u);
    const phi = n * 2.399963229728653 + 0.4;
    skyDirs.push([r * dcos(phi), Math.sqrt(1 - u), r * dsin(phi)]);
  }
  const nx = SX / CELL;
  const ny = SY / CELL;
  const nz = SZ / CELL;
  const data = new Uint8Array(nx * ny * nz * 2);
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const x = X0 + (i + 0.5) * CELL;
        const y = Y0 + (j + 0.5) * CELL;
        const z = Z0 + (k + 0.5) * CELL;
        const o = (i + j * nx + k * nx * ny) * 2;
        // Early-out: well above everything within 8 m horizontally -> fully open.
        let localTop = -1e9;
        const fi = Math.floor((x - X0) / FINE);
        const fk = Math.floor((z - Z0) / FINE);
        for (let dk = -16; dk <= 16; dk += 4)
          for (let di = -16; di <= 16; di += 4) {
            const ii = fi + di;
            const kk = fk + dk;
            if (ii < 0 || kk < 0 || ii >= fx || kk >= fz) continue;
            const t = top[ii + kk * fx];
            if (t >= 0) localTop = Math.max(localTop, Y0 + (t + 1) * FINE);
          }
        if (y > localTop + 6.5) {
          data[o] = 255;
          data[o + 1] = 255;
          continue;
        }
        // Ambient occlusion: distance-weighted first hits within 6 m. A ray that starts inside the (dilated)
        // surface it sits on ignores occupancy until it first reaches free space.
        const startInside = fineAt(x, y, z) === 1;
        let occl = 0;
        for (const d of aoDirs) {
          let inside = startInside;
          for (let s = 1; s <= 12; s++) {
            const t = s * 0.5;
            const o = fineAt(x + d[0] * t, y + d[1] * t, z + d[2] * t);
            if (inside) {
              if (!o) inside = false;
              continue;
            }
            if (o) {
              occl += 1 - (s - 1) / 12;
              break;
            }
          }
        }
        // Omni-directional AO: the surface a sample sits on always blocks ~half the sphere, so normalise to
        // make an open floor read ~0.9 and a 3 m alley floor ~0.3.
        const ao = Math.min(1, Math.max(0, (1 - occl / aoDirs.length) / 0.55));
        // Sky visibility: fine steps for the first 2 m, then the coarse grid out to 36 m.
        let open = 0;
        let wsum = 0;
        for (const d of skyDirs) {
          wsum += d[1];
          let hit = false;
          let inside = startInside;
          for (let s = 1; s <= 4 && !hit; s++) {
            const t = s * 0.5;
            const o = fineAt(x + d[0] * t, y + d[1] * t, z + d[2] * t);
            if (inside) {
              if (!o) inside = false;
              continue;
            }
            if (o) hit = true;
          }
          for (let s = 2; s <= 24 && !hit; s++) {
            const t = s * 1.5;
            const py = y + d[1] * t;
            if (py > Y0 + SY) break;
            if (coarseAt(x + d[0] * t, py, z + d[2] * t)) hit = true;
          }
          if (!hit) open += d[1];
        }
        const sky = open / wsum;
        data[o] = Math.round(ao * 255);
        data[o + 1] = Math.round(sky * 255);
      }
    }
  }
  return { origin: [X0, Y0, Z0], cell: CELL, dims: [nx, ny, nz], data };
}

/** Squared distance from point p to triangle abc (Ericson, Real-Time Collision Detection 5.1.5). */
function distSqPointTri(p: number[], ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = p[0] - ax, apy = p[1] - ay, apz = p[2] - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  let qx: number, qy: number, qz: number;
  if (d1 <= 0 && d2 <= 0) {
    qx = ax; qy = ay; qz = az;
  } else {
    const bpx = p[0] - bx, bpy = p[1] - by, bpz = p[2] - bz;
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) {
      qx = bx; qy = by; qz = bz;
    } else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const v = d1 / (d1 - d3);
        qx = ax + abx * v; qy = ay + aby * v; qz = az + abz * v;
      } else {
        const cpx = p[0] - cx, cpy = p[1] - cy, cpz = p[2] - cz;
        const d5 = abx * cpx + aby * cpy + abz * cpz;
        const d6 = acx * cpx + acy * cpy + acz * cpz;
        if (d6 >= 0 && d5 <= d6) {
          qx = cx; qy = cy; qz = cz;
        } else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) {
            const w = d2 / (d2 - d6);
            qx = ax + acx * w; qy = ay + acy * w; qz = az + acz * w;
          } else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
              const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
              qx = bx + (cx - bx) * w; qy = by + (cy - by) * w; qz = bz + (cz - bz) * w;
            } else {
              const denom = 1 / (va + vb + vc);
              const v = vb * denom;
              const w = vc * denom;
              qx = ax + abx * v + acx * w; qy = ay + aby * v + acy * w; qz = az + abz * v + acz * w;
            }
          }
        }
      }
    }
  }
  const dx = p[0] - qx, dy = p[1] - qy, dz = p[2] - qz;
  return dx * dx + dy * dy + dz * dz;
}
