import { describe, expect, it } from "vitest";
import { rarityText } from "./badge-rarity";

describe("rarityText", () => {
  it("names the share of typists", () => {
    expect(rarityText(2.4)).toBe("2.4% of typists");
    expect(rarityText(100)).toBe("100% of typists");
  });

  it("never says nobody has an earned badge", () => {
    expect(rarityText(0)).toBe("under 0.1% of typists");
  });
});
