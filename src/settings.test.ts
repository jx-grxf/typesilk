import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULTS, GHOST_MODES, loadSettings, normalizeGhost } from "./settings";
import { SOUND_PACKS } from "./sound";
import { SETTINGS_KEY } from "./themes";

function stubStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => map.set(k, v),
    removeItem: (k: string) => map.delete(k),
  });
}

describe("settings migrations", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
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

  it("exposes thock and silk in SOUND_PACKS", () => {
    expect(SOUND_PACKS).toContain("thock");
    expect(SOUND_PACKS).toContain("silk");
  });
});
