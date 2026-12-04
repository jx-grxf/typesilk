import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Stage } from "./stage";

class FakeClassList {
  private set = new Set<string>();
  add(...names: string[]) {
    for (const n of names) if (n) this.set.add(n);
  }
  remove(...names: string[]) {
    for (const n of names) this.set.delete(n);
  }
  toggle(name: string, force?: boolean) {
    const on = force === undefined ? !this.set.has(name) : force;
    if (on) this.set.add(name);
    else this.set.delete(name);
    return on;
  }
  contains(name: string) {
    return this.set.has(name);
  }
  setFromString(value: string) {
    this.set = new Set(value.split(/\s+/).filter(Boolean));
  }
}

class FakeElement {
  classList = new FakeClassList();
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  textContent = "";
  style: Record<string, string> & { setProperty(k: string, v: string): void } = Object.assign(
    {} as Record<string, string>,
    {
      setProperty(this: Record<string, string>, k: string, v: string) {
        this[k] = v;
      },
    },
  );
  rectReads = 0;
  private rect = { left: 0, top: 0, width: 0, right: 0 };

  constructor(public tagName: string) {}

  set className(value: string) {
    this.classList.setFromString(value);
  }

  get lastElementChild(): FakeElement | null {
    return this.children[this.children.length - 1] ?? null;
  }

  setRect(left: number, top: number, width: number) {
    this.rect = { left, top, width, right: left + width };
  }

  getBoundingClientRect() {
    this.rectReads++;
    return this.rect;
  }

  append(...nodes: FakeElement[]) {
    for (const node of nodes) {
      if (node.tagName === "fragment") {
        for (const child of node.children) {
          child.parentElement = this;
          this.children.push(child);
        }
        node.children = [];
      } else {
        node.parentElement = this;
        this.children.push(node);
      }
    }
  }

  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  replaceChildren(...nodes: FakeElement[]) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this.append(...nodes);
  }

  querySelectorAll(selector: string) {
    const cls = selector.replace(/^\./, "");
    return this.children.filter((c) => c.classList.contains(cls));
  }
}

const CHAR_W = 10;
const WORD_GAP = 8;

function layoutTape(wordsEl: FakeElement) {
  let x = 0;
  for (const word of wordsEl.children) {
    const w = word.children.length * CHAR_W;
    word.setRect(x, 0, w);
    word.children.forEach((letter, i) => letter.setRect(x + i * CHAR_W, 0, CHAR_W));
    x += w + WORD_GAP;
  }
}

function layoutLines(wordsEl: FakeElement, maxLineWidth: number, lineHeight = 40) {
  let x = 0;
  let y = 0;
  for (const word of wordsEl.children) {
    const w = word.children.length * CHAR_W;
    if (x > 0 && x + w > maxLineWidth) {
      x = 0;
      y += lineHeight;
    }
    word.setRect(x, y, w);
    word.children.forEach((letter, i) => letter.setRect(x + i * CHAR_W, y, CHAR_W));
    x += w + WORD_GAP;
  }
}

function createStage() {
  const scroller = new FakeElement("div");
  const wordsEl = new FakeElement("div");
  const caretEl = new FakeElement("div");
  const ghostEl = new FakeElement("div");
  const flowTrack = new FakeElement("div");
  const flowEl = new FakeElement("div");
  flowTrack.append(flowEl);
  const stage = new Stage(
    scroller as unknown as HTMLElement,
    wordsEl as unknown as HTMLElement,
    caretEl as unknown as HTMLElement,
    ghostEl as unknown as HTMLElement,
    flowEl as unknown as HTMLElement,
  );
  return { stage, scroller, wordsEl, caretEl, ghostEl, flowEl, flowTrack };
}

describe("Stage optimizations", () => {
  beforeEach(() => {
    vi.stubGlobal("document", {
      createElement: (tag: string) => new FakeElement(tag),
      createDocumentFragment: () => new FakeElement("fragment"),
    });
    vi.stubGlobal("getComputedStyle", () => ({ lineHeight: "40px" }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("updates tape word positions by delta without reading layout of later words on addExtra/removeExtra", () => {
    const { stage, wordsEl, scroller } = createStage();
    stage.layout = "tape";
    stage.setMotion("off");
    const words = Array.from({ length: 40 }, () => "abc");

    // intercept append so boxes are laid out before measureWords runs
    const origAppend = wordsEl.append.bind(wordsEl);
    wordsEl.append = (...nodes: FakeElement[]) => {
      origAppend(...nodes);
      layoutTape(wordsEl);
    };
    stage.reset(words);

    // reset rect read counters on every word
    for (const w of wordsEl.children) w.rectReads = 0;

    // adding an extra letter to word 0 changes word 0's width from 30 -> 40 (+10px)
    const origWordAppend = wordsEl.children[0]!.append.bind(wordsEl.children[0]!);
    wordsEl.children[0]!.append = (...nodes: FakeElement[]) => {
      origWordAppend(...nodes);
      layoutTape(wordsEl);
    };
    stage.addExtra(0, "z");

    // only word 0 was read; words 1..39 had ZERO layout reads
    expect(wordsEl.children[0]!.rectReads).toBe(1);
    for (let i = 1; i < words.length; i++) {
      expect(wordsEl.children[i]!.rectReads).toBe(0);
    }

    // caret on word 1 should reflect the +10px delta (original 38px -> 48px)
    stage.caretTo(1, 0);
    stage.renderNow(0);
    expect(scroller.style.transform).toContain("translate3d(-48.00px");

    // removing the extra letter restores word 1 to 38px with zero reads on words 1..39
    const extra = wordsEl.children[0]!.lastElementChild!;
    const origRemove = extra.remove.bind(extra);
    extra.remove = () => {
      origRemove();
      layoutTape(wordsEl);
    };
    wordsEl.children[0]!.rectReads = 0;
    stage.removeExtra(0);
    expect(wordsEl.children[0]!.rectReads).toBe(1);
    for (let i = 1; i < words.length; i++) {
      expect(wordsEl.children[i]!.rectReads).toBe(0);
    }
    stage.caretTo(1, 0);
    stage.renderNow(0);
    expect(scroller.style.transform).toContain("translate3d(-38.00px");
  });

  it("early-exits word measurement in lines layout once following words stop moving", () => {
    const { stage, wordsEl } = createStage();
    stage.layout = "lines";
    // 10 words of 30px each + 8px gap = 38px per word; maxLineWidth 120 fits 3 words per line (0,1,2 | 3,4,5 | 6,7,8 | 9)
    const words = Array.from({ length: 12 }, () => "abc");
    const origAppend = wordsEl.append.bind(wordsEl);
    wordsEl.append = (...nodes: FakeElement[]) => {
      origAppend(...nodes);
      layoutLines(wordsEl, 125);
    };
    stage.reset(words);

    for (const w of wordsEl.children) w.rectReads = 0;

    // adding 1 char to word 0 widens line 0 from 106px to 116px (still <= 125px), so line 1+ never moves!
    const origWordAppend = wordsEl.children[0]!.append.bind(wordsEl.children[0]!);
    wordsEl.children[0]!.append = (...nodes: FakeElement[]) => {
      origWordAppend(...nodes);
      layoutLines(wordsEl, 125);
    };
    stage.addExtra(0, "x");

    // words 0, 1, 2 shifted; word 3 is checked and found unchanged -> early exit before words 4..11!
    expect(wordsEl.children[3]!.rectReads).toBe(1);
    for (let i = 4; i < words.length; i++) {
      expect(wordsEl.children[i]!.rectReads).toBe(0);
    }
  });

  it("hides far-behind words in tape mode and restores them on backspace or layout change", () => {
    const { stage, wordsEl } = createStage();
    stage.layout = "tape";
    const origAppend = wordsEl.append.bind(wordsEl);
    wordsEl.append = (...nodes: FakeElement[]) => {
      origAppend(...nodes);
      layoutTape(wordsEl);
    };
    stage.reset(Array.from({ length: 40 }, () => "word"));

    stage.setActive(24);
    expect(wordsEl.children[0]!.style.visibility ?? "").toBe("");

    stage.setActive(26);
    expect(wordsEl.children[0]!.style.visibility).toBe("hidden");
    expect(wordsEl.children[1]!.style.visibility).toBe("hidden");
    expect(wordsEl.children[2]!.style.visibility ?? "").toBe("");

    // stepping back reveals previously hidden word
    stage.setActive(25);
    expect(wordsEl.children[1]!.style.visibility).toBe("");
    expect(wordsEl.children[0]!.style.visibility).toBe("hidden");

    // switching to lines layout restores all hidden words
    stage.layout = "lines";
    stage.remeasureAll(25, 0);
    expect(wordsEl.children[0]!.style.visibility).toBe("");
  });

  it("uses CSS micro-motion classes instead of WAAPI and stretches tape caret with velocity", () => {
    const { stage, wordsEl, caretEl, flowEl, flowTrack } = createStage();
    stage.layout = "tape";
    stage.letterFx = true;
    const origAppend = wordsEl.append.bind(wordsEl);
    wordsEl.append = (...nodes: FakeElement[]) => {
      origAppend(...nodes);
      layoutTape(wordsEl);
    };
    stage.reset(["hello", "world"]);

    stage.markCorrect(0, 0);
    expect(wordsEl.children[0]!.children[0]!.classList.contains("ok")).toBe(true);
    expect(wordsEl.children[0]!.children[0]!.classList.contains("fx-ok")).toBe(true);

    stage.clearLetter(0, 0);
    expect(wordsEl.children[0]!.children[0]!.classList.contains("fx-ok")).toBe(false);

    stage.markWrong(0, 0);
    expect(wordsEl.children[0]!.children[0]!.classList.contains("bad")).toBe(true);
    expect(wordsEl.children[0]!.children[0]!.classList.contains("fx-bad")).toBe(true);

    // tape caret should stretch subtly when moving fast and expose --flow
    stage.caretTo(1, 0);
    stage.update(1 / 120, 0.72);
    const scaleMatch = /scale\(([0-9.]+),/.exec(caretEl.style.transform ?? "");
    expect(Number(scaleMatch?.[1])).toBeGreaterThan(1);
    expect(caretEl.style["--flow"]).toBe("0.72");

    stage.setPbPace(true);
    expect(flowEl.classList.contains("pb-pace")).toBe(true);
    expect(flowTrack.classList.contains("pb-pace")).toBe(true);
  });
});
