import { type Env, fail, json } from "./http";

// Requests per client IP over the last day, read live from Cloudflare's analytics and never stored.
// The free plan has no ASN and no min/max time on adaptive groups, so first and last seen come
// from per-minute groups.

const ENDPOINT = "https://api.cloudflare.com/client/v4/graphql";
const ZONE_ID = /^[0-9a-f]{32}$/;
const WINDOW_MS = 24 * 3600_000;
const MAX_IPS = 200;
const MAX_AGENTS = 5;
const MAX_PATHS = 10;
const MAX_TEXT = 300;

const QUERY = `query Traffic($zone: string!, $since: Time!, $until: Time!) {
  viewer {
    zones(filter: { zoneTag: $zone }) {
      minutes: httpRequestsAdaptiveGroups(limit: 10000, orderBy: [count_DESC], filter: { datetime_geq: $since, datetime_lt: $until }) {
        count
        dimensions { clientIP clientCountryName datetimeMinute }
      }
      agents: httpRequestsAdaptiveGroups(limit: 10000, orderBy: [count_DESC], filter: { datetime_geq: $since, datetime_lt: $until }) {
        count
        dimensions { clientIP userAgent }
      }
      statuses: httpRequestsAdaptiveGroups(limit: 10000, orderBy: [count_DESC], filter: { datetime_geq: $since, datetime_lt: $until }) {
        count
        dimensions { clientIP edgeResponseStatus }
      }
      paths: httpRequestsAdaptiveGroups(limit: 10000, orderBy: [count_DESC], filter: {
        datetime_geq: $since, datetime_lt: $until,
        OR: [{ clientRequestPath_like: "/api/%" }, { clientRequestPath_like: "/race%" }]
      }) {
        count
        dimensions { clientIP clientRequestPath }
      }
    }
  }
}`;

type Group<D> = { count: number; dimensions: D };
type Zone = {
  minutes?: Group<{ clientIP: string; clientCountryName: string; datetimeMinute: string }>[];
  agents?: Group<{ clientIP: string; userAgent: string }>[];
  statuses?: Group<{ clientIP: string; edgeResponseStatus: number }>[];
  paths?: Group<{ clientIP: string; clientRequestPath: string }>[];
};
type Answer = { data?: { viewer?: { zones?: Zone[] } } | null; errors?: { message?: string }[] | null };

export type ClientTraffic = {
  ip: string;
  country: string;
  requests: number;
  first: string;
  last: string;
  agents: { agent: string; requests: number }[];
  statuses: Record<string, number>;
  paths: { path: string; requests: number }[];
};

const short = (text: string): string => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text);
const stripQuery = (path: string): string => short(path.split(/[?#]/, 1)[0] ?? "");

export function groupByClient(zone: Zone): ClientTraffic[] {
  const clients = new Map<string, ClientTraffic>();
  const client = (ip: string): ClientTraffic => {
    let entry = clients.get(ip);
    if (!entry) {
      entry = { ip, country: "", requests: 0, first: "", last: "", agents: [], statuses: {}, paths: [] };
      clients.set(ip, entry);
    }
    return entry;
  };
  for (const { count, dimensions: d } of zone.minutes ?? []) {
    const entry = client(d.clientIP);
    entry.requests += count;
    entry.country ||= d.clientCountryName;
    if (!entry.first || d.datetimeMinute < entry.first) entry.first = d.datetimeMinute;
    if (!entry.last || d.datetimeMinute > entry.last) entry.last = d.datetimeMinute;
  }
  for (const { count, dimensions: d } of zone.agents ?? [])
    client(d.clientIP).agents.push({ agent: short(d.userAgent), requests: count });
  for (const { count, dimensions: d } of zone.statuses ?? []) {
    const statuses = client(d.clientIP).statuses;
    statuses[String(d.edgeResponseStatus)] = (statuses[String(d.edgeResponseStatus)] ?? 0) + count;
  }
  for (const { count, dimensions: d } of zone.paths ?? []) {
    const paths = client(d.clientIP).paths;
    const path = stripQuery(d.clientRequestPath);
    const known = paths.find((entry) => entry.path === path);
    if (known) known.requests += count;
    else paths.push({ path, requests: count });
  }
  return [...clients.values()]
    .sort((a, b) => b.requests - a.requests)
    .slice(0, MAX_IPS)
    .map((entry) => ({
      ...entry,
      agents: entry.agents.sort((a, b) => b.requests - a.requests).slice(0, MAX_AGENTS),
      paths: entry.paths.sort((a, b) => b.requests - a.requests).slice(0, MAX_PATHS),
    }));
}

/** GET /api/admin/traffic */
export async function readTraffic(env: Env, now = Date.now()): Promise<Response> {
  if (!env.CF_ANALYTICS_TOKEN || !env.CF_ZONE_ID || !ZONE_ID.test(env.CF_ZONE_ID)) return fail("analytics_off", 503);
  let response: Response;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        query: QUERY,
        variables: {
          zone: env.CF_ZONE_ID,
          since: new Date(now - WINDOW_MS).toISOString(),
          until: new Date(now).toISOString(),
        },
      }),
    });
  } catch {
    return json({ error: "analytics_failed", status: 0, messages: [] }, 502);
  }
  const answer = (await response.json().catch(() => ({}))) as Answer;
  const zone = answer.data?.viewer?.zones?.[0];
  if (!response.ok || answer.errors?.length || !zone) {
    const messages = (answer.errors ?? []).map((error) => short(String(error.message ?? ""))).slice(0, 3);
    return json({ error: "analytics_failed", status: response.status, messages }, 502);
  }
  return json({ since: now - WINDOW_MS, until: now, clients: groupByClient(zone) });
}
