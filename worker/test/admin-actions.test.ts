import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dailyNumber } from "../../src/daily";
import { forgetAccessKeys } from "../access";
import worker from "../index";
import { ADMIN_ID, accessKeys, type Harness, harness, ORIGIN, OTHER_ID, request, signJwt, stubFetch } from "./harness";

let keys: Awaited<ReturnType<typeof accessKeys>>;
let h: Harness;
let jwt: string;

beforeEach(async () => {
  forgetAccessKeys();
  keys ??= await accessKeys();
  h = await harness();
  jwt = await signJwt(keys.real.privateKey);
  stubFetch(keys.jwk);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const call = (path: string, init: Parameters<typeof request>[1] = {}) => worker.fetch(request(path, init), h.env);

const post = (name: string, body: unknown, init: Parameters<typeof request>[1] = {}) =>
  call(`/api/admin/${name}`, {
    method: "POST",
    jwt,
    token: "admin-token",
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...init,
    headers: { "Content-Type": "application/json", ...(init.headers as Record<string, string> | undefined) },
  });

const logRows = () =>
  h.sqlite.prepare("SELECT admin_id, action, target, detail FROM admin_log ORDER BY id").all() as {
    admin_id: string;
    action: string;
    target: string;
    detail: string;
  }[];

const DEVICE = "a".repeat(64);
const CODE = "ABCDEF";
const PLAYER = "9b2f0c1e-1111-4222-8333-444455556666";

describe("mutating admin endpoints", () => {
  it.each(["timeout", "kick", "daily-flag", "remove-best"])("refuse GET on %s", async (name) => {
    const response = await call(`/api/admin/${name}`, { jwt, token: "admin-token" });
    expect(response.status).toBe(405);
  });

  it.each(["overview", "traffic"])("refuse POST on %s", async (name) => {
    expect((await post(name, {})).status).toBe(405);
  });

  it("refuse a missing Origin", async () => {
    const headers = new Headers({
      "Content-Type": "application/json",
      "Cf-Access-Jwt-Assertion": jwt,
      Cookie: "__Host-typesilk_session=admin-token",
    });
    const response = await worker.fetch(
      new Request(`${ORIGIN}/api/admin/timeout`, {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "user", target: OTHER_ID, hours: 1 }),
      }),
      h.env,
    );
    expect(response.status).toBe(403);
    expect(logRows()).toEqual([]);
  });

  it.each(["https://evil.example", "null", "https://typesilk.com.evil.example", "http://typesilk.com"])(
    "refuse the Origin %s",
    async (origin) => {
      const response = await post(
        "timeout",
        { kind: "user", target: OTHER_ID, hours: 1 },
        { headers: { Origin: origin } },
      );
      expect(response.status).toBe(403);
      expect(logRows()).toEqual([]);
    },
  );

  it.each(["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"])(
    "refuse the content type %s",
    async (type) => {
      const response = await post(
        "timeout",
        { kind: "user", target: OTHER_ID, hours: 1 },
        { headers: { "Content-Type": type } },
      );
      expect(response.status).toBe(415);
    },
  );

  it.each([
    ["not JSON", "{"],
    ["an array", "[]"],
    ["a huge body", JSON.stringify({ kind: "user", target: OTHER_ID, hours: 1, pad: "x".repeat(5000) })],
  ])("refuse %s", async (_label, body) => {
    expect((await post("timeout", body)).status).toBe(400);
  });

  it("stay hidden from another signed-in account", async () => {
    const response = await post("timeout", { kind: "user", target: ADMIN_ID, hours: 24 }, { token: "other-token" });
    expect(response.status).toBe(404);
    expect(h.sqlite.prepare("SELECT timeout_until FROM users WHERE id = ?").get(ADMIN_ID)).toEqual({
      timeout_until: null,
    });
    expect(logRows()).toEqual([]);
  });

  it("are rate limited per admin", async () => {
    const seen: string[] = [];
    h.env.RATE_LIMIT = {
      limit: async ({ key }: { key: string }) => {
        seen.push(key);
        return { success: !key.startsWith("admin:") };
      },
    };
    expect((await post("timeout", { kind: "user", target: OTHER_ID, hours: 1 })).status).toBe(429);
    expect(seen).toContain(`admin:${ADMIN_ID}`);
  });
});

describe("timeout", () => {
  it.each([
    { kind: "user", target: OTHER_ID, hours: 2 },
    { kind: "user", target: OTHER_ID, hours: "1" },
    { kind: "user", target: OTHER_ID },
    { kind: "user", target: "someone", hours: 1 },
    { kind: "user", target: `${OTHER_ID}' OR 1=1 --`, hours: 1 },
    { kind: "device", target: "short", hours: 1 },
    { kind: "device", target: "A".repeat(64), hours: 1 },
    { kind: "ip", target: "203.0.113.1", hours: 1 },
    {},
  ])("rejects %j", async (body) => {
    expect((await post("timeout", body)).status).toBe(400);
    expect(logRows()).toEqual([]);
  });

  it("times an account out, logs it, and lifts it early", async () => {
    const before = Date.now();
    const response = await post("timeout", { kind: "user", target: OTHER_ID, hours: 24 });
    expect(response.status).toBe(200);
    const until = (
      h.sqlite.prepare("SELECT timeout_until FROM users WHERE id = ?").get(OTHER_ID) as { timeout_until: number }
    ).timeout_until;
    expect(until).toBeGreaterThanOrEqual(before + 24 * 3600_000);

    expect((await post("timeout", { kind: "user", target: OTHER_ID, hours: 0 })).status).toBe(200);
    expect(h.sqlite.prepare("SELECT timeout_until FROM users WHERE id = ?").get(OTHER_ID)).toEqual({
      timeout_until: null,
    });
    expect(logRows()).toEqual([
      { admin_id: ADMIN_ID, action: "timeout", target: `user:${OTHER_ID}`, detail: '{"hours":24}' },
      { admin_id: ADMIN_ID, action: "lift_timeout", target: `user:${OTHER_ID}`, detail: '{"hours":0}' },
    ]);
  });

  it("won't time out the admin's own account", async () => {
    expect((await post("timeout", { kind: "user", target: ADMIN_ID, hours: 1 })).status).toBe(409);
    expect(logRows()).toEqual([]);
  });

  it("is a 404 for an account that doesn't exist", async () => {
    expect(
      (await post("timeout", { kind: "user", target: "00000000-0000-4000-8000-000000000000", hours: 1 })).status,
    ).toBe(404);
    expect(logRows()).toEqual([]);
  });

  it("times a device out and lifts it", async () => {
    expect((await post("timeout", { kind: "device", target: DEVICE, hours: 1 })).status).toBe(200);
    expect(h.sqlite.prepare("SELECT COUNT(*) AS n FROM device_timeouts WHERE device_hash = ?").get(DEVICE)).toEqual({
      n: 1,
    });
    expect((await post("timeout", { kind: "device", target: DEVICE, hours: 0 })).status).toBe(200);
    expect(h.sqlite.prepare("SELECT COUNT(*) AS n FROM device_timeouts").get()).toEqual({ n: 0 });
    expect(logRows().map((row) => row.action)).toEqual(["timeout", "lift_timeout"]);
  });

  it("clears expired device timeouts on the way", async () => {
    h.sqlite
      .prepare("INSERT INTO device_timeouts (device_hash, until, created_at) VALUES (?, ?, ?)")
      .run("b".repeat(64), Date.now() - 1, 0);
    await post("timeout", { kind: "device", target: DEVICE, hours: 1 });
    expect(h.sqlite.prepare("SELECT device_hash FROM device_timeouts").all()).toEqual([{ device_hash: DEVICE }]);
  });
});

describe("kick", () => {
  it.each([
    { code: "abcdef", player: PLAYER },
    { code: "ABCDE0", player: PLAYER },
    { code: CODE, player: "host" },
    { code: CODE },
  ])("rejects %j", async (body) => {
    expect((await post("kick", body)).status).toBe(400);
    expect(h.raceCalls).toEqual([]);
  });

  it("asks the room to remove the player and logs it", async () => {
    expect((await post("kick", { code: CODE, player: PLAYER })).status).toBe(200);
    expect(h.raceCalls).toMatchObject([{ code: CODE, path: "/remove", body: PLAYER }]);
    expect(logRows()).toEqual([
      { admin_id: ADMIN_ID, action: "kick", target: `race:${CODE}`, detail: JSON.stringify({ player: PLAYER }) },
    ]);
  });
});

describe("daily flag", () => {
  const today = dailyNumber(new Date());

  beforeEach(() => {
    h.sqlite.prepare("UPDATE users SET public_profile = 1 WHERE id = ?").run(OTHER_ID);
    h.sqlite
      .prepare(
        `INSERT INTO daily_runs (user_id, daily, language, wpm, accuracy, duration_ms, log_hash, flagged, created_at)
       VALUES (?, ?, 'english', 140, 99, 20000, 'hash', 0, ?)`,
      )
      .run(OTHER_ID, today, Date.now());
  });

  const board = async () =>
    (await (await call(`/api/daily/${today}/english`)).json()) as { total: number; entries: { username: string }[] };

  it.each([
    { user: OTHER_ID, daily: today, language: "klingon", flagged: true },
    { user: OTHER_ID, daily: -1, language: "english", flagged: true },
    { user: OTHER_ID, daily: 1.5, language: "english", flagged: true },
    { user: OTHER_ID, daily: today, language: "english", flagged: 1 },
    { user: "x", daily: today, language: "english", flagged: true },
    { user: OTHER_ID, daily: today, language: "__proto__", flagged: true },
  ])("rejects %j", async (body) => {
    expect((await post("daily-flag", body)).status).toBe(400);
  });

  it("hides a run from the board and brings it back", async () => {
    expect((await board()).entries.map((entry) => entry.username)).toEqual(["someone"]);
    expect(
      (await post("daily-flag", { user: OTHER_ID, daily: today, language: "english", flagged: true })).status,
    ).toBe(200);
    expect(await board()).toMatchObject({ total: 0, entries: [] });
    expect(
      (await post("daily-flag", { user: OTHER_ID, daily: today, language: "english", flagged: false })).status,
    ).toBe(200);
    expect((await board()).total).toBe(1);
    expect(logRows().map((row) => row.action)).toEqual(["flag_daily", "unflag_daily"]);
  });

  it("is a 404 for a run that doesn't exist", async () => {
    expect(
      (await post("daily-flag", { user: OTHER_ID, daily: today - 3, language: "english", flagged: true })).status,
    ).toBe(404);
    expect(logRows()).toEqual([]);
  });
});

describe("remove best", () => {
  const KEY = "time:30:english";
  const share = (bests: Record<string, number>) =>
    JSON.stringify({
      tests: 3,
      bests: Object.fromEntries(Object.entries(bests).map(([key, wpm]) => [key, { wpm, accuracy: 97, series: [] }])),
      history: [],
    });

  beforeEach(() => {
    h.sqlite.prepare("UPDATE users SET public_profile = 1 WHERE id = ?").run(OTHER_ID);
    h.sqlite
      .prepare("INSERT INTO profile_shares (user_id, device, data, updated_at) VALUES (?, ?, ?, ?)")
      .run(OTHER_ID, "11111111-1111-4111-8111-111111111111", share({ [KEY]: 240, "words:25:english": 120 }), 1);
    h.sqlite
      .prepare("INSERT INTO profile_shares (user_id, device, data, updated_at) VALUES (?, ?, ?, ?)")
      .run(OTHER_ID, "22222222-2222-4222-8222-222222222222", share({ [KEY]: 110 }), 2);
  });

  const bests = async () =>
    ((await (await call("/api/u/someone")).json()) as { bests: Record<string, { wpm: number }> }).bests;

  it("hides the best at its speed and above and keeps slower ones", async () => {
    expect((await bests())[KEY]!.wpm).toBe(240);
    expect((await post("remove-best", { user: OTHER_ID, key: KEY })).status).toBe(200);
    expect((await bests())[KEY]!.wpm).toBe(110);
    expect((await bests())["words:25:english"]!.wpm).toBe(120);
    expect(h.sqlite.prepare("SELECT record_key, wpm FROM removed_bests WHERE user_id = ?").all(OTHER_ID)).toEqual([
      { record_key: KEY, wpm: 240 },
    ]);
    expect(logRows()).toEqual([
      {
        admin_id: ADMIN_ID,
        action: "remove_best",
        target: `user:${OTHER_ID}`,
        detail: JSON.stringify({ key: KEY, wpm: 240 }),
      },
    ]);
  });

  it("keeps it hidden when the device uploads it again", async () => {
    await post("remove-best", { user: OTHER_ID, key: KEY });
    const response = await call("/api/profile", {
      method: "POST",
      token: "other-token",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        device: "11111111-1111-4111-8111-111111111111",
        epoch: 0,
        profile: JSON.parse(share({ [KEY]: 245 })),
      }),
    });
    expect(response.status).toBe(200);
    expect((await bests())[KEY]!.wpm).toBe(110);
  });

  it.each([
    ["constructor", 404],
    ["__proto__", 400],
    ["toString", 400],
  ])("answers %s, an inherited name, with %i", async (key, status) => {
    expect((await post("remove-best", { user: OTHER_ID, key })).status).toBe(status);
    expect(h.sqlite.prepare("SELECT COUNT(*) AS n FROM removed_bests").get()).toEqual({ n: 0 });
  });

  it.each([
    { user: OTHER_ID, key: "Time:30" },
    { user: OTHER_ID, key: "x".repeat(65) },
    { user: OTHER_ID },
    { key: KEY },
  ])("rejects %j", async (body) => {
    expect((await post("remove-best", body)).status).toBe(400);
  });

  it("is a 404 for a best the profile doesn't have", async () => {
    expect((await post("remove-best", { user: OTHER_ID, key: "time:60:german" })).status).toBe(404);
    expect(logRows()).toEqual([]);
  });
});

describe("overview", () => {
  it("lists public profiles with their shown bests in one batch", async () => {
    h.sqlite.prepare("UPDATE users SET public_profile = 1 WHERE id = ?").run(OTHER_ID);
    h.sqlite.prepare("INSERT INTO profile_shares (user_id, device, data, updated_at) VALUES (?, ?, ?, ?)").run(
      OTHER_ID,
      "11111111-1111-4111-8111-111111111111",
      JSON.stringify({
        tests: 4,
        bests: { "time:30:english": { wpm: 300, accuracy: 99 }, "time:15:english": { wpm: 90, accuracy: 99 } },
      }),
      1,
    );
    const body = (await (await call("/api/admin/overview", { jwt, token: "admin-token" })).json()) as {
      profiles: { id: string; tests: number; bests: { key: string; wpm: number }[] }[];
    };
    expect(body.profiles).toEqual([
      {
        id: OTHER_ID,
        username: "someone",
        displayName: "someone",
        tests: 4,
        bests: [{ key: "time:15:english", wpm: 90, accuracy: 99 }],
      },
    ]);
  });

  it("sorts active timeouts first without putting expired ones ahead of newer accounts", async () => {
    const newer = "33333333-3333-4333-8333-333333333333";
    const active = "44444444-4444-4444-8444-444444444444";
    h.sqlite.prepare("UPDATE users SET created_at = 10, timeout_until = 1 WHERE id = ?").run(OTHER_ID);
    h.sqlite
      .prepare(
        "INSERT INTO users (id, username, display_name, created_at, timeout_until) VALUES (?, 'fresh', 'fresh', 20, NULL)",
      )
      .run(newer);
    h.sqlite
      .prepare(
        "INSERT INTO users (id, username, display_name, created_at, timeout_until) VALUES (?, 'muted', 'muted', 5, ?)",
      )
      .run(active, Date.now() + 60_000);
    const body = (await (await call("/api/admin/overview", { jwt, token: "admin-token" })).json()) as {
      users: { id: string }[];
    };
    const ids = body.users.map((u) => u.id);
    expect(ids[0]).toBe(active);
    expect(ids.indexOf(newer)).toBeLessThan(ids.indexOf(OTHER_ID));
  });
});

describe("admin log", () => {
  it("can't be changed or deleted", () => {
    h.sqlite
      .prepare("INSERT INTO admin_log (at, admin_id, action, target) VALUES (1, ?, 'kick', 'race:X')")
      .run(ADMIN_ID);
    expect(() => h.sqlite.prepare("UPDATE admin_log SET action = 'none'").run()).toThrow(/append-only/);
    expect(() => h.sqlite.prepare("DELETE FROM admin_log").run()).toThrow(/append-only/);
  });
});
