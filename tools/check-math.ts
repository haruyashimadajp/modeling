// Determinism rule checker (PLAN §10), AST-based: walks src/gen recursively, strips types with esbuild, parses
// with acorn and flags
//   - any use of the `Math` identifier that is not a plain, non-computed, non-optional `Math.<allowed>` member
//     access (catches destructuring, aliasing, Math['sin'], Math?.sin, Reflect.get(Math, ...), passing Math around);
//   - the ** and **= operators;
//   - Reflect / globalThis.Math / window.Math style indirection (incl. computed keys of any kind), eval, Function;
//   - imports from outside src/gen that are not on IMPORT_ALLOW (library code can call Math internally: e.g.
//     Vector3.angleTo uses Math.acos). The allowed names are used only for arithmetic / BVH ray queries.
// dmath.ts itself gets a tighter allow-list (the primitives it is built from).
// Types are stripped with Node's stripTypeScriptTypes (keeps source positions); esbuild only as a fallback.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { transformSync } from 'esbuild';
import { stripTypeScriptTypes } from 'node:module';
import { parse } from 'acorn';
import { ancestor } from 'acorn-walk';

export const ALLOWED = new Set(['sqrt', 'abs', 'floor', 'ceil', 'round', 'trunc', 'min', 'max', 'sign', 'fround', 'imul', 'PI']);
const ALLOWED_DMATH = new Set(['sqrt', 'abs', 'round', 'PI']);
/** External value imports src/gen may use (audited: no transcendental Math on the paths src/gen calls). */
export const IMPORT_ALLOW: Record<string, Set<string>> = {
  three: new Set(['Vector3', 'Ray', 'BufferGeometry', 'BufferAttribute', 'DoubleSide']),
  'three-mesh-bvh': new Set(['MeshBVH']),
};

function toJS(file: string, src: string): string {
  if (!file.endsWith('.ts')) return src;
  const emit = process.emitWarning;
  try {
    process.emitWarning = () => {}; // "stripTypeScriptTypes is experimental"
    return stripTypeScriptTypes(src, { mode: 'strip' });
  } catch {
    // e.g. enums / namespaces (not erasable): esbuild handles them, but line numbers then refer to its output.
    console.warn(`check-math: ${file}: type stripping fell back to esbuild; reported line numbers are approximate`);
    return transformSync(src, { loader: 'ts', format: 'esm', target: 'es2022' }).code;
  } finally {
    process.emitWarning = emit;
  }
}

function files(dir: string): string[] {
  const out: string[] = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.(ts|js|mjs)$/.test(f) && !f.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function checkMath(genDir: string): string[] {
  const bad: string[] = [];
  for (const file of files(genDir)) {
    const rel = relative(genDir, file);
    const allowed = rel === 'dmath.ts' ? ALLOWED_DMATH : ALLOWED;
    const js = toJS(file, readFileSync(file, 'utf8'));
    const ast = parse(js, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
    const where = (n: any) => `${rel}:${n.loc.start.line}`;
    ancestor(ast as any, {
      ImportDeclaration(node: any) {
        const from: string = node.source.value;
        if (from.startsWith('.')) return;
        const allow = IMPORT_ALLOW[from];
        for (const sp of node.specifiers) {
          const name = sp.type === 'ImportSpecifier' ? sp.imported.name : '*';
          if (!allow?.has(name)) bad.push(`${where(node)} import ${name} from '${from}' (not on IMPORT_ALLOW)`);
        }
      },
      // Re-exports from outside src/gen (export { X } from 'three', export * from 'three') follow the import rule.
      ExportNamedDeclaration(node: any) {
        if (!node.source || node.source.value.startsWith('.')) return;
        const allow = IMPORT_ALLOW[node.source.value];
        for (const sp of node.specifiers) {
          const name = sp.local.name ?? sp.local.value;
          if (!allow?.has(name)) bad.push(`${where(node)} re-export ${name} from '${node.source.value}' (not on IMPORT_ALLOW)`);
        }
      },
      ExportAllDeclaration(node: any) {
        if (!node.source.value.startsWith('.')) bad.push(`${where(node)} export * from '${node.source.value}'`);
      },
      ImportExpression(node: any) {
        bad.push(`${where(node)} dynamic import`);
      },
      Identifier(node: any, _state: unknown, anc: any[]) {
        if (node.name === 'eval' || node.name === 'Function') {
          bad.push(`${where(node)} ${node.name}`);
          return;
        }
        // Global objects may only be used as `globalThis.foo` (non-computed): aliasing them (const g = globalThis)
        // would let a computed key reach Math.
        if (['globalThis', 'window', 'self', 'global'].includes(node.name)) {
          const parent = anc[anc.length - 2];
          const ok = parent?.type === 'MemberExpression' && parent.object === node && !parent.computed;
          if (!ok) bad.push(`${where(node)} ${node.name} used as a value`);
          return;
        }
        if (node.name !== 'Math' && node.name !== 'Reflect') return;
        const parent = anc[anc.length - 2];
        if (node.name === 'Reflect') {
          bad.push(`${where(node)} Reflect (indirect access)`);
          return;
        }
        // Declarations of a local named Math are suspicious too.
        const ok =
          parent?.type === 'MemberExpression' &&
          parent.object === node &&
          !parent.computed &&
          !parent.optional &&
          parent.property.type === 'Identifier' &&
          allowed.has(parent.property.name);
        if (!ok) {
          const what = parent?.type === 'MemberExpression' && parent.object === node && !parent.computed && parent.property.type === 'Identifier'
            ? `Math.${parent.property.name}` : `Math used as a value (${parent?.type ?? '?'})`;
          bad.push(`${where(node)} ${what}`);
        }
      },
      MemberExpression(node: any) {
        // globalThis.Math / window.Math / self.Math
        if (!node.computed && node.property.type === 'Identifier' && node.property.name === 'Math') bad.push(`${where(node)} indirect Math`);
        // Computed keys: a literal 'Math', or anything non-literal (template, concatenation, variable) on a global.
        if (node.computed && node.property.type === 'Literal' && node.property.value === 'Math') bad.push(`${where(node)} indirect Math`);
        if (node.computed && node.property.type !== 'Literal' && node.object.type === 'Identifier' && ['globalThis', 'window', 'self', 'global'].includes(node.object.name))
          bad.push(`${where(node)} computed access on ${node.object.name}`);
      },
      BinaryExpression(node: any) {
        if (node.operator === '**') bad.push(`${where(node)} ** operator`);
      },
      AssignmentExpression(node: any) {
        if (node.operator === '**=') bad.push(`${where(node)} **= operator`);
      },
    });
  }
  return bad;
}
