import { describe, expect, it } from "vitest";
import { plural, setupLabel } from "./stats";

describe("setupLabel", () => {
  it("names a ranked setup and a daily the way the boards do", () => {
    expect(setupLabel({ mode: "time", length: 30, language: "english" })).toBe("time 30 · english");
    expect(setupLabel({ mode: "daily", length: 33, language: "german" })).toBe("daily #33 · german");
  });
});

describe("plural", () => {
  it("follows the count", () => {
    expect(plural(1, "verified run", "verified runs")).toBe("verified run");
    expect(plural(0, "verified run", "verified runs")).toBe("verified runs");
    expect(plural(2, "typist", "typists")).toBe("typists");
  });
});
