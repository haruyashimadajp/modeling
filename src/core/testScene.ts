// Phase 0 test scene (?scene=test). Exercises: emissive hue chart (tone-mapping check, 1x..64x),
// bloom, a shadow-casting light, thin catenary wires and a moving emissive bar (TAA stress), and
// glossy ground. ?motion=1 in shot mode lets time run; the camera orbits slowly.

import * as THREE from 'three/webgpu';

export interface TestScene {
  lightCount: number;
  update(time: number): void;
}

export function buildTestScene(scene: THREE.Scene, camera: THREE.PerspectiveCamera): TestScene {
  const bg = new THREE.Color(0x0b0a12);
  scene.background = bg;
  scene.fog = new THREE.FogExp2(bg, 0.035); // fog and background share one colour: no horizon seam
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(60, 60),
    new THREE.MeshStandardNodeMaterial({ color: 0x1c1e24, roughness: 0.22, metalness: 0 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  const boxMat = new THREE.MeshStandardNodeMaterial({ color: 0x6a6e78, roughness: 0.8 });
  for (let i = 0; i < 6; i++) {
    const h = 2 + ((i * 7) % 5);
    const b = new THREE.Mesh(new THREE.BoxGeometry(2, h, 2), boxMat);
    b.position.set(-6.5 + i * 2.6, h / 2, -5 - (i % 2) * 2);
    b.castShadow = b.receiveShadow = true;
    scene.add(b);
  }
  // Hue chart: palette colours at 1x, 4x, 16x, 64x emissive.
  const palette = [0x22e0ff, 0xff2f9a, 0xffa020, 0xff7a1c, 0x9fe870, 0xffd2a0];
  const levels = [1, 4, 16, 64];
  palette.forEach((c, i) => {
    levels.forEach((lv, j) => {
      const m = new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(c).multiplyScalar(lv) });
      const sw = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.05), m);
      sw.position.set(-3.6 + i * 1.45, 0.5 + j * 0.45, -2.2);
      scene.add(sw);
    });
  });
  const neonCols = [0x22e0ff, 0xff2f9a, 0xffa020];
  neonCols.forEach((c, i) => {
    const m = new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(c).multiplyScalar(6) });
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.4, 8), m);
    tube.rotation.z = Math.PI / 2;
    tube.position.set(-4 + i * 4, 3.2, -3.6);
    scene.add(tube);
    const l = new THREE.PointLight(c, 10, 10, 2);
    l.position.copy(tube.position).add(new THREE.Vector3(0, 0, 0.4));
    scene.add(l);
  });
  // Shadow-casting sodium lamp.
  const lamp = new THREE.SpotLight(0xff9a40, 600, 30, Math.PI / 5, 0.5, 2);
  lamp.position.set(5, 7, 2);
  lamp.target.position.set(0, 0, -4);
  lamp.castShadow = true;
  lamp.shadow.mapSize.set(1024, 1024);
  scene.add(lamp, lamp.target);
  // Fan of thin catenary wires (1-3 px at this distance).
  const wireMat = new THREE.MeshStandardNodeMaterial({ color: 0x151515, roughness: 0.5 });
  for (let i = 0; i < 14; i++) {
    const a = new THREE.Vector3(-8, 5.5 + (i % 4) * 0.25, -6 + i * 0.25);
    const b = new THREE.Vector3(8, 5.0 + ((i * 3) % 5) * 0.2, -7 + i * 0.3);
    const mid = a.clone().lerp(b, 0.5);
    mid.y -= 0.8 + (i % 3) * 0.3;
    const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    const w = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.008 + (i % 3) * 0.004, 4), wireMat);
    scene.add(w);
  }
  // Moving emissive bar.
  const mover = new THREE.Mesh(
    new THREE.BoxGeometry(0.08, 1.2, 0.08),
    new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(0xff2f9a).multiplyScalar(8) }),
  );
  scene.add(mover);
  scene.add(new THREE.HemisphereLight(0x1c2438, 0x05070c, 0.5));
  camera.position.set(0, 1.65, 6);
  camera.lookAt(0, 1.8, -3);
  return {
    lightCount: neonCols.length + 2,
    update(time: number) {
      mover.position.set(Math.sin(time * 1.3) * 5, 1.4, -1);
      const a = time * 0.15;
      camera.position.set(Math.sin(a) * 1.5, 1.65, 6 + Math.cos(a) * 0.5);
      camera.lookAt(0, 1.8, -3);
    },
  };
}
