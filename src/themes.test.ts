import { describe, expect, it } from "vitest";
import { shownTheme, THEMES, themeLevel, themesOpenedBetween } from "./settings";
import { themeBootScript } from "./themes";

describe("level themes", () => {
  it("keeps the first four open", () => {
    expect(THEMES.filter((theme) => themeLevel(theme) === 1)).toEqual(["noir", "paper", "forest", "klein"]);
  });

  it("falls back to noir until the level is reached", () => {
    expect(shownTheme("plum", 9)).toBe("noir");
    expect(shownTheme("plum", 10)).toBe("plum");
    expect(shownTheme("paper", 1)).toBe("paper");
  });

  it("names what a level up opens", () => {
    expect(themesOpenedBetween(4, 5)).toEqual(["ash"]);
    expect(themesOpenedBetween(9, 16)).toEqual(["plum", "sepia"]);
    expect(themesOpenedBetween(5, 6)).toEqual([]);
  });
});

describe("themeBootScript", () => {
  const boot = (stored: unknown, lessTransparency = false) => {
    const root = { dataset: {} as Record<string, string> };
    const run = new Function("localStorage", "document", "matchMedia", themeBootScript());
    run({ getItem: () => JSON.stringify(stored) }, { documentElement: root }, (query: string) => ({
      matches: lessTransparency && query.includes("reduced-transparency"),
    }));
    return root.dataset;
  };

  it("applies a saved theme and glass setting before the first paint", () => {
    expect(boot({ theme: "paper", glass: false })).toEqual({ theme: "paper", glass: "off" });
    expect(boot({ theme: "nope" })).toEqual({});
  });

  it("draws the controls flat when the system asks for less transparency", () => {
    expect(boot({}, true)).toEqual({ glass: "off" });
  });
});
