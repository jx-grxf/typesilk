import { afterEach, describe, expect, it } from "vitest";
import { DEFAULTS, GHOST_MODES, loadSettings, normalizeGhost } from "./settings";
import { SOUND_PACKS } from "./sound";
import { browserStorage } from "./storage";
import { SETTINGS_KEY } from "./themes";

function stubStorage(initial: Record<string, string> = {}) {
  browserStorage.clear();
  for (const [key, value] of Object.entries(initial)) browserStorage.setItem(key, value);
}

describe("settings migrations", () => {
  afterEach(() => {
    browserStorage.clear();
  });

  it("migrates legacy boolean ghost values to pace modes", () => {
    expect(normalizeGhost(true)).toBe("pb");
    expect(normalizeGhost(false)).toBe("off");
    for (const mode of GHOST_MODES) expect(normalizeGhost(mode)).toBe(mode);
    expect(normalizeGhost(90)).toBe("90");
    expect(normalizeGhost("invalid")).toBe(DEFAULTS.ghost);
    expect(normalizeGhost(undefined)).toBe(DEFAULTS.ghost);
  });

  it("loads legacy localStorage with ghost boolean and new procedural sound packs", () => {
    stubStorage({ [SETTINGS_KEY]: JSON.stringify({ ghost: true, soundPack: "silk" }) });
    const first = loadSettings();
    expect(first.ghost).toBe("pb");
    expect(first.soundPack).toBe("silk");

    stubStorage({ [SETTINGS_KEY]: JSON.stringify({ ghost: false, soundPack: "thock" }) });
    const second = loadSettings();
    expect(second.ghost).toBe("off");
    expect(second.soundPack).toBe("thock");

    stubStorage({ [SETTINGS_KEY]: JSON.stringify({ ghost: "120", soundPack: "nonexistent" }) });
    const third = loadSettings();
    expect(third.ghost).toBe("120");
    expect(third.soundPack).toBe(DEFAULTS.soundPack);
  });

  it("keeps the mode from before the daily, and never the daily itself", () => {
    stubStorage({ [SETTINGS_KEY]: JSON.stringify({ mode: "daily", lastMode: "words" }) });
    expect(loadSettings().lastMode).toBe("words");
    stubStorage({ [SETTINGS_KEY]: JSON.stringify({ mode: "daily", lastMode: "daily" }) });
    expect(loadSettings().lastMode).toBe(DEFAULTS.lastMode);
    stubStorage({ [SETTINGS_KEY]: JSON.stringify({ mode: "daily" }) });
    expect(loadSettings().lastMode).toBe(DEFAULTS.lastMode);
  });

  it("exposes thock and silk in SOUND_PACKS", () => {
    expect(SOUND_PACKS).toContain("thock");
    expect(SOUND_PACKS).toContain("silk");
  });
});
