// Kitbash module library (PLAN §5.2). Each variant is built once in its own local space and gets its local AO
// baked once per vertex (PLAN §5.4 layer b): rays against the variant's own triangles plus the wall or ground it
// is mounted on. Instances are stamped into the chunk geometry carrying that AO in surf.y, so the cost of the bake
// scales with the number of variants, not instances.
//
// Local frame for wall modules: x to the right along the wall (seen from outside), y up, z out of the wall; the
// origin is the mounting point on the wall plane. Ground modules: origin on the ground, y up.

import { MeshBuilder, type Template, type V3 } from './builder';
import { MAT } from './types';
import { dcos, dsin, dhypot } from './dmath';

const RAYS = 16;
const MAX_D = 0.6;

/** Hemisphere directions (cosine weighted, golden-angle spiral). dmath only: deterministic everywhere. */
const HEMI: [number, number, number][] = (() => {
  const out: [number, number, number][] = [];
  for (let k = 0; k < RAYS; k++) {
    const c = Math.sqrt(1 - (k + 0.5) / RAYS);
    const s = Math.sqrt(1 - c * c);
    const phi = k * 2.399963229728653;
    out.push([s * dcos(phi), s * dsin(phi), c]);
  }
  return out;
})();

function rayTri(o: V3, d: V3, t: Float32Array, i0: number, i1: number, i2: number): number {
  const ax = t[i0 * 3], ay = t[i0 * 3 + 1], az = t[i0 * 3 + 2];
  const e1x = t[i1 * 3] - ax, e1y = t[i1 * 3 + 1] - ay, e1z = t[i1 * 3 + 2] - az;
  const e2x = t[i2 * 3] - ax, e2y = t[i2 * 3 + 1] - ay, e2z = t[i2 * 3 + 2] - az;
  const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-9) return Infinity;
  const inv = 1 / det;
  const sx = o[0] - ax, sy = o[1] - ay, sz = o[2] - az;
  const u = (sx * px + sy * py + sz * pz) * inv;
  if (u < 0 || u > 1) return Infinity;
  const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
  const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
  if (v < 0 || u + v > 1) return Infinity;
  const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return tt > 1e-4 ? tt : Infinity;
}

/** Bake local AO into t.ao: occlusion by the template itself plus its mounting plane (wall z = 0 or ground y = 0). */
export function bakeTemplateAO(t: Template, mount: 'wall' | 'ground' | 'none'): void {
  const nv = t.pos.length / 3;
  for (let i = 0; i < nv; i++) {
    const n: V3 = [t.nrm[i * 3], t.nrm[i * 3 + 1], t.nrm[i * 3 + 2]];
    const o: V3 = [t.pos[i * 3] + n[0] * 0.003, t.pos[i * 3 + 1] + n[1] * 0.003, t.pos[i * 3 + 2] + n[2] * 0.003];
    const hint: V3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let t1: V3 = [n[1] * hint[2] - n[2] * hint[1], n[2] * hint[0] - n[0] * hint[2], n[0] * hint[1] - n[1] * hint[0]];
    const l = dhypot(t1[0], t1[1], t1[2]);
    t1 = [t1[0] / l, t1[1] / l, t1[2] / l];
    const t2: V3 = [n[1] * t1[2] - n[2] * t1[1], n[2] * t1[0] - n[0] * t1[2], n[0] * t1[1] - n[1] * t1[0]];
    let occ = 0;
    for (const h of HEMI) {
      const d: V3 = [t1[0] * h[0] + t2[0] * h[1] + n[0] * h[2], t1[1] * h[0] + t2[1] * h[1] + n[1] * h[2], t1[2] * h[0] + t2[2] * h[1] + n[2] * h[2]];
      let best = MAX_D;
      if (mount === 'wall' && d[2] < -1e-4) best = Math.min(best, -o[2] / d[2]);
      if (mount === 'ground' && d[1] < -1e-4) best = Math.min(best, -o[1] / d[1]);
      for (let k = 0; k < t.idx.length; k += 3) {
        const tt = rayTri(o, d, t.pos, t.idx[k], t.idx[k + 1], t.idx[k + 2]);
        if (tt < best) best = tt;
      }
      if (best < MAX_D) occ += 1 - best / MAX_D;
    }
    t.ao[i] = Math.max(0.2, 1 - (occ / RAYS) * 1.25);
  }
}

function build(fn: (b: MeshBuilder) => void, mount: 'wall' | 'ground' | 'none'): Template {
  const b = new MeshBuilder(() => 1, { single: true });
  fn(b);
  const t = b.toTemplate();
  bakeTemplateAO(t, mount);
  return t;
}

export interface Library {
  ac: Template[];
  acLod: Template;
  junction: Template[];
  meters: Template;
  vent: Template[];
  dish: Template;
  wallLamp: Template;
  crate: Template[];
  bin: Template;
  drum: Template;
  bucket: Template;
  bag: Template;
  gas: Template;
  scooter: Template;
  bottles: Template;
  pot: Template;
  chair: Template;
  /** Small litter (no collider): standing can, can on its side, flattened cardboard, foam box, bottle on its side. */
  litter: Template[];
  /** Wall-mounted extras: letterbox bank, fire-hose reel cabinet, drain grate (ground), hanging bicycle. */
  mailbox: Template;
  hoseBox: Template;
  grate: Template;
  /** Rooftop: water tank on a steel stand, antenna mast, condenser, roof vent cowl. */
  tank: Template;
  antenna: Template;
  condenser: Template;
  cowl: Template;
  /** Total triangles over all variants and the bake time (stats). */
  variants: number;
}

/** Split-type outdoor AC unit on a wall bracket, with insulated pipe run and drip hose. */
function acUnit(b: MeshBuilder, w: number, h: number, d: number, cage: boolean): void {
  const z0 = 0.06;
  const z1 = z0 + d;
  b.box(-w / 2, 0, z0, w / 2, h, z1, MAT.METAL);
  // Fan grille: a raised ring and a dark hub on the front, a louvre block on the right.
  const fx = -w * 0.12;
  const r = Math.min(h * 0.4, w * 0.3);
  b.cyl([fx, h / 2, z1], [fx, h / 2, z1 + 0.012], r, 10, MAT.METAL);
  b.cyl([fx, h / 2, z1 + 0.012], [fx, h / 2, z1 + 0.03], r * 0.25, 6, MAT.RUST, { caps: false });
  b.box(w * 0.22, h * 0.2, z1, w / 2 - 0.05, h * 0.75, z1 + 0.012, MAT.RUST);
  // Brackets: two L-frames with diagonal struts.
  for (const x of [-w * 0.36, w * 0.36]) {
    b.beam([x, -0.02, 0], [x, -0.02, z1 + 0.02], 0.035, 0.035, MAT.RUST);
    b.beam([x, -0.34, 0], [x, -0.02, z1 * 0.85], 0.03, 0.03, MAT.RUST);
  }
  // Insulated pipe pair out of the left side, along the wall and into it; drip hose hanging down.
  const py = h * 0.3;
  b.cyl([-w / 2, py, z0 + d * 0.45], [-w / 2 - 0.16, py, z0 + d * 0.45], 0.028, 5, MAT.PLASTER, { caps: false });
  b.cyl([-w / 2 - 0.16, py, z0 + d * 0.45], [-w / 2 - 0.16, py + 0.35, 0.04], 0.028, 5, MAT.PLASTER);
  b.cyl([-w / 2 + 0.08, 0, z0 + 0.06], [-w / 2 + 0.1, -0.45, z0 + 0.1], 0.01, 3, MAT.METAL, { caps: false });
  if (cage) {
    // Anti-theft cage: corner posts and a few bars around the unit.
    const m = 0.05;
    for (const [x, z] of [[-w / 2 - m, 0.0], [w / 2 + m, 0.0], [-w / 2 - m, z1 + m], [w / 2 + m, z1 + m]] as [number, number][])
      b.beam([x, -0.05, z], [x, h + m, z], 0.02, 0.02, MAT.RUST);
    for (let k = 1; k < 6; k++) {
      const x = -w / 2 - m + ((w + 2 * m) * k) / 6;
      b.cyl([x, -0.05, z1 + m], [x, h + m, z1 + m], 0.007, 3, MAT.RUST, { caps: false });
    }
    b.beam([-w / 2 - m, h + m, z1 + m], [w / 2 + m, h + m, z1 + m], 0.02, 0.02, MAT.RUST);
    b.beam([-w / 2 - m, h + m, 0], [-w / 2 - m, h + m, z1 + m], 0.02, 0.02, MAT.RUST);
    b.beam([w / 2 + m, h + m, 0], [w / 2 + m, h + m, z1 + m], 0.02, 0.02, MAT.RUST);
  }
}

export function buildLibrary(): Library {
  let variants = 0;
  const v = (t: Template) => {
    variants++;
    return t;
  };
  const ac = [
    v(build((b) => acUnit(b, 0.78, 0.54, 0.27, false), 'wall')),
    v(build((b) => acUnit(b, 0.9, 0.62, 0.3, false), 'wall')),
    v(build((b) => acUnit(b, 0.72, 0.5, 0.25, true), 'wall')),
  ];
  const acLod = v(build((b) => {
    b.box(-0.4, 0, 0.06, 0.4, 0.55, 0.34, MAT.METAL);
    b.beam([-0.28, -0.02, 0], [-0.28, -0.02, 0.36], 0.035, 0.035, MAT.RUST);
    b.beam([0.28, -0.02, 0], [0.28, -0.02, 0.36], 0.035, 0.035, MAT.RUST);
  }, 'wall'));
  const junction = [
    v(build((b) => {
      b.box(-0.15, -0.2, 0, 0.15, 0.2, 0.12, MAT.METAL);
      b.box(-0.13, -0.18, 0.12, 0.13, 0.18, 0.13, MAT.METAL); // door
      b.box(0.09, -0.02, 0.13, 0.11, 0.04, 0.145, MAT.RUST); // latch
      b.beam([-0.06, -0.2, 0.05], [-0.06, -0.75, 0.05], 0.035, 0.035, MAT.METAL); // conduit down
      b.beam([0.06, 0.2, 0.05], [0.06, 0.6, 0.05], 0.03, 0.03, MAT.METAL); // conduit up
    }, 'wall')),
    v(build((b) => {
      b.box(-0.22, -0.14, 0, 0.22, 0.14, 0.1, MAT.METAL);
      b.box(-0.2, -0.12, 0.1, 0.2, 0.12, 0.108, MAT.RUST);
      for (let k = 0; k < 3; k++) b.beam([-0.15 + k * 0.15, -0.14, 0.04], [-0.15 + k * 0.15 + (k - 1) * 0.06, -0.6, 0.04], 0.025, 0.025, MAT.METAL);
    }, 'wall')),
  ];
  const meters = v(build((b) => {
    b.box(-0.5, -0.32, 0, 0.5, 0.32, 0.025, MAT.METAL); // backboard
    for (let i = 0; i < 5; i++) {
      const x = -0.4 + i * 0.2;
      b.box(x - 0.07, -0.12, 0.025, x + 0.07, 0.12, 0.11, MAT.METAL);
      b.cyl([x, 0.03, 0.11], [x, 0.03, 0.118], 0.045, 6, MAT.GLASS);
      b.beam([x, -0.12, 0.06], [x, -0.32, 0.06], 0.02, 0.02, MAT.METAL);
    }
    b.beam([-0.45, -0.32, 0.06], [0.45, -0.32, 0.06], 0.035, 0.035, MAT.METAL); // collector conduit
    b.beam([0.45, -0.32, 0.06], [0.45, -1.2, 0.06], 0.04, 0.04, MAT.METAL);
  }, 'wall'));
  const vent = [
    v(build((b) => {
      b.box(-0.22, -0.16, 0, 0.22, 0.16, 0.05, MAT.METAL);
      for (let k = 0; k < 4; k++) {
        const y = -0.11 + k * 0.075;
        b.obox([0, y, 0.06], [1, 0, 0], [0, 0.8, 0.6], [0, -0.6, 0.8], 0.19, 0.008, 0.035, MAT.METAL);
      }
    }, 'wall')),
    v(build((b) => {
      // Kitchen exhaust fan: drum housing, blades, a grease stain is left to the weathering.
      b.cyl([0, 0, 0], [0, 0, 0.16], 0.2, 10, MAT.METAL);
      b.cyl([0, 0, 0.16], [0, 0, 0.17], 0.055, 8, MAT.RUST);
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2 + 0.3;
        b.obox([dcos(a) * 0.1, dsin(a) * 0.1, 0.15], [dcos(a), dsin(a), 0], [-dsin(a) * 0.8, dcos(a) * 0.8, 0.6], [dsin(a) * 0.6, -dcos(a) * 0.6, 0.8], 0.085, 0.004, 0.035, MAT.METAL);
      }
      b.box(-0.24, -0.24, 0, 0.24, 0.24, 0.02, MAT.METAL);
    }, 'wall')),
  ];
  const dish = v(build((b) => {
    b.beam([0, 0, 0], [0, 0, 0.35], 0.04, 0.04, MAT.METAL);
    b.beam([0, 0, 0.35], [0, -0.1, 0.45], 0.03, 0.03, MAT.METAL);
    // Dish tilted up and out; LNB arm.
    const c: V3 = [0, 0.05, 0.52];
    const ax: V3 = [0, 0.5, 0.866];
    b.cyl([c[0] - ax[0] * 0.02, c[1] - ax[1] * 0.02, c[2] - ax[2] * 0.02], [c[0] + ax[0] * 0.02, c[1] + ax[1] * 0.02, c[2] + ax[2] * 0.02], 0.32, 14, MAT.METAL);
    b.beam([0, -0.2, 0.55], [0, 0.18, 0.86], 0.015, 0.015, MAT.METAL);
    b.box(-0.03, 0.15, 0.83, 0.03, 0.22, 0.9, MAT.METAL);
  }, 'wall'));
  const wallLamp = v(build((b) => {
    b.beam([0, 0, 0], [0, 0.05, 0.4], 0.03, 0.03, MAT.METAL);
    b.box(-0.12, -0.04, 0.32, 0.12, 0.05, 0.52, MAT.METAL);
    b.box(-0.09, -0.07, 0.35, 0.09, -0.04, 0.49, MAT.EMISSIVE_WARM);
  }, 'wall'));
  const crate = [
    v(build((b) => {
      // Plastic bottle crate stack (tarp material: hashed saturated colours).
      for (let k = 0; k < 3; k++) {
        const y = k * 0.3;
        b.box(-0.25, y, -0.18, 0.25, y + 0.28, 0.18, MAT.PLASTIC);
        b.box(-0.22, y + 0.28, -0.15, 0.22, y + 0.3, 0.15, MAT.CONCRETE_DARK);
      }
    }, 'ground')),
    v(build((b) => {
      // Wooden-slat crate (corrugated reads as slats), lid ajar.
      b.box(-0.3, 0, -0.22, 0.3, 0.42, 0.22, MAT.CORRUGATED);
      b.obox([0.05, 0.47, 0], [0.98, 0.17, 0], [-0.17, 0.98, 0], [0, 0, 1], 0.32, 0.015, 0.23, MAT.CORRUGATED);
    }, 'ground')),
  ];
  const bin = v(build((b) => {
    b.cyl([0, 0, 0], [0, 0.85, 0], 0.28, 9, MAT.PLASTIC);
    b.cyl([0, 0.85, 0], [0, 0.9, 0], 0.31, 9, MAT.PLASTIC);
    b.obox([0.05, 0.96, 0], [0.9, 0.44, 0], [-0.44, 0.9, 0], [0, 0, 1], 0.3, 0.02, 0.3, MAT.PLASTIC);
  }, 'ground'));
  const drum = v(build((b) => {
    b.cyl([0, 0, 0], [0, 0.88, 0], 0.29, 9, MAT.RUST);
    for (const y of [0.29, 0.59]) b.cyl([0, y - 0.015, 0], [0, y + 0.015, 0], 0.3, 9, MAT.RUST, { caps: false });
  }, 'ground'));
  const bucket = v(build((b) => {
    b.cyl([0, 0, 0], [0, 0.32, 0], 0.15, 8, MAT.PLASTIC);
    b.cyl([0, 0.3, 0], [0, 0.33, 0], 0.165, 8, MAT.PLASTIC, { caps: false });
  }, 'ground'));
  const bag = v(build((b) => {
    b.obox([0, 0.18, 0], [0.9, 0.1, 0.42], [-0.1, 0.99, 0], [-0.42, 0, 0.9], 0.32, 0.18, 0.26, MAT.TARP);
    b.obox([0.05, 0.4, 0.02], [0.9, 0.1, 0.42], [-0.1, 0.99, 0], [-0.42, 0, 0.9], 0.08, 0.06, 0.06, MAT.TARP);
  }, 'ground'));
  const gas = v(build((b) => {
    b.cyl([0, 0, 0], [0, 0.62, 0], 0.15, 8, MAT.METAL);
    b.cyl([0, 0.62, 0], [0, 0.7, 0], 0.08, 8, MAT.METAL);
    b.cyl([0, 0.7, 0], [0, 0.78, 0], 0.03, 6, MAT.RUST);
  }, 'ground'));
  const scooter = v(build((b) => {
    // Small step-through scooter: two wheels, floorboard, rear body, front column, handlebar, seat.
    b.cyl([-0.06, 0.22, -0.55], [0.06, 0.22, -0.55], 0.22, 12, MAT.CONCRETE_DARK);
    b.cyl([-0.06, 0.22, 0.55], [0.06, 0.22, 0.55], 0.22, 12, MAT.CONCRETE_DARK);
    b.box(-0.17, 0.25, -0.15, 0.17, 0.33, 0.35, MAT.METAL);
    b.obox([0, 0.5, -0.4], [1, 0, 0], [0, 0.94, -0.34], [0, 0.34, 0.94], 0.18, 0.2, 0.32, MAT.METAL);
    b.box(-0.15, 0.68, -0.6, 0.15, 0.76, -0.1, MAT.CONCRETE_DARK); // seat
    b.beam([0, 0.3, 0.42], [0, 1.0, 0.28], 0.1, 0.12, MAT.METAL);
    b.beam([-0.34, 1.02, 0.28], [0.34, 1.02, 0.28], 0.03, 0.03, MAT.METAL);
    b.box(-0.07, 0.85, 0.32, 0.07, 0.97, 0.4, MAT.EMISSIVE_WARM); // dead-ish headlamp glass
  }, 'ground'));
  const bottles = v(build((b) => {
    for (let k = 0; k < 5; k++) {
      const x = -0.2 + k * 0.1 + (k % 2) * 0.02;
      const z = (k % 3) * 0.07 - 0.07;
      if (k === 3) {
        b.cyl([x, 0.04, z], [x + 0.25, 0.04, z + 0.05], 0.035, 6, MAT.GLASS); // one knocked over
        continue;
      }
      b.cyl([x, 0, z], [x, 0.22, z], 0.035, 6, MAT.GLASS);
      b.cyl([x, 0.22, z], [x, 0.3, z], 0.013, 5, MAT.GLASS);
    }
    b.cyl([0.25, 0, 0.12], [0.25, 0.12, 0.12], 0.033, 6, MAT.METAL); // can
  }, 'ground'));
  const pot = v(build((b) => {
    // Potted plant (dead zones: a dry stump; the moss shading greens it where alive).
    b.cyl([0, 0, 0], [0, 0.3, 0], 0.2, 8, MAT.PLASTIC);
    b.cyl([0, 0.3, 0], [0, 0.32, 0], 0.17, 8, MAT.RUBBLE);
    for (let k = 0; k < 5; k++) {
      const a = k * 1.3;
      b.beam([0, 0.3, 0], [dcos(a) * 0.25, 0.75 + (k % 2) * 0.2, dsin(a) * 0.25], 0.04, 0.04, MAT.RUBBLE);
    }
  }, 'ground'));
  const chair = v(build((b) => {
    // Plastic stool-chair.
    for (const [x, z] of [[-0.18, -0.18], [0.18, -0.18], [0.18, 0.18], [-0.18, 0.18]] as [number, number][]) b.beam([x, 0, z], [x * 0.85, 0.44, z * 0.85], 0.035, 0.035, MAT.PLASTIC);
    b.box(-0.21, 0.44, -0.21, 0.21, 0.48, 0.21, MAT.PLASTIC);
    b.box(-0.21, 0.48, -0.23, 0.21, 0.85, -0.19, MAT.PLASTIC);
  }, 'ground'));
  const litter = [
    v(build((b) => b.cyl([0, 0, 0], [0, 0.12, 0], 0.033, 6, MAT.PLASTIC), 'ground')),
    v(build((b) => b.cyl([-0.06, 0.033, 0.01], [0.06, 0.03, -0.01], 0.033, 6, MAT.PLASTIC), 'ground')),
    v(build((b) => b.obox([0, 0.006, 0], [0.97, 0.03, 0.24], [-0.03, 1, 0], [-0.24, 0, 0.97], 0.24, 0.006, 0.18, MAT.PAPER), 'ground')),
    v(build((b) => {
      b.box(-0.2, 0, -0.14, 0.2, 0.13, 0.14, MAT.PLASTIC);
      b.box(-0.2, 0.13, -0.14, 0.2, 0.15, 0.14, MAT.PAPER);
    }, 'ground')),
    v(build((b) => {
      b.cyl([-0.1, 0.035, 0], [0.08, 0.035, 0.02], 0.035, 6, MAT.GLASS);
      b.cyl([0.08, 0.035, 0.02], [0.15, 0.03, 0.03], 0.013, 5, MAT.GLASS);
    }, 'ground')),
  ];
  const mailbox = v(build((b) => {
    // Bank of 2 x 3 steel letterboxes with slots and name cards.
    b.box(-0.36, 0, 0, 0.36, 0.5, 0.12, MAT.METAL);
    for (let r = 0; r < 2; r++) {
      for (let k = 0; k < 3; k++) {
        const x = -0.24 + k * 0.24;
        const y = 0.13 + r * 0.24;
        b.box(x - 0.1, y - 0.1, 0.12, x + 0.1, y + 0.1, 0.13, MAT.METAL);
        b.box(x - 0.06, y + 0.04, 0.13, x + 0.06, y + 0.055, 0.135, MAT.CONCRETE_DARK);
        b.box(x - 0.05, y - 0.06, 0.13, x + 0.05, y - 0.02, 0.134, MAT.PAPER);
      }
    }
  }, 'wall'));
  const hoseBox = v(build((b) => {
    b.box(-0.3, 0, 0, 0.3, 0.7, 0.18, MAT.METAL);
    b.box(-0.27, 0.03, 0.18, 0.27, 0.67, 0.19, MAT.GLASS);
    b.cyl([0, 0.38, 0.04], [0, 0.38, 0.15], 0.2, 10, MAT.TARP);
    b.box(-0.25, 0.62, 0.19, 0.25, 0.66, 0.195, MAT.EMISSIVE_WARM);
  }, 'wall'));
  const grate = v(build((b) => {
    b.box(-0.25, 0, -0.18, 0.25, 0.012, 0.18, MAT.RUST);
    for (let k = -4; k <= 4; k++) b.box(-0.23, 0.012, k * 0.038 - 0.008, 0.23, 0.02, k * 0.038 + 0.008, MAT.RUST);
  }, 'ground'));
  const tank = v(build((b) => {
    // Cylindrical water tank on a 4-leg steel stand with a ladder rung, inlet and overflow pipes.
    for (const [x, z] of [[-0.45, -0.45], [0.45, -0.45], [0.45, 0.45], [-0.45, 0.45]] as [number, number][]) b.beam([x, 0, z], [x, 0.9, z], 0.06, 0.06, MAT.RUST);
    b.box(-0.6, 0.9, -0.6, 0.6, 0.98, 0.6, MAT.RUST);
    b.cyl([0, 0.98, 0], [0, 2.1, 0], 0.62, 12, MAT.PLASTIC);
    b.cyl([0, 2.1, 0], [0, 2.2, 0], 0.35, 10, MAT.PLASTIC);
    b.cyl([0.5, 1.9, 0.3], [0.5, 0.05, 0.3], 0.03, 5, MAT.METAL);
    b.cyl([-0.55, 1.2, -0.2], [-0.8, 1.2, -0.2], 0.025, 5, MAT.METAL);
    b.cyl([-0.8, 1.2, -0.2], [-0.8, 0.02, -0.2], 0.025, 5, MAT.METAL);
  }, 'ground'));
  const antenna = v(build((b) => {
    b.cyl([0, 0, 0], [0, 3.2, 0], 0.03, 5, MAT.METAL);
    for (const [y, l] of [[2.0, 0.9], [2.45, 0.7], [2.85, 0.5]] as [number, number][]) b.cyl([-l / 2, y, 0], [l / 2, y, 0], 0.012, 4, MAT.METAL);
    b.cyl([0, 2.85, 0], [0, 2.85, 0.6], 0.012, 4, MAT.METAL);
    for (const a of [0, 2.1, 4.2]) b.cyl([0, 1.6, 0], [dcos(a) * 1.1, 0, dsin(a) * 1.1], 0.006, 3, MAT.METAL, { caps: false });
  }, 'ground'));
  const condenser = v(build((b) => {
    b.box(-0.45, 0.08, -0.3, 0.45, 0.85, 0.3, MAT.METAL);
    b.cyl([0, 0.85, 0], [0, 0.88, 0], 0.27, 10, MAT.CONCRETE_DARK);
    b.box(-0.45, 0, -0.32, -0.38, 0.08, 0.32, MAT.RUST);
    b.box(0.38, 0, -0.32, 0.45, 0.08, 0.32, MAT.RUST);
    b.cyl([0.45, 0.3, 0.1], [0.75, 0.3, 0.1], 0.03, 5, MAT.CABLE);
  }, 'ground'));
  const cowl = v(build((b) => {
    b.cyl([0, 0, 0], [0, 0.7, 0], 0.11, 8, MAT.METAL);
    b.cyl([0, 0.7, 0], [0, 0.95, 0], 0.2, 8, MAT.METAL);
    b.cyl([0, 0.95, 0], [0, 1.0, 0], 0.24, 8, MAT.RUST);
  }, 'ground'));
  return { ac, acLod, junction, meters, vent, dish, wallLamp, crate, bin, drum, bucket, bag, gas, scooter, bottles, pot, chair, litter, mailbox, hoseBox, grate, tank, antenna, condenser, cowl, variants };
}
