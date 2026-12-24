import { Menu } from "./menu";
import { QUOTE_LENGTHS } from "./quotes";
import type { Mode, Settings } from "./settings";
import { moveThumb, rove, type Segment, segment, toggleWord } from "./ui";
import { LANGUAGES, type Language } from "./words";

// The setup under the test. Three modes most people want stay on the track; the specialty modes
// sit behind "more" with a line each on what they do, so the row stays short enough to read.

const PRIMARY = ["time", "words", "quote"] as const satisfies readonly Mode[];

const SPECIAL: { mode: Mode; note: string }[] = [
  { mode: "zen", note: "no clock and no count; shift enter ends it" },
  { mode: "custom", note: "type a text of your own" },
  { mode: "perfect", note: "one mistake ends the run" },
  { mode: "endless", note: "keeps going until you press esc" },
  { mode: "train", note: "words built around your weakest keys" },
];

const CHEVRON =
  '<svg class="chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

type Change = (patch: Partial<Settings>) => void;

/** The mode track: time, words and quote as options, then a button that opens the other modes. */
function modeTrack(settings: Settings, change: Change): Segment {
  const root = document.createElement("div");
  root.className = "seg mode-seg";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "mode");
  const thumb = document.createElement("span");
  thumb.className = "seg-thumb";
  thumb.setAttribute("aria-hidden", "true");
  root.append(thumb);
  const buttons = PRIMARY.map((mode) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = mode;
    button.addEventListener("click", (event) => {
      // a pointer hands the keys back to the test; a key press keeps its place in the controls
      if (event.detail > 0) button.blur();
      change({ mode });
    });
    root.append(button);
    return button;
  });
  const more = document.createElement("button");
  more.type = "button";
  more.id = "more-modes";
  more.className = "more";
  root.append(more);
  const menu = new Menu(more, "more modes", (mode) => change({ mode: mode as Mode }));
  menu.root.classList.add("mode-menu");
  const settle = rove(root, [...buttons, more]);

  let shown = settings.mode;
  function sync(): void {
    const mode = settings.mode;
    const special = SPECIAL.some((item) => item.mode === mode);
    buttons.forEach((button, i) => {
      const on = PRIMARY[i] === mode;
      button.classList.toggle("on", on);
      button.setAttribute("aria-pressed", String(on));
    });
    more.classList.toggle("on", special);
    more.innerHTML = `<span>${special ? mode : "more"}</span>${CHEVRON}`;
    more.setAttribute("aria-label", special ? `mode ${mode}, more modes` : "more modes");
    menu.set(
      SPECIAL.map(({ mode, note }) => ({ value: mode, label: mode, note })),
      mode,
    );
    const index = PRIMARY.indexOf(mode as (typeof PRIMARY)[number]);
    moveThumb(thumb, index >= 0 ? buttons[index] : special ? more : undefined, shown !== mode);
    settle(index >= 0 ? buttons[index] : special ? more : undefined);
    shown = mode;
  }
  return { root, set: () => sync(), sync };
}

/** A button that names the language and opens the list of them. */
function languagePicker(settings: Settings, change: Change): Segment {
  const button = document.createElement("button");
  button.type = "button";
  button.id = "language-button";
  button.className = "btn picker";
  const menu = new Menu(button, "language", (language) => change({ language: language as Language }));
  const names = Object.keys(LANGUAGES) as Language[];
  function sync(): void {
    button.innerHTML = `<span>${settings.language}</span>${CHEVRON}`;
    button.setAttribute("aria-label", `language ${settings.language}`);
    menu.set(
      names.map((name) => ({ value: name, label: name })),
      settings.language,
    );
  }
  return { root: button, set: () => sync(), sync };
}

function group(className: string, ...children: HTMLElement[]): HTMLElement {
  const node = document.createElement("div");
  node.className = `setup-group ${className}`;
  node.append(...children);
  return node;
}

export type SetupBar = { segments: Segment[]; sync(): void };

/** Builds the setup into the footer's two slots and returns what has to re-measure on resize. */
export function buildSetupBar(
  left: HTMLElement,
  right: HTMLElement,
  settings: Settings,
  change: Change,
  openCustom: () => void,
): SetupBar {
  const modes = modeTrack(settings, change);
  const timeSeg = segment(
    [15, 30, 60].map((value) => ({ label: String(value), value })),
    settings.time,
    (time) => change({ time }),
  );
  const countSeg = segment(
    [25, 50, 100].map((value) => ({ label: String(value), value })),
    settings.count,
    (count) => change({ count }),
  );
  const quoteSeg = segment(
    QUOTE_LENGTHS.map((value) => ({ label: value, value })),
    settings.quoteLength,
    (quoteLength) => change({ quoteLength }),
  );
  timeSeg.root.classList.add("only-time");
  timeSeg.root.setAttribute("aria-label", "seconds");
  countSeg.root.classList.add("only-count");
  countSeg.root.setAttribute("aria-label", "words");
  quoteSeg.root.classList.add("only-quote");
  quoteSeg.root.setAttribute("aria-label", "quote length");

  const customEdit = document.createElement("button");
  customEdit.type = "button";
  customEdit.className = "btn only-custom";
  customEdit.textContent = "edit text";
  customEdit.addEventListener("click", () => {
    customEdit.blur();
    openCustom();
  });

  const punctuation = toggleWord("punctuation", settings.punctuation, (value) => change({ punctuation: value }));
  const numbers = toggleWord("numbers", settings.numbers, (value) => change({ numbers: value }));
  const language = languagePicker(settings, change);

  const bar = document.createElement("div");
  bar.className = "setup-bar";
  bar.append(
    group("modes", modes.root),
    group("length", timeSeg.root, countSeg.root, quoteSeg.root, customEdit),
    group("extras", punctuation, numbers),
  );
  left.append(bar);
  right.append(language.root);

  const segments = [modes, timeSeg, countSeg, quoteSeg, language];
  return {
    segments,
    sync(): void {
      bar.dataset.mode = settings.mode;
      punctuation.setAttribute("aria-pressed", String(settings.punctuation));
      numbers.setAttribute("aria-pressed", String(settings.numbers));
      // the palette can change these too, so the controls read the settings instead of remembering
      timeSeg.set(settings.time);
      countSeg.set(settings.count);
      quoteSeg.set(settings.quoteLength);
      modes.sync();
      language.sync();
    },
  };
}
