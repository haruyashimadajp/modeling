// Keyboard + pointer-lock mouse input. Produces a MoveIntent and yaw/pitch deltas for the controller.

import type { MoveIntent } from './controller';

export class Input {
  private keys = new Set<string>();
  private dx = 0;
  private dy = 0;
  locked = false;
  onKey: ((code: string) => void) | null = null;

  constructor(el: HTMLElement) {
    el.addEventListener('click', () => {
      if (!this.locked) el.requestPointerLock?.();
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === el;
      document.getElementById('hint')?.classList.toggle('hidden', this.locked);
    });
    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.dx += e.movementX;
      this.dy += e.movementY;
    });
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      this.onKey?.(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  private readonly it: MoveIntent = { forward: 0, right: 0, run: false, jump: false, up: 0 };
  private readonly lk: [number, number] = [0, 0];

  /** Current intent (reused object: read it, don't keep it). */
  intent(): MoveIntent {
    const k = (c: string) => (this.keys.has(c) ? 1 : 0);
    const it = this.it;
    it.forward = k('KeyW') + k('ArrowUp') - k('KeyS') - k('ArrowDown');
    it.right = k('KeyD') + k('ArrowRight') - k('KeyA') - k('ArrowLeft');
    it.run = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    it.jump = this.keys.has('Space');
    it.up = k('KeyE') - k('KeyQ');
    return it;
  }

  /** Mouse delta since last call (pixels). Reused tuple. */
  look(): [number, number] {
    this.lk[0] = this.dx;
    this.lk[1] = this.dy;
    this.dx = 0;
    this.dy = 0;
    return this.lk;
  }
}
