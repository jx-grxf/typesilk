import { describe, expect, it } from "vitest";
import { FlowMeter } from "./flow";
import { Spring, springEasing } from "./spring";

describe("Spring (analytical damped harmonic oscillator)", () => {
  it.each([
    ["underdamped", 400, 16],
    ["critically damped", 400, 40],
    ["overdamped", 400, 64],
  ])("is framerate-invariant across 60, 120, 144 and 240 Hz (%s)", (_regime, stiffness, damping) => {
    const duration = 0.25;
    const simulate = (hz: number) => {
      const spring = new Spring(0, stiffness, damping);
      spring.target = 120;
      spring.v = 35;
      const steps = Math.round(duration * hz);
      const dt = duration / steps;
      for (let i = 0; i < steps; i++) spring.step(dt);
      return { x: spring.x, v: spring.v };
    };

    const ref = simulate(60);
    for (const hz of [120, 144, 240]) {
      const actual = simulate(hz);
      expect(actual.x).toBeCloseTo(ref.x, 9);
      expect(actual.v).toBeCloseTo(ref.v, 9);
    }
  });

  it("matches the closed-form solution for critically damped motion", () => {
    // k = 100, c = 20 => gamma = 10, u(0) = -10, v(0) = 0
    // u(t) = -10 * (1 + 10t) * e^(-10t)
    const spring = new Spring(0, 100, 20);
    spring.target = 10;
    const t = 0.15;
    spring.step(t);
    const expectedX = 10 - 10 * (1 + 10 * t) * Math.exp(-10 * t);
    const expectedV = 1000 * t * Math.exp(-10 * t);
    expect(spring.x).toBeCloseTo(expectedX, 10);
    expect(spring.v).toBeCloseTo(expectedV, 10);
  });

  it("never overshoots when critically damped or overdamped from rest", () => {
    for (const [k, c] of [
      [620, 2 * Math.sqrt(620)],
      [620, 60],
    ] as const) {
      const spring = new Spring(0, k, c);
      spring.target = 100;
      for (let i = 0; i < 240; i++) {
        spring.step(1 / 120);
        expect(spring.x).toBeLessThanOrEqual(100 + 1e-9);
        expect(spring.x).toBeGreaterThanOrEqual(0);
      }
      expect(spring.settled).toBe(true);
    }
  });

  it("handles zero/negative dt and snap cleanly", () => {
    const spring = new Spring(5, 300, 26);
    spring.target = 50;
    spring.step(0);
    spring.step(-0.01);
    expect(spring.x).toBe(5);
    expect(spring.v).toBe(0);

    spring.step(0.05);
    expect(spring.x).toBeGreaterThan(5);
    spring.snap(42);
    expect(spring.x).toBe(42);
    expect(spring.target).toBe(42);
    expect(spring.v).toBe(0);
    expect(spring.settled).toBe(true);
  });

  it("bakes a valid CSS linear() easing curve", () => {
    const { easing, duration } = springEasing(300, 26);
    expect(easing.startsWith("linear(0,")).toBe(true);
    expect(easing.endsWith(",1)")).toBe(true);
    expect(duration).toBeGreaterThan(100);
    expect(duration).toBeLessThan(3000);
  });
});

describe("FlowMeter", () => {
  it("updates identically at 60 Hz and 120 Hz", () => {
    const run = (hz: number) => {
      const flow = new FlowMeter();
      flow.key(0, true, 1);
      flow.key(150, true, 2);
      flow.key(300, true, 3);
      const steps = hz;
      for (let i = 0; i < steps; i++) flow.update(1 / hz);
      return flow.value;
    };
    expect(run(120)).toBeCloseTo(run(60), 10);
  });
});
