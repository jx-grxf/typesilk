import { prefersReducedMotion } from "./dom";
import { GOALS, type Settings, THEME_LEVELS, THEMES, type Theme, themeLevel } from "./settings";
import { SOUND_PACKS } from "./sound";
import { WORD_LIST_SIZES } from "./words";

/** `locked` returns why the option can't be picked yet, or null once it can. */
type Option<T> = { label: string; value: T; locked?: () => string | null };

export type Segment = { root: HTMLElement; set(value: unknown): void; sync(): void };

/**
 * Puts a segment's thumb behind `target`, or fades it out when nothing in the row is chosen.
 * The first placement is instant, so a page never opens with the thumb sliding in from the left.
 * With `stretch`, a glass thumb stretches like a drop while it travels and settles round again.
 */
export function moveThumb(thumb: HTMLElement, target: HTMLElement | undefined, stretch = false): void {
  if (!target || target.offsetWidth === 0) {
    thumb.classList.remove("on");
    return;
  }
  const first = !thumb.classList.contains("placed");
  if (first) thumb.style.transition = "none";
  // the position goes into translate, so the stretch can use scale around the thumb's own middle
  thumb.style.translate = `${target.offsetLeft}px ${target.offsetTop}px`;
  thumb.style.width = `${target.offsetWidth}px`;
  thumb.style.height = `${target.offsetHeight}px`;
  thumb.classList.add("on", "placed");
  if (first) {
    void thumb.offsetWidth;
    thumb.style.transition = "";
    return;
  }
  if (stretch && !prefersReducedMotion && document.documentElement.dataset.glass !== "off") {
    thumb.animate(
      [{ scale: "1 1" }, { scale: "1.16 0.82", offset: 0.32 }, { scale: "0.97 1.04", offset: 0.7 }, { scale: "1 1" }],
      {
        duration: 460,
        easing: "cubic-bezier(.3,.7,.2,1)",
      },
    );
  }
}

/** A row of options on a track; the filled thumb slides to the chosen one on a spring instead of jumping. */
export function segment<T>(options: Option<T>[], value: T, onSelect: (value: T) => void): Segment {
  const root = document.createElement("div");
  root.className = "seg";
  root.setAttribute("role", "group");
  const thumb = document.createElement("span");
  thumb.className = "seg-thumb";
  thumb.setAttribute("aria-hidden", "true");
  root.append(thumb);
  const buttons = options.map((option) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = option.label;
    button.addEventListener("click", () => {
      set(option.value);
      button.blur();
      onSelect(option.value);
    });
    root.append(button);
    return button;
  });
  let current = value;
  let shown = value;
  function sync(): void {
    const index = options.findIndex((option) => option.value === current);
    buttons.forEach((button, i) => {
      button.classList.toggle("on", i === index);
      button.setAttribute("aria-pressed", String(i === index));
      const locked = options[i]?.locked?.() ?? null;
      button.disabled = locked !== null;
      button.title = locked ?? "";
    });
    moveThumb(thumb, buttons[index], shown !== current);
    shown = current;
  }
  function set(next: unknown): void {
    current = next as T;
    sync();
  }
  return { root, set, sync };
}

/**
 * The themes as cards, each with its own "Aa" drawn by that theme. A theme you haven't reached
 * says which level opens it on the card itself, since a tooltip on a disabled button never shows.
 */
export function themeGrid(value: () => Theme, level: () => number, onSelect: (theme: Theme) => void): Segment {
  const root = document.createElement("div");
  root.className = "theme-grid";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "theme");
  // read on every sync, so a theme picked in the menu or the palette shows here too
  let current = value();
  const cards = THEMES.map((theme) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "theme-card";
    card.innerHTML = `<span class="menu-swatch" data-theme="${theme}" aria-hidden="true"><span>Aa</span><i></i></span><span class="theme-card-text"><b>${theme}</b><small></small></span>`;
    card.addEventListener("click", () => {
      if (card.getAttribute("aria-disabled") === "true") return;
      card.blur();
      onSelect(theme);
      set(theme);
    });
    root.append(card);
    return card;
  });
  function sync(): void {
    current = value();
    THEMES.forEach((theme, i) => {
      const card = cards[i]!;
      const opensAt = themeLevel(theme);
      const locked = opensAt > level();
      card.setAttribute("aria-pressed", String(theme === current));
      card.setAttribute("aria-disabled", String(locked));
      card.classList.toggle("locked", locked);
      card.querySelector("small")!.textContent = locked ? `level ${opensAt}` : "";
      card.setAttribute("aria-label", locked ? `${theme}, opens at level ${opensAt}` : theme);
    });
  }
  function set(next: unknown): void {
    const picked = next as Theme;
    sync();
    // a caller without live settings behind value() still sees its pick
    if (current !== picked) {
      current = picked;
      cards.forEach((card, i) => card.setAttribute("aria-pressed", String(THEMES[i] === picked)));
    }
  }
  sync();
  return { root, set, sync };
}

export function toggleWord(label: string, value: boolean, onChange: (value: boolean) => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "toggle-word";
  button.textContent = label;
  button.setAttribute("aria-pressed", String(value));
  button.addEventListener("click", () => {
    const next = button.getAttribute("aria-pressed") !== "true";
    button.setAttribute("aria-pressed", String(next));
    button.blur();
    onChange(next);
  });
  return button;
}

/** Label above the control, for a control too wide to share the line. */
function stacked(node: HTMLElement): HTMLElement {
  node.classList.add("stacked");
  return node;
}

function row(label: string, note: string, control: HTMLElement): HTMLElement {
  const node = document.createElement("div");
  node.className = "row";
  node.innerHTML = `<div class="row-text"><span>${label}</span><small>${note}</small></div>`;
  node.append(control);
  return node;
}

function publicSlot(): HTMLElement {
  const slot = document.createElement("span");
  slot.id = "public-profile-slot";
  slot.className = "public-slot";
  return slot;
}

function group(title: string): HTMLElement {
  const node = document.createElement("h3");
  node.textContent = title;
  return node;
}

export function buildPanel(
  root: HTMLElement,
  s: Settings,
  change: (patch: Partial<Settings>) => void,
  reset: { prompt(): string; run(): Promise<boolean> },
  level: () => number,
): Segment[] {
  const segments: Segment[] = [];
  const seg = <T>(options: Option<T>[], value: T, on: (v: T) => void): HTMLElement => {
    const control = segment(options, value, on);
    segments.push(control);
    return control.root;
  };
  const onOff = (label: string, note: string, key: keyof Settings): HTMLElement =>
    row(
      label,
      note,
      seg(
        [
          { label: "on", value: true },
          { label: "off", value: false },
        ],
        s[key] as boolean,
        (value) => change({ [key]: value }),
      ),
    );

  const volume = document.createElement("input");
  volume.type = "range";
  volume.min = "0";
  volume.max = "1";
  volume.step = "0.05";
  volume.value = String(s.volume);
  volume.setAttribute("aria-label", "volume");
  volume.addEventListener("input", () => change({ volume: Number(volume.value) }));

  const resetButton = document.createElement("button");
  resetButton.type = "button";
  resetButton.className = "btn danger";
  resetButton.textContent = "reset";
  resetButton.addEventListener("click", () => {
    if (!resetButton.dataset.armed) {
      resetButton.dataset.armed = "1";
      resetButton.textContent = reset.prompt();
      return;
    }
    delete resetButton.dataset.armed;
    void reset.run().then((done) => {
      resetButton.textContent = done ? "done" : "failed, try again";
    });
  });

  root.append(
    group("Look"),
    stacked(
      row(
        "Theme",
        `more open up at level ${Object.values(THEME_LEVELS)
          .join(", ")
          .replace(/, (\d+)$/, " and $1")}`,
        (() => {
          const grid = themeGrid(
            () => s.theme,
            level,
            (theme) => change({ theme }),
          );
          segments.push(grid);
          return grid.root;
        })(),
      ),
    ),
    onOff("Liquid glass", "buttons and menus as glass; off draws them flat", "glass"),
    row(
      "Layout",
      "tape glides, lines read ahead, classic keeps the setup on top",
      seg(
        [
          { label: "tape", value: "tape" as const },
          { label: "lines", value: "lines" as const },
          { label: "classic", value: "classic" as const },
        ],
        s.layout,
        (layout) => change({ layout }),
      ),
    ),
    row(
      "Font",
      "",
      seg(
        [
          { label: "serif", value: "serif" as const },
          { label: "mono", value: "mono" as const },
        ],
        s.font,
        (font) => change({ font }),
      ),
    ),
    row(
      "Text size",
      "",
      seg(
        [
          { label: "small", value: "s" as const },
          { label: "medium", value: "m" as const },
          { label: "large", value: "l" as const },
        ],
        s.textSize,
        (textSize) => change({ textSize }),
      ),
    ),
    group("Words"),
    row(
      "Word list",
      "most common words; English goes to 20k, German to 10k, Spanish and French to 1k",
      seg(
        WORD_LIST_SIZES.map((value) => ({ label: value, value })),
        s.wordList,
        (wordList) => change({ wordList }),
      ),
    ),
    group("Caret"),
    row(
      "Shape",
      "",
      seg(
        [
          { label: "line", value: "line" as const },
          { label: "block", value: "block" as const },
          { label: "underline", value: "underline" as const },
        ],
        s.caret,
        (caret) => change({ caret }),
      ),
    ),
    row(
      "Movement",
      "off jumps, snappy follows, smooth glides",
      seg(
        [
          { label: "off", value: "off" as const },
          { label: "snappy", value: "snappy" as const },
          { label: "smooth", value: "smooth" as const },
        ],
        s.caretMotion,
        (caretMotion) => change({ caretMotion }),
      ),
    ),
    group("Every day"),
    row(
      "Daily goal",
      "words per day, shown next to your streak",
      seg(
        GOALS.map((value) => ({ label: value === 0 ? "off" : String(value), value: value as number })),
        s.dailyGoal,
        (dailyGoal) => change({ dailyGoal }),
      ),
    ),
    group("While typing"),
    onOff("Focus", "everything but the text fades out", "focusMode"),
    onOff("Live stats", "speed and accuracy above the text", "liveStats"),
    group("Motion"),
    onOff("Letter motion", "letters press in, mistakes shake", "letterFx"),
    onOff("Flow line", "grows while your rhythm holds", "flowLine"),
    onOff("Ghost", "race the caret of your best run", "ghost"),
    group("Sound"),
    onOff("Keyboard sound", "recorded keystrokes", "sound"),
    row(
      "Pack",
      "recorded on three keyboards and a typewriter",
      seg(
        SOUND_PACKS.map((value) => ({ label: value, value })),
        s.soundPack,
        (soundPack) => change({ soundPack }),
      ),
    ),
    row("Volume", "", volume),
    group("Data"),
    row("Public profile", "off until you turn it on; no per-letter stats, not indexed", publicSlot()),
    row("Progress", "clears level, streak and records", resetButton),
  );
  return segments;
}
