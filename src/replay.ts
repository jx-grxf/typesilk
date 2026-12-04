import { MIN_RATE_MS, TypingEngine, wpm } from "./engine";

export const BACKSPACE = "\b";
export const CLEAR_WORD = "\b\b";

/** One entry per key, with the milliseconds since the key before it. The first gap is 0. */
export type RunLog = { keys: string[]; gaps: number[] };

export type ReplayResult = {
  /** The log reached the end of the text on its last key, the way a real run ends. */
  finished: boolean;
  wpm: number;
  rawWpm: number;
  accuracy: number;
  durationMs: number;
  /** Correct characters after each whole second, the way the app samples them for the chart. */
  samples: number[];
};

// a time test ends on the next timer tick, so a key or two can land just after the limit
export const TIME_LIMIT_GRACE_MS = 500;

/**
 * Feeds a log through the same engine the app types into. The server trusts only this.
 * With `limitMs` it is a time test: the run ends on the clock, not at the end of the text, and is
 * rated over exactly that long, the way the app rates it.
 */
export function replay(words: string[], log: RunLog, limitMs?: number): ReplayResult {
  const engine = new TypingEngine(words);
  const timed = limitMs !== undefined;
  const samples: number[] = [];
  let durationMs = 0;
  let done = false;
  let keysAfterEnd = false;
  for (let i = 0; i < log.keys.length; i++) {
    if (done) {
      keysAfterEnd = true;
      break;
    }
    const key = log.keys[i]!;
    durationMs += log.gaps[i] ?? 0;
    if (timed && durationMs > limitMs + TIME_LIMIT_GRACE_MS) {
      keysAfterEnd = true;
      break;
    }
    while (samples.length < Math.floor(durationMs / 1000)) samples.push(engine.correctChars);
    if (key === " ") {
      if (engine.space().kind === "commit" && engine.wordIndex >= engine.words.length) done = true;
    } else if (key === BACKSPACE) {
      engine.backspace();
    } else if (key === CLEAR_WORD) {
      engine.backspace(true);
    } else if (engine.insert(key).kind === "char" && engine.lastWordDone) {
      done = true;
    }
  }
  if (timed) {
    while (samples.length < Math.floor(limitMs / 1000)) samples.push(engine.correctChars);
    durationMs = limitMs;
  } else {
    while (samples.length < Math.floor(durationMs / 1000)) samples.push(engine.correctChars);
  }
  const rateMs = Math.max(durationMs, MIN_RATE_MS);
  return {
    // a time test that ran out of text was typed against a shorter text than the app would show
    finished: timed ? !done && !keysAfterEnd && log.keys.length > 0 : done && !keysAfterEnd,
    wpm: wpm(engine.correctChars, rateMs),
    rawWpm: wpm(engine.totalKeys, rateMs),
    accuracy: engine.accuracy,
    durationMs,
    samples,
  };
}

/** Records what the app's key handlers pass to the engine. */
export class RunRecorder {
  private keys: string[] = [];
  private gaps: number[] = [];
  private lastAt = 0;

  reset(): void {
    this.keys = [];
    this.gaps = [];
    this.lastAt = 0;
  }

  record(key: string, now: number): void {
    this.gaps.push(this.keys.length === 0 ? 0 : Math.max(0, Math.round(now - this.lastAt)));
    this.keys.push(key);
    this.lastAt = now;
  }

  get log(): RunLog {
    return { keys: this.keys, gaps: this.gaps };
  }
}
