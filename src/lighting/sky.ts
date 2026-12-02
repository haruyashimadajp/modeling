// Night sky: low overcast lit from below by city glow (sodium orange shading into magenta at the horizon,
// blue-black at the zenith). A back-faced sphere; fog colour is derived from the same horizon colour.

import * as THREE from 'three/webgpu';
import { positionLocal, normalize, vec3, smoothstep, mix, float, atan, sin } from 'three/tsl';

export const HORIZON = new THREE.Color(0.11, 0.05, 0.055);
export const FOG = new THREE.Color(0.05, 0.03, 0.04);

export function createSky(): THREE.Mesh {
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false });
  const d = normalize(positionLocal);
  const h = d.y;
  const zenith = vec3(0.003, 0.004, 0.009);
  const mid = vec3(0.03, 0.016, 0.03);
  const horizon = vec3(HORIZON.r, HORIZON.g, HORIZON.b);
  const sodium = vec3(0.16, 0.07, 0.025);
  // Glow varies around the horizon (brighter in a few directions, like districts).
  const az = atan(d.z, d.x);
  const district = sin(az.mul(3.0).add(1.3)).mul(0.5).add(0.5).mul(sin(az.mul(7.0)).mul(0.25).add(0.75));
  const glow = mix(horizon, sodium, district.mul(0.6));
  let c = mix(glow, mid, smoothstep(0.0, 0.18, h));
  c = mix(c, zenith, smoothstep(0.15, 0.7, h));
  c = mix(c, vec3(0.01, 0.008, 0.01), smoothstep(0.0, -0.1, h));
  mat.colorNode = c.mul(float(1));
  mat.fog = false;
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1500, 32, 16), mat);
  sky.name = 'sky';
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  return sky;
}

/**
 * Environment map for reflections / ambient specular: the city-glow sky dome prefiltered with PMREM, so wet
 * surfaces and glass pick up the low orange-magenta overcast at grazing angles. Rendered once at load.
 */
export function createSkyEnvironment(renderer: THREE.WebGPURenderer): THREE.Texture {
  const s = new THREE.Scene();
  s.add(createSky());
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(s, 0, 0.1, 2000);
  pmrem.dispose();
  return rt.texture;
}
