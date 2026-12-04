import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../index";
import { type BadgeRarity, type CommunityStats, missedKeys } from "../stats";
import { type Harness, harness, OTHER_ID, request } from "./harness";

let h: Harness;
const NOW = Date.UTC(2026, 11, 3, 15);
const TODAY = Date.UTC(2026, 11, 3);
const DAY = 24 * 3600_000;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  h = await harness();
});

afterEach(() => {
  vi.useRealTimers();
});

const call = (path: string) => worker.fetch(request(path), h.env);
const stats = async () => {
  const response = await call("/api/stats");
  expect(response.status).toBe(200);
  return (await response.json()) as CommunityStats;
};
const ids = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function addUser(id: string, username: string | null, extra: { banned?: boolean; timeoutUntil?: number } = {}) {
  h.sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, created_at, banned_at, timeout_until) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(id, username, username, NOW, extra.banned ? 1 : null, extra.timeoutUntil ?? null);
}

function addDaily(userId: string, daily: number, wpm: number, createdAt: number, flagged = 0, language = "english") {
  h.sqlite
    .prepare(
      `INSERT INTO daily_runs (user_id, daily, language, wpm, accuracy, duration_ms, log_hash, flagged, created_at)
       VALUES (?, ?, ?, ?, 97, 30000, ?, ?, ?)`,
    )
    .run(userId, daily, language, wpm, `${userId}:${daily}`, flagged, createdAt);
}

let ticket = 0;
function addRanked(userId: string, wpm: number, createdAt: number, language = "english", chars = 500, best = true) {
  const run = h.sqlite
    .prepare(
      `INSERT INTO ranked_runs (user_id, mode, length, language, wpm, raw_wpm, accuracy, consistency, chars, duration_ms, ticket_hash, created_at)
       VALUES (?, 'time', 30, ?, ?, ?, 98, 80, ?, 30000, ?, ?) RETURNING id`,
    )
    .get(userId, language, wpm, wpm + 4, chars, `t${ticket++}`, createdAt) as { id: number };
  if (!best) return;
  h.sqlite
    .prepare(
      `INSERT INTO setup_bests (user_id, mode, length, language, run_id, wpm, raw_wpm, accuracy, created_at)
       VALUES (?, 'time', 30, ?, ?, ?, ?, 98, ?)
       ON CONFLICT (user_id, mode, length, language) DO UPDATE SET wpm = excluded.wpm, created_at = excluded.created_at
       WHERE excluded.wpm > setup_bests.wpm`,
    )
    .run(userId, language, run.id, wpm, wpm + 4, createdAt);
}

function addShare(
  userId: string,
  data: Record<string, unknown>,
  device = "11111111-1111-4111-8111-111111111111",
  at = NOW,
) {
  h.sqlite
    .prepare("INSERT INTO profile_shares (user_id, device, data, updated_at) VALUES (?, ?, ?, ?)")
    .run(userId, device, JSON.stringify(data), at);
}

describe("GET /api/stats", () => {
  it("answers an empty database with zeros, and is cacheable", async () => {
    h.sqlite.exec("DELETE FROM sessions; DELETE FROM identities; DELETE FROM users;");
    const response = await call("/api/stats");
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=60");
    const body = (await response.json()) as CommunityStats;
    expect(body.totals).toEqual({
      verifiedRuns: 0,
      dailyRuns: 0,
      rankedRuns: 0,
      accounts: 0,
      words: 0,
      chars: 0,
      activeToday: 0,
    });
    expect(body.fastest).toEqual({ today: null, allTime: null });
    expect(body.distribution.map((row) => row.runs)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(body.distribution.map((row) => row.bucket)).toEqual([
      "<40",
      "40-59",
      "60-79",
      "80-99",
      "100-119",
      "120-139",
      "140+",
    ]);
    expect(body.languages).toEqual([]);
    expect(body.speed).toEqual({ average: null, median: null });
    expect(body.missedKeys).toEqual([]);
  });

  it("counts verified runs, accounts, activity and characters without counting a run twice", async () => {
    addUser(ids(1), "synced");
    addUser(ids(2), "unsynced");
    addUser(ids(3), "banned", { banned: true });
    // synced: the profile already holds its runs, so its verified runs add no characters
    addShare(ids(1), { totalChars: 10_000 });
    addShare(ids(1), { totalChars: 2_000 }, "22222222-2222-4222-8222-222222222222", NOW - 3 * DAY);
    addRanked(ids(1), 80, NOW - 2 * DAY, "english", 999);
    addDaily(ids(1), 30, 70, NOW - 2 * DAY);
    // unsynced: its verified runs are all we know of it
    addRanked(ids(2), 60, NOW - 3600_000, "german", 300);
    addDaily(ids(2), 31, 50, NOW - 2 * DAY, 0, "german");
    addDaily(ids(2), 32, 200, NOW - 2 * DAY, 1);
    // banned: counts nowhere
    addShare(ids(3), { totalChars: 50_000 });
    addRanked(ids(3), 150, NOW, "english", 5000);

    const body = await stats();
    const dailyChars = 50 * 5 * 0.5;
    expect(body.totals).toEqual({
      verifiedRuns: 4,
      dailyRuns: 2,
      rankedRuns: 2,
      accounts: 4,
      chars: 12_000 + 300 + dailyChars,
      words: Math.round((12_000 + 300 + dailyChars) / 5),
      activeToday: 2,
    });
    expect(body.languages).toEqual([
      { language: "english", runs: 2, average: 75 },
      { language: "german", runs: 2, average: 55 },
    ]);
    // 50, 60, 70 and 80: the flagged daily and the banned account's run count nowhere
    expect(body.speed).toEqual({ average: 65, median: 65 });
    expect(body.distribution).toEqual([
      { bucket: "<40", runs: 0 },
      { bucket: "40-59", runs: 1 },
      { bucket: "60-79", runs: 2 },
      { bucket: "80-99", runs: 1 },
      { bucket: "100-119", runs: 0 },
      { bucket: "120-139", runs: 0 },
      { bucket: "140+", runs: 0 },
    ]);
  });

  it("picks the fastest run today and of all time, from people it may show", async () => {
    addUser(ids(1), "fast");
    addUser(ids(2), "resting", { timeoutUntil: NOW + 3600_000 });
    addUser(ids(3), null);
    addUser(ids(4), "cheater");
    addRanked(ids(1), 140, TODAY - DAY);
    addRanked(ids(1), 95, TODAY + 3600_000, "english", 400, false);
    addDaily(ids(1), 33, 101, TODAY + 7200_000);
    addRanked(ids(2), 180, TODAY + 3600_000);
    addRanked(ids(3), 170, TODAY + 3600_000);
    addDaily(ids(4), 33, 190, TODAY + 3600_000, 1);
    addRanked(ids(4), 160, TODAY + 3600_000);
    h.sqlite
      .prepare("INSERT INTO removed_bests (user_id, record_key, wpm, removed_at) VALUES (?, ?, ?, ?)")
      .run(ids(4), "time:30:english::", 150, NOW);

    const { fastest } = await stats();
    expect(fastest.allTime).toMatchObject({
      username: "fast",
      wpm: 140,
      mode: "time",
      length: 30,
      language: "english",
    });
    expect(fastest.today).toMatchObject({ username: "fast", wpm: 101, mode: "daily", length: 33 });
    expect(JSON.stringify(fastest)).not.toContain(OTHER_ID);
  });

  it("ranks the most missed letters across synced profiles", async () => {
    addUser(ids(1), "one");
    addUser(ids(2), "two");
    addShare(ids(1), {
      keys: {
        q: { hits: 150, misses: 50, time: 0, timed: 0 },
        e: { hits: 900, misses: 10, time: 0, timed: 0 },
        z: { hits: 5, misses: 5, time: 0, timed: 0 },
      },
    });
    addShare(ids(2), {
      keys: {
        q: { hits: 100, misses: 0, time: 0, timed: 0 },
        x: { hits: 180, misses: 40, time: 0, timed: 0 },
      },
    });
    const { missedKeys: keys } = await stats();
    expect(keys).toEqual([
      { key: "x", presses: 220, missRate: 18.2 },
      { key: "q", presses: 300, missRate: 16.7 },
      { key: "e", presses: 910, missRate: 1.1 },
    ]);
  });
});

describe("missedKeys", () => {
  it("keeps only letters with enough presses, worst first, ten at most", () => {
    const rows = [
      { key: "1", hits: 100, misses: 900 },
      { key: "ß", hits: 100, misses: 100 },
      ..."abcdefghijkl".split("").map((key, i) => ({ key, hits: 1000, misses: i })),
    ];
    const result = missedKeys(rows);
    expect(result).toHaveLength(10);
    expect(result[0]).toEqual({ key: "ß", presses: 200, missRate: 50 });
    expect(result.some((row) => row.key === "1")).toBe(false);
    expect(result[1]!.key).toBe("l");
  });
});

describe("GET /api/badges/rarity", () => {
  const rarity = async () => {
    const response = await call("/api/badges/rarity");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=300");
    return (await response.json()) as BadgeRarity;
  };

  it("shares nothing while there are fewer than five synced profiles", async () => {
    for (let i = 1; i <= 4; i++) {
      addUser(ids(i), `typist${i}`);
      addShare(ids(i), { badges: { "first-run": "2026-12-01" } });
    }
    expect(await rarity()).toEqual({ totalProfiles: 4, rarity: {} });
  });

  it("counts each account once, across its devices, and leaves out banned ones", async () => {
    for (let i = 1; i <= 8; i++) addUser(ids(i), `typist${i}`, { banned: i === 8 });
    for (let i = 1; i <= 8; i++) addShare(ids(i), { badges: { "first-run": "2026-12-01" } });
    addShare(
      ids(1),
      { badges: { "first-run": "2026-11-01", "speed-100": "2026-12-02" } },
      "22222222-2222-4222-8222-222222222222",
    );
    addShare(ids(2), { badges: { "speed-100": "2026-12-02" } }, "22222222-2222-4222-8222-222222222222");
    addShare(
      ids(8),
      { badges: { "speed-100": "2026-12-02", "secret-one": "2026-12-02" } },
      "33333333-3333-4333-8333-333333333333",
    );
    expect(await rarity()).toEqual({
      totalProfiles: 7,
      rarity: { "first-run": 100, "speed-100": 28.6 },
    });
  });

  it("answers an empty database", async () => {
    expect(await rarity()).toEqual({ totalProfiles: 0, rarity: {} });
  });
});
