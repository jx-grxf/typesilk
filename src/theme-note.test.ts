import { describe, expect, it } from "vitest";
import { themeNote } from "./ui";

describe("the theme note in settings", () => {
  it("names only the levels still ahead, and stops once every theme is open", () => {
    expect(themeNote(1)).toBe("more open up at level 5, 10, 15, 20 and 30");
    expect(themeNote(16)).toBe("more open up at level 20 and 30");
    expect(themeNote(25)).toBe("more open up at level 30");
    expect(themeNote(32)).toBe("every theme is open");
  });
});
