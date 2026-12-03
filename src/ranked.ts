import { mulberry32 } from "./daily";
import { createWordSource, effectiveSize, LANGUAGES, type Language, type WordListSize } from "./words";

// The all-time boards. Only the plain setups rank: the short word list, no punctuation, no
// numbers. Browser and server build the words from the same seed, so the server can replay a run.

export const RANKED_LENGTHS = { time: [15, 30, 60], words: [25, 50, 100] } as const;
export type RankedMode = keyof typeof RANKED_LENGTHS;
export type RankedSetup = { mode: RankedMode; length: number; language: Language };

export const RANKED_LANGUAGES = Object.keys(LANGUAGES) as Language[];
/** One ticket covers this many restarts, so mashing tab doesn't cost a request each time. */
export const RANKED_ATTEMPTS = 64;
/** Below this many runs a percentile says more about luck than about the run. */
export const MIN_PERCENTILE_RUNS = 5;

export function isRankedSetup(mode: unknown, length: unknown, language: unknown): boolean {
  if (mode !== "time" && mode !== "words") return false;
  if (typeof language !== "string" || !Object.hasOwn(LANGUAGES, language)) return false;
  return (RANKED_LENGTHS[mode] as readonly number[]).includes(length as number);
}

type SetupSettings = {
  mode: string;
  time: number;
  count: number;
  language: Language;
  wordList: WordListSize;
  punctuation: boolean;
  numbers: boolean;
};

/** The board a run with these settings counts on, or null when it counts on none. */
export function rankedSetup(settings: SetupSettings): RankedSetup | null {
  if (settings.punctuation || settings.numbers) return null;
  if (effectiveSize(settings.language, settings.wordList) !== "200") return null;
  const length = settings.mode === "time" ? settings.time : settings.count;
  if (!isRankedSetup(settings.mode, length, settings.language)) return null;
  return { mode: settings.mode as RankedMode, length, language: settings.language };
}

export const setupId = (setup: RankedSetup): string => `${setup.mode}:${setup.length}:${setup.language}`;

/** The key a synced profile files this setup's best under, so an admin's removed best reaches the board too. */
export const setupRecordKey = (setup: RankedSetup): string => `${setup.mode}:${setup.length}:${setup.language}::`;

/** Each attempt on a ticket gets its own words, so a restart isn't the same text again. */
export function attemptSeed(seed: number, attempt: number): number {
  return (seed ^ Math.imul(attempt + 1, 0x9e3779b1)) >>> 0;
}

/** The same endless stream of words in the browser and on the server, however it is chunked. */
export function rankedWordSource(language: Language, seed: number, attempt: number): (count: number) => string[] {
  return createWordSource(
    language,
    { punctuation: false, numbers: false, size: "200" },
    mulberry32(attemptSeed(seed, attempt)),
  );
}

/** More words than anyone can reach in the time: a word can be skipped with one letter and a space. */
export const timedWordCount = (seconds: number): number => Math.ceil((seconds / 60) * 700) + 100;

export function rankedWords(setup: RankedSetup, seed: number, attempt: number): string[] {
  const count = setup.mode === "time" ? timedWordCount(setup.length) : setup.length;
  return rankedWordSource(setup.language, seed, attempt)(count);
}

/** Share of runs at or above this one, rounded up to a tenth so the fastest run reads "top 0.1%", never 0. */
export function topPercent(rank: number, total: number): number {
  if (total <= 0) return 100;
  return Math.min(100, Math.max(0.1, Math.ceil((rank / total) * 1000 - 1e-9) / 10));
}
