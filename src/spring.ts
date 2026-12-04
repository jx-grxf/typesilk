export class Spring {
  x: number;
  v = 0;
  target: number;

  constructor(
    value: number,
    public stiffness: number,
    public damping: number,
  ) {
    this.x = value;
    this.target = value;
  }

  snap(value: number): void {
    this.x = value;
    this.target = value;
    this.v = 0;
  }

  /** Exact analytical solution of x'' + c·x' + k·(x - target) = 0, invariant to frame rate. */
  step(dt: number): void {
    if (dt <= 0) return;
    const k = this.stiffness;
    const c = this.damping;
    const u0 = this.x - this.target;
    const v0 = this.v;

    if (k <= 0) {
      if (c > 0) {
        const decay = Math.exp(-c * dt);
        this.x += (v0 / c) * (1 - decay);
        this.v = v0 * decay;
      } else {
        this.x += v0 * dt;
      }
      return;
    }

    const gamma = c * 0.5;
    const disc = gamma * gamma - k;
    const eps = 1e-8 * k;

    if (disc < -eps) {
      const wd = Math.sqrt(-disc);
      const decay = Math.exp(-gamma * dt);
      const cos = Math.cos(wd * dt);
      const sin = Math.sin(wd * dt);
      const b = (v0 + gamma * u0) / wd;
      this.x = this.target + decay * (u0 * cos + b * sin);
      this.v = decay * ((b * wd - u0 * gamma) * cos - (u0 * wd + b * gamma) * sin);
    } else if (disc <= eps) {
      const decay = Math.exp(-gamma * dt);
      const b = v0 + gamma * u0;
      const pos = u0 + b * dt;
      this.x = this.target + decay * pos;
      this.v = decay * (b - gamma * pos);
    } else {
      const r = Math.sqrt(disc);
      const r1 = -gamma + r;
      const r2 = -gamma - r;
      const c1 = (v0 - r2 * u0) / (2 * r);
      const c2 = u0 - c1;
      const e1 = Math.exp(r1 * dt);
      const e2 = Math.exp(r2 * dt);
      this.x = this.target + c1 * e1 + c2 * e2;
      this.v = c1 * r1 * e1 + c2 * r2 * e2;
    }
  }

  get settled(): boolean {
    return Math.abs(this.target - this.x) < 0.01 && Math.abs(this.v) < 0.05;
  }
}

export const SPRINGS = { soft: [170, 22], snappy: [300, 26] } as const;

/** Publishes both springs as CSS tokens (--spring, --spring-snappy and their -ms durations). */
export function applySpringTokens(root: HTMLElement): {
  soft: ReturnType<typeof springEasing>;
  snappy: ReturnType<typeof springEasing>;
} {
  const soft = springEasing(...SPRINGS.soft);
  const snappy = springEasing(...SPRINGS.snappy);
  root.style.setProperty("--spring", soft.easing);
  root.style.setProperty("--spring-ms", `${soft.duration}ms`);
  root.style.setProperty("--spring-snappy", snappy.easing);
  root.style.setProperty("--spring-snappy-ms", `${snappy.duration}ms`);
  return { soft, snappy };
}

/** Bakes a spring into a CSS linear() easing so WAAPI and CSS can run it off the main thread. */
export function springEasing(stiffness: number, damping: number): { easing: string; duration: number } {
  const spring = new Spring(0, stiffness, damping);
  spring.target = 1;
  const dt = 1 / 60;
  const points: number[] = [0];
  let time = 0;
  while (time < 3 && !(spring.settled && time > 0.05)) {
    spring.step(dt);
    time += dt;
    points.push(spring.x);
  }
  points[points.length - 1] = 1;
  return {
    easing: `linear(${points.map((p) => Number(p.toFixed(3))).join(",")})`,
    duration: Math.round(time * 1000),
  };
}
