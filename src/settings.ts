import { QUOTE_LENGTHS, type QuoteLength } from "./quotes";
import { SOUND_PACKS, type SoundPack } from "./sound";
import { browserStorage } from "./storage";
import { SETTINGS_KEY as KEY, THEME_LEVELS, THEMES, type Theme } from "./themes";
import { effectiveSize, type Language, WORD_LIST_SIZES, type WordListSize } from "./words";

export const MODES = ["time", "words", "quote", "zen", "custom", "perfect", "endless", "train"] as const;
/** The daily lives in the header, not in the mode bar. */
export type Mode = (typeof MODES)[number] | "daily";
export const GOALS = [0, 100, 300, 500, 1000] as const;
export { THEME_LEVELS, THEMES, type Theme } from "./themes";

export const themeLevel = (theme: Theme): number => THEME_LEVELS[theme] ?? 1;

/** The theme to draw: a saved theme the level doesn't reach yet, say on a fresh device, falls back to noir. */
export const shownTheme = (theme: Theme, level: number): Theme => (themeLevel(theme) <= level ? theme : "noir");

export const themesOpenedBetween = (before: number, after: number): Theme[] =>
  THEMES.filter((theme) => themeLevel(theme) > before && themeLevel(theme) <= after);
export const LAYOUTS = ["tape", "lines", "classic"] as const;
export type Layout = (typeof LAYOUTS)[number];
export type TextSize = "s" | "m" | "l";
export const FONTS = ["serif", "mono"] as const;
export type Font = (typeof FONTS)[number];
export const CARETS = ["line", "block", "underline"] as const;
export type CaretStyle = (typeof CARETS)[number];
export const CARET_MOTIONS = ["off", "snappy", "smooth"] as const;
export type CaretMotion = (typeof CARET_MOTIONS)[number];
export const GHOST_MODES = ["off", "pb", "60", "90", "120"] as const;
export type GhostMode = (typeof GHOST_MODES)[number];

/** Backwards-compatible migration from the older boolean ghost flag to selectable pace targets. */
export function normalizeGhost(value: unknown): GhostMode {
  if (value === true) return "pb";
  if (value === false) return "off";
  if (typeof value === "number") {
    const asString = String(value) as GhostMode;
    if (GHOST_MODES.includes(asString)) return asString;
  }
  if (typeof value === "string" && GHOST_MODES.includes(value as GhostMode)) return value as GhostMode;
  return DEFAULTS.ghost;
}

export type Settings = {
  mode: Mode;
  /** Where "type" in the nav goes back to from the daily. */
  lastMode: (typeof MODES)[number];
  time: number;
  count: number;
  quoteLength: QuoteLength;
  customText: string;
  customShuffle: boolean;
  language: Language;
  wordList: WordListSize;
  punctuation: boolean;
  numbers: boolean;
  theme: Theme;
  layout: Layout;
  textSize: TextSize;
  font: Font;
  caret: CaretStyle;
  caretMotion: CaretMotion;
  liveStats: boolean;
  /** Words per day; 0 turns the goal off. */
  dailyGoal: number;
  focusMode: boolean;
  /** Buttons and other controls drawn as glass; off draws them flat, like paper. */
  glass: boolean;
  letterFx: boolean;
  flowLine: boolean;
  ghost: GhostMode;
  sound: boolean;
  soundPack: SoundPack;
  volume: number;
};

export const DEFAULTS: Settings = {
  mode: "time",
  lastMode: "time",
  time: 30,
  count: 50,
  quoteLength: "all",
  customText: "",
  customShuffle: false,
  language: "english",
  wordList: "200",
  punctuation: false,
  numbers: false,
  theme: "noir",
  layout: "tape",
  textSize: "m",
  font: "serif",
  caret: "line",
  caretMotion: "snappy",
  liveStats: false,
  dailyGoal: 300,
  focusMode: true,
  glass: true,
  letterFx: true,
  flowLine: true,
  ghost: "pb",
  sound: true,
  soundPack: "crisp",
  volume: 0.5,
};

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(browserStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    const stored = { ...DEFAULTS, ...raw } as Settings;
    if (!THEMES.includes(stored.theme)) stored.theme = DEFAULTS.theme;
    if (!MODES.includes(stored.mode as (typeof MODES)[number]) && stored.mode !== "daily") stored.mode = DEFAULTS.mode;
    if (!MODES.includes(stored.lastMode)) stored.lastMode = DEFAULTS.lastMode;
    if (!(GOALS as readonly number[]).includes(stored.dailyGoal)) stored.dailyGoal = DEFAULTS.dailyGoal;
    if (!WORD_LIST_SIZES.includes(stored.wordList)) stored.wordList = DEFAULTS.wordList;
    if (!SOUND_PACKS.includes(stored.soundPack)) stored.soundPack = DEFAULTS.soundPack;
    if (!QUOTE_LENGTHS.includes(stored.quoteLength)) stored.quoteLength = DEFAULTS.quoteLength;
    if (!LAYOUTS.includes(stored.layout)) stored.layout = DEFAULTS.layout;
    if (!FONTS.includes(stored.font)) stored.font = DEFAULTS.font;
    if (!CARETS.includes(stored.caret)) stored.caret = DEFAULTS.caret;
    if (!CARET_MOTIONS.includes(stored.caretMotion)) stored.caretMotion = DEFAULTS.caretMotion;
    stored.ghost = normalizeGhost(raw.ghost);
    return stored;
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(settings: Settings): void {
  browserStorage.setItem(KEY, JSON.stringify(settings));
}

/** Records are kept per setup, because a 15s sprint and a 60s run aren't comparable. */
export function recordKey(s: Settings): string {
  const length =
    s.mode === "time"
      ? s.time
      : s.mode === "quote"
        ? s.quoteLength
        : s.mode === "endless" || s.mode === "zen" || s.mode === "custom"
          ? 0
          : s.count;
  const wordBased = s.mode !== "quote" && s.mode !== "zen" && s.mode !== "custom";
  const parts = [s.mode, length, s.language, s.punctuation ? "p" : "", s.numbers ? "n" : ""];
  // older records were all made with the short list, so only the long one gets a marker
  const size = effectiveSize(s.language, s.wordList);
  if (wordBased && size !== "200") parts.push(size);
  return parts.join(":");
}
