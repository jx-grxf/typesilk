import { describe, expect, it } from "vitest";
import { setupLabel } from "./stats";

describe("setupLabel", () => {
  it("names a ranked setup and a daily the way the boards do", () => {
    expect(setupLabel({ mode: "time", length: 30, language: "english" })).toBe("time 30 · english");
    expect(setupLabel({ mode: "daily", length: 33, language: "german" })).toBe("daily #33 · german");
  });
});
