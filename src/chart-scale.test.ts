import { describe, expect, it } from "vitest";
import { niceMax } from "./chart-scale";

describe("niceMax", () => {
  it.each([1, 9, 19, 42, 61, 99, 118, 125, 151, 249, 320])("gives %d an axis with whole ticks", (peak) => {
    const max = niceMax(peak);
    expect(max).toBeGreaterThanOrEqual(peak);
    expect(Number.isInteger(max / 2)).toBe(true);
    expect((max / 2) % 5).toBe(0);
  });

  it("keeps the axis close to the peak", () => {
    expect(niceMax(42)).toBe(60);
    expect(niceMax(118)).toBe(150);
    expect(niceMax(151)).toBe(200);
  });
});
