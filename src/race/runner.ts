import { eventTime, prefersReducedMotion } from "../dom";
import { TypingEngine } from "../engine";
import { FlowMeter } from "../flow";
import { BACKSPACE, CLEAR_WORD, type RunLog, RunRecorder } from "../replay";
import type { Settings } from "../settings";
import { Sound } from "../sound";
import { Stage } from "../stage";

type Callbacks = {
  /** Called once, when the last word is typed. The log goes to the room, which replays it. */
  finish: (log: RunLog) => void;
};

/**
 * One player's side of a race: the same stage, engine, sounds and flow line as the test, with the
 * other player drawn as the ghost caret. Knows nothing about sockets or the room's DOM.
 */
export class RaceRunner {
  readonly root = buildStageRoot();
  private readonly stage = new Stage(
    this.root.querySelector<HTMLElement>("#scroller")!,
    this.root.querySelector<HTMLElement>("#words")!,
    this.root.querySelector<HTMLElement>("#caret")!,
    this.root.querySelector<HTMLElement>("#ghost")!,
    this.root.querySelector<HTMLElement>("#flow-line")!,
  );
  private readonly hud = this.root.querySelector<HTMLElement>("#hud")!;
  private readonly count = this.root.querySelector<HTMLElement>(".race-count")!;
  private readonly recorder = new RunRecorder();
  private readonly sound = new Sound();
  private readonly flow = new FlowMeter();
  private engine: TypingEngine | null = null;
  private rafId = 0;
  private lastFrame = 0;
  private countdownTimer = 0;
  private finished = false;
  /** Whether the room is racing; the frame loop keeps running while it is. */
  racing = false;
  words: string[] = [];

  constructor(private readonly callbacks: Callbacks) {
    this.sound.warmUp();
  }

  get correctChars(): number {
    return this.engine?.correctChars ?? 0;
  }

  get flowValue(): number {
    return this.flow.value;
  }

  get cleanStreak(): boolean {
    return (this.engine?.streak ?? 0) >= 8;
  }

  get done(): boolean {
    return this.finished;
  }

  get typing(): boolean {
    return this.racing && this.engine !== null && !this.finished;
  }

  applyLook(settings: Settings): void {
    const html = document.documentElement;
    // classic keeps the setup above the text, which a race room doesn't have
    const layout = settings.layout === "classic" ? "lines" : settings.layout;
    html.dataset.layout = layout;
    html.dataset.size = settings.textSize;
    html.dataset.font = settings.font;
    html.dataset.caret = settings.caret;
    this.stage.layout = layout;
    this.stage.caretStyle = settings.caret;
    this.stage.letterFx = settings.letterFx && !prefersReducedMotion;
    this.stage.setMotion(prefersReducedMotion ? "off" : settings.caretMotion);
    this.root.querySelector<HTMLElement>("#flow-track")!.style.display = settings.flowLine ? "" : "none";
    this.sound.enabled = settings.sound;
    this.sound.setVolume(settings.volume);
    if (settings.sound) void this.sound.use(settings.soundPack);
  }

  /** A new round on these words. The stage measures letters as it builds them, so it has to be visible first. */
  start(words: string[]): void {
    this.words = words;
    this.engine = new TypingEngine(words);
    this.recorder.reset();
    this.finished = false;
    this.flow.reset();
    this.root.hidden = false;
    this.stage.reset(words);
  }

  /** Puts the other player's caret at their progress, or hides it when nobody is there. */
  showOpponent(other: { name: string; chars: number } | undefined): void {
    this.stage.ghostVisible = other !== undefined;
    if (!other) return this.stage.hideGhost();
    this.stage.setGhost(other.chars);
    if (this.racing) this.hud.textContent = `vs ${other.name}`;
    this.kick();
  }

  countdown(startsIn: number): void {
    this.hud.classList.add("counting");
    clearInterval(this.countdownTimer);
    const end = performance.now() + startsIn;
    let shown = "";
    const tick = (): void => {
      const left = Math.ceil((end - performance.now()) / 1000);
      const text = left > 0 ? String(left) : "go";
      this.hud.textContent = text;
      if (text !== shown) {
        shown = text;
        this.beat(text);
      }
      if (left <= 0) clearInterval(this.countdownTimer);
    };
    tick();
    this.countdownTimer = window.setInterval(tick, 100);
  }

  /** Each second of the countdown lands as a large figure over the text and lets go of it. */
  private beat(text: string): void {
    this.count.textContent = text;
    this.count.classList.toggle("go", text === "go");
    if (prefersReducedMotion) {
      this.count.style.opacity = "1";
      return;
    }
    this.count.animate(
      [
        { opacity: 0, transform: "translate(-50%, -50%) scale(1.35)" },
        { opacity: 1, transform: "translate(-50%, -50%) scale(1)", offset: 0.25 },
        { opacity: 1, transform: "translate(-50%, -50%) scale(0.96)", offset: 0.75 },
        { opacity: 0, transform: "translate(-50%, -50%) scale(0.9)" },
      ],
      { duration: 980, easing: "cubic-bezier(.2,.8,.2,1)", fill: "forwards" },
    );
  }

  stopCountdown(): void {
    clearInterval(this.countdownTimer);
    this.hud.classList.remove("counting");
    if (prefersReducedMotion) this.count.style.opacity = "0";
  }

  /** Handles a key while racing. Returns false for keys that aren't part of the run. */
  key(event: KeyboardEvent): boolean {
    if (!this.typing) return false;
    if (event.metaKey || (event.ctrlKey && event.key !== "Backspace")) return false;
    const now = eventTime(event);
    if (event.key === "Backspace") {
      event.preventDefault();
      this.typeBackspace(event.ctrlKey || event.altKey, event.code, now);
    } else if (event.key === " ") {
      event.preventDefault();
      this.typeSpace(event.code, now);
    } else if ([...event.key].length === 1) {
      event.preventDefault();
      this.typeChar(event.key, event.code, now);
    } else {
      return false;
    }
    this.kick(true);
    return true;
  }

  kick(immediate = false): void {
    if (this.rafId !== 0) {
      if (immediate && this.stage.instantMotion) this.stage.renderNow(this.flow.value);
      return;
    }
    const now = performance.now();
    if (immediate) {
      const dt = this.stage.instantMotion ? 0 : 1 / 240;
      if (dt > 0) this.flow.update(dt);
      const moving = this.stage.update(dt, this.flow.value);
      this.lastFrame = now;
      if (this.racing || moving || !this.flow.settled) {
        this.rafId = requestAnimationFrame(this.frame);
      }
      return;
    }
    this.lastFrame = now - 8;
    this.rafId = requestAnimationFrame(this.frame);
  }

  private readonly frame = (now: number): void => {
    this.rafId = 0;
    const dt = Math.max(0, Math.min((now - this.lastFrame) / 1000, 1 / 30));
    this.lastFrame = now;
    this.flow.update(dt);
    const moving = this.stage.update(dt, this.flow.value);
    if (this.racing || moving || !this.flow.settled) this.rafId = requestAnimationFrame(this.frame);
  };

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.callbacks.finish(this.recorder.log);
    this.hud.textContent = "done";
  }

  private typeChar(ch: string, code: string, now: number): void {
    const engine = this.engine!;
    const result = engine.insert(ch);
    if (result.kind !== "char") return;
    this.recorder.record(ch, now);
    this.flow.key(now, result.correct, engine.streak);
    this.sound.key(code, { wrong: !result.correct, streak: engine.streak });
    this.stage.press(!result.correct);
    if (result.extra) this.stage.addExtra(result.wordIndex, ch);
    else if (result.correct) this.stage.markCorrect(result.wordIndex, result.charIndex);
    else this.stage.markWrong(result.wordIndex, result.charIndex);
    this.stage.caretTo(engine.wordIndex, engine.input.length);
    if (engine.lastWordDone) this.finish();
  }

  private typeSpace(code: string, now: number): void {
    const engine = this.engine!;
    const result = engine.space();
    if (result.kind !== "commit") return;
    this.recorder.record(" ", now);
    this.flow.key(now, result.perfect, engine.streak);
    this.sound.key(code, { streak: engine.streak });
    this.stage.press(!result.perfect);
    this.stage.wordDone(result.wordIndex, result.perfect, result.typedLength);
    if (engine.wordIndex >= this.words.length) return this.finish();
    this.stage.setActive(engine.wordIndex);
    this.stage.caretTo(engine.wordIndex, 0);
  }

  private typeBackspace(whole: boolean, code: string, now: number): void {
    const engine = this.engine!;
    const before = engine.input;
    const result = engine.backspace(whole);
    if (result.kind === "ignored") return;
    this.recorder.record(whole ? CLEAR_WORD : BACKSPACE, now);
    this.sound.key(code, { backspace: true });
    this.stage.press(false);
    const wordLength = engine.word.length;
    if (result.kind === "delete") {
      if (result.extra) this.stage.removeExtra(result.wordIndex);
      else this.stage.clearLetter(result.wordIndex, result.charIndex);
    } else if (result.kind === "clear") {
      for (let i = before.length - 1; i >= 0; i--) {
        if (i >= wordLength) this.stage.removeExtra(result.wordIndex);
        else this.stage.clearLetter(result.wordIndex, i);
      }
    } else if (result.kind === "back") {
      this.stage.wordBack(result.wordIndex);
      this.stage.setActive(result.wordIndex);
    }
    this.stage.caretTo(engine.wordIndex, engine.input.length);
  }
}

/** The same markup as the test's stage, so typing.css styles both. */
function buildStageRoot(): HTMLElement {
  const root = document.createElement("div");
  root.className = "race-stage";
  root.innerHTML = `<div class="race-count" aria-hidden="true"></div><div id="anchor"><div id="hud"></div></div>
    <div id="viewport"><div id="scroller"><div id="words"></div><div id="ghost" aria-hidden="true"></div><div id="caret" aria-hidden="true"></div></div></div>
    <div id="flow-track" aria-hidden="true"><div id="flow-line"></div></div>`;
  root.hidden = true;
  return root;
}
