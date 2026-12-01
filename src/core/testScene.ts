// Phase 0 test scene (?scene=test): proves renderer, lights, emissive bloom and TAA work end to end.

import * as THREE from 'three/webgpu';

export function buildTestScene(scene: THREE.Scene, camera: THREE.PerspectiveCamera): number {
  scene.background = new THREE.Color(0x07080d);
  scene.fog = new THREE.FogExp2(0x1a0f1c, 0.04);
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(40, 40),
    new THREE.MeshStandardNodeMaterial({ color: 0x202228, roughness: 0.25, metalness: 0 }),
  );
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);
  const boxMat = new THREE.MeshStandardNodeMaterial({ color: 0x6a6e78, roughness: 0.8 });
  for (let i = 0; i < 6; i++) {
    const h = 2 + ((i * 7) % 5);
    const b = new THREE.Mesh(new THREE.BoxGeometry(2, h, 2), boxMat);
    b.position.set(-6 + i * 2.6, h / 2, -4 - (i % 2) * 2);
    scene.add(b);
  }
  const neonCols = [0x22e0ff, 0xff3fa0, 0xffa020];
  neonCols.forEach((c, i) => {
    const m = new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(c).multiplyScalar(6) });
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.4, 8), m);
    tube.rotation.z = Math.PI / 2;
    tube.position.set(-4 + i * 4, 2.6, -2.8);
    scene.add(tube);
    const l = new THREE.PointLight(c, 12, 10, 2);
    l.position.copy(tube.position).add(new THREE.Vector3(0, 0, 0.4));
    scene.add(l);
  });
  scene.add(new THREE.HemisphereLight(0x3a2a40, 0x05070c, 0.6));
  camera.position.set(0, 1.65, 6);
  camera.lookAt(0, 1.8, -3);
  return neonCols.length + 1;
}
