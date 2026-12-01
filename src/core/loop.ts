// Frame clock. In shot mode simulation time is frozen at params.time so every screenshot is reproducible;
// otherwise it advances with wall time (dt clamped so a stall does not teleport the player).

export class Clock {
  /** Simulation time in seconds. */
  time: number;
  /** Simulation step of the last frame in seconds. */
  dt = 0;
  /** Wall-clock frame time in ms (for stats). */
  frameMs = 0;
  frame = 0;
  private last = performance.now();

  constructor(private frozen: boolean, startTime: number) {
    this.time = startTime;
  }

  tick(): void {
    const now = performance.now();
    this.frameMs = now - this.last;
    this.last = now;
    this.dt = this.frozen ? 0 : Math.min(0.1, this.frameMs / 1000);
    this.time += this.dt;
    this.frame++;
  }
}
