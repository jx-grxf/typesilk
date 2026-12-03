import { dailyKey, dailyNumber } from "./daily";
import { $ } from "./dom";
import { Menu } from "./menu";
import { levelOf, levelProgress, localDay, type Profile, pendingFreeze } from "./profile";
import { type Settings, THEMES, type Theme, themeLevel } from "./settings";

/** The profile chip (level, streak, goal ring, xp line), the daily button and the sound toggle. `flare` relights the flame. */
export function renderTopBar(profile: Profile, settings: Settings, flare = false): void {
  const level = levelOf(profile.xp);
  const levelEl = $("level");
  levelEl.querySelector("b")!.textContent = `level ${level}`;
  document.querySelector<HTMLElement>("#profile-button .level-fill")!.style.transform =
    `scaleX(${levelProgress(profile.xp)})`;
  const today = localDay();
  const yesterday = localDay(new Date(Date.now() - 86400000));
  const typedToday = profile.lastDay === today;
  const freeze = typedToday ? null : pendingFreeze(profile, today);
  const alive = typedToday || profile.lastDay === yesterday || freeze !== null;

  const streak = $("streak");
  streak.hidden = !(alive && profile.streakDays > 0);
  streak.querySelector("b")!.textContent = String(profile.streakDays);
  streak.classList.toggle("lit", typedToday);
  streak.classList.toggle("frozen", freeze !== null);
  streak.title = typedToday
    ? `${profile.streakDays}-day streak, today is in`
    : freeze
      ? `${profile.streakDays}-day streak, frozen over yesterday. Type today to keep it`
      : `${profile.streakDays}-day streak, type today to keep it`;
  if (flare && typedToday) {
    streak.classList.remove("flare");
    void streak.offsetWidth;
    streak.classList.add("flare");
  }

  // the daily goal draws itself as a ring around the avatar
  const goal = $("goal");
  const words = profile.days[today]?.words ?? 0;
  goal.hidden = settings.dailyGoal === 0;
  goal.classList.toggle("done", words >= settings.dailyGoal);
  goal.title = `${words} of ${settings.dailyGoal} words today`;
  goal.style.setProperty("--goal", String(Math.min(words / Math.max(settings.dailyGoal, 1), 1)));

  const chip = $("profile-button");
  chip.title = `Level ${level}, ${Math.round(levelProgress(profile.xp) * 100)}% to the next${
    settings.dailyGoal > 0 ? ` · ${words} of ${settings.dailyGoal} words today` : ""
  }`;

  const daily = $("daily-link");
  const number = dailyNumber();
  const done = profile.dailies[dailyKey(number, settings.language)];
  daily.innerHTML = `<span>daily #${number}</span>${done ? "" : '<i class="live-dot" aria-hidden="true"></i>'}`;
  daily.classList.toggle("open", !done);
  const profileOpen = document.body.classList.contains("show-profile");
  daily.setAttribute("aria-current", settings.mode === "daily" && !profileOpen ? "page" : "false");
  $("type-link").setAttribute("aria-current", settings.mode === "daily" || profileOpen ? "false" : "page");
  daily.title = done ? `Your first try today: ${Math.round(done.wpm)} wpm` : "Today's words, the same for everyone";

  const sound = $("sound-button");
  sound.setAttribute("aria-pressed", String(settings.sound));
  sound.title = settings.sound ? "Keyboard sound is on" : "Keyboard sound is off";
}

export type QuickTools = { sync(): void };

/** The theme menu and the sound button in the top bar. Themes preview while you move through the list. */
export function buildQuickTools(ctx: {
  settings: Settings;
  level(): number;
  change(patch: Partial<Settings>): void;
  preview(theme: Theme | null): void;
  openPalette(): void;
}): QuickTools {
  const themeButton = $<HTMLButtonElement>("theme-button");
  const menu = new Menu(
    themeButton,
    "theme",
    (theme) => ctx.change({ theme: theme as Theme }),
    (theme) => ctx.preview(theme as Theme | null),
  );
  menu.root.classList.add("theme-menu");
  const sync = (): void => {
    const level = ctx.level();
    menu.set(
      THEMES.map((theme) => ({
        value: theme,
        label: theme,
        swatch: theme,
        locked: themeLevel(theme) > level ? `opens at level ${themeLevel(theme)}` : null,
      })),
      ctx.settings.theme,
    );
    themeButton.title = `Theme: ${ctx.settings.theme}`;
  };
  // the list is built when it opens, so a level gained since then shows up unlocked
  themeButton.addEventListener("pointerdown", sync, { capture: true });
  themeButton.addEventListener("keydown", sync, { capture: true });
  sync();

  $("sound-button").addEventListener("click", (event) => {
    (event.currentTarget as HTMLElement).blur();
    ctx.change({ sound: !ctx.settings.sound });
  });
  $("palette-button").addEventListener("click", (event) => {
    (event.currentTarget as HTMLElement).blur();
    ctx.openPalette();
  });
  return { sync };
}
