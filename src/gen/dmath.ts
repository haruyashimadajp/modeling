// Deterministic math for the generator. Math.sin/cos/atan2/pow/tan are not correctly rounded and differ in the
// last ulp between engines (measured: Node's vs Chromium's V8 on 3-19% of calls; JavaScriptCore can differ again).
// These use only + - * / and Math.sqrt / Math.round (IEEE-exact), so every engine gets bit-identical results.
// Accuracy ~1e-12 on the ranges used here, far beyond what geometry needs.
//
// Rule (PLAN §10): src/gen may only call Math.{sqrt, abs, floor, ceil, round, trunc, min, max, sign, fround, imul}
// and Math.PI, and may not use the ** operator. Everything else goes through this module. test:gen enforces it.

const HALF_PI = 1.5707963267948966;
const QUARTER_PI = 0.7853981633974483;

function sinPoly(r: number): number {
  const r2 = r * r;
  return r * (1 + r2 * (-1 / 6 + r2 * (1 / 120 + r2 * (-1 / 5040 + r2 * (1 / 362880 + r2 * (-1 / 39916800 + r2 * (1 / 6227020800)))))));
}

function cosPoly(r: number): number {
  const r2 = r * r;
  return 1 + r2 * (-1 / 2 + r2 * (1 / 24 + r2 * (-1 / 720 + r2 * (1 / 40320 + r2 * (-1 / 3628800 + r2 * (1 / 479001600 + r2 * (-1 / 87178291200)))))));
}

export function dsin(x: number): number {
  const k = Math.round(x / HALF_PI);
  const r = x - k * HALF_PI;
  const q = ((k % 4) + 4) % 4;
  return q === 0 ? sinPoly(r) : q === 1 ? cosPoly(r) : q === 2 ? -sinPoly(r) : -cosPoly(r);
}

export function dcos(x: number): number {
  return dsin(x + HALF_PI);
}

/** atan for t in [0, 1]. */
function atan01(t: number): number {
  // Reduce to |u| <= tan(pi/8) via atan(t) = pi/4 + atan((t - 1) / (t + 1)).
  let base = 0;
  let u = t;
  if (t > 0.41421356237309503) {
    base = QUARTER_PI;
    u = (t - 1) / (t + 1);
  }
  const u2 = u * u;
  let s = 0;
  let p = u;
  for (let n = 0; n < 16; n++) {
    s += p / (2 * n + 1);
    p *= -u2;
  }
  return base + s;
}

export function datan2(y: number, x: number): number {
  if (x === 0 && y === 0) return 0;
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  let a = ay <= ax ? atan01(ay / ax) : HALF_PI - atan01(ax / ay);
  if (x < 0) a = Math.PI - a;
  return y < 0 ? -a : a;
}

/** sqrt of the sum of squares. Math.hypot is implementation-approximated by the spec (JavaScriptCore differs). */
export function dhypot(...v: number[]): number {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  return Math.sqrt(s);
}
