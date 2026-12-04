import { afterEach, describe, expect, it, vi } from "vitest";
import { eventTime } from "./dom";
import { buildRunInsight } from "./results";

describe("buildRunInsight", () => {
  it("highlights a clean personal best with zero backspaces", () => {
    const insight = buildRunInsight({
      accuracy: 100,
      consistency: 90,
      seconds: 30,
      series: [90, 92, 91, 93],
      backspaces: 0,
      isBest: true,
      failed: false,
    });
    expect(insight).toEqual([{ text: "cleanest best yet" }]);
  });

  it("combines steady rhythm with a tripped letter pair", () => {
    const insight = buildRunInsight({
      accuracy: 96,
      consistency: 91,
      seconds: 30,
      series: [80, 81, 80, 82],
      backspaces: 2,
      isBest: false,
      failed: false,
      runPairs: {
        th: { hits: 6, misses: 2, time: 600, timed: 6 },
        in: { hits: 5, misses: 0, time: 350, timed: 5 },
      },
    });
    expect(insight).toEqual([{ text: "steady rhythm" }, { text: "tripped on ", highlight: "th" }]);
  });

  it("spots a negative split and the cleanest smooth pair", () => {
    const insight = buildRunInsight({
      accuracy: 99.5,
      consistency: 84,
      seconds: 30,
      series: [72, 74, 86, 88],
      backspaces: 1,
      isBest: false,
      failed: false,
      runPairs: {
        in: { hits: 5, misses: 0, time: 250, timed: 5 }, // 50ms avg
        th: { hits: 5, misses: 0, time: 500, timed: 5 }, // 100ms avg
        re: { hits: 5, misses: 0, time: 550, timed: 5 }, // 110ms avg
      },
    });
    expect(insight).toEqual([{ text: "strong finish" }, { text: "cleanest on ", highlight: "in" }]);
  });

  it("reports tripped pair on failed perfect runs", () => {
    const insight = buildRunInsight({
      accuracy: 95,
      consistency: 80,
      seconds: 8,
      series: [80, 82],
      backspaces: 0,
      isBest: false,
      failed: true,
      runPairs: { er: { hits: 2, misses: 1, time: 200, timed: 2 } },
    });
    expect(insight).toEqual([{ text: "tripped on ", highlight: "er" }]);
  });
});

describe("eventTime", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses event.timeStamp when it matches performance.now()'s clock", () => {
    vi.spyOn(performance, "now").mockReturnValue(5000);
    expect(eventTime({ timeStamp: 4994.2 })).toBe(4994.2);
  });

  it("falls back to performance.now() when event.timeStamp is zero or epoch-based", () => {
    vi.spyOn(performance, "now").mockReturnValue(5000);
    expect(eventTime({ timeStamp: 0 })).toBe(5000);
    expect(eventTime({ timeStamp: 1_730_000_000_000 })).toBe(5000);
    expect(eventTime({ timeStamp: Number.NaN })).toBe(5000);
  });
});
