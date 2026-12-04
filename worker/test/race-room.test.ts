import { beforeEach, describe, expect, it } from "vitest";
import { wpm } from "../../src/engine";
import { REMOVED_CLOSE, type ServerMessage } from "../../src/race-protocol";
import { RaceRoom } from "../race";
import { type Harness, harness, OTHER_ID } from "./harness";

// The room runs here without the Workers runtime: its storage is a Map, its sockets are fakes, and
// players are put in place the way /join would leave them, since a 101 answer can't be built in node.

class FakeSocket {
  sent: ServerMessage[] = [];
  closed: { code: number; reason: string } | null = null;
  send(data: string) {
    this.sent.push(JSON.parse(data) as ServerMessage);
  }
  close(code: number, reason: string) {
    this.closed = { code, reason };
  }
}

function fakeState(storage = new Map<string, unknown>()) {
  const pending: Promise<unknown>[] = [];
  const state = {
    storage: {
      get: async (key: string) => storage.get(key),
      put: async (key: string | Record<string, unknown>, value?: unknown) => {
        if (typeof key === "string") storage.set(key, value);
        else for (const [k, v] of Object.entries(key)) storage.set(k, v);
      },
      deleteAll: async () => storage.clear(),
      setAlarm: async () => {},
    },
    blockConcurrencyWhile: async (task: () => Promise<unknown>) => task(),
    waitUntil: (task: Promise<unknown>) => pending.push(task),
  };
  return { state: state as unknown as DurableObjectState, storage, settle: () => Promise.all(pending) };
}

type Internals = {
  conns: {
    id: string;
    name: string;
    socket: FakeSocket;
    left: boolean;
    device: string | null;
    user: string | null;
    finish: unknown;
    ready: boolean;
    chars: number;
    tokens: number;
    at: number;
  }[];
  host: string;
  code: string;
  phase: string;
  words: string[];
  startAt: number;
  round: number;
  receive(conn: unknown, data: string): void;
};

const HOST_DEVICE = "1".repeat(64);
const GUEST_DEVICE = "2".repeat(64);

let h: Harness;
let room: RaceRoom;
let inside: Internals;
let fake: ReturnType<typeof fakeState>;

async function openRoom(storage?: Map<string, unknown>) {
  fake = fakeState(storage);
  room = new RaceRoom(fake.state, h.env);
  inside = room as unknown as Internals;
  if (!storage)
    expect((await room.fetch(new Request("https://race/init", { method: "POST", body: "ABCDEF" }))).status).toBe(200);
}

function seat(id: string, device: string | null, user: string | null = null) {
  const conn: Internals["conns"][number] = {
    id,
    name: id,
    socket: new FakeSocket(),
    left: false,
    device,
    user,
    finish: null,
    ready: false,
    chars: 0,
    tokens: 40,
    at: Date.now(),
  };
  inside.conns.push(conn);
  if (!inside.host) inside.host = id;
  return conn;
}

const tryJoin = (device: string, user = "") =>
  room.fetch(
    new Request("https://race/join", {
      headers: { Upgrade: "websocket", "X-Race-Name": "x", "X-Race-Device": device, "X-Race-User": user },
    }),
  );

beforeEach(async () => {
  h = await harness();
  await openRoom();
});

describe("host kick", () => {
  it("closes the other player's socket and keeps their device out", async () => {
    const host = seat("host", HOST_DEVICE);
    const guest = seat("guest", GUEST_DEVICE);
    inside.receive(host, JSON.stringify({ t: "kick", id: "guest" }));
    expect(guest.socket.closed).toEqual({ code: REMOVED_CLOSE, reason: "removed" });
    expect(inside.conns.map((conn) => conn.id)).toEqual(["host"]);

    const again = await tryJoin(GUEST_DEVICE);
    expect(again.status).toBe(403);
    expect(await again.json()).toEqual({ error: "removed" });
  });

  it("keeps the account out on another device too", async () => {
    const host = seat("host", HOST_DEVICE);
    seat("guest", GUEST_DEVICE, OTHER_ID);
    inside.receive(host, JSON.stringify({ t: "kick", id: "guest" }));
    expect((await tryJoin("3".repeat(64), OTHER_ID)).status).toBe(403);
  });

  it("lets a different device past the removal check", async () => {
    const host = seat("host", HOST_DEVICE);
    seat("guest", GUEST_DEVICE);
    inside.receive(host, JSON.stringify({ t: "kick", id: "guest" }));
    seat("third", "4".repeat(64));
    // the room is full again, so the answer is "full" rather than "removed"
    expect(await (await tryJoin("5".repeat(64))).json()).toEqual({ error: "full" });
  });

  it("only works for the host", async () => {
    const host = seat("host", HOST_DEVICE);
    const guest = seat("guest", GUEST_DEVICE);
    inside.receive(guest, JSON.stringify({ t: "kick", id: "host" }));
    expect(host.socket.closed).toBeNull();
    expect(guest.socket.sent.at(-1)).toEqual({ t: "error", code: "not_allowed" });
    expect((await tryJoin(HOST_DEVICE)).status).not.toBe(403);
  });

  it.each([
    ["themselves", "host"],
    ["nobody", "ghost"],
    ["a non-string id", 7],
  ])("refuses a kick of %s", (_label, id) => {
    const host = seat("host", HOST_DEVICE);
    seat("guest", GUEST_DEVICE);
    inside.receive(host, JSON.stringify({ t: "kick", id }));
    expect(host.socket.closed).toBeNull();
    expect(host.socket.sent.at(-1)).toEqual({ t: "error", code: "not_allowed" });
  });

  it("works mid-race and ends the race for the one left", () => {
    const host = seat("host", HOST_DEVICE);
    const guest = seat("guest", GUEST_DEVICE);
    inside.phase = "racing";
    inside.words = ["to", "be"];
    inside.startAt = Date.now() - 10_000;
    host.finish = { wpm: 60, accuracy: 100, ms: 10_000, place: 1 };
    inside.receive(host, JSON.stringify({ t: "kick", id: "guest" }));
    expect(guest.socket.closed?.code).toBe(REMOVED_CLOSE);
    expect(inside.phase).toBe("done");
  });

  it("is remembered when the room wakes up again", async () => {
    const storage = fake.storage;
    const host = seat("host", HOST_DEVICE);
    seat("guest", GUEST_DEVICE);
    inside.receive(host, JSON.stringify({ t: "kick", id: "guest" }));
    await fake.settle();
    await openRoom(storage);
    expect((await tryJoin(GUEST_DEVICE)).status).toBe(403);
  });

  it("is forgotten with the room", async () => {
    const host = seat("host", HOST_DEVICE);
    seat("guest", GUEST_DEVICE);
    inside.receive(host, JSON.stringify({ t: "kick", id: "guest" }));
    host.left = true;
    await room.alarm();
    expect(fake.storage.size).toBe(0);
    expect((await room.fetch(new Request("https://race/init", { method: "POST", body: "ABCDEF" }))).status).toBe(200);
    seat("a", "6".repeat(64));
    seat("b", "7".repeat(64));
    expect(await (await tryJoin(GUEST_DEVICE)).json()).toEqual({ error: "full" });
  });
});

describe("admin kick", () => {
  const remove = (id: string) => room.fetch(new Request("https://race/remove", { method: "POST", body: id }));

  it("removes any player, the host included", async () => {
    const host = seat("host", HOST_DEVICE);
    const guest = seat("guest", GUEST_DEVICE);
    expect((await remove("host")).status).toBe(200);
    expect(host.socket.closed?.code).toBe(REMOVED_CLOSE);
    expect(inside.host).toBe("guest");
    expect(guest.socket.closed).toBeNull();
    expect((await tryJoin(HOST_DEVICE)).status).toBe(403);
  });

  it("is a 404 for someone not in the room", async () => {
    seat("host", HOST_DEVICE);
    expect((await remove("ghost")).status).toBe(404);
  });

  it("only answers POST", async () => {
    seat("host", HOST_DEVICE);
    expect((await room.fetch(new Request("https://race/remove?host"))).status).toBe(404);
  });
});

describe("room registry", () => {
  const rows = () =>
    h.sqlite.prepare("SELECT code, phase, players FROM race_rooms").all() as {
      code: string;
      phase: string;
      players: string;
    }[];

  it("lists a room from its opening and drops it with its alarm", async () => {
    await fake.settle();
    expect(rows()).toEqual([{ code: "ABCDEF", phase: "lobby", players: "[]" }]);
    h.sqlite.prepare("INSERT INTO race_rooms VALUES ('ZZZZZZ', 'lobby', 0, '[]', 0, 0, 1)").run();
    await room.alarm();
    expect(rows()).toEqual([]);
  });

  it("shows players without their sockets or keystrokes", async () => {
    const host = seat("host", HOST_DEVICE, OTHER_ID);
    seat("guest", GUEST_DEVICE);
    inside.receive(host, JSON.stringify({ t: "ready", ready: true }));
    await fake.settle();
    const players = JSON.parse(rows()[0]!.players) as Record<string, unknown>[];
    expect(players.map((player) => Object.keys(player).sort())).toEqual([
      ["chars", "device", "finish", "id", "left", "name", "ready", "user"],
      ["chars", "device", "finish", "id", "left", "name", "ready", "user"],
    ]);
    expect(players[0]).toMatchObject({ id: "host", ready: true, device: HOST_DEVICE, user: OTHER_ID });
  });
});

describe("finishes not counted", () => {
  it("are kept with the reason, and without anything that identifies the network", async () => {
    const host = seat("host", HOST_DEVICE, OTHER_ID);
    seat("guest", GUEST_DEVICE);
    inside.phase = "racing";
    inside.words = Array<string>(20).fill("ab");
    inside.round = 1;
    inside.startAt = Date.now() - 10_000;
    // 59 keys 20 ms apart is far past any person's raw speed
    const keys = [...inside.words.join(" ")];
    inside.receive(host, JSON.stringify({ t: "finish", log: { keys, gaps: keys.map((_, i) => (i === 0 ? 0 : 20)) } }));
    await fake.settle();
    const flags = h.sqlite.prepare("SELECT * FROM race_flags").all() as Record<string, unknown>[];
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      code: "ABCDEF",
      round: 1,
      name: "host",
      user_id: OTHER_ID,
      device_hash: HOST_DEVICE,
      reason: "raw_wpm",
    });
    expect(Object.keys(flags[0]!).some((column) => /ip|addr|agent/i.test(column))).toBe(false);
    expect(host.finish).toMatchObject({ place: null });
  });

  it("include runs that didn't reach the end", async () => {
    const host = seat("host", HOST_DEVICE);
    seat("guest", GUEST_DEVICE);
    inside.phase = "racing";
    inside.words = ["to", "be"];
    inside.startAt = Date.now() - 10_000;
    inside.receive(host, JSON.stringify({ t: "finish", log: { keys: ["t", "o"], gaps: [0, 300] } }));
    await fake.settle();
    expect(h.sqlite.prepare("SELECT reason FROM race_flags").all()).toEqual([{ reason: "unfinished" }]);
  });

  it("leave honest finishes out", async () => {
    const host = seat("host", HOST_DEVICE);
    seat("guest", GUEST_DEVICE);
    inside.phase = "racing";
    inside.words = ["to", "be"];
    inside.startAt = Date.now() - 10_000;
    inside.receive(
      host,
      JSON.stringify({ t: "finish", log: { keys: ["t", "o", " ", "b", "e"], gaps: [0, 300, 250, 320, 280] } }),
    );
    await fake.settle();
    expect(h.sqlite.prepare("SELECT COUNT(*) AS n FROM race_flags").get()).toEqual({ n: 0 });
    expect(host.finish).toMatchObject({ place: 1 });
  });

  it("score a word with a mistake as zero, the way the browser does", async () => {
    const host = seat("host", HOST_DEVICE);
    seat("guest", GUEST_DEVICE);
    inside.phase = "racing";
    inside.words = ["to", "be"];
    inside.startAt = Date.now() - 10_000;
    inside.receive(
      host,
      JSON.stringify({ t: "finish", log: { keys: ["t", "x", " ", "b", "e"], gaps: [0, 300, 250, 320, 280] } }),
    );
    await fake.settle();
    expect((host.finish as { wpm: number }).wpm).toBeCloseTo(wpm(2, 1150));
    expect(host.finish).toMatchObject({ place: 1, accuracy: 60 });
  });
});

describe("post-race quick notes", () => {
  it("relays allowlisted quick notes to everyone once the race is done", () => {
    const host = seat("host", HOST_DEVICE);
    const guest = seat("guest", GUEST_DEVICE);
    inside.phase = "done";
    inside.receive(host, JSON.stringify({ t: "note", note: "gg" }));
    expect(host.socket.sent.at(-1)).toEqual({ t: "note", id: "host", note: "gg" });
    expect(guest.socket.sent.at(-1)).toEqual({ t: "note", id: "host", note: "gg" });

    inside.receive(guest, JSON.stringify({ t: "note", note: "again?" }));
    expect(host.socket.sent.at(-1)).toEqual({ t: "note", id: "guest", note: "again?" });
  });

  it("rejects arbitrary text or notes sent before the race finishes", () => {
    const host = seat("host", HOST_DEVICE);
    seat("guest", GUEST_DEVICE);
    inside.phase = "racing";
    inside.receive(host, JSON.stringify({ t: "note", note: "gg" }));
    expect(host.socket.sent.at(-1)).toEqual({ t: "error", code: "not_allowed" });

    inside.phase = "done";
    inside.receive(host, JSON.stringify({ t: "note", note: "hello world" }));
    expect(host.socket.sent.at(-1)).toEqual({ t: "error", code: "bad_note" });
  });
});
