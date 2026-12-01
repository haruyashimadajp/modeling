// First-person controller (PLAN.md §5.10): eye height 1.65 m, capsule collision, step-up 0.35 m,
// gravity/jump, run, optional head bob, fly/noclip for debugging. Input-agnostic: feed it an intent.

import { Vector3 } from 'three';
import type { CollisionWorld } from './collision';

export interface MoveIntent {
  forward: number; // -1..1
  right: number; // -1..1
  run: boolean;
  jump: boolean;
  up?: number; // fly mode
}

export const PLAYER = {
  eye: 1.65,
  radius: 0.3,
  height: 1.8,
  stepUp: 0.35,
  walk: 1.7,
  runSpeed: 4.2,
  accel: 14,
  gravity: 9.81,
  jumpSpeed: 3.6,
  snap: 0.3,
};

export class PlayerController {
  /** Feet position. */
  readonly pos = new Vector3();
  readonly vel = new Vector3();
  yaw = 0;
  pitch = 0;
  grounded = false;
  fly = false;
  headBob = true;
  private bobPhase = 0;
  private eyeY = 0;
  private corr = new Vector3();
  /** Last position where the player stood on ground (kill-plane respawn). */
  readonly safe = new Vector3();
  private static readonly PROBES: readonly [number, number][] = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];

  constructor(private world: CollisionWorld | null) {}

  teleport(x: number, y: number, z: number): void {
    this.pos.set(x, y, z);
    this.vel.set(0, 0, 0);
    this.eyeY = y + PLAYER.eye;
    this.grounded = false;
    this.settle();
  }

  /** Snap to the ground under the current position (used after teleports). Casts from head height. */
  settle(): void {
    if (!this.world) return;
    const g = this.world.ground(this.pos.x, this.pos.y + PLAYER.height, this.pos.z, PLAYER.height + 3);
    if (g !== null) {
      this.pos.y = g;
      this.grounded = true;
      this.eyeY = g + PLAYER.eye;
      this.safe.copy(this.pos);
    }
  }

  update(dt: number, it: MoveIntent): void {
    if (dt <= 0) return;
    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) this.step(h, it);
    // Eye smoothing (stairs / step-ups) and head bob.
    const target = this.pos.y + PLAYER.eye;
    const k = 1 - Math.exp(-dt * 18);
    this.eyeY = this.fly ? target : this.eyeY + (target - this.eyeY) * k;
    if (Math.abs(target - this.eyeY) > 0.5) this.eyeY = target;
    const speed = Math.hypot(this.vel.x, this.vel.z);
    if (this.grounded && speed > 0.2) this.bobPhase += dt * speed * 4.2;
  }

  eye(out: Vector3): Vector3 {
    const bob = this.headBob && this.grounded && !this.fly ? Math.sin(this.bobPhase) * 0.025 : 0;
    return out.set(this.pos.x, this.eyeY + bob, this.pos.z);
  }

  private step(h: number, it: MoveIntent): void {
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    // yaw 0 looks -z; forward = (-sin, -cos), right = (cos, -sin)
    let wx = -sin * it.forward + cos * it.right;
    let wz = -cos * it.forward - sin * it.right;
    const wl = Math.hypot(wx, wz);
    if (wl > 1) {
      wx /= wl;
      wz /= wl;
    }
    const speed = this.fly ? (it.run ? 12 : 4) : it.run ? PLAYER.runSpeed : PLAYER.walk;
    const a = 1 - Math.exp(-h * PLAYER.accel);
    this.vel.x += (wx * speed - this.vel.x) * a;
    this.vel.z += (wz * speed - this.vel.z) * a;
    if (this.fly || !this.world) {
      this.vel.y = (it.up ?? 0) * speed;
      this.pos.addScaledVector(this.vel, h);
      return;
    }
    if (this.grounded && it.jump) {
      this.vel.y = PLAYER.jumpSpeed;
      this.grounded = false;
    }
    if (!this.grounded) this.vel.y -= PLAYER.gravity * h;
    this.pos.addScaledVector(this.vel, h);

    // Walls: capsule from above step height to head. Only the horizontal part of the push-out is applied
    // (plus downward for ceilings): an upward push would let a jumping player ride over rails and parapets.
    // Climbing is done exclusively by the ground probes below, which are limited to the step-up height.
    const yA = this.pos.y + PLAYER.stepUp + PLAYER.radius;
    const yB = this.pos.y + PLAYER.height - PLAYER.radius;
    this.world.resolveCapsule(this.pos.x, yA, yB, this.pos.z, PLAYER.radius, this.corr);
    this.pos.x += this.corr.x;
    this.pos.z += this.corr.z;
    if (this.corr.y < -1e-4) {
      this.pos.y += this.corr.y;
      if (this.vel.y > 0) this.vel.y = 0; // ceiling
    }

    // Ground: highest of 5 rays starting exactly at step-up height.
    const from = this.pos.y + PLAYER.stepUp;
    const reach = PLAYER.stepUp + (this.grounded ? PLAYER.snap : 0.02);
    let best: number | null = null;
    const r = PLAYER.radius * 0.6;
    for (const [ox, oz] of PlayerController.PROBES) {
      const g = this.world.ground(this.pos.x + ox * r, from, this.pos.z + oz * r, reach);
      if (g !== null && (best === null || g > best)) best = g;
    }
    if (best !== null && this.vel.y <= 0.01) {
      this.pos.y = best;
      this.vel.y = 0;
      this.grounded = true;
      this.safe.copy(this.pos);
    } else {
      this.grounded = false;
    }
    // Kill plane: anything that falls out of the world respawns at the last safe point.
    if (this.pos.y < -20) {
      this.pos.copy(this.safe);
      this.vel.set(0, 0, 0);
    }
  }
}
