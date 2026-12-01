// Scene assembly from CityData: chunk meshes, water, backdrop.

import * as THREE from 'three/webgpu';
import type { CityData } from '../gen/types';
import { createBlockoutMaterial } from '../materials/blockout';
import { createBackdrop } from './backdrop';

export interface CityScene {
  group: THREE.Group;
  meshes: THREE.Mesh[];
  dispose(): void;
}

export function buildCityScene(city: CityData): CityScene {
  const group = new THREE.Group();
  group.name = 'city';
  const material = createBlockoutMaterial();
  const meshes: THREE.Mesh[] = [];
  for (const c of city.chunks) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(c.position, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(c.normal, 3));
    g.setAttribute('surf', new THREE.BufferAttribute(c.surf, 4, true));
    g.setIndex(new THREE.BufferAttribute(c.index, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    const mesh = new THREE.Mesh(g, material);
    mesh.name = `chunk ${c.key}`;
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = true;
    mesh.castShadow = c.key !== 'far';
    group.add(mesh);
    meshes.push(mesh);
  }
  // Water surfaces (flooded courtyard). Phase 2/4 add ripples and SSR; for now a dark glossy sheet.
  const waterMat = new THREE.MeshStandardNodeMaterial({ color: new THREE.Color(0.008, 0.01, 0.012), roughness: 0.06, metalness: 0 });
  for (let i = 0; i < city.water.length; i += 5) {
    const [x0, z0, x1, z1, y] = city.water.subarray(i, i + 5);
    const w = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), waterMat);
    w.rotation.x = -Math.PI / 2;
    w.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
    w.name = 'water';
    group.add(w);
  }
  const backdrop = createBackdrop(city.backdrop);
  group.add(backdrop);
  return {
    group,
    meshes,
    dispose() {
      for (const m of meshes) m.geometry.dispose();
      material.dispose();
    },
  };
}
