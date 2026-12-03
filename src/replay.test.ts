import { describe, expect, it } from "vitest";
import { TypingEngine, wpm } from "./engine";
import { BACKSPACE, CLEAR_WORD, RunRecorder, replay } from "./replay";

const words = ["the", "quick", "fox"];

function typed(text: string, gap = 100): { keys: string[]; gaps: number[] } {
  const keys = [...text];
  return { keys, gaps: keys.map((_, i) => (i === 0 ? 0 : gap)) };
}

describe("replay", () => {
  it("matches the engine on a clean run", () => {
    const result = replay(words, typed("the quick fox"));
    expect(result.finished).toBe(true);
    expect(result.accuracy).toBe(100);
    expect(result.durationMs).toBe(1200);
    expect(result.wpm).toBeCloseTo(wpm(13, 1200));
  });

  it("finishes on a space when the last word is wrong", () => {
    const result = replay(words, typed("the quick fix "));
    expect(result.finished).toBe(true);
    expect(result.accuracy).toBeLessThan(100);
  });

  it("does not finish a run that stops early", () => {
    expect(replay(words, typed("the quick fo")).finished).toBe(false);
  });

  it("rejects keys after the end", () => {
    expect(replay(words, typed("the quick fox!")).finished).toBe(false);
  });

  it("applies backspace and clear word like the app", () => {
    const keys = [..."thx", BACKSPACE, ..."e quikc", CLEAR_WORD, ..."quick fox"];
    const log = { keys, gaps: keys.map(() => 50) };
    const engine = new TypingEngine(words);
    for (const key of keys) {
      if (key === BACKSPACE) engine.backspace();
      else if (key === CLEAR_WORD) engine.backspace(true);
      else if (key === " ") engine.space();
      else engine.insert(key);
    }
    const result = replay(words, log);
    expect(result.finished).toBe(true);
    expect(result.accuracy).toBe(engine.accuracy);
  });

  it("scores a flawed word as zero but still finishes", () => {
    const result = replay(words, typed("the quikc fox"));
    expect(result.finished).toBe(true);
    expect(result.wpm).toBeCloseTo(wpm(4 + 3, 1200));
    expect(result.rawWpm).toBeCloseTo(wpm(13, 1200));
  });

  it("scores a word that was reopened and fixed", () => {
    const keys = [..."the quikc ", BACKSPACE, BACKSPACE, BACKSPACE, ..."ck fox"];
    const result = replay(words, { keys, gaps: keys.map((_, i) => (i === 0 ? 0 : 100)) });
    expect(result.finished).toBe(true);
    expect(result.wpm).toBeCloseTo(wpm(13, (keys.length - 1) * 100));
    expect(result.accuracy).toBeLessThan(100);
  });

  it("counts only the clean part of an unfinished last word", () => {
    expect(replay(words, typed("the qui")).wpm).toBeCloseTo(wpm(7, 1000));
    expect(replay(words, typed("the qiu")).wpm).toBeCloseTo(wpm(4, 1000));
  });

  it("treats an empty log as unfinished", () => {
    expect(replay(words, { keys: [], gaps: [] }).finished).toBe(false);
  });
});

describe("RunRecorder", () => {
  it("records gaps between keys and starts at zero", () => {
    const recorder = new RunRecorder();
    recorder.record("a", 1000);
    recorder.record("b", 1120.4);
    expect(recorder.log).toEqual({ keys: ["a", "b"], gaps: [0, 120] });
    recorder.reset();
    expect(recorder.log.keys).toEqual([]);
  });
});

describe("replay of a time test", () => {
  const text = ["the", "quick", "fox", "jumps", "over"];

  it("rates the run over the whole time and doesn't need the end of the text", () => {
    const result = replay(text, typed("the quick ", 100), 15_000);
    expect(result.finished).toBe(true);
    expect(result.durationMs).toBe(15_000);
    expect(result.wpm).toBeCloseTo(wpm(10, 15_000));
    expect(result.samples).toHaveLength(15);
    expect(result.samples[14]).toBe(10);
  });

  it("takes a key just after the limit, as the app's timer can", () => {
    const keys = [..."the qu"];
    const gaps = [0, 100, 100, 100, 100, 15_000 - 500 + 400];
    expect(replay(text, { keys, gaps }, 15_000).finished).toBe(true);
  });

  it("refuses keys well past the limit", () => {
    const keys = [..."the qu"];
    const gaps = [0, 100, 100, 100, 100, 16_000];
    expect(replay(text, { keys, gaps }, 15_000).finished).toBe(false);
  });

  it("refuses a run that reached the end of the text", () => {
    expect(replay(["the", "fox"], typed("the fox"), 15_000).finished).toBe(false);
  });

  it("samples the correct characters once a second", () => {
    const result = replay(text, typed("the quick", 400));
    expect(result.durationMs).toBe(3200);
    expect(result.samples).toEqual([3, 5, 8]);
  });
});
