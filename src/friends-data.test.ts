import { describe, expect, it } from "vitest";
import { liveStreak, previousDay, sharedStreak } from "./friends-data";

describe("shared streaks", () => {
  const set = (...days: string[]) => new Set(days);

  it("counts the days in a row both typed, up to today", () => {
    expect(
      sharedStreak(set("2026-12-04", "2026-12-03", "2026-12-02"), set("2026-12-04", "2026-12-03"), "2026-12-04"),
    ).toBe(2);
  });

  it("keeps yesterday's streak while one of you hasn't typed today yet", () => {
    expect(sharedStreak(set("2026-12-04", "2026-12-03"), set("2026-12-03", "2026-12-02"), "2026-12-04")).toBe(1);
  });

  it("is over once a day in between was missed", () => {
    expect(sharedStreak(set("2026-12-02"), set("2026-12-02"), "2026-12-04")).toBe(0);
  });

  it("crosses months and years", () => {
    expect(previousDay("2027-01-01")).toBe("2026-12-31");
    expect(previousDay("2028-03-01")).toBe("2028-02-29");
  });
});

describe("a friend's own streak", () => {
  it("still counts the day after the last one typed, and not after that", () => {
    const card = { level: 3, streakDays: 5, lastDay: "2026-12-03", words: 100 };
    expect(liveStreak(card, "2026-12-04")).toBe(5);
    expect(liveStreak(card, "2026-12-05")).toBe(0);
  });
});
