import { beforeEach, describe, expect, it } from "vitest";
import worker from "../index";
import { type Harness, harness, ORIGIN, request } from "./harness";

let h: Harness;

beforeEach(async () => {
  h = await harness();
});

const open = (path: string, init: Parameters<typeof request>[1] = {}, env = h.env) =>
  worker.fetch(request(path, init), env);
const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;
const assetPaths = () =>
  h.assets.mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : String(input)).pathname);

describe("routing", () => {
  it.each([
    ["GET", "/api/daily/ticket"],
    ["GET", "/api/daily/runs"],
    ["GET", "/api/logout"],
    ["PUT", "/api/me"],
    ["PATCH", "/api/me/public"],
    ["PUT", "/api/profile"],
  ])("answers %s %s with 405", async (method, path) => {
    const response = await open(path, { method });
    expect(response.status).toBe(405);
    expect(await errorOf(response)).toBe("method_not_allowed");
  });

  it.each([
    "/api/nothing",
    "/api/me/",
    "/api/%6De",
    "/api/daily/1234567/english",
    "/api/daily/1/English",
    "/api/daily/1/klingon",
    "/api/u/a%62c",
    "/api/race/abc/def",
  ])("answers GET %s with a JSON 404", async (path) => {
    const response = await open(path);
    expect(response.status).toBe(404);
    expect(await errorOf(response)).toBe("not_found");
  });

  it("answers a POST to a read-only route with a 404, as before", async () => {
    expect((await open("/api/auth/github", { method: "POST" })).status).toBe(404);
  });

  it("refuses writes from another origin before anything else", async () => {
    const response = await open("/api/me", { method: "POST", headers: { Origin: "https://evil.example" } });
    expect(response.status).toBe(403);
    expect(await errorOf(response)).toBe("forbidden");
    expect((await open("/api/nothing", { method: "DELETE", headers: { Origin: "null" } })).status).toBe(403);
  });

  it("uses the read budget for reads and the write budget for writes", async () => {
    const closed = { limit: async () => ({ success: false }) };
    const reads = { ...h.env, RATE_LIMIT_READ: closed };
    const writes = { ...h.env, RATE_LIMIT: closed };
    expect((await open("/api/me", {}, reads)).status).toBe(429);
    expect((await open("/api/me", {}, writes)).status).toBe(200);
    const blocked = await open("/api/race", { method: "POST" }, writes);
    expect(blocked.status).toBe(429);
    expect(await errorOf(blocked)).toBe("rate_limited");
  });

  it("limits a signed-in account's writes by its id as well", async () => {
    const keys: string[] = [];
    const limit = async ({ key }: { key: string }) => {
      keys.push(key);
      return { success: !key.startsWith("user:") };
    };
    const env = { ...h.env, RATE_LIMIT: { limit } };
    const response = await open(
      "/api/me/public",
      { method: "POST", token: "other-token", body: JSON.stringify({ public: true }) },
      env,
    );
    expect(response.status).toBe(429);
    expect(keys.some((key) => key.startsWith("user:"))).toBe(true);
  });

  it("asks for a session on signed-in routes and says when sign-in is off", async () => {
    expect(await errorOf(await open("/api/daily/ticket", { method: "POST" }))).toBe("signin_required");
    const off = { ...h.env, TICKET_SECRET: undefined };
    expect(await errorOf(await open("/api/daily/ticket", { method: "POST" }, off))).toBe("signin_off");
    expect(await errorOf(await open("/api/logout", { method: "POST" }, off))).toBe("signin_off");
  });

  it("logs out without a session", async () => {
    const response = await open("/api/logout", { method: "POST" });
    expect(response.status).toBe(200);
    expect(response.headers.get("Set-Cookie")).toContain("Max-Age=0");
  });

  it("validates bodies with the codes the browser knows", async () => {
    const post = (path: string, body: string) => open(path, { method: "POST", token: "other-token", body });
    expect(await errorOf(await post("/api/me", "not json"))).toBe("bad_request");
    expect(await errorOf(await post("/api/me", JSON.stringify({ displayName: "" })))).toBe("bad_display_name");
    expect(await errorOf(await post("/api/me", JSON.stringify({ displayName: "Someone", username: "other" })))).toBe(
      "username_locked",
    );
    expect(await errorOf(await post("/api/me/public", JSON.stringify({ public: "yes" })))).toBe("bad_request");
    expect(await errorOf(await post("/api/daily/ticket", JSON.stringify({ language: "klingon", daily: 1 })))).toBe(
      "bad_request",
    );
    expect(await errorOf(await post("/api/daily/runs", JSON.stringify({ ticket: "forged", keys: "x" })))).toBe(
      "bad_ticket",
    );
  });

  it("leaves addresses next to the special prefixes to the static files", async () => {
    for (const path of ["/u", "/race", "/api", "//api/me", "/API/me", "/daily"]) await open(path);
    expect(assetPaths()).toEqual(["/u", "/race", "/api", "//api/me", "/API/me", "/daily"]);
  });

  it("serves the profile and race pages without indexing", async () => {
    const race = await open("/race/ABCDEF");
    expect(race.status).toBe(200);
    expect(race.headers.get("X-Robots-Tag")).toBe("noindex");
    expect(race.headers.get("Set-Cookie")).toContain("__Host-typesilk_device=");
    expect((await open("/u/someone")).headers.get("X-Robots-Tag")).toBe("noindex");
    expect((await open("/race/ABCDEF", { method: "POST" })).status).toBe(405);
    await open("/race/AB");
    expect(assetPaths()).toContain("/404");
  });

  it.each(["/race/AB", "/race/ABCDEFG", "/race/ABCDEF/more", "/race/", "/u/", "/u/a", "/u/someone/more"])(
    "answers %s with the 404 page and a real 404 status",
    async (path) => {
      const response = await open(path);
      expect(response.status).toBe(404);
      expect(await response.text()).toContain("No page at this address");
    },
  );

  it("serves a missing or private profile's page with a 404, and a public one with a 200", async () => {
    const missing = await open("/u/nobody-here");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(missing.headers.get("X-Frame-Options")).toBe("DENY");
    expect(missing.headers.get("X-Robots-Tag")).toBe("noindex");
    expect(await missing.text()).toBe("profile page");
    expect((await open("/u/someone")).status).toBe(404);
    h.sqlite.prepare("UPDATE users SET public_profile = 1 WHERE username = 'someone'").run();
    const shown = await open("/u/Someone");
    expect(shown.status).toBe(200);
    expect(shown.headers.get("X-Robots-Tag")).toBe("noindex");
  });

  it("answers a thrown error with a JSON 500", async () => {
    const env = {
      ...h.env,
      DB: {
        prepare: () => {
          throw new Error("down");
        },
      } as unknown as D1Database,
    };
    const response = await worker.fetch(
      new Request(`${ORIGIN}/api/me`, { headers: { Cookie: "__Host-typesilk_session=other-token" } }),
      env,
    );
    expect(response.status).toBe(500);
    expect(await errorOf(response)).toBe("server_error");
  });
});
