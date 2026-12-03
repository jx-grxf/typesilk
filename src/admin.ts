// page.css comes in through admin.css, so the worker's shell needs only one stylesheet with a fixed name
import "./styles/admin.css";
import type { RaceFinish } from "./race-protocol";
import { loadSettings } from "./settings";

// Every string here can come from a user: names, user agents, paths. All of it goes in as text,
// never as markup.

type Player = {
  id: string;
  name: string;
  ready: boolean;
  chars: number;
  finish: RaceFinish | null;
  left: boolean;
  device: string | null;
  user: string | null;
};
type Room = { code: string; phase: string; round: number; players: Player[]; createdAt: number; updatedAt: number };
type User = {
  id: string;
  username: string | null;
  display_name: string | null;
  created_at: number;
  timeout_until: number | null;
  banned_at: number | null;
  public_profile: number;
  providers: string | null;
  dailies: number;
};
type DailyRun = {
  user_id: string;
  username: string | null;
  daily: number;
  language: string;
  wpm: number;
  accuracy: number;
  duration_ms: number;
  flagged: number;
  created_at: number;
};
type RaceFlag = {
  id: number;
  code: string;
  round: number;
  name: string;
  user_id: string | null;
  device_hash: string | null;
  wpm: number;
  raw_wpm: number;
  accuracy: number;
  duration_ms: number;
  elapsed_ms: number;
  reason: string;
  created_at: number;
};
type DeviceTimeout = { device_hash: string; until: number; created_at: number };
type RemovedBest = { user_id: string; username: string | null; record_key: string; wpm: number; removed_at: number };
type PublicProfile = {
  id: string;
  username: string;
  displayName: string | null;
  tests: number;
  bests: { key: string; wpm: number; accuracy: number }[];
};
type LogEntry = { id: number; at: number; admin_id: string; action: string; target: string; detail: string | null };
type Overview = {
  now: number;
  rooms: Room[];
  users: User[];
  dailies: DailyRun[];
  flaggedDailies: DailyRun[];
  raceFlags: RaceFlag[];
  deviceTimeouts: DeviceTimeout[];
  removedBests: RemovedBest[];
  profiles: PublicProfile[];
  log: LogEntry[];
};
type Client = {
  ip: string;
  country: string;
  requests: number;
  first: string;
  last: string;
  agents: { agent: string; requests: number }[];
  statuses: Record<string, number>;
  paths: { path: string; requests: number }[];
};

const REFRESH_MS = 15_000;
const REASONS: Record<string, string> = {
  raw_wpm: "raw wpm over the limit",
  rhythm: "implausible rhythm",
  too_fast: "faster than the time since the start",
  unfinished: "replay didn't finish",
};
const SECTIONS = [
  ["rooms", "live rooms"],
  ["suspicious", "suspicious"],
  ["timeouts", "timeouts"],
  ["accounts", "accounts"],
  ["dailies", "daily runs"],
  ["profiles", "public profiles"],
  ["traffic", "traffic"],
  ["log", "log"],
] as const;

const main = document.getElementById("admin")!;
const status = document.getElementById("admin-status")!;
const nav = document.getElementById("admin-nav")!;
const sections = new Map<string, HTMLElement>();
let refreshTimer = 0;

document.documentElement.dataset.theme = loadSettings().theme;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

const time = (ms: number | null): string =>
  ms
    ? new Date(ms).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
    : "–";
const short = (id: string | null): string => (id ? id.slice(0, 10) : "–");
const round = (n: number): string => String(Math.round(n));

function action(label: string, run: () => Promise<void>, confirmText?: string): HTMLButtonElement {
  const node = el("button", "admin-action", label);
  node.type = "button";
  node.addEventListener("click", () => {
    if (confirmText && !confirm(confirmText)) return;
    node.disabled = true;
    void run().finally(() => {
      node.disabled = false;
    });
  });
  return node;
}

function actions(...buttons: (HTMLElement | null)[]): HTMLElement {
  const wrap = el("span", "admin-actions");
  wrap.append(...buttons.filter((node): node is HTMLElement => node !== null));
  return wrap;
}

type Cell = string | Node;

function table(headers: string[], rows: Cell[][], numeric: number[] = []): HTMLElement {
  const wrap = el("div", "admin-wrap");
  if (rows.length === 0) {
    wrap.append(el("p", "admin-empty", "Nothing here."));
    return wrap;
  }
  const node = el("table", "admin-table");
  const head = el("tr");
  headers.forEach((header, i) => head.append(el("th", numeric.includes(i) ? "num" : "", header)));
  node.append(el("thead"), el("tbody"));
  node.tHead!.append(head);
  for (const row of rows) {
    const tr = el("tr");
    row.forEach((cell, i) => {
      const td = el("td", numeric.includes(i) ? "num" : "");
      td.append(cell);
      tr.append(td);
    });
    node.tBodies[0]!.append(tr);
  }
  wrap.append(node);
  return wrap;
}

function setStatus(text: string): void {
  status.textContent = text;
}

async function post(path: string, body: Record<string, unknown>): Promise<void> {
  const response = await fetch(`/api/admin/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = ((await response.json().catch(() => ({}))) as { error?: string }).error ?? String(response.status);
    setStatus(`That didn't work: ${error}.`);
    return;
  }
  await refresh();
}

const timeout = (kind: "user" | "device", target: string, hours: 0 | 1 | 24): Promise<void> =>
  post("timeout", { kind, target, hours });

type Target = { kind: "user" | "device"; id: string | null };

// a timed-out account could sign out and race on as a guest, so a racer's device goes along with the account
function timeoutButtons(targets: Target[], label: string): HTMLElement[] {
  const known = targets.filter((target): target is { kind: "user" | "device"; id: string } => target.id !== null);
  if (known.length === 0) return [];
  const run = (hours: 1 | 24) => async () => {
    for (const target of known) await timeout(target.kind, target.id, hours);
  };
  return [
    action("1 h", run(1), `Time out ${label} for an hour?`),
    action("24 h", run(24), `Time out ${label} for a day?`),
  ];
}

function section(id: string, title: string, ...content: HTMLElement[]): void {
  const node = sections.get(id) ?? el("section", "admin-section");
  node.id = id;
  node.replaceChildren(el("h2", "", title), ...content);
  if (!sections.has(id)) {
    sections.set(id, node);
    main.append(node);
  }
}

function placeOf(player: Player): string {
  if (player.finish?.place) return player.finish.place === 1 ? "first" : "second";
  if (player.finish) return "not counted";
  return player.left ? "left" : "–";
}

function roomsView(data: Overview): HTMLElement {
  const rows: Cell[][] = [];
  for (const room of data.rooms) {
    if (room.players.length === 0) {
      rows.push([room.code, room.phase, "empty", "", "", "", "", time(room.createdAt), time(room.updatedAt), ""]);
      continue;
    }
    for (const player of room.players) {
      const who = player.user ? `account ${short(player.user)}` : `device ${short(player.device)}`;
      const place = el("span", player.finish && !player.finish.place ? "admin-flag" : "", placeOf(player));
      const remove = player.left
        ? null
        : action(
            "remove",
            () => post("kick", { code: room.code, player: player.id }),
            `Remove ${player.name} from room ${room.code}?`,
          );
      rows.push([
        room.code,
        room.phase,
        player.name,
        who,
        String(player.chars),
        player.finish ? round(player.finish.wpm) : "–",
        place,
        time(room.createdAt),
        time(room.updatedAt),
        actions(
          remove,
          ...timeoutButtons(
            [
              { kind: "user", id: player.user },
              { kind: "device", id: player.device },
            ],
            player.name,
          ),
        ),
      ]);
    }
  }
  return table(
    ["code", "phase", "player", "who", "chars", "wpm", "place", "opened", "last activity", ""],
    rows,
    [4, 5],
  );
}

function dailyRows(runs: DailyRun[]): Cell[][] {
  return runs.map((run) => [
    `#${run.daily}`,
    run.language,
    run.username ?? short(run.user_id),
    round(run.wpm),
    `${round(run.accuracy)}%`,
    `${(run.duration_ms / 1000).toFixed(1)}s`,
    el("span", run.flagged ? "admin-flag" : "admin-muted", run.flagged ? "flagged" : "ranked"),
    time(run.created_at),
    actions(
      action(run.flagged ? "unflag" : "flag", () =>
        post("daily-flag", { user: run.user_id, daily: run.daily, language: run.language, flagged: !run.flagged }),
      ),
    ),
  ]);
}

const DAILY_HEADERS = ["daily", "language", "user", "wpm", "acc", "time", "state", "submitted", ""];

function suspiciousView(data: Overview): HTMLElement[] {
  const flags = data.raceFlags.map((flag) => [
    time(flag.created_at),
    `${flag.code} #${flag.round}`,
    flag.name,
    flag.user_id ? `account ${short(flag.user_id)}` : `device ${short(flag.device_hash)}`,
    round(flag.wpm),
    round(flag.raw_wpm),
    `${round(flag.accuracy)}%`,
    `${(flag.duration_ms / 1000).toFixed(1)}s / ${(flag.elapsed_ms / 1000).toFixed(1)}s`,
    el("span", "admin-flag", REASONS[flag.reason] ?? flag.reason),
    actions(
      ...timeoutButtons(
        [
          { kind: "user", id: flag.user_id },
          { kind: "device", id: flag.device_hash },
        ],
        flag.name,
      ),
    ),
  ]);
  return [
    el("h3", "", "Flagged daily runs"),
    table(DAILY_HEADERS, dailyRows(data.flaggedDailies), [3, 4, 5]),
    el("h3", "", "Race finishes not counted"),
    table(["when", "room", "name", "who", "wpm", "raw", "acc", "run / elapsed", "reason", ""], flags, [4, 5, 6, 7]),
  ];
}

function timeoutsView(data: Overview): HTMLElement[] {
  const users = data.users
    .filter((user) => (user.timeout_until ?? 0) > data.now)
    .map((user) => [
      user.username ?? user.display_name ?? short(user.id),
      time(user.timeout_until),
      actions(action("lift", () => timeout("user", user.id, 0))),
    ]);
  const devices = data.deviceTimeouts.map((entry) => [
    `device ${short(entry.device_hash)}`,
    time(entry.until),
    actions(action("lift", () => timeout("device", entry.device_hash, 0))),
  ]);
  return [table(["who", "until", ""], [...users, ...devices])];
}

function accountsView(data: Overview): HTMLElement {
  const rows = data.users.map((user) => {
    const timedOut = (user.timeout_until ?? 0) > data.now;
    const label = user.username ?? user.display_name ?? short(user.id);
    return [
      user.username ?? "–",
      user.display_name ?? "–",
      user.providers ?? "–",
      time(user.created_at),
      String(user.dailies),
      user.public_profile ? "public" : "private",
      el(
        "span",
        timedOut ? "admin-flag" : "admin-muted",
        timedOut ? `until ${time(user.timeout_until)}` : user.banned_at ? "banned" : "–",
      ),
      actions(
        ...timeoutButtons([{ kind: "user", id: user.id }], label),
        timedOut ? action("lift", () => timeout("user", user.id, 0)) : null,
      ),
    ];
  });
  return table(["username", "display name", "sign-in", "created", "dailies", "profile", "timeout", ""], rows, [4]);
}

function profilesView(data: Overview): HTMLElement[] {
  const rows = data.profiles.map((profile) => {
    const bests = el("span", "admin-bests");
    for (const best of profile.bests) {
      const item = el("span", "admin-best");
      item.append(
        el("span", "", `${best.key} ${round(best.wpm)}`),
        action(
          "remove",
          () => post("remove-best", { user: profile.id, key: best.key }),
          `Remove ${profile.username}'s best of ${round(best.wpm)} wpm in ${best.key}?`,
        ),
      );
      bests.append(item);
    }
    return [profile.username, profile.displayName ?? "–", String(profile.tests), profile.bests.length ? bests : "–"];
  });
  const removed = data.removedBests.map((entry) => [
    entry.username ?? short(entry.user_id),
    entry.record_key,
    `${round(entry.wpm)} and up`,
    time(entry.removed_at),
  ]);
  return [
    table(["username", "display name", "runs", "best per setup"], rows, [2]),
    el("h3", "", "Removed bests"),
    table(["user", "setup", "hidden", "removed"], removed),
  ];
}

function logView(data: Overview): HTMLElement {
  return table(
    ["when", "action", "target", "detail"],
    data.log.map((entry) => [time(entry.at), entry.action, entry.target, entry.detail ?? ""]),
  );
}

function trafficView(): HTMLElement {
  const wrap = el("div");
  const result = el("div");
  const load = action("load the last 24 hours", async () => {
    result.replaceChildren(el("p", "admin-empty", "Asking Cloudflare."));
    const response = await fetch("/api/admin/traffic", { credentials: "same-origin" });
    const body = (await response.json().catch(() => ({}))) as {
      clients?: Client[];
      error?: string;
      messages?: string[];
    };
    if (!response.ok || !body.clients) {
      result.replaceChildren(
        el(
          "p",
          "admin-empty",
          `No traffic data: ${body.error ?? response.status}${body.messages?.length ? `, ${body.messages.join("; ")}` : ""}.`,
        ),
      );
      return;
    }
    const rows = body.clients.map((client) => {
      const agents = el("span", "admin-list");
      for (const agent of client.agents)
        agents.append(el("span", "", `${agent.requests} × ${agent.agent || "(none)"}`));
      const paths = el("span", "admin-list");
      for (const path of client.paths) paths.append(el("span", "", `${path.requests} × ${path.path}`));
      const statuses = Object.entries(client.statuses)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([code, count]) => `${code}: ${count}`)
        .join(", ");
      return [
        client.ip,
        client.country || "–",
        String(client.requests),
        time(Date.parse(client.first)),
        time(Date.parse(client.last)),
        statuses,
        agents,
        paths,
      ];
    });
    result.replaceChildren(
      table(
        ["ip", "country", "requests", "first seen", "last seen", "statuses", "user agents", "/api and /race paths"],
        rows,
        [2],
      ),
    );
  });
  wrap.append(el("p", "admin-note", "Read live from Cloudflare's analytics and not stored."), actions(load), result);
  return wrap;
}

function render(data: Overview): void {
  section("rooms", `Live rooms (${data.rooms.length})`, roomsView(data));
  section("suspicious", "Suspicious results", ...suspiciousView(data));
  section("timeouts", "Timeouts", ...timeoutsView(data));
  section("accounts", `Accounts (${data.users.length})`, accountsView(data));
  section("dailies", "Daily runs", table(DAILY_HEADERS, dailyRows(data.dailies), [3, 4, 5]));
  section("profiles", "Public profiles", ...profilesView(data));
  if (!sections.has("traffic")) section("traffic", "Traffic per IP", trafficView());
  section("log", "Admin log", logView(data));
  // the traffic section keeps its loaded table between refreshes, so the order is fixed here
  for (const [id] of SECTIONS) {
    const node = sections.get(id);
    if (node) main.append(node);
  }
}

async function refresh(): Promise<void> {
  const response = await fetch("/api/admin/overview", { credentials: "same-origin" });
  if (!response.ok) {
    setStatus(
      response.status === 404
        ? "Not available. Sign in again or reload."
        : `The overview didn't load (${response.status}).`,
    );
    return;
  }
  render((await response.json()) as Overview);
  setStatus(`Updated ${time(Date.now())}.`);
}

function schedule(): void {
  clearInterval(refreshTimer);
  refreshTimer = window.setInterval(() => {
    if (document.visibilityState === "visible") void refresh();
  }, REFRESH_MS);
}

for (const [id, label] of SECTIONS) {
  const link = el("a", "", label);
  link.href = `#${id}`;
  nav.append(link);
}
nav.append(action("refresh", refresh));
void refresh().then(schedule);
