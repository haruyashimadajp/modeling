// ?scene=textures — inspection view of the baked material arrays: row 1 decoded albedo, row 2 normals,
// row 3 height (r) / cavity (g) / roughness (b). Each tile shows 2x2 repeats to expose seams.

import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { LAYER_COUNT, type MaterialTextures } from '../materials/textures';

/* eslint-disable @typescript-eslint/no-explicit-any */
const { texture, uv, vec3, vec4, int } = TSL as any;

export function buildTextureScene(scene: THREE.Scene, camera: THREE.PerspectiveCamera, tex: MaterialTextures): number {
  scene.background = new THREE.Color(0x101014);
  const cols = LAYER_COUNT;
  const w = 1;
  for (let L = 0; L < cols; L++) {
    for (let row = 0; row < 3; row++) {
      const m = new THREE.MeshBasicNodeMaterial();
      const t = uv().mul(2);
      const a = texture(tex.albedo, t).depth(int(L));
      const d = texture(tex.detail, t).depth(int(L));
      m.colorNode =
        row === 0 ? vec4(a.rgb.mul(a.rgb), 1) : row === 1 ? vec4(d.r, d.g, 1, 1) : vec4(vec3(d.b, d.a, a.a), 1);
      const q = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.96, w * 0.96), m);
      q.position.set((L - (cols - 1) / 2) * w, (1 - row) * w, 0);
      scene.add(q);
    }
  }
  camera.position.set(0, 0, 3.6);
  camera.lookAt(0, 0, 0);
  return 0;
}
