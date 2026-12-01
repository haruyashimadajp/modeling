// Top-down plan of a generated city as SVG (towers with heights/roles, open spaces, walkways, route,
// viewpoints with view direction). Debug aid:  npx tsx tools/plan.ts --seed=1 > tmp/plan-1.svg

import { generateCity } from '../src/gen/generate';

const seed = Number((process.argv.find((a) => a.startsWith('--seed=')) ?? '--seed=1').slice(7));
const c = generateCity({ seed, backdropDensity: 1, ao: false });
const S = 12; // px per m
const O = 30 * S;
const X = (x: number) => (x * S + O).toFixed(1);
const Z = (z: number) => (z * S + O).toFixed(1);
const out: string[] = [];
out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${O * 2}" height="${O * 2 + 40}" style="background:#111;font:11px monospace">`);
const rect = (r: { x0: number; z0: number; x1: number; z1: number }, fill: string, stroke = 'none', op = 1) =>
  out.push(`<rect x="${X(r.x0)}" y="${Z(r.z0)}" width="${((r.x1 - r.x0) * S).toFixed(1)}" height="${((r.z1 - r.z0) * S).toFixed(1)}" fill="${fill}" stroke="${stroke}" fill-opacity="${op}"/>`);
rect({ x0: -24, z0: -24, x1: 24, z1: 24 }, '#1b1b1b', '#444');
rect(c.layout.street, '#222');
for (const a of c.layout.alleys) rect(a, '#3a3020');
rect(c.layout.market, '#4a3a20');
rect(c.layout.courtyard.rect, '#203038');
rect(c.layout.courtyard.pool, '#10405a');
const colors: Record<string, string> = { stair: '#2a7', collapse: '#a33', rooftop: '#77c', tall: '#888', filler: '#555', annex: '#444' };
for (const t of c.layout.towers) {
  rect(t.rect, colors[t.role], '#000');
  for (const tier of t.tiers.slice(1)) rect(tier.rect, 'none', '#bbb');
  out.push(`<text x="${X(t.rect.x0) + 3}" y="${+Z(t.rect.z0) + 13}" fill="#fff">${t.role} ${t.floors}f</text>`);
}
rect(c.circulation.core.rect, '#6f6', '#000', 0.6);
for (const w of c.circulation.walkways) rect(w.rect, w.route ? '#ff0' : '#aa0', 'none', 0.8);
out.push(`<polyline fill="none" stroke="#f0f" stroke-width="1.5" points="${c.circulation.route.map((p) => `${X(p.x)},${Z(p.z)}`).join(' ')}"/>`);
for (const v of c.viewpoints) {
  const dx = -Math.sin(v.yaw) * 4;
  const dz = -Math.cos(v.yaw) * 4;
  out.push(`<line x1="${X(v.pos.x)}" y1="${Z(v.pos.z)}" x2="${X(v.pos.x + dx)}" y2="${Z(v.pos.z + dz)}" stroke="#0ff" stroke-width="2"/>`);
  out.push(`<circle cx="${X(v.pos.x)}" cy="${Z(v.pos.z)}" r="4" fill="#0ff"/><text x="${+X(v.pos.x) + 6}" y="${Z(v.pos.z)}" fill="#0ff">${v.name} y${v.pos.y.toFixed(1)}</text>`);
}
for (const l of c.lights) out.push(`<circle cx="${X(l.pos.x)}" cy="${Z(l.pos.z)}" r="2" fill="#fa0"/>`);
out.push(`<text x="10" y="${O * 2 + 25}" fill="#ccc">seed ${seed} hash ${c.hash} mirrored ${c.layout.mirrored}</text></svg>`);
console.log(out.join('\n'));
