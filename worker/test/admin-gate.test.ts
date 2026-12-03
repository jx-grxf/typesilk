import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetAccessKeys, teamDomain, verifyAccessJwt } from "../access";
import { normalizedPath } from "../admin";
import worker from "../index";
import { ADMIN_ID, AUD, accessKeys, type Harness, harness, request, signJwt, stubFetch, TEAM } from "./harness";

const NOT_FOUND = "No page at this address.";
const seconds = () => Math.floor(Date.now() / 1000);

let keys: Awaited<ReturnType<typeof accessKeys>>;
let h: Harness;
let jwt: string;
let fetches: Request[];

beforeEach(async () => {
  forgetAccessKeys();
  keys ??= await accessKeys();
  h = await harness();
  jwt = await signJwt(keys.real.privateKey);
  fetches = stubFetch(keys.jwk);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const open = (path: string, init: Parameters<typeof request>[1] = {}, env = h.env) =>
  worker.fetch(request(path, init), env);

async function expectNotFoundPage(response: Response): Promise<void> {
  expect(response.status).toBe(404);
  expect(await response.text()).toContain(NOT_FOUND);
}

describe("admin gate", () => {
  it("serves the page to the owner with a valid Access token", async () => {
    const response = await open("/admin", { jwt, token: "admin-token" });
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('src="/assets/admin.js"');
    expect(body).not.toContain(ADMIN_ID);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Robots-Tag")).toContain("noindex");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    const csp = response.headers.get("Content-Security-Policy")!;
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
  });

  it("answers the API for the owner", async () => {
    const response = await open("/api/admin/overview", { jwt, token: "admin-token" });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = (await response.json()) as { users: { id: string }[] };
    expect(body.users.map((user) => user.id)).toContain(ADMIN_ID);
  });

  it("caches the Access keys between requests", async () => {
    await open("/admin", { jwt, token: "admin-token" });
    await open("/admin", { jwt, token: "admin-token" });
    expect(fetches).toHaveLength(1);
    expect(fetches[0]!.url).toBe(`https://${TEAM}/cdn-cgi/access/certs`);
  });

  it.each([
    ["no session", { jwt }],
    ["another account", { jwt, token: "other-token" }],
    ["an unknown session", { jwt, token: "made-up" }],
    ["no Access token", { token: "admin-token" }],
  ])("is a 404 page with %s", async (_label, init) => {
    await expectNotFoundPage(await open("/admin", init));
    expect((await open("/api/admin/overview", init)).status).toBe(404);
  });

  it("is a 404 for an expired session of the owner", async () => {
    h.sqlite.prepare("UPDATE sessions SET expires_at = ? WHERE user_id = ?").run(Date.now() - 1, ADMIN_ID);
    await expectNotFoundPage(await open("/admin", { jwt, token: "admin-token" }));
  });

  it("is a 404 for the owner while timed out", async () => {
    h.sqlite.prepare("UPDATE users SET timeout_until = ? WHERE id = ?").run(Date.now() + 60_000, ADMIN_ID);
    await expectNotFoundPage(await open("/admin", { jwt, token: "admin-token" }));
  });

  describe("rejects Access tokens that are", () => {
    const cases: [string, () => Promise<string>][] = [
      ["garbage", async () => "not-a-jwt"],
      ["three garbage parts", async () => "a.b.c"],
      ["signed by another key", () => signJwt(keys.forged.privateKey)],
      ["expired", () => signJwt(keys.real.privateKey, { exp: seconds() - 120 })],
      ["missing exp", () => signJwt(keys.real.privateKey, { exp: undefined })],
      ["not valid yet", () => signJwt(keys.real.privateKey, { nbf: seconds() + 600 })],
      ["issued in the future", () => signJwt(keys.real.privateKey, { iat: seconds() + 600 })],
      ["for another application", () => signJwt(keys.real.privateKey, { aud: ["someone-else"] })],
      ["without an audience", () => signJwt(keys.real.privateKey, { aud: undefined })],
      ["from another team", () => signJwt(keys.real.privateKey, { iss: "https://evil.cloudflareaccess.com" })],
      ["from plain http", () => signJwt(keys.real.privateKey, { iss: `http://${TEAM}` })],
      ["unsigned", async () => (await signJwt(keys.real.privateKey, {}, { alg: "none" })).replace(/\.[^.]+$/, ".")],
      ["declaring HS256", () => signJwt(keys.real.privateKey, {}, { alg: "HS256" })],
      ["for an unknown key id", () => signJwt(keys.real.privateKey, {}, { kid: "other" })],
      ["without a key id", () => signJwt(keys.real.privateKey, {}, { kid: undefined })],
    ];

    it.each(cases)("%s", async (_label, make) => {
      const token = await make();
      await expectNotFoundPage(await open("/admin", { jwt: token, token: "admin-token" }));
      expect((await open("/api/admin/overview", { jwt: token, token: "admin-token" })).status).toBe(404);
    });

    it("tampered with after signing", async () => {
      const [head, , signature] = jwt.split(".");
      const body = Buffer.from(
        JSON.stringify({ aud: [AUD], iss: `https://${TEAM}`, exp: seconds() + 600, sub: "x" }),
      ).toString("base64url");
      await expectNotFoundPage(await open("/admin", { jwt: `${head}.${body}.${signature}`, token: "admin-token" }));
    });
  });

  it.each([
    ["ADMIN_USER_ID", { ADMIN_USER_ID: undefined }],
    ["ADMIN_USER_ID (blank)", { ADMIN_USER_ID: "  " }],
    ["ACCESS_TEAM_DOMAIN", { ACCESS_TEAM_DOMAIN: "" }],
    ["ACCESS_TEAM_DOMAIN (not an Access domain)", { ACCESS_TEAM_DOMAIN: "evil.example.com" }],
    ["ACCESS_AUD", { ACCESS_AUD: "" }],
  ])("fails closed without %s", async (_label, overrides) => {
    const env = { ...h.env, ...overrides };
    await expectNotFoundPage(await open("/admin", { jwt, token: "admin-token" }, env));
    expect((await open("/api/admin/overview", { jwt, token: "admin-token" }, env)).status).toBe(404);
  });

  it("fails closed when the Access keys can't be fetched", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 502 })),
    );
    await expectNotFoundPage(await open("/admin", { jwt, token: "admin-token" }));
  });

  it("doesn't refetch the keys for every forged key id while the endpoint is down", async () => {
    const down = vi.fn(async () => new Response("down", { status: 502 }));
    vi.stubGlobal("fetch", down);
    for (let i = 0; i < 5; i++) await open("/admin", { jwt, token: "admin-token" });
    expect(down).toHaveBeenCalledTimes(1);
  });

  it("doesn't refetch the keys for every unknown key id", async () => {
    await open("/admin", { jwt, token: "admin-token" });
    const unknown = await signJwt(keys.real.privateKey, {}, { kid: "unknown" });
    for (let i = 0; i < 5; i++) await open("/admin", { jwt: unknown, token: "admin-token" });
    expect(fetches).toHaveLength(1);
  });

  it("answers the same 404 page when the page budget runs out", async () => {
    const env = { ...h.env, RATE_LIMIT_READ: { limit: async () => ({ success: false }) } };
    await expectNotFoundPage(await open("/admin", { jwt, token: "admin-token" }, env));
  });
});

describe("admin paths", () => {
  it.each([
    "/admin/",
    "/admin.html",
    "/admin/index.html",
    "/admin/anything",
    "/ADMIN",
    "/Admin",
    "/%61dmin",
    "/%2561dmin",
    "//admin",
    "///admin",
    "/admin%2f",
    "/admin;x",
    "/administrator",
  ])("serves nothing at %s, even to the owner", async (path) => {
    const response = await open(path, { jwt, token: "admin-token" });
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("/assets/admin.js");
  });

  it.each(["/admin", "/admin.html", "/admin/", "/ADMIN", "/%61dmin"])("blocks %s without the gate", async (path) => {
    await expectNotFoundPage(await open(path));
    const asked = h.assets.mock.calls.map(([input]) => (input instanceof Request ? input.url : String(input)));
    expect(asked).toEqual([`https://typesilk.com/404`]);
  });

  it("serves the page only for GET and HEAD", async () => {
    const head = await open("/admin", { method: "HEAD", jwt, token: "admin-token" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect((await open("/admin", { method: "POST", jwt, token: "admin-token" })).status).toBe(404);
  });

  it.each([
    "/api/admin/../overview",
    "/api/admin/%2e%2e/overview",
    "/api/admin/overview/",
    "/api/admin//overview",
    "/api/ADMIN/overview",
    "/api/admin/%6Fverview",
    "/api/admin/",
    "/api/admin",
    "/api/admin/__proto__",
    "/api/admin/constructor",
    "/api/admin/toString",
    "/api/admin/overview.json",
    "/API/admin/overview",
    "//api/admin/overview",
  ])("has no API at %s, even for the owner", async (path) => {
    const response = await open(path, { jwt, token: "admin-token" });
    expect(response.status).toBe(404);
  });

  it.each(["/api/admin/overview", "/api/admin/traffic", "/api/admin/timeout", "/api/admin/nothing"])(
    "hides %s from everyone else",
    async (path) => {
      const response = await open(path, { token: "other-token" });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "not_found" });
    },
  );

  it("normalizes the tricks the gate has to catch", () => {
    expect(normalizedPath("/%61DMIN")).toBe("/admin");
    expect(normalizedPath("//ADMIN//x")).toBe("/admin/x");
    expect(normalizedPath("/%E0%A4%A")).toBe("/%e0%a4%a");
  });

  it("routes every admin path through the worker before the static files", () => {
    const config = JSON.parse(
      readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, ""),
    ) as {
      assets: { run_worker_first: string[] };
      vars: Record<string, string>;
    };
    expect(config.assets.run_worker_first).toEqual(
      expect.arrayContaining(["/api/*", "/admin", "/admin/*", "/admin.html"]),
    );
    // the admin's id is a secret, not something to read in the repository
    expect(config.vars).not.toHaveProperty("ADMIN_USER_ID");
  });
});

describe("verifyAccessJwt", () => {
  it("accepts a single string audience", async () => {
    const token = await signJwt(keys.real.privateKey, { aud: AUD });
    expect(await verifyAccessJwt(token, TEAM, AUD)).toBe(true);
  });

  it("accepts the team domain written as a URL", async () => {
    expect(await verifyAccessJwt(jwt, `https://${TEAM}/`, AUD)).toBe(true);
  });

  it("rejects oversized tokens without parsing them", async () => {
    expect(await verifyAccessJwt(`${jwt}${"a".repeat(9000)}`, TEAM, AUD)).toBe(false);
    expect(fetches).toHaveLength(0);
  });

  it.each([
    "",
    "evil.com",
    "a.cloudflareaccess.com.evil.com",
    "x/y.cloudflareaccess.com",
    "http://team.cloudflareaccess.com",
  ])("refuses the team domain %j", (value) => {
    expect(teamDomain(value)).toBeNull();
  });
});
