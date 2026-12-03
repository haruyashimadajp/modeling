// Rain-drop ripples, shared by the uber material's puddles and the planar flood water so both are rained on alike.
// Expanding rings in two jittered grids (6 and 8.3 cells per metre, ~10 cm rings); each cell is live for only
// ~35 % of its cycles (a fresh hash per cycle), so the surface shows scattered drops instead of a stamped pattern.
// Faded out with distance: past ~8 m individual rings would only alias.

import * as TSL from 'three/tsl';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;
const { Fn, vec2, float, int, uint, hash, floor, fract, length, max, sin, exp, abs, smoothstep, select, positionWorld, cameraPosition } = TSL as any;

/** Gradient (tangent-plane xy, metres) of the ripple height field at p (metres) and time t (s). Unscaled. */
export const rainRipple = Fn(([p, t]: [N, N]) => {
  let g: N = vec2(0, 0);
  for (let k = 0; k < 2; k++) {
    const q: N = p.mul(k === 0 ? 6.0 : 8.3).add(vec2(k * 0.37, k * 0.71));
    const c: N = floor(q);
    const f: N = fract(q);
    const cx: N = uint(int(c.x));
    const cy: N = uint(int(c.y));
    const h1: N = hash(cx.mul(uint(73856093)).bitXor(cy.mul(uint(19349663))).add(uint(k * 7)));
    const h2: N = hash(cx.mul(uint(83492791)).bitXor(cy.mul(uint(2971215073))).add(uint(k * 13)));
    const tc: N = t.mul(0.8 + k * 0.23).add(h1);
    const ph: N = fract(tc);
    const cyc: N = uint(int(floor(tc)));
    const live: N = hash(cx.mul(uint(2654435761)).bitXor(cy.mul(uint(40503))).bitXor(cyc.mul(uint(97))).add(uint(k * 31))).lessThan(0.35);
    const ctr: N = vec2(h1.mul(0.5).add(0.25), h2.mul(0.5).add(0.25));
    const dv: N = f.sub(ctr);
    const d: N = length(dv);
    const r: N = ph.mul(0.5);
    const ring: N = sin(d.sub(r).mul(55)).mul(exp(abs(d.sub(r)).mul(-18))).mul(float(1).sub(ph).mul(float(1).sub(ph)))
      .mul(float(1).sub(smoothstep(0.35, 0.5, d))).mul(select(live, float(1), float(0)));
    g = g.add(dv.div(max(d, 0.001)).mul(ring));
  }
  return g;
});

/** 1 near the camera, 0 beyond ~9 m (rings would alias). */
export const rippleFade = (): N => smoothstep(9.0, 4.5, length(positionWorld.sub(cameraPosition)));
