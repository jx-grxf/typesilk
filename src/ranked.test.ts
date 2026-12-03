import { describe, expect, it } from "vitest";
import {
  attemptSeed,
  isRankedSetup,
  rankedSetup,
  rankedWords,
  setupRecordKey,
  timedWordCount,
  topPercent,
} from "./ranked";
import { DEFAULTS, recordKey } from "./settings";

describe("rankedSetup", () => {
  it("ranks the plain time and words setups", () => {
    expect(rankedSetup(DEFAULTS)).toEqual({ mode: "time", length: 30, language: "english" });
    expect(rankedSetup({ ...DEFAULTS, mode: "words", count: 100, language: "french" })).toEqual({
      mode: "words",
      length: 100,
      language: "french",
    });
  });

  it.each([
    { punctuation: true },
    { numbers: true },
    { wordList: "1k" as const },
    { time: 120 },
    { mode: "quote" as const },
    { mode: "daily" as const },
    { mode: "words" as const, count: 10 },
  ])("leaves out %j", (change) => {
    expect(rankedSetup({ ...DEFAULTS, ...change })).toBeNull();
  });

  it("checks what a request names", () => {
    expect(isRankedSetup("words", 50, "german")).toBe(true);
    expect(isRankedSetup("words", "50", "german")).toBe(false);
    expect(isRankedSetup("time", 15, "constructor")).toBe(false);
    expect(isRankedSetup("perfect", 15, "english")).toBe(false);
  });

  it("files a setup under the same key as the profile's bests", () => {
    const setup = rankedSetup(DEFAULTS)!;
    expect(setupRecordKey(setup)).toBe(recordKey(DEFAULTS));
  });
});

describe("ranked words", () => {
  it("are as long as the setup, or longer than anyone types in the time", () => {
    expect(rankedWords({ mode: "words", length: 25, language: "english" }, 7, 0)).toHaveLength(25);
    expect(rankedWords({ mode: "time", length: 15, language: "german" }, 7, 0)).toHaveLength(timedWordCount(15));
    expect(timedWordCount(60)).toBeGreaterThan(700);
  });

  it("give each attempt its own seed", () => {
    const seeds = new Set(Array.from({ length: 64 }, (_, attempt) => attemptSeed(123456, attempt)));
    expect(seeds.size).toBe(64);
  });
});

describe("topPercent", () => {
  it("rounds up to a tenth and never says 0", () => {
    expect(topPercent(1, 1000)).toBe(0.1);
    expect(topPercent(1, 10_000)).toBe(0.1);
    expect(topPercent(26, 312)).toBe(8.4);
    expect(topPercent(1, 10)).toBe(10);
    expect(topPercent(10, 10)).toBe(100);
    expect(topPercent(1, 0)).toBe(100);
  });
});
