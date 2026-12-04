import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INVITE_MS, type LiveMessage } from "../../src/live-protocol";
import type { Env } from "../http";
import worker from "../index";
import { UserHub } from "../user-hub";
import { ADMIN_ID, type Harness, harness, OTHER_ID, request } from "./harness";

// Every hub runs here without the Workers runtime: each has its own Map for storage, sockets are
// fakes, and HUB routes stub calls to the real hub objects, so presence travels hub to hub as it would.

class FakeSocket {
  sent: LiveMessage[] = [];
  readyState = 1;
  closed: { code: number; reason: string } | null = null;
  private attachment: unknown = null;
  send(data: string) {
    this.sent.push(JSON.parse(data) as LiveMessage);
  }
  close(code: number, reason: string) {
    this.closed ??= { code, reason };
    this.readyState = 3;
  }
  serializeAttachment(value: unknown) {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment() {
    return structuredClone(this.attachment);
  }
  last<T extends LiveMessage["t"]>(t: T): Extract<LiveMessage, { t: T }> | undefined {
    return this.sent.filter((message) => message.t === t).at(-1) as Extract<LiveMessage, { t: T }> | undefined;
  }
}

type Node = { hub: UserHub; sockets: FakeSocket[]; storage: Map<string, unknown>; alarm: number | null };

function network(env: Env) {
  const nodes = new Map<string, Node>();
  const node = (id: string): Node => {
    let found = nodes.get(id);
    if (found) return found;
    const sockets: FakeSocket[] = [];
    const storage = new Map<string, unknown>();
    const state = {
      acceptWebSocket: (ws: FakeSocket) => sockets.push(ws),
      getWebSockets: () => sockets.filter((ws) => ws.readyState !== 3),
      storage: {
        get: async (key: string) => structuredClone(storage.get(key)),
        put: async (key: string, value: unknown) => void storage.set(key, structuredClone(value)),
        setAlarm: async (at: number) => {
          found!.alarm = at;
        },
        deleteAlarm: async () => {
          found!.alarm = null;
        },
      },
    };
    found = { hub: new UserHub(state as unknown as DurableObjectState, env), sockets, storage, alarm: null };
    nodes.set(id, found);
    return found;
  };
  env.HUB = {
    idFromName: (name: string) => name,
    get: (id: string) => ({
      fetch: (input: RequestInfo | URL, init?: RequestInit) => node(id).hub.fetch(new Request(input, init)),
    }),
  } as unknown as DurableObjectNamespace;
  return node;
}

type HubInside = { attach(socket: unknown, meta: { user: string; username: string; show: boolean }): Promise<void> };

let h: Harness;
let node: ReturnType<typeof network>;

async function connect(id: string, username: string, show = true): Promise<FakeSocket> {
  const socket = new FakeSocket();
  await (node(id).hub as unknown as HubInside).attach(socket, { user: id, username, show });
  return socket;
}

const say = (id: string, socket: FakeSocket, message: unknown) =>
  node(id).hub.webSocketMessage(socket as unknown as WebSocket, JSON.stringify(message));

const hangUp = (id: string, socket: FakeSocket) => {
  socket.readyState = 3;
  return node(id).hub.webSocketClose(socket as unknown as WebSocket);
};

const call = (path: string, token: string, method = "GET", body?: unknown) =>
  worker.fetch(
    request(path, {
      method,
      token,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    h.env,
  );

const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;

function befriend() {
  const now = Date.now();
  h.sqlite
    .prepare("INSERT INTO friends (user_id, friend_id, created_at) VALUES (?, ?, ?), (?, ?, ?)")
    .run(ADMIN_ID, OTHER_ID, now, OTHER_ID, ADMIN_ID, now);
}

beforeEach(async () => {
  h = await harness();
  node = network(h.env);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("presence", () => {
  it("greets a tab with the friends online and tells online friends when someone arrives", async () => {
    befriend();
    const owner = await connect(ADMIN_ID, "owner");
    expect(owner.last("hello")).toMatchObject({ friends: [], requests: 0, invites: [], outgoing: null });

    const other = await connect(OTHER_ID, "someone");
    expect(other.last("hello")?.friends).toEqual([{ username: "owner", status: "online" }]);
    expect(owner.last("presence")).toEqual({ t: "presence", username: "someone", status: "online" });
    expect(h.sqlite.prepare("SELECT user_id FROM presence ORDER BY user_id").all()).toHaveLength(2);
  });

  it("sends a status change once and keeps the strongest status of all tabs", async () => {
    befriend();
    const owner = await connect(ADMIN_ID, "owner");
    const first = await connect(OTHER_ID, "someone");
    const second = await connect(OTHER_ID, "someone");

    await say(OTHER_ID, first, { t: "status", status: "racing" });
    await say(OTHER_ID, second, { t: "status", status: "typing" });
    expect(owner.last("presence")?.status).toBe("racing");
    const sent = owner.sent.length;
    await say(OTHER_ID, first, { t: "status", status: "racing" });
    expect(owner.sent).toHaveLength(sent);

    await hangUp(OTHER_ID, first);
    expect(owner.last("presence")?.status).toBe("typing");
    await hangUp(OTHER_ID, second);
    expect(owner.last("presence")?.status).toBeNull();
    expect(h.sqlite.prepare("SELECT 1 FROM presence WHERE user_id = ?").get(OTHER_ID)).toBeUndefined();
  });

  it("tells nobody who isn't a friend", async () => {
    const owner = await connect(ADMIN_ID, "owner");
    await connect(OTHER_ID, "someone");
    expect(owner.last("presence")).toBeUndefined();
  });

  it("hides an account that turned presence off, and shows it again when turned back on", async () => {
    befriend();
    h.sqlite.prepare("UPDATE users SET show_presence = 0 WHERE id = ?").run(OTHER_ID);
    const owner = await connect(ADMIN_ID, "owner");
    const other = await connect(OTHER_ID, "someone", false);
    expect(owner.last("presence")).toBeUndefined();
    // a hidden account still sees its friends
    expect(other.last("hello")?.friends).toEqual([{ username: "owner", status: "online" }]);
    await say(OTHER_ID, other, { t: "status", status: "typing" });
    expect(owner.last("presence")).toBeUndefined();

    expect((await call("/api/me/presence", "other-token", "POST", { show: true })).status).toBe(200);
    expect(owner.last("presence")).toEqual({ t: "presence", username: "someone", status: "typing" });
    await call("/api/me/presence", "other-token", "POST", { show: false });
    expect(owner.last("presence")?.status).toBeNull();
    expect(h.sqlite.prepare("SELECT show_presence FROM users WHERE id = ?").get(OTHER_ID)).toEqual({
      show_presence: 0,
    });
  });

  it("refreshes both lists when a friendship ends", async () => {
    befriend();
    const owner = await connect(ADMIN_ID, "owner");
    const other = await connect(OTHER_ID, "someone");
    await call("/api/friends/someone", "admin-token", "DELETE");
    expect(owner.last("friends")).toEqual({ t: "friends", friends: [], requests: 0 });
    expect(other.last("friends")).toEqual({ t: "friends", friends: [], requests: 0 });
  });

  it("counts a new request up on the other side's open tabs", async () => {
    await connect(ADMIN_ID, "owner");
    const other = await connect(OTHER_ID, "someone");
    await call("/api/friends/requests", "admin-token", "POST", { username: "someone" });
    expect(other.last("requests")).toEqual({ t: "requests", count: 1 });
  });

  it("closes a tab that floods the hub", async () => {
    const owner = await connect(ADMIN_ID, "owner");
    for (let i = 0; i < 25; i++) await say(ADMIN_ID, owner, { t: "status", status: i % 2 === 0 ? "typing" : "online" });
    expect(owner.closed?.code).toBe(1008);
  });

  it("forgets an account whose tabs vanished without a close, once the heartbeat comes", async () => {
    befriend();
    const owner = await connect(ADMIN_ID, "owner");
    const other = await connect(OTHER_ID, "someone");
    other.readyState = 3;
    await node(OTHER_ID).hub.alarm();
    expect(owner.last("presence")?.status).toBeNull();
  });
});

describe("live endpoint", () => {
  it("wants a websocket from our own origin and an account with a name", async () => {
    expect((await call("/api/live", "admin-token")).status).toBe(426);
    const foreign = request("/api/live", {
      token: "admin-token",
      headers: { Upgrade: "websocket", Origin: "https://evil.example" },
    });
    expect((await worker.fetch(foreign, h.env)).status).toBe(403);
    expect((await call("/api/live", "")).status).toBe(401);
  });
});

describe("race invites", () => {
  beforeEach(befriend);

  it("opens a room, shows the invite to the friend and the waiting state to the sender", async () => {
    const owner = await connect(ADMIN_ID, "owner");
    const other = await connect(OTHER_ID, "someone");
    const response = await call("/api/live/invite", "admin-token", "POST", { username: "Someone" });
    expect(response.status).toBe(200);
    const { code } = (await response.json()) as { code: string };
    expect(h.raceCalls.at(-1)).toMatchObject({ code, path: "/init" });

    const invite = other.last("invites")?.invites[0];
    expect(invite).toMatchObject({ from: "owner", fromName: "owner", code });
    expect(invite?.expiresIn).toBeGreaterThan(INVITE_MS - 1000);
    expect(owner.last("outgoing")?.outgoing).toMatchObject({ to: "someone", code, state: "waiting" });
    // a tab opened later, like the race page the sender goes to, still knows about it
    expect((await connect(ADMIN_ID, "owner")).last("hello")?.outgoing).toMatchObject({ code, state: "waiting" });
    expect((await connect(OTHER_ID, "someone")).last("hello")?.invites).toHaveLength(1);
  });

  it("passes a decline back and clears the invite on every tab", async () => {
    const owner = await connect(ADMIN_ID, "owner");
    const other = await connect(OTHER_ID, "someone");
    const second = await connect(OTHER_ID, "someone");
    await call("/api/live/invite", "admin-token", "POST", { username: "someone" });
    const id = other.last("invites")!.invites[0]!.id;
    await say(OTHER_ID, other, { t: "answer", id, accept: false });
    expect(owner.last("outgoing")?.outgoing?.state).toBe("declined");
    expect(second.last("invites")?.invites).toEqual([]);
  });

  it("marks an accepted invite for the sender", async () => {
    const owner = await connect(ADMIN_ID, "owner");
    const other = await connect(OTHER_ID, "someone");
    await call("/api/live/invite", "admin-token", "POST", { username: "someone" });
    await say(OTHER_ID, other, { t: "answer", id: other.last("invites")!.invites[0]!.id, accept: true });
    expect(owner.last("outgoing")?.outgoing?.state).toBe("accepted");
  });

  it("lets an invite run out after two minutes on both sides", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const owner = await connect(ADMIN_ID, "owner");
    const other = await connect(OTHER_ID, "someone");
    await call("/api/live/invite", "admin-token", "POST", { username: "someone" });
    expect(node(OTHER_ID).alarm).toBe(Date.now() + INVITE_MS);
    vi.setSystemTime(Date.now() + INVITE_MS + 1);
    await node(OTHER_ID).hub.alarm();
    await node(ADMIN_ID).hub.alarm();
    expect(other.last("invites")?.invites).toEqual([]);
    expect(owner.last("outgoing")?.outgoing?.state).toBe("expired");
  });

  it("only invites a friend who shows their status and has typesilk open", async () => {
    await connect(ADMIN_ID, "owner");
    const invite = (name: string) => call("/api/live/invite", "admin-token", "POST", { username: name });
    expect(await errorOf(await invite("someone"))).toBe("not_online");

    await connect(OTHER_ID, "someone");
    h.sqlite.prepare("UPDATE users SET show_presence = 0 WHERE id = ?").run(OTHER_ID);
    expect(await errorOf(await invite("someone"))).toBe("not_online");

    h.sqlite.prepare("DELETE FROM friends").run();
    h.sqlite.prepare("UPDATE users SET show_presence = 1 WHERE id = ?").run(OTHER_ID);
    expect((await invite("someone")).status).toBe(404);
    expect((await invite("owner")).status).toBe(404);
    expect(h.raceCalls).toHaveLength(0);
  });
});
