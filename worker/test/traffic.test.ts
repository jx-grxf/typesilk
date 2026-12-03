import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetAccessKeys } from "../access";
import worker from "../index";
import { groupByClient, readTraffic } from "../traffic";
import { accessKeys, type Harness, harness, request, signJwt, stubFetch } from "./harness";

const ENDPOINT = "https://api.cloudflare.com/client/v4/graphql";

const zone = {
  minutes: [
    {
      count: 5,
      dimensions: { clientIP: "203.0.113.7", clientCountryName: "AT", datetimeMinute: "2026-12-03T08:10:00Z" },
    },
    {
      count: 3,
      dimensions: { clientIP: "203.0.113.7", clientCountryName: "AT", datetimeMinute: "2026-12-03T07:00:00Z" },
    },
    {
      count: 1,
      dimensions: { clientIP: "2001:db8::1", clientCountryName: "DE", datetimeMinute: "2026-12-03T08:00:00Z" },
    },
  ],
  agents: [{ count: 8, dimensions: { clientIP: "203.0.113.7", userAgent: "curl/8.0" } }],
  statuses: [
    { count: 6, dimensions: { clientIP: "203.0.113.7", edgeResponseStatus: 200 } },
    { count: 2, dimensions: { clientIP: "203.0.113.7", edgeResponseStatus: 429 } },
  ],
  paths: [
    { count: 2, dimensions: { clientIP: "203.0.113.7", clientRequestPath: "/api/u/someone?token=secret" } },
    { count: 1, dimensions: { clientIP: "203.0.113.7", clientRequestPath: "/api/u/someone#frag" } },
    { count: 4, dimensions: { clientIP: "203.0.113.7", clientRequestPath: "/race/ABCDEF" } },
  ],
};

let keys: Awaited<ReturnType<typeof accessKeys>>;
let h: Harness;
let graphql: Request[];

beforeEach(async () => {
  forgetAccessKeys();
  keys ??= await accessKeys();
  h = await harness();
  graphql = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function answer(body: unknown, status = 200) {
  stubFetch(keys.jwk, async (incoming) => {
    if (incoming.url !== ENDPOINT) throw new Error(`unexpected fetch ${incoming.url}`);
    graphql.push(incoming);
    return Response.json(body, { status });
  });
}

describe("traffic", () => {
  it("groups the last day by client, strips query strings and stores nothing", async () => {
    answer({ data: { viewer: { zones: [zone] } }, errors: null });
    const tables = () => h.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
    const before = tables();
    const jwt = await signJwt(keys.real.privateKey);
    const response = await worker.fetch(request("/api/admin/traffic", { jwt, token: "admin-token" }), h.env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { clients: Record<string, unknown>[] };
    expect(body.clients[0]).toEqual({
      ip: "203.0.113.7",
      country: "AT",
      requests: 8,
      first: "2026-12-03T07:00:00Z",
      last: "2026-12-03T08:10:00Z",
      agents: [{ agent: "curl/8.0", requests: 8 }],
      statuses: { 200: 6, 429: 2 },
      paths: [
        { path: "/race/ABCDEF", requests: 4 },
        { path: "/api/u/someone", requests: 3 },
      ],
    });
    expect(body.clients[1]).toMatchObject({ ip: "2001:db8::1", requests: 1, agents: [], paths: [] });
    expect(JSON.stringify(body)).not.toContain("secret");
    expect(tables()).toEqual(before);
    expect(h.sqlite.prepare("SELECT COUNT(*) AS n FROM admin_log").get()).toEqual({ n: 0 });
  });

  it("asks for this zone with the token and a 24 hour window", async () => {
    answer({ data: { viewer: { zones: [zone] } } });
    const now = Date.parse("2026-12-03T09:00:00Z");
    await readTraffic(h.env, now);
    const sent = graphql[0]!;
    expect(sent.method).toBe("POST");
    expect(sent.headers.get("Authorization")).toBe("Bearer analytics-token");
    const { variables } = (await sent.json()) as { variables: Record<string, string> };
    expect(variables).toEqual({
      zone: h.env.CF_ZONE_ID,
      since: "2026-12-02T09:00:00.000Z",
      until: "2026-12-03T09:00:00.000Z",
    });
  });

  it.each([
    ["no token", { CF_ANALYTICS_TOKEN: undefined }],
    ["no zone", { CF_ZONE_ID: undefined }],
    ["a zone id that isn't one", { CF_ZONE_ID: "../../accounts" }],
  ])("is off with %s, without calling out", async (_label, overrides) => {
    const calls = vi.fn();
    vi.stubGlobal("fetch", calls);
    const response = await readTraffic({ ...h.env, ...overrides });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "analytics_off" });
    expect(calls).not.toHaveBeenCalled();
  });

  it("passes Cloudflare's error messages on, shortened", async () => {
    answer({ data: null, errors: [{ message: "not authorized" }, { message: "x".repeat(400) }] }, 200);
    const response = await readTraffic(h.env);
    expect(response.status).toBe(502);
    const body = (await response.json()) as { messages: string[] };
    expect(body.messages[0]).toBe("not authorized");
    expect(body.messages[1]!.length).toBeLessThanOrEqual(301);
  });

  it("answers a 502 when the API can't be reached or answers garbage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network");
      }),
    );
    expect((await readTraffic(h.env)).status).toBe(502);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>", { status: 500 })),
    );
    expect((await readTraffic(h.env)).status).toBe(502);
  });

  it("caps long user agents", () => {
    const [client] = groupByClient({
      agents: [{ count: 1, dimensions: { clientIP: "x", userAgent: "a".repeat(1000) } }],
    });
    expect(client!.agents[0]!.agent).toHaveLength(301);
  });
});
