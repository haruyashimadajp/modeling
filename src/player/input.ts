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

  intent(): MoveIntent {
    const k = (c: string) => (this.keys.has(c) ? 1 : 0);
    return {
      forward: k('KeyW') + k('ArrowUp') - k('KeyS') - k('ArrowDown'),
      right: k('KeyD') + k('ArrowRight') - k('KeyA') - k('ArrowLeft'),
      run: this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'),
      jump: this.keys.has('Space'),
      up: k('KeyE') - k('KeyQ'),
    };
  }

  /** Mouse delta since last call (pixels). */
  look(): [number, number] {
    const r: [number, number] = [this.dx, this.dy];
    this.dx = 0;
    this.dy = 0;
    return r;
  }
}
