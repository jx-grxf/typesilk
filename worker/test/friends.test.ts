import { beforeEach, describe, expect, it } from "vitest";
import type { FriendsView } from "../../src/friends-data";
import { emptyProfile } from "../../src/profile";
import { sha256 } from "../http";
import worker from "../index";
import { ADMIN_ID, type Harness, harness, OTHER_ID, request } from "./harness";

const THIRD_ID = "33333333-3333-4333-8333-333333333333";
const DEVICE = "44444444-4444-4444-8444-444444444444";

let h: Harness;

beforeEach(async () => {
  h = await harness();
  h.sqlite
    .prepare("INSERT INTO users (id, username, display_name, created_at) VALUES (?, 'third', 'Third', ?)")
    .run(THIRD_ID, Date.now());
  h.sqlite
    .prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(await sha256("third-token"), THIRD_ID, Date.now() + 3_600_000);
});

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
const ask = (token: string, username: string) => call("/api/friends/requests", token, "POST", { username });
const list = async (token: string, today?: string) =>
  (await (await call(`/api/friends${today ? `?today=${today}` : ""}`, token)).json()) as FriendsView;
const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;
const friendRows = () => h.sqlite.prepare("SELECT user_id, friend_id FROM friends ORDER BY user_id").all();

describe("friend requests", () => {
  it("asks by exact name, shows the request to both, and an accept makes friends both ways", async () => {
    expect(await (await ask("admin-token", "Someone")).json()).toEqual({ status: "pending" });
    expect((await list("admin-token")).outgoing.map((r) => r.username)).toEqual(["someone"]);
    expect((await list("other-token")).incoming.map((r) => r.username)).toEqual(["owner"]);
    expect(((await (await call("/api/me", "other-token")).json()) as { requests: number }).requests).toBe(1);

    const accepted = await call("/api/friends/requests/owner/accept", "other-token", "POST");
    expect(await accepted.json()).toEqual({ status: "friends" });
    expect(friendRows()).toHaveLength(2);
    const view = await list("admin-token");
    expect(view.friends.map((f) => f.username)).toEqual(["someone"]);
    expect(view.outgoing).toEqual([]);
    expect((await list("other-token")).incoming).toEqual([]);
  });

  it("treats asking someone who already asked you as a yes", async () => {
    await ask("admin-token", "someone");
    expect(await (await ask("other-token", "owner")).json()).toEqual({ status: "friends" });
    expect(friendRows()).toHaveLength(2);
  });

  it("says when a name is unknown, your own, or already a friend", async () => {
    expect(await errorOf(await ask("admin-token", "nobody-here"))).toBe("not_found");
    expect(await errorOf(await ask("admin-token", "a b"))).toBe("not_found");
    expect(await errorOf(await ask("admin-token", "owner"))).toBe("self");
    await ask("admin-token", "someone");
    await ask("other-token", "owner");
    expect(await errorOf(await ask("admin-token", "someone"))).toBe("already_friends");
  });

  it("can't find a banned account", async () => {
    h.sqlite.prepare("UPDATE users SET banned_at = 1 WHERE id = ?").run(OTHER_ID);
    expect(await errorOf(await ask("admin-token", "someone"))).toBe("not_found");
  });

  it("keeps a declined request pending for the sender, so it can't be sent again", async () => {
    await ask("admin-token", "someone");
    expect(await (await call("/api/friends/requests/owner/decline", "other-token", "POST")).json()).toEqual({
      status: "declined",
    });
    expect((await list("other-token")).incoming).toEqual([]);
    expect((await list("admin-token")).outgoing.map((r) => r.username)).toEqual(["someone"]);
    expect(await (await ask("admin-token", "someone")).json()).toEqual({ status: "pending" });
    expect((await list("other-token")).incoming).toEqual([]);
  });

  it("never counts a declined request as a yes", async () => {
    await ask("admin-token", "someone");
    await call("/api/friends/requests/owner/decline", "other-token", "POST");
    expect((await call("/api/friends/requests/owner/accept", "other-token", "POST")).status).toBe(404);
    // the one who declined asks later: that is a new request the other side still has to accept
    expect(await (await ask("other-token", "owner")).json()).toEqual({ status: "pending" });
    expect(friendRows()).toEqual([]);
    expect((await list("admin-token")).incoming.map((r) => r.username)).toEqual(["someone"]);
    expect(await (await call("/api/friends/requests/someone/accept", "admin-token", "POST")).json()).toEqual({
      status: "friends",
    });
  });

  it("lets the sender take back a declined request without being able to send it again at once", async () => {
    await ask("admin-token", "someone");
    await call("/api/friends/requests/owner/decline", "other-token", "POST");
    await call("/api/friends/requests/someone", "admin-token", "DELETE");
    expect((await list("admin-token")).outgoing).toEqual([]);
    await ask("admin-token", "someone");
    expect((await list("admin-token")).outgoing).toHaveLength(1);
    expect((await list("other-token")).incoming).toEqual([]);
  });

  it("lets the sender take back a request nobody answered", async () => {
    await ask("admin-token", "someone");
    await call("/api/friends/requests/someone", "admin-token", "DELETE");
    expect((await list("other-token")).incoming).toEqual([]);
  });

  it("asks for a username first", async () => {
    h.sqlite.prepare("UPDATE users SET username = NULL WHERE id = ?").run(ADMIN_ID);
    expect(await errorOf(await ask("admin-token", "someone"))).toBe("username_required");
  });

  it("ends a friendship for both, and the old invite link can't bring them back", async () => {
    const { code } = await list("other-token");
    await call(`/api/friends/code/${code}`, "admin-token", "POST");
    expect(friendRows()).toHaveLength(2);
    const removed = (await (await call("/api/friends/owner", "other-token", "DELETE")).json()) as { code: string };
    expect(friendRows()).toEqual([]);
    expect(removed.code).not.toBe(code);
    expect((await call(`/api/friends/code/${code}`, "admin-token", "POST")).status).toBe(404);
  });
});

describe("invite links", () => {
  it("names the owner and makes friends at once", async () => {
    const { code } = await list("admin-token");
    expect(code).toMatch(/^[A-Z2-9]{8}$/);
    expect(await (await list("admin-token")).code).toBe(code);
    const owner = await call(`/api/friends/code/${code.toLowerCase()}`, "third-token");
    expect(await owner.json()).toEqual({ username: "owner", displayName: "owner", level: null });

    const joined = await call(`/api/friends/code/${code}`, "third-token", "POST");
    expect(await joined.json()).toEqual({ status: "friends", username: "owner" });
    expect((await list("third-token")).friends.map((f) => f.username)).toEqual(["owner"]);
    expect(await errorOf(await call(`/api/friends/code/${code}`, "admin-token", "POST"))).toBe("self");
  });

  it("stops the old link once a new one is made", async () => {
    const { code } = await list("admin-token");
    const fresh = (await (await call("/api/friends/code", "admin-token", "POST")).json()) as { code: string };
    expect(fresh.code).not.toBe(code);
    expect((await call(`/api/friends/code/${code}`, "third-token", "POST")).status).toBe(404);
    expect((await call(`/api/friends/code/${fresh.code}`, "third-token", "POST")).status).toBe(200);
  });

  it("serves the friends page for an invite address", async () => {
    const response = await worker.fetch(request("/friends/ABCDEFGH"), h.env);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("friends page");
    expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
    expect((await worker.fetch(request("/friends/short"), h.env)).status).toBe(404);
  });
});

describe("who sees a profile", () => {
  it("shows a private profile to friends only, and tells a signed-in viewer how they stand", async () => {
    expect((await call("/api/u/someone", "admin-token")).status).toBe(404);
    expect((await worker.fetch(request("/u/someone", { token: "admin-token" }), h.env)).status).toBe(404);
    await ask("admin-token", "someone");
    expect(((await (await call("/api/u/owner", "other-token")).json()) as { relation?: string }).relation).toBe(
      undefined,
    );
    await ask("other-token", "owner");
    const shown = await call("/api/u/someone", "admin-token");
    expect(shown.status).toBe(200);
    expect(await shown.json()).toMatchObject({ username: "someone", relation: "friend" });
    expect((await worker.fetch(request("/u/someone", { token: "admin-token" }), h.env)).status).toBe(200);
    expect((await call("/api/u/someone", "third-token")).status).toBe(404);
    expect((await worker.fetch(request("/api/u/someone"), h.env)).status).toBe(404);
  });

  it("gives a public profile to everyone and the relation to signed-in viewers", async () => {
    h.sqlite.prepare("UPDATE users SET public_profile = 1").run();
    await ask("admin-token", "someone");
    expect(await (await call("/api/u/someone", "admin-token")).json()).toMatchObject({ relation: "outgoing" });
    expect(await (await call("/api/u/owner", "other-token")).json()).toMatchObject({ relation: "incoming" });
    expect(await (await call("/api/u/someone", "other-token")).json()).toMatchObject({ relation: "self" });
    expect(await (await worker.fetch(request("/api/u/someone"), h.env)).json()).not.toHaveProperty("relation");
  });

  it("counts either answer to who may see the profile as the one-time question", async () => {
    const me = async () =>
      ((await (await call("/api/me", "admin-token")).json()) as { user: { visibilityAsked: boolean } }).user;
    expect((await me()).visibilityAsked).toBe(false);
    await call("/api/me/public", "admin-token", "POST", { public: false });
    expect((await me()).visibilityAsked).toBe(true);
  });
});

describe("cards and shared streaks", () => {
  const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
  const push = (token: string, days: string[], xp = 500) => {
    const profile = emptyProfile();
    profile.xp = xp;
    profile.totalChars = 5000;
    profile.streakDays = days.length;
    profile.lastDay = days[0] ?? null;
    for (const d of days) profile.days[d] = { words: 50, runs: 1, ms: 60_000, best: 80 };
    return call("/api/profile", token, "POST", { device: DEVICE, epoch: 0, profile });
  };

  it("keeps each account's card and days, and counts the days both typed", async () => {
    await ask("admin-token", "someone");
    await ask("other-token", "owner");
    expect((await push("admin-token", [day(0), day(1), day(2)])).status).toBe(200);
    expect((await push("other-token", [day(0), day(1), day(3)], 9000)).status).toBe(200);
    const [friend] = (await list("admin-token", day(0))).friends;
    expect(friend?.streak).toBe(2);
    // the merge counts the streak itself, freezes included, so only the plain figures are checked here
    expect(friend?.card).toMatchObject({ words: 1000, lastDay: day(0) });
    expect(friend?.card?.level).toBeGreaterThan(1);
  });

  it("computes a missing card on the spot", async () => {
    await ask("admin-token", "someone");
    await ask("other-token", "owner");
    await push("other-token", [day(0)]);
    h.sqlite.prepare("DELETE FROM profile_cards").run();
    const [friend] = (await list("admin-token")).friends;
    expect(friend?.card?.words).toBe(1000);
  });

  it("forgets friends, requests, cards and days with the account", async () => {
    await ask("admin-token", "someone");
    await ask("other-token", "owner");
    await ask("third-token", "owner");
    await push("admin-token", [day(0)]);
    expect((await call("/api/me", "admin-token", "DELETE")).status).toBe(200);
    for (const table of ["friends", "friend_requests", "user_days", "profile_cards"])
      expect(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
  });
});
