import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sha256 } from "../http";
import worker from "../index";
import { type Harness, harness, request } from "./harness";

let h: Harness;

beforeEach(async () => {
  h = await harness({ GITHUB_CLIENT_ID: "client", GITHUB_CLIENT_SECRET: "secret" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith("https://github.com/login/oauth/access_token")) return Response.json({ access_token: "gh" });
      if (url === "https://api.github.com/user") return Response.json({ id: 42, login: "octo", name: "Octo" });
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Runs a sign-in through GitHub and returns the session cookie the callback sets. */
async function signIn(query = ""): Promise<string> {
  const start = await worker.fetch(request(`/api/auth/github${query}`), h.env);
  expect(start.status).toBe(302);
  const oauth = start.headers.get("Set-Cookie")!.split(";")[0]!;
  const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
  const done = await worker.fetch(
    request(`/api/auth/github/callback?code=abc&state=${state}`, { headers: { Cookie: oauth } }),
    h.env,
  );
  expect(done.status).toBe(302);
  return done.headers.getSetCookie().find((value) => value.startsWith("__Host-typesilk_session="))!;
}

const sessionRow = async (cookie: string) =>
  h.sqlite
    .prepare("SELECT expires_at, remember FROM sessions WHERE token_hash = ?")
    .get(await sha256(cookie.split(";")[0]!.split("=")[1]!)) as { expires_at: number; remember: number };

describe("staying signed in", () => {
  it("keeps a sign-in for a year unless asked not to", async () => {
    const cookie = await signIn();
    expect(cookie).toContain("Max-Age=31536000");
    const row = await sessionRow(cookie);
    expect(row.remember).toBe(1);
    expect(row.expires_at - Date.now()).toBeGreaterThan(364 * 86_400_000);
  });

  it("ends a sign-in with the browser when asked not to stay", async () => {
    const cookie = await signIn("?stay=0");
    expect(cookie).not.toContain("Max-Age");
    const row = await sessionRow(cookie);
    expect(row.remember).toBe(0);
    expect(row.expires_at - Date.now()).toBeLessThanOrEqual(12 * 3_600_000);
  });

  it("renews a remembered session on a visit, at most once a day", async () => {
    const cookie = await signIn();
    const token = cookie.split(";")[0]!;
    const me = () => worker.fetch(request("/api/me", { headers: { Cookie: token } }), h.env);
    expect((await me()).headers.get("Set-Cookie")).toBeNull();

    h.sqlite
      .prepare(
        "UPDATE sessions SET expires_at = ? WHERE remember = 1 AND user_id NOT IN (SELECT id FROM users WHERE username IS NOT NULL)",
      )
      .run(Date.now() + 200 * 86_400_000);
    const renewed = await me();
    expect(renewed.headers.get("Set-Cookie")).toContain("Max-Age=31536000");
    expect((await sessionRow(cookie)).expires_at - Date.now()).toBeGreaterThan(364 * 86_400_000);
  });

  it("lets an idle browser-only session lapse", async () => {
    const cookie = await signIn("?stay=0");
    const token = cookie.split(";")[0]!;
    h.sqlite.prepare("UPDATE sessions SET expires_at = ? WHERE remember = 0").run(Date.now() - 1);
    const me = await worker.fetch(request("/api/me", { headers: { Cookie: token } }), h.env);
    expect(((await me.json()) as { user: unknown }).user).toBeNull();
  });
});
