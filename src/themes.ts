// Plain data with no imports, so vite.config.ts can read it too and the inline boot script in every
// page checks a saved theme against the same list the app uses.

export const SETTINGS_KEY = "typesilk.settings";

export const THEMES = ["noir", "paper", "forest", "klein", "ash", "plum", "sepia", "void", "rosso"] as const;
export type Theme = (typeof THEMES)[number];

/** Themes past the first four open up as you level. */
export const THEME_LEVELS: Partial<Record<Theme, number>> = { ash: 5, plum: 10, sepia: 15, void: 20, rosso: 30 };

/**
 * Runs before the first paint on pages without the app, so a saved theme or flat controls don't
 * flash the defaults first. Asking the system for less transparency draws the controls flat too.
 */
export function themeBootScript(): string {
  return `try {
  const { theme, glass } = JSON.parse(localStorage.getItem(${JSON.stringify(SETTINGS_KEY)}) ?? "{}");
  if (${JSON.stringify(THEMES)}.includes(theme)) document.documentElement.dataset.theme = theme;
  if (glass === false || matchMedia("(prefers-reduced-transparency: reduce)").matches) document.documentElement.dataset.glass = "off";
} catch {}`;
}
