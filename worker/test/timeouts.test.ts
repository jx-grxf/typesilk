import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dailyNumber } from "../../src/daily";
import { forgetAccessKeys } from "../access";
import { timedOut } from "../auth";
import { sha256 } from "../http";
import worker from "../index";
import { accessKeys, type Harness, harness, ORIGIN, OTHER_ID, request, signJwt, stubFetch } from "./harness";

const DEVICE_ID = "d".repeat(43);
const DEVICE_COOKIE = `__Host-typesilk_device=${DEVICE_ID}`;
const DEVICE = "22222222-2222-4222-8222-222222222222";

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
const timeOut = (until: number | null) =>
  h.sqlite.prepare("UPDATE users SET timeout_until = ? WHERE id = ?").run(until, OTHER_ID);
const admin = (body: Record<string, unknown>) =>
  call("/api/admin/timeout", {
    method: "POST",
    jwt,
    token: "admin-token",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

function join(init: { token?: string; cookie?: string } = {}) {
  const headers: Record<string, string> = { Upgrade: "websocket", Origin: ORIGIN };
  if (init.cookie) headers.Cookie = init.cookie;
  return call("/api/race/ABCDEF?name=guest", { token: init.token, headers });
}

async function signedIn() {
  const me = (await (await call("/api/me", { token: "other-token" })).json()) as { user: { id: string } | null };
  const ticket = await call("/api/daily/ticket", {
    method: "POST",
    token: "other-token",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ language: "english", daily: dailyNumber(new Date()) }),
  });
  const profile = await call(`/api/profile?device=${DEVICE}`, { token: "other-token" });
  const race = await join({ token: "other-token", cookie: DEVICE_COOKIE });
  return { me: me.user?.id ?? null, ticket: ticket.status, profile: profile.status, race: race.status };
}

describe("account timeouts", () => {
  it("leave everything open without one", async () => {
    expect(await signedIn()).toEqual({ me: OTHER_ID, ticket: 200, profile: 200, race: 200 });
  });

  it("block the session, the daily, the sync and races while active", async () => {
    timeOut(Date.now() + 60_000);
    expect(await signedIn()).toEqual({ me: null, ticket: 401, profile: 401, race: 403 });
    expect(h.raceCalls).toEqual([]);
  });

  it("don't let a timed-out account join as a guest under another name", async () => {
    timeOut(Date.now() + 60_000);
    const response = await join({ token: "other-token" });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "timed_out" });
  });

  it("lift themselves once the time has passed, with the same session", async () => {
    timeOut(Date.now() - 1);
    expect(await signedIn()).toEqual({ me: OTHER_ID, ticket: 200, profile: 200, race: 200 });
  });

  it("can be lifted early from the admin page", async () => {
    expect((await admin({ kind: "user", target: OTHER_ID, hours: 24 })).status).toBe(200);
    expect((await signedIn()).me).toBeNull();
    expect((await admin({ kind: "user", target: OTHER_ID, hours: 0 })).status).toBe(200);
    expect(await signedIn()).toEqual({ me: OTHER_ID, ticket: 200, profile: 200, race: 200 });
  });

  it("only count while in the future", () => {
    expect(timedOut(null)).toBe(false);
    expect(timedOut(undefined)).toBe(false);
    expect(timedOut(1000, 1000)).toBe(false);
    expect(timedOut(1001, 1000)).toBe(true);
  });
});

describe("device timeouts", () => {
  let hash: string;
  beforeEach(async () => {
    hash = await sha256(`device:${DEVICE_ID}`);
  });

  it("send the device's hash, never the cookie itself, to the room", async () => {
    expect((await join({ cookie: DEVICE_COOKIE })).status).toBe(200);
    const sent = h.raceCalls[0]!;
    expect(sent.path).toBe("/join");
    expect(sent.headers.get("X-Race-Device")).toBe(hash);
    expect(sent.headers.get("X-Race-User")).toBe("");
    expect([...sent.headers.values()].join(" ")).not.toContain(DEVICE_ID);
  });

  it("pass the account to the room for a signed-in racer", async () => {
    await join({ token: "other-token", cookie: DEVICE_COOKIE });
    expect(h.raceCalls[0]!.headers.get("X-Race-User")).toBe(OTHER_ID);
    expect(h.raceCalls[0]!.headers.get("X-Race-Name")).toBe("someone");
  });

  it("block a guest's race joins while active and lift on their own", async () => {
    h.sqlite
      .prepare("INSERT INTO device_timeouts (device_hash, until, created_at) VALUES (?, ?, ?)")
      .run(hash, Date.now() + 60_000, Date.now());
    expect((await join({ cookie: DEVICE_COOKIE })).status).toBe(403);
    // a fresh browser gets a fresh id and isn't caught by it
    expect((await join()).status).toBe(200);
    h.sqlite.prepare("UPDATE device_timeouts SET until = ?").run(Date.now() - 1);
    expect((await join({ cookie: DEVICE_COOKIE })).status).toBe(200);
  });

  it("can be set and lifted from the admin page", async () => {
    expect((await admin({ kind: "device", target: hash, hours: 1 })).status).toBe(200);
    expect((await join({ cookie: DEVICE_COOKIE })).status).toBe(403);
    expect((await admin({ kind: "device", target: hash, hours: 0 })).status).toBe(200);
    expect((await join({ cookie: DEVICE_COOKIE })).status).toBe(200);
  });

  it("also block a signed-in racer on that device", async () => {
    h.sqlite
      .prepare("INSERT INTO device_timeouts (device_hash, until, created_at) VALUES (?, ?, ?)")
      .run(hash, Date.now() + 60_000, Date.now());
    expect((await join({ token: "other-token", cookie: DEVICE_COOKIE })).status).toBe(403);
  });

  it("block opening a race room for timed-out accounts and devices", async () => {
    const open = (init: Parameters<typeof request>[1] = {}) =>
      call("/api/race", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...init.headers },
        body: "{}",
        token: init.token,
      });
    timeOut(Date.now() + 60_000);
    expect((await open({ token: "other-token" })).status).toBe(403);
    timeOut(null);
    h.sqlite
      .prepare("INSERT INTO device_timeouts (device_hash, until, created_at) VALUES (?, ?, ?)")
      .run(hash, Date.now() + 60_000, Date.now());
    expect((await open({ headers: { Cookie: DEVICE_COOKIE } })).status).toBe(403);
    h.sqlite.prepare("DELETE FROM device_timeouts").run();
    expect((await open({ headers: { Cookie: DEVICE_COOKIE } })).status).toBe(200);
  });

  it("encode non-ASCII display names on the internal room header", async () => {
    const response = await call("/api/race/ABCDEF?name=%C5%81ukasz", {
      headers: { Upgrade: "websocket", Origin: ORIGIN, Cookie: DEVICE_COOKIE },
    });
    expect(response.status).toBe(200);
    expect(decodeURIComponent(h.raceCalls[0]!.headers.get("X-Race-Name")!)).toBe("Łukasz");
  });
});

describe("device cookie", () => {
  it("is handed out by the race page", async () => {
    const response = await call("/race/ABCDEF");
    expect(response.status).toBe(200);
    const cookie = response.headers.get("Set-Cookie")!;
    expect(cookie).toMatch(
      /^__Host-typesilk_device=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/,
    );
  });

  it("is kept when the browser already has one", async () => {
    expect((await call("/race/ABCDEF", { headers: { Cookie: DEVICE_COOKIE } })).headers.get("Set-Cookie")).toBeNull();
  });

  it("replaces a malformed one", async () => {
    const response = await call("/race/ABCDEF", { headers: { Cookie: "__Host-typesilk_device=../../etc" } });
    expect(response.headers.get("Set-Cookie")).toMatch(/^__Host-typesilk_device=[A-Za-z0-9_-]{43};/);
  });
});
