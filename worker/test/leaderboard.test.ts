import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dailyNumber } from "../../src/daily";
import { wpm as rate } from "../../src/engine";
import { type RankedSetup, rankedWordSource, rankedWords } from "../../src/ranked";
import { forgetAccessKeys } from "../access";
import worker from "../index";
import { percentileOf } from "../leaderboard";
import { signTicket } from "../ticket";
import { ADMIN_ID, accessKeys, type Harness, harness, OTHER_ID, request, signJwt, stubFetch } from "./harness";

let h: Harness;
const START = Date.UTC(2026, 11, 3, 12);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  h = await harness();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const call = (path: string, init: Parameters<typeof request>[1] = {}) => worker.fetch(request(path, init), h.env);
const postJson = (path: string, body: unknown, token = "other-token") =>
  call(path, {
    method: "POST",
    token,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

type TicketAnswer = { ticket: string; seed: number; issuedAt: number };
type RunAnswer = {
  accepted: boolean;
  wpm: number;
  rawWpm: number;
  accuracy: number;
  rank: number;
  total: number;
  topPercent: number | null;
  personalBest: boolean;
  boardRank: number | null;
};

const WORDS_25: RankedSetup = { mode: "words", length: 25, language: "english" };
const TIME_15: RankedSetup = { mode: "time", length: 15, language: "english" };

async function ticketFor(setup: RankedSetup, token = "other-token"): Promise<TicketAnswer> {
  const response = await postJson("/api/runs/ticket", setup, token);
  expect(response.status).toBe(200);
  return (await response.json()) as TicketAnswer;
}

/** A person's rhythm: uneven gaps around `mean` milliseconds. */
function typed(text: string, mean = 130): { keys: string[]; gaps: number[] } {
  const keys = [...text];
  return { keys, gaps: keys.map((_, i) => (i === 0 ? 0 : mean + ((i * 37) % 41) - 20)) };
}

const elapsed = (log: { gaps: number[] }): number => log.gaps.reduce((a, b) => a + b, 0);

async function submit(ticket: string, log: { keys: string[]; gaps: number[] }, attempt = 0, token = "other-token") {
  return postJson("/api/runs", { ticket, attempt, ...log }, token);
}

/** Types every word of a words run cleanly and moves the clock past it. */
async function cleanWordsRun(setup = WORDS_25, mean = 130, token = "other-token") {
  const { ticket, seed } = await ticketFor(setup, token);
  const log = typed(rankedWords(setup, seed, 0).join(" "), mean);
  vi.setSystemTime(Date.now() + elapsed(log) + 1000);
  return { ticket, seed, log, response: await submit(ticket, log, 0, token) };
}

function addUser(id: string, username: string): void {
  h.sqlite
    .prepare("INSERT INTO users (id, username, display_name, created_at) VALUES (?, ?, ?, ?)")
    .run(id, username, username.toUpperCase(), START);
}

function addBest(userId: string, setup: RankedSetup, wpm: number, accuracy = 98, createdAt = START): void {
  const run = h.sqlite
    .prepare(
      `INSERT INTO ranked_runs (user_id, mode, length, language, wpm, raw_wpm, accuracy, consistency, chars, duration_ms, ticket_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 80, 100, 15000, ?, ?) RETURNING id`,
    )
    .get(
      userId,
      setup.mode,
      setup.length,
      setup.language,
      wpm,
      wpm + 5,
      accuracy,
      `${userId}:${wpm}:${Math.random()}`,
      createdAt,
    ) as {
    id: number;
  };
  h.sqlite
    .prepare(
      `INSERT INTO setup_bests (user_id, mode, length, language, run_id, wpm, raw_wpm, accuracy, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, mode, length, language) DO UPDATE SET wpm = excluded.wpm, run_id = excluded.run_id
       WHERE excluded.wpm > setup_bests.wpm`,
    )
    .run(userId, setup.mode, setup.length, setup.language, run.id, wpm, wpm + 5, accuracy, createdAt);
}

const ids = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("ranked words", () => {
  it("are the same however the stream is chunked, and differ per seed and attempt", () => {
    const whole = rankedWordSource("english", 42, 0)(150);
    const chunked = rankedWordSource("english", 42, 0);
    expect([...chunked(100), ...chunked(50)]).toEqual(whole);
    expect(rankedWordSource("english", 42, 1)(150)).not.toEqual(whole);
    expect(rankedWordSource("english", 43, 0)(150)).not.toEqual(whole);
  });
});

describe("POST /api/runs/ticket", () => {
  it("needs a session", async () => {
    expect((await postJson("/api/runs/ticket", WORDS_25, "nobody")).status).toBe(401);
  });

  it("needs a username", async () => {
    h.sqlite.prepare("UPDATE users SET username = NULL WHERE id = ?").run(OTHER_ID);
    expect((await postJson("/api/runs/ticket", WORDS_25)).status).toBe(409);
  });

  it.each([
    { mode: "time", length: 20, language: "english" },
    { mode: "words", length: 30, language: "english" },
    { mode: "quote", length: 25, language: "english" },
  ])("refuses the setup %j", async (setup) => {
    const response = await postJson("/api/runs/ticket", setup);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "not_ranked" });
  });

  it("refuses an unknown language", async () => {
    expect((await postJson("/api/runs/ticket", { mode: "time", length: 15, language: "klingon" })).status).toBe(400);
  });

  it("hands out a seed", async () => {
    const answer = await ticketFor(TIME_15);
    expect(Number.isInteger(answer.seed)).toBe(true);
    expect(answer.issuedAt).toBe(START);
    expect(answer.ticket.split(".")).toHaveLength(2);
  });
});

describe("POST /api/runs", () => {
  it("ranks a clean words run with the server's own numbers", async () => {
    const { log, response } = await cleanWordsRun();
    expect(response.status).toBe(200);
    const answer = (await response.json()) as RunAnswer;
    // the last word has no space after it, and only a committed word counts its space
    const chars = log.keys.length;
    expect(answer.accepted).toBe(true);
    expect(answer.accuracy).toBe(100);
    expect(answer.wpm).toBeCloseTo(rate(chars, elapsed(log)));
    expect(answer.personalBest).toBe(true);
    expect(answer.rank).toBe(1);
    expect(answer.total).toBe(1);
    expect(answer.topPercent).toBeNull();
    expect(answer.boardRank).toBe(1);
    expect(h.sqlite.prepare("SELECT COUNT(*) AS n FROM ranked_runs").get()).toEqual({ n: 1 });
    expect(h.sqlite.prepare("SELECT user_id, wpm FROM setup_bests").all()).toEqual([
      { user_id: OTHER_ID, wpm: answer.wpm },
    ]);
  });

  it("rates a time run over the whole time, the way the app does", async () => {
    const { ticket, seed } = await ticketFor(TIME_15);
    const words = rankedWords(TIME_15, seed, 0);
    let text = "";
    for (const word of words) {
      if ((text.length + word.length + 1) * 130 > 14_000) break;
      text += `${word} `;
    }
    const log = typed(text);
    vi.setSystemTime(START + 16_000);
    const response = await submit(ticket, log);
    expect(response.status).toBe(200);
    const answer = (await response.json()) as RunAnswer;
    expect(answer.wpm).toBeCloseTo(rate(text.length, 15_000));
    expect(h.sqlite.prepare("SELECT duration_ms FROM ranked_runs").get()).toEqual({ duration_ms: 15_000 });
  });

  it("refuses a time run with keys long after the clock ran out", async () => {
    const { ticket, seed } = await ticketFor(TIME_15);
    const log = typed(rankedWords(TIME_15, seed, 0).slice(0, 60).join(" "), 200);
    vi.setSystemTime(START + elapsed(log) + 1000);
    const response = await submit(ticket, log);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "not_finished" });
  });

  it("uses the attempt's own words", async () => {
    const { ticket, seed } = await ticketFor(WORDS_25);
    const log = typed(rankedWords(WORDS_25, seed, 3).join(" "));
    vi.setSystemTime(START + elapsed(log) + 1000);
    expect((await submit(ticket, log, 0)).status).toBe(422);
    expect((await submit(ticket, log, 3)).status).toBe(200);
  });

  it.each([-1, 64, 1.5, "1", null])("refuses the attempt %j", async (attempt) => {
    const { ticket } = await ticketFor(WORDS_25);
    const response = await postJson("/api/runs", { ticket, attempt, ...typed("the") });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "bad_ticket" });
  });

  it("ranks one run per ticket", async () => {
    const { ticket, log, response } = await cleanWordsRun();
    expect(response.status).toBe(200);
    const again = await submit(ticket, log);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "ticket_used" });
    expect(h.sqlite.prepare("SELECT COUNT(*) AS n FROM ranked_runs").get()).toEqual({ n: 1 });
  });

  it("refuses a run faster than the time since its ticket", async () => {
    const { ticket, seed } = await ticketFor(WORDS_25);
    const log = typed(rankedWords(WORDS_25, seed, 0).join(" "));
    vi.setSystemTime(START + 1000);
    expect((await submit(ticket, log)).status).toBe(400);
  });

  it("refuses an old ticket", async () => {
    const { ticket, seed } = await ticketFor(WORDS_25);
    const log = typed(rankedWords(WORDS_25, seed, 0).join(" "));
    h.sqlite.prepare("UPDATE sessions SET expires_at = ?").run(START + 24 * 3600_000);
    vi.setSystemTime(START + 3 * 3600_000);
    expect((await submit(ticket, log)).status).toBe(400);
  });

  it("refuses someone else's ticket", async () => {
    const { ticket, seed } = await ticketFor(WORDS_25, "admin-token");
    const log = typed(rankedWords(WORDS_25, seed, 0).join(" "));
    vi.setSystemTime(START + elapsed(log) + 1000);
    expect((await submit(ticket, log)).status).toBe(400);
  });

  it("refuses a forged or changed ticket", async () => {
    const { ticket, seed } = await ticketFor(WORDS_25);
    const log = typed(rankedWords(WORDS_25, seed, 0).join(" "));
    vi.setSystemTime(START + elapsed(log) + 1000);
    const forged = await signTicket(
      { kind: "ranked", user: OTHER_ID, mode: "words", length: 25, language: "english", seed, issuedAt: START },
      "wrong-secret:ranked",
    );
    expect((await submit(forged, log)).status).toBe(400);
    const [payload, signature] = ticket.split(".");
    expect((await submit(`${payload}x.${signature}`, log)).status).toBe(400);
  });

  it("refuses a daily ticket", async () => {
    const response = await postJson("/api/daily/ticket", { language: "english", daily: dailyNumber(new Date()) });
    const { ticket } = (await response.json()) as { ticket: string };
    vi.setSystemTime(START + 60_000);
    expect((await submit(ticket, typed("the"))).status).toBe(400);
  });

  it("refuses an unfinished words run", async () => {
    const { ticket, seed } = await ticketFor(WORDS_25);
    const log = typed(rankedWords(WORDS_25, seed, 0).slice(0, 10).join(" "));
    vi.setSystemTime(START + 60_000);
    expect((await submit(ticket, log)).status).toBe(422);
  });

  it("refuses a run past the raw speed limit", async () => {
    const { ticket, seed } = await ticketFor(WORDS_25);
    const keys = [...rankedWords(WORDS_25, seed, 0).join(" ")];
    const log = { keys, gaps: keys.map((_, i) => (i === 0 ? 0 : 20 + (i % 3))) };
    vi.setSystemTime(START + 60_000);
    const response = await submit(ticket, log);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "implausible" });
    expect(h.sqlite.prepare("SELECT COUNT(*) AS n FROM ranked_runs").get()).toEqual({ n: 0 });
  });

  it("refuses a machine's even rhythm", async () => {
    const { ticket, seed } = await ticketFor(WORDS_25);
    const keys = [...rankedWords(WORDS_25, seed, 0).join(" ")];
    const log = { keys, gaps: keys.map((_, i) => (i === 0 ? 0 : 120)) };
    vi.setSystemTime(START + 60_000);
    expect(await (await submit(ticket, log)).json()).toEqual({ error: "implausible" });
  });

  it("refuses a malformed log", async () => {
    const { ticket } = await ticketFor(WORDS_25);
    const response = await postJson("/api/runs", { ticket, attempt: 0, keys: ["ab"], gaps: [0] });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "bad_log" });
  });

  it("shuts out a timed-out account", async () => {
    const { ticket, seed } = await ticketFor(WORDS_25);
    h.sqlite.prepare("UPDATE users SET timeout_until = ? WHERE id = ?").run(START + 3600_000, OTHER_ID);
    expect((await postJson("/api/runs/ticket", WORDS_25)).status).toBe(401);
    const log = typed(rankedWords(WORDS_25, seed, 0).join(" "));
    vi.setSystemTime(START + elapsed(log) + 1000);
    expect((await submit(ticket, log)).status).toBe(401);
    expect(h.sqlite.prepare("SELECT COUNT(*) AS n FROM ranked_runs").get()).toEqual({ n: 0 });
  });

  it("keeps the faster best and reports the percentile once there are enough runs", async () => {
    for (let i = 1; i <= 9; i++) {
      addUser(ids(i), `typist${i}`);
      addBest(ids(i), WORDS_25, 40 + i * 10);
    }
    const first = (await (await cleanWordsRun(WORDS_25, 130)).response.json()) as RunAnswer;
    expect(first.personalBest).toBe(true);
    const slower = (await (await cleanWordsRun(WORDS_25, 200)).response.json()) as RunAnswer;
    expect(slower.personalBest).toBe(false);
    expect(slower.boardRank).toBeNull();
    expect(slower.total).toBe(11);
    expect(slower.topPercent).toBe(Math.ceil((slower.rank / 11) * 1000) / 10);
    expect(h.sqlite.prepare("SELECT wpm FROM setup_bests WHERE user_id = ?").get(OTHER_ID)).toEqual({ wpm: first.wpm });
  });

  it("doesn't put a run back on the board above a best the admin removed", async () => {
    h.sqlite
      .prepare("INSERT INTO removed_bests (user_id, record_key, wpm, removed_at) VALUES (?, ?, ?, ?)")
      .run(OTHER_ID, "words:25:english::", 20, START);
    const answer = (await (await cleanWordsRun()).response.json()) as RunAnswer;
    expect(answer.accepted).toBe(true);
    expect(answer.personalBest).toBe(false);
    expect(h.sqlite.prepare("SELECT COUNT(*) AS n FROM setup_bests").get()).toEqual({ n: 0 });
  });
});

type Board = {
  total: number;
  you: { rank: number; wpm: number } | null;
  entries: { rank: number; username: string; displayName: string; wpm: number; rawWpm: number; createdAt: number }[];
};

describe("GET /api/leaderboard", () => {
  const board = async (path = "/api/leaderboard/time/15/english", token?: string) => {
    const response = await call(path, { token });
    expect(response.status).toBe(200);
    return (await response.json()) as Board;
  };

  it("is empty with no runs", async () => {
    expect(await board()).toMatchObject({ total: 0, you: null, entries: [] });
  });

  it("orders by speed, then accuracy, then who got there first", async () => {
    addUser(ids(1), "alpha");
    addUser(ids(2), "bravo");
    addUser(ids(3), "charlie");
    addUser(ids(4), "delta");
    addBest(ids(1), TIME_15, 90, 95);
    addBest(ids(2), TIME_15, 110, 97);
    addBest(ids(3), TIME_15, 90, 99);
    addBest(ids(4), TIME_15, 90, 99, START + 5);
    addBest(OTHER_ID, TIME_15, 100);
    addBest(ids(1), WORDS_25, 150);
    const result = await board("/api/leaderboard/time/15/english", "other-token");
    expect(result.entries.map((entry) => entry.username)).toEqual(["bravo", "someone", "charlie", "delta", "alpha"]);
    expect(result.entries.map((entry) => entry.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(result.entries[0]).toMatchObject({ displayName: "BRAVO", wpm: 110, rawWpm: 115, createdAt: START });
    expect(result.total).toBe(5);
    expect(result.you).toMatchObject({ rank: 2, wpm: 100 });
  });

  it("leaves out banned and timed-out accounts and removed bests", async () => {
    addUser(ids(1), "banned");
    addUser(ids(2), "resting");
    addUser(ids(3), "removed");
    addUser(ids(4), "shown");
    for (const n of [1, 2, 3, 4]) addBest(ids(n), TIME_15, 100 + n);
    h.sqlite.prepare("UPDATE users SET banned_at = 1 WHERE id = ?").run(ids(1));
    h.sqlite.prepare("UPDATE users SET timeout_until = ? WHERE id = ?").run(START + 3600_000, ids(2));
    h.sqlite
      .prepare("INSERT INTO removed_bests (user_id, record_key, wpm, removed_at) VALUES (?, ?, ?, ?)")
      .run(ids(3), "time:15:english::", 100, START);
    const result = await board();
    expect(result.entries.map((entry) => entry.username)).toEqual(["shown"]);
    expect(result.total).toBe(1);
  });

  it.each(["/api/leaderboard/time/20/english", "/api/leaderboard/zen/15/english", "/api/leaderboard/time/15/latin"])(
    "is a 404 for %s",
    async (path) => {
      expect((await call(path)).status).toBe(404);
    },
  );

  it("answers only GET", async () => {
    expect((await call("/api/leaderboard/time/15/english", { method: "POST" })).status).toBe(404);
  });
});

describe("percentile", () => {
  it("counts faster whole-wpm steps as ahead and the run itself into the total", () => {
    const histogram: [number, number][] = [
      [50, 4],
      [80, 3],
      [100, 2],
      [120, 1],
    ];
    expect(percentileOf(histogram, 100.7)).toEqual({ rank: 2, total: 10, topPercent: 18.2 });
    expect(percentileOf(histogram, 130)).toEqual({ rank: 1, total: 10, topPercent: 9.1 });
    expect(percentileOf(histogram, 10)).toEqual({ rank: 11, total: 10, topPercent: 100 });
    expect(percentileOf([], 60)).toEqual({ rank: 1, total: 0, topPercent: 100 });
  });

  const percentile = async (query: string) => call(`/api/percentile/time/15/english${query}`);

  it("says nothing until a setup has five runs", async () => {
    for (let i = 1; i <= 4; i++) {
      addUser(ids(i), `typist${i}`);
      addBest(ids(i), TIME_15, 50 + i * 10);
    }
    const response = await percentile("?wpm=75");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ rank: 3, total: 4, topPercent: null });
  });

  it("places a guest's run among everyone's", async () => {
    for (let i = 1; i <= 19; i++) {
      addUser(ids(i), `typist${i}`);
      addBest(ids(i), TIME_15, 40 + i * 5);
    }
    h.sqlite.prepare("UPDATE users SET banned_at = 1 WHERE id = ?").run(ids(19));
    expect(await (await percentile("?wpm=118.4")).json()).toEqual({ rank: 4, total: 18, topPercent: 21.1 });
  });

  it.each(["", "?wpm=", "?wpm=abc", "?wpm=-5", "?wpm=1e3", "?wpm=5000"])("refuses %s", async (query) => {
    expect((await percentile(query)).status).toBe(400);
  });

  it("is a 404 for a setup that doesn't rank", async () => {
    expect((await call("/api/percentile/words/30/english?wpm=60")).status).toBe(404);
  });
});

describe("account deletion", () => {
  it("takes the ranked runs and bests with it", async () => {
    await cleanWordsRun();
    addUser(ids(1), "stays");
    addBest(ids(1), WORDS_25, 70);
    const response = await call("/api/me", { method: "DELETE", token: "other-token" });
    expect(response.status).toBe(200);
    expect(h.sqlite.prepare("SELECT user_id FROM ranked_runs").all()).toEqual([{ user_id: ids(1) }]);
    expect(h.sqlite.prepare("SELECT user_id FROM setup_bests").all()).toEqual([{ user_id: ids(1) }]);
  });
});

describe("admin remove-best on a ranked setup", () => {
  let jwt: string;

  beforeEach(async () => {
    forgetAccessKeys();
    const keys = await accessKeys();
    jwt = await signJwt(keys.real.privateKey);
    stubFetch(keys.jwk);
  });

  it("drops the runs at that speed and above and falls back to the next one", async () => {
    addBest(OTHER_ID, TIME_15, 80);
    addBest(OTHER_ID, TIME_15, 120);
    addBest(OTHER_ID, TIME_15, 200);
    h.sqlite.prepare("INSERT INTO profile_shares (user_id, device, data, updated_at) VALUES (?, ?, ?, ?)").run(
      OTHER_ID,
      "11111111-1111-4111-8111-111111111111",
      JSON.stringify({
        tests: 1,
        bests: { "time:15:english::": { wpm: 120, accuracy: 97, series: [] } },
        history: [],
      }),
      1,
    );
    const response = await call("/api/admin/remove-best", {
      method: "POST",
      jwt,
      token: "admin-token",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user: OTHER_ID, key: "time:15:english::" }),
    });
    expect(response.status).toBe(200);
    expect(h.sqlite.prepare("SELECT wpm FROM ranked_runs ORDER BY wpm").all()).toEqual([{ wpm: 80 }]);
    expect(h.sqlite.prepare("SELECT wpm FROM setup_bests").all()).toEqual([{ wpm: 80 }]);
    expect(h.sqlite.prepare("SELECT action FROM admin_log").all()).toEqual([{ action: "remove_best" }]);
    expect(ADMIN_ID).not.toBe(OTHER_ID);
  });

  it("removes a board best that was never synced", async () => {
    addBest(OTHER_ID, TIME_15, 150);
    const response = await call("/api/admin/remove-best", {
      method: "POST",
      jwt,
      token: "admin-token",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user: OTHER_ID, key: "time:15:english::" }),
    });
    expect(response.status).toBe(200);
    expect(h.sqlite.prepare("SELECT COUNT(*) AS n FROM setup_bests").get()).toEqual({ n: 0 });
    expect(h.sqlite.prepare("SELECT record_key, wpm FROM removed_bests").all()).toEqual([
      { record_key: "time:15:english::", wpm: 150 },
    ]);
  });
});
