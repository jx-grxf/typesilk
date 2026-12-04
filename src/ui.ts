import { prefersReducedMotion } from "./dom";
import { GHOST_MODES, GOALS, type Settings, THEME_LEVELS, THEMES, type Theme, themeLevel } from "./settings";
import { SOUND_PACKS } from "./sound";
import { Spring } from "./spring";
import { WORD_LIST_SIZES } from "./words";

/** `locked` returns why the option can't be picked yet, or null once it can. */
type Option<T> = { label: string; value: T; locked?: () => string | null };

export type Segment = { root: HTMLElement; set(value: unknown): void; sync(): void };

// The thumb's two edges ride their own springs: the edge in front is stiff and the one behind is
// soft, so the thumb stretches toward where it is going and settles round with a small overshoot.
const LEAD = [380, 28] as const;
const TRAIL = [220, 24] as const;
// how much the copy of the labels inside a glass thumb is magnified
const MAGNIFY = 1.12;
// a drag starts after this many pixels, so a click on the chosen option stays a click
const DRAG_SLOP = 4;

type Drag = { id: number; startX: number; grab: number; lastX: number; moved: boolean };

type Thumb = {
  thumb: HTMLElement;
  track: HTMLElement;
  lens: HTMLElement;
  left: Spring;
  right: Spring;
  top: Spring;
  height: number;
  target: HTMLElement | undefined;
  frame: number;
  last: number;
  drag: Drag | null;
  swallowClick: boolean;
};

const thumbs = new WeakMap<HTMLElement, Thumb>();
const byTrack = new WeakMap<Element, Thumb>();
let tracks: ResizeObserver | undefined;

const isOption = (button: HTMLButtonElement): boolean => button.hasAttribute("aria-pressed") && !button.disabled;

function setStiffness(spring: Spring, [stiffness, damping]: readonly [number, number]): void {
  spring.stiffness = stiffness;
  spring.damping = damping;
}

function draw(state: Thumb): void {
  const x = state.left.x;
  const y = state.top.x;
  const width = Math.max(state.right.x - x, 12);
  const { thumb, lens, height } = state;
  thumb.style.translate = `${x}px ${y}px`;
  thumb.style.width = `${width}px`;
  thumb.style.height = `${height}px`;
  // the copy sits where the real labels are and is magnified around the thumb's middle
  lens.style.transformOrigin = `${x + width / 2}px ${y + height / 2}px`;
  lens.style.transform = `translate(${-x}px, ${-y}px) scale(${MAGNIFY})`;
}

function settle(state: Thumb): void {
  if (state.frame) cancelAnimationFrame(state.frame);
  state.frame = 0;
  state.left.snap(state.left.target);
  state.right.snap(state.right.target);
  state.top.snap(state.top.target);
  state.thumb.classList.remove("moving");
  draw(state);
}

function tick(state: Thumb, now: number): void {
  const dt = Math.min((now - state.last) / 1000, 1 / 30);
  state.last = now;
  state.left.step(dt);
  state.right.step(dt);
  state.top.step(dt);
  draw(state);
  if (!state.drag?.moved && state.left.settled && state.right.settled && state.top.settled) {
    settle(state);
    return;
  }
  state.frame = requestAnimationFrame((time) => tick(state, time));
}

/** Runs the springs until both edges rest; the loop ends itself, so a still thumb costs nothing. */
function glide(state: Thumb, left: number, right: number, top: number): void {
  if (prefersReducedMotion) {
    state.left.target = left;
    state.right.target = right;
    state.top.target = top;
    settle(state);
    return;
  }
  const forward = (left + right) / 2 >= (state.left.x + state.right.x) / 2;
  setStiffness(forward ? state.right : state.left, LEAD);
  setStiffness(forward ? state.left : state.right, TRAIL);
  state.left.target = left;
  state.right.target = right;
  state.top.target = top;
  state.thumb.classList.add("moving");
  if (state.frame) return;
  state.last = performance.now();
  state.frame = requestAnimationFrame((time) => tick(state, time));
}

/** Copies the track's labels into the thumb, each at its button's exact place and padding. */
function fillLens(state: Thumb): void {
  const buttons = [...state.track.children].filter((node): node is HTMLButtonElement => node.tagName === "BUTTON");
  state.lens.replaceChildren(
    ...buttons.map((button) => {
      const copy = document.createElement("span");
      copy.innerHTML = button.innerHTML;
      for (const node of copy.querySelectorAll("[id]")) node.removeAttribute("id");
      const style = getComputedStyle(button);
      Object.assign(copy.style, {
        left: `${button.offsetLeft}px`,
        top: `${button.offsetTop}px`,
        width: `${button.offsetWidth}px`,
        height: `${button.offsetHeight}px`,
        padding: `0 ${style.paddingRight} 0 ${style.paddingLeft}`,
        fontSize: style.fontSize,
        fontStyle: style.fontStyle,
        fontWeight: style.fontWeight,
        letterSpacing: style.letterSpacing,
        justifyContent: style.justifyContent,
        color: button.disabled ? "var(--dim)" : "",
      });
      return copy;
    }),
  );
}

/** Where the thumb's middle may go while dragged: between the outer options, with a rubber band past them. */
function dragTo(state: Thumb, clientX: number): void {
  const drag = state.drag!;
  const options = [...state.track.querySelectorAll<HTMLButtonElement>(":scope > button")].filter(isOption);
  if (options.length < 2) return;
  const box = state.track.getBoundingClientRect();
  let middle = clientX - box.left - state.track.clientLeft - drag.grab;
  const centres = options.map((button) => button.offsetLeft + button.offsetWidth / 2);
  const first = centres[0]!;
  const last = centres[centres.length - 1]!;
  const limit = 28;
  const band = (over: number): number =>
    prefersReducedMotion ? 0 : Math.sign(over) * (1 - 1 / ((Math.abs(over) * 0.55) / limit + 1)) * limit;
  if (middle < first) middle = first + band(middle - first);
  if (middle > last) middle = last + band(middle - last);
  // the width blends between the two options either side of the middle
  let width = options[0]!.offsetWidth;
  for (let i = 0; i < options.length - 1; i++) {
    const a = centres[i]!;
    const b = centres[i + 1]!;
    if (middle >= a && middle <= b) {
      const t = (middle - a) / (b - a);
      width = options[i]!.offsetWidth * (1 - t) + options[i + 1]!.offsetWidth * t;
    }
  }
  if (middle > last) width = options[options.length - 1]!.offsetWidth;
  const forward = clientX >= drag.lastX;
  drag.lastX = clientX;
  setStiffness(forward ? state.right : state.left, LEAD);
  setStiffness(forward ? state.left : state.right, TRAIL);
  state.left.target = middle - width / 2;
  state.right.target = middle + width / 2;
  if (prefersReducedMotion) {
    settle(state);
    return;
  }
  if (!state.frame) {
    state.last = performance.now();
    state.frame = requestAnimationFrame((time) => tick(state, time));
  }
}

function drop(state: Thumb): void {
  const middle = (state.left.target + state.right.target) / 2;
  const options = [...state.track.querySelectorAll<HTMLButtonElement>(":scope > button")].filter(isOption);
  let nearest = state.target;
  let distance = Number.POSITIVE_INFINITY;
  for (const button of options) {
    const gap = Math.abs(button.offsetLeft + button.offsetWidth / 2 - middle);
    if (gap < distance) {
      distance = gap;
      nearest = button;
    }
  }
  state.thumb.classList.remove("dragging");
  if (nearest && nearest !== state.target) nearest.click();
  else if (state.target) moveThumb(state.thumb, state.target, true);
}

/** Lets the chosen option's thumb be pulled along the track and dropped on the nearest option. */
function draggable(state: Thumb): void {
  const { track } = state;
  track.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !state.target) return;
    const button = (event.target as Element).closest("button");
    if (button !== state.target) return;
    const options = [...track.querySelectorAll<HTMLButtonElement>(":scope > button")].filter(isOption);
    // a wrapped row has no single line to slide along
    if (options.length < 2 || options.some((option) => option.offsetTop !== options[0]!.offsetTop)) return;
    const box = track.getBoundingClientRect();
    const middle = (state.left.x + state.right.x) / 2;
    state.drag = {
      id: event.pointerId,
      startX: event.clientX,
      lastX: event.clientX,
      grab: event.clientX - box.left - track.clientLeft - middle,
      moved: false,
    };
  });
  track.addEventListener("pointermove", (event) => {
    const drag = state.drag;
    if (!drag || event.pointerId !== drag.id) return;
    if (!drag.moved) {
      if (Math.abs(event.clientX - drag.startX) < DRAG_SLOP) return;
      drag.moved = true;
      track.setPointerCapture(event.pointerId);
      state.thumb.classList.add("moving", "dragging");
    }
    event.preventDefault();
    dragTo(state, event.clientX);
  });
  const end = (event: PointerEvent): void => {
    const drag = state.drag;
    if (!drag || event.pointerId !== drag.id) return;
    state.drag = null;
    if (!drag.moved) return;
    if (track.hasPointerCapture(event.pointerId)) track.releasePointerCapture(event.pointerId);
    // the click that follows a drag must not pick the option the pointer happened to land on
    state.swallowClick = true;
    setTimeout(() => {
      state.swallowClick = false;
    });
    drop(state);
  };
  track.addEventListener("pointerup", end);
  track.addEventListener("pointercancel", end);
  track.addEventListener(
    "click",
    (event) => {
      if (!state.swallowClick || !event.isTrusted) return;
      state.swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
    },
    { capture: true },
  );
}

function thumbState(thumb: HTMLElement): Thumb {
  const known = thumbs.get(thumb);
  if (known) return known;
  const lens = document.createElement("span");
  lens.className = "seg-lens";
  lens.setAttribute("aria-hidden", "true");
  thumb.append(lens);
  const track = thumb.parentElement!;
  const state: Thumb = {
    thumb,
    track,
    lens,
    left: new Spring(0, ...LEAD),
    right: new Spring(0, ...LEAD),
    top: new Spring(0, ...LEAD),
    height: 0,
    target: undefined,
    frame: 0,
    last: 0,
    drag: null,
    swallowClick: false,
  };
  thumbs.set(thumb, state);
  byTrack.set(track, state);
  draggable(state);
  // a font that loads late or a new face changes the labels' widths; the thumb follows at once
  tracks ??= new ResizeObserver((entries) => {
    for (const entry of entries) {
      const owner = byTrack.get(entry.target);
      if (owner?.target && owner.thumb.classList.contains("placed")) moveThumb(owner.thumb, owner.target, false);
    }
  });
  tracks.observe(track);
  return state;
}

/**
 * Puts a segment's thumb behind `target`, or fades it out when nothing in the row is chosen.
 * The first placement and every call without `animate` are instant, so a page never opens with
 * the thumb sliding in and a resize doesn't drag it along; with `animate` it glides on its springs.
 */
export function moveThumb(thumb: HTMLElement, target: HTMLElement | undefined, animate = false): void {
  const state = thumbState(thumb);
  if (!target || target.offsetWidth === 0) {
    thumb.classList.remove("on");
    state.target = undefined;
    if (state.frame) settle(state);
    return;
  }
  state.target = target;
  state.height = target.offsetHeight;
  fillLens(state);
  const left = target.offsetLeft;
  const right = left + target.offsetWidth;
  const top = target.offsetTop;
  const first = !thumb.classList.contains("placed");
  thumb.classList.add("on", "placed");
  if (first || !animate) {
    state.left.target = left;
    state.right.target = right;
    state.top.target = top;
    if (!state.drag?.moved) settle(state);
    return;
  }
  glide(state, left, right, top);
}

/**
 * One tab stop per track: the arrows walk its options, as in any toolbar. Returns the call that
 * makes the chosen option the tab stop, or the first one that can be pressed.
 */
export function rove(root: HTMLElement, buttons: HTMLButtonElement[]): (chosen: HTMLButtonElement | undefined) => void {
  root.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const usable = buttons.filter((button) => !button.disabled);
    const at = usable.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    let next: HTMLButtonElement | undefined;
    if (step) next = usable[(at + step + usable.length) % usable.length];
    else if (event.key === "Home") next = usable[0];
    else if (event.key === "End") next = usable[usable.length - 1];
    if (!next) return;
    event.preventDefault();
    for (const button of buttons) button.tabIndex = button === next ? 0 : -1;
    next.focus();
  });
  return (chosen) => {
    const stop = chosen && !chosen.disabled ? chosen : buttons.find((button) => !button.disabled);
    for (const button of buttons) button.tabIndex = button === stop ? 0 : -1;
  };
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
    button.addEventListener("click", (event) => {
      set(option.value);
      // a pointer hands the keys back to the test; a key press keeps its place in the controls
      if (event.detail > 0) button.blur();
      onSelect(option.value);
    });
    root.append(button);
    return button;
  });
  const settle = rove(root, buttons);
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
    settle(buttons[index]);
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

/** A control that needs the account, which loads after the panel is built. */
function accountSlot(id: string): HTMLElement {
  const slot = document.createElement("span");
  slot.id = id;
  slot.className = "public-slot";
  return slot;
}

function group(title: string): HTMLElement {
  const node = document.createElement("h3");
  node.textContent = title;
  return node;
}

/** Names the levels that still open a theme, and stops promising once every theme is open. */
export function themeNote(level: number): string {
  const ahead = Object.values(THEME_LEVELS).filter((at) => at > level);
  if (ahead.length === 0) return "every theme is open";
  return `more open up at level ${ahead.join(", ").replace(/, (\d+)$/, " and $1")}`;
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
        themeNote(level()),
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
    stacked(
      row(
        "Ghost",
        "race your personal best or a steady wpm pace",
        seg(
          GHOST_MODES.map((value) => ({
            label: value === "off" || value === "pb" ? value : `${value} wpm`,
            value,
          })),
          s.ghost,
          (ghost) => change({ ghost }),
        ),
      ),
    ),
    group("Sound"),
    onOff("Keyboard sound", "tactile keystrokes and soft error thud", "sound"),
    stacked(
      row(
        "Pack",
        "recorded keyboards plus warm procedural thock and silk",
        seg(
          SOUND_PACKS.map((value) => ({ label: value, value })),
          s.soundPack,
          (soundPack) => change({ soundPack }),
        ),
      ),
    ),
    row("Volume", "", volume),
    group("Data"),
    row(
      "Public profile",
      "off until you turn it on; no per-letter stats, not indexed",
      accountSlot("public-profile-slot"),
    ),
    row(
      "Online for friends",
      "friends see when you're online, typing or racing; hidden, nobody can invite you",
      accountSlot("presence-slot"),
    ),
    row("Progress", "clears level, streak and records", resetButton),
  );
  return segments;
}
