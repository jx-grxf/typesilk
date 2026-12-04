import {
  type FriendPresence,
  type IncomingInvite,
  isPresenceStatus,
  type LiveClientMessage,
  type LiveMessage,
  type OutgoingInvite,
  type OutgoingState,
  type PresenceStatus,
  strongestStatus,
} from "../src/live-protocol";
import { openRequests } from "./friends";
import type { Env } from "./http";

// One hub per signed-in account. It holds the sockets of every typesilk tab the account has open,
// tells online friends' hubs when the account's status changes, and keeps the race invites it sent
// and received. Sockets use the hibernation API, so an idle hub costs nothing while tabs stay open;
// whatever must outlive a hibernation is in storage, never only in a field.

type Meta = { user: string; username: string; show: boolean };
type Attachment = { status: PresenceStatus; tokens: number; at: number };
type StoredInvite = Omit<IncomingInvite, "expiresIn"> & { fromId: string; expiresAt: number };
type StoredOutgoing = Omit<OutgoingInvite, "expiresIn"> & { toId: string; expiresAt: number };

// a row older than this belongs to a hub that went away without saying so
export const PRESENCE_FRESH_MS = 25 * 60_000;
const HEARTBEAT_MS = 10 * 60_000;
const MAX_SOCKETS = 10;
const OPEN = 1;
const MAX_INVITES = 5;
const MAX_MESSAGE = 300;
// an answered or expired invite stays visible to its sender this long, so the race page can say so
const OUTGOING_KEEP_MS = 10 * 60_000;
// status changes come once per run start and end; 20 at once and one a second after that is plenty
const BUCKET_SIZE = 20;
const BUCKET_RATE = 1;

export const hubOf = (env: Env, userId: string): DurableObjectStub => env.HUB.get(env.HUB.idFromName(userId));

export const freshSince = (now = Date.now()): number => now - PRESENCE_FRESH_MS;

/** The friends who show their status and have typesilk open, for a page's first look. */
export async function friendsOnline(db: D1Database, userId: string, now = Date.now()): Promise<FriendPresence[]> {
  const { results } = await db
    .prepare(
      `SELECT users.username, presence.status FROM friends
       JOIN users ON users.id = friends.friend_id
       JOIN presence ON presence.user_id = friends.friend_id
       WHERE friends.user_id = ? AND users.show_presence = 1 AND users.banned_at IS NULL
         AND users.username IS NOT NULL AND presence.updated_at > ?
       ORDER BY users.username`,
    )
    .bind(userId, freshSince(now))
    .all<{ username: string; status: string }>();
  return results.flatMap((row) =>
    isPresenceStatus(row.status) ? [{ username: row.username, status: row.status }] : [],
  );
}

/** Tells the hubs of those among `userIds` who have typesilk open; nobody else has a page to update. */
export async function tellHubs(env: Env, userIds: string[], path: string, body: unknown = {}): Promise<void> {
  if (userIds.length === 0) return;
  const { results } = await env.DB.prepare(
    `SELECT user_id FROM presence WHERE updated_at > ? AND user_id IN (${userIds.map(() => "?").join(", ")})`,
  )
    .bind(freshSince(), ...userIds)
    .all<{ user_id: string }>();
  await Promise.all(results.map(({ user_id }) => post(env, user_id, path, body)));
}

async function post(env: Env, userId: string, path: string, body: unknown): Promise<Response | null> {
  try {
    return await hubOf(env, userId).fetch(`https://hub${path}`, { method: "POST", body: JSON.stringify(body) });
  } catch (error) {
    console.error("user hub", path, error);
    return null;
  }
}

const isAnswer = (value: LiveClientMessage): value is Extract<LiveClientMessage, { t: "answer" }> =>
  value.t === "answer" && typeof value.id === "string" && typeof value.accept === "boolean";

export class UserHub implements DurableObject {
  // publishing awaits D1 and other hubs; one at a time keeps a late "online" from overtaking an "offline"
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/connect") return this.open(request);
    if (request.method !== "POST") return new Response("not found", { status: 404 });
    const body = await request.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    switch (path) {
      case "/presence": {
        const status = isPresenceStatus(body.status) ? body.status : null;
        if (typeof body.username === "string") this.broadcast({ t: "presence", username: body.username, status });
        return new Response("ok");
      }
      case "/refresh":
        await this.refresh();
        return new Response("ok");
      case "/requests":
        if (this.sockets().length > 0) await this.sendRequests();
        return new Response("ok");
      case "/settings":
        await this.settings(body.show === true);
        return new Response("ok");
      case "/invite":
        return this.receiveInvite(body as unknown as StoredInvite);
      case "/sent":
        await this.storeOutgoing(body as unknown as StoredOutgoing);
        return new Response("ok");
      case "/answered":
        await this.answered(String(body.id), body.accept === true);
        return new Response("ok");
      default:
        return new Response("not found", { status: 404 });
    }
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const attachment = ws.deserializeAttachment() as Attachment;
    const now = Date.now();
    attachment.tokens = Math.min(BUCKET_SIZE, attachment.tokens + ((now - attachment.at) / 1000) * BUCKET_RATE) - 1;
    attachment.at = now;
    ws.serializeAttachment(attachment);
    if (attachment.tokens < 0) return this.kick(ws, 1008, "too many messages");
    if (typeof data !== "string" || data.length > MAX_MESSAGE) return this.kick(ws, 1009, "too big");
    let message: LiveClientMessage;
    try {
      message = JSON.parse(data) as LiveClientMessage;
    } catch {
      return this.kick(ws, 1003, "not json");
    }
    if (message.t === "status" && isPresenceStatus(message.status)) {
      if (attachment.status === message.status) return;
      ws.serializeAttachment({ ...attachment, status: message.status });
      return this.publish();
    }
    if (isAnswer(message)) return this.answer(message.id, message.accept);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.kick(ws, 1000, "bye");
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    const invites = await this.invites();
    const live = invites.filter((invite) => invite.expiresAt > now);
    if (live.length !== invites.length) {
      await this.state.storage.put("invites", live);
      this.broadcast({ t: "invites", invites: this.incoming(live, now) });
    }
    const outgoing = await this.outgoing();
    if (outgoing?.state === "waiting" && outgoing.expiresAt <= now) {
      await this.setOutgoing({ ...outgoing, state: "expired" });
    }
    const published = await this.state.storage.get<PresenceStatus | null>("published");
    if (published && this.sockets().length > 0) {
      await this.env.DB.prepare("UPDATE presence SET updated_at = ? WHERE user_id = ?")
        .bind(now, (await this.meta())?.user ?? "")
        .run();
    } else if (published) {
      // the last close never arrived, as after a restart; the hub says goodbye itself
      await this.publish();
    }
    await this.schedule();
  }

  private sockets(except?: WebSocket): WebSocket[] {
    return this.state.getWebSockets().filter((ws) => ws !== except && ws.readyState === OPEN);
  }

  private async meta(): Promise<Meta | null> {
    return (await this.state.storage.get<Meta>("meta")) ?? null;
  }

  private async invites(): Promise<StoredInvite[]> {
    return (await this.state.storage.get<StoredInvite[]>("invites")) ?? [];
  }

  private async outgoing(): Promise<StoredOutgoing | null> {
    const outgoing = (await this.state.storage.get<StoredOutgoing>("outgoing")) ?? null;
    return outgoing && outgoing.expiresAt + OUTGOING_KEEP_MS > Date.now() ? outgoing : null;
  }

  private incoming(invites: StoredInvite[], now = Date.now()): IncomingInvite[] {
    return invites
      .filter((invite) => invite.expiresAt > now)
      .map(({ id, from, fromName, code, expiresAt }) => ({ id, from, fromName, code, expiresIn: expiresAt - now }));
  }

  private outgoingView(outgoing: StoredOutgoing | null, now = Date.now()): OutgoingInvite | null {
    if (!outgoing) return null;
    const { id, to, code, state, expiresAt } = outgoing;
    return { id, to, code, state, expiresIn: Math.max(0, expiresAt - now) };
  }

  private async open(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("upgrade required", { status: 426 });
    const user = request.headers.get("X-Hub-User") ?? "";
    const username = request.headers.get("X-Hub-Username") ?? "";
    if (!user || !username) return new Response("no account", { status: 400 });
    if (this.sockets().length >= MAX_SOCKETS) return new Response("too many tabs", { status: 429 });
    const pair = new WebSocketPair();
    await this.attach(pair[1], { user, username, show: request.headers.get("X-Hub-Show") === "1" });
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  /** Takes a tab's socket, greets it with everything a page shows, and counts the account as online. */
  private async attach(socket: WebSocket, meta: Meta): Promise<void> {
    await this.state.storage.put("meta", meta);
    this.state.acceptWebSocket(socket);
    socket.serializeAttachment({ status: "online", tokens: BUCKET_SIZE, at: Date.now() } satisfies Attachment);
    const [friends, requests, invites, outgoing] = await Promise.all([
      friendsOnline(this.env.DB, meta.user),
      openRequests(this.env.DB, meta.user),
      this.invites(),
      this.outgoing(),
    ]);
    this.send(socket, {
      t: "hello",
      friends,
      requests,
      invites: this.incoming(invites),
      outgoing: this.outgoingView(outgoing),
    });
    await this.publish();
  }

  private publish(closing?: WebSocket): Promise<void> {
    this.queue = this.queue.then(() => this.publishNow(closing)).catch((error: unknown) => console.error(error));
    return this.queue;
  }

  /** Writes the account's strongest status to D1 and, when it changed, tells the friends who are online. */
  private async publishNow(closing?: WebSocket): Promise<void> {
    const meta = await this.meta();
    if (!meta) return;
    const status = strongestStatus(
      this.sockets(closing).map((ws) => (ws.deserializeAttachment() as Attachment).status),
    );
    const published = (await this.state.storage.get<PresenceStatus | null>("published")) ?? null;
    if (status === published) return;
    await this.state.storage.put("published", status);
    const db = this.env.DB;
    const now = Date.now();
    if (status === null) await db.prepare("DELETE FROM presence WHERE user_id = ?").bind(meta.user).run();
    else
      await db
        .prepare(
          `INSERT INTO presence (user_id, status, updated_at) VALUES (?, ?, ?)
           ON CONFLICT (user_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`,
        )
        .bind(meta.user, status, now)
        .run();
    if (meta.show) await this.tellFriends(meta, status);
    await this.schedule();
  }

  private async tellFriends(meta: Meta, status: PresenceStatus | null): Promise<void> {
    const { results } = await this.env.DB.prepare(
      `SELECT friends.friend_id FROM friends JOIN presence ON presence.user_id = friends.friend_id
       WHERE friends.user_id = ? AND presence.updated_at > ?`,
    )
      .bind(meta.user, freshSince())
      .all<{ friend_id: string }>();
    await Promise.all(
      results.map(({ friend_id }) => post(this.env, friend_id, "/presence", { username: meta.username, status })),
    );
  }

  private async settings(show: boolean): Promise<void> {
    const meta = await this.meta();
    if (!meta || meta.show === show) return;
    await this.state.storage.put("meta", { ...meta, show });
    const published = (await this.state.storage.get<PresenceStatus | null>("published")) ?? null;
    if (published) await this.tellFriends(meta, show ? published : null);
  }

  private async refresh(): Promise<void> {
    const meta = await this.meta();
    if (!meta || this.sockets().length === 0) return;
    const [friends, requests] = await Promise.all([
      friendsOnline(this.env.DB, meta.user),
      openRequests(this.env.DB, meta.user),
    ]);
    this.broadcast({ t: "friends", friends, requests });
  }

  private async sendRequests(): Promise<void> {
    const meta = await this.meta();
    if (meta) this.broadcast({ t: "requests", count: await openRequests(this.env.DB, meta.user) });
  }

  private async receiveInvite(invite: StoredInvite): Promise<Response> {
    if (this.sockets().length === 0) return new Response("offline", { status: 409 });
    const now = Date.now();
    const kept = (await this.invites()).filter((other) => other.expiresAt > now && other.fromId !== invite.fromId);
    const invites = [...kept, invite].slice(-MAX_INVITES);
    await this.state.storage.put("invites", invites);
    this.broadcast({ t: "invites", invites: this.incoming(invites, now) });
    await this.schedule();
    return new Response("ok");
  }

  private async answer(id: string, accept: boolean): Promise<void> {
    const invites = await this.invites();
    const invite = invites.find((other) => other.id === id);
    if (!invite) return;
    const rest = invites.filter((other) => other !== invite);
    await this.state.storage.put("invites", rest);
    this.broadcast({ t: "invites", invites: this.incoming(rest) });
    if (invite.expiresAt > Date.now()) await post(this.env, invite.fromId, "/answered", { id, accept });
  }

  private async storeOutgoing(outgoing: StoredOutgoing): Promise<void> {
    await this.setOutgoing({ ...outgoing, state: "waiting" });
    await this.schedule();
  }

  private async answered(id: string, accept: boolean): Promise<void> {
    const outgoing = await this.outgoing();
    if (outgoing?.id !== id || outgoing.state !== "waiting") return;
    await this.setOutgoing({ ...outgoing, state: accept ? "accepted" : "declined" });
  }

  private async setOutgoing(outgoing: StoredOutgoing & { state: OutgoingState }): Promise<void> {
    await this.state.storage.put("outgoing", outgoing);
    this.broadcast({ t: "outgoing", outgoing: this.outgoingView(outgoing) });
  }

  /** One alarm covers the next invite to run out and, while tabs are open, the presence heartbeat. */
  private async schedule(): Promise<void> {
    const now = Date.now();
    const times: number[] = [];
    for (const invite of await this.invites()) times.push(invite.expiresAt);
    const outgoing = await this.outgoing();
    if (outgoing?.state === "waiting") times.push(outgoing.expiresAt);
    if (await this.state.storage.get<PresenceStatus | null>("published")) times.push(now + HEARTBEAT_MS);
    if (times.length === 0) return this.state.storage.deleteAlarm();
    await this.state.storage.setAlarm(Math.max(now + 1, Math.min(...times)));
  }

  private send(ws: WebSocket, message: LiveMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // a socket that can't take a message is closing; its close handler tidies up
    }
  }

  private broadcast(message: LiveMessage): void {
    for (const ws of this.sockets()) this.send(ws, message);
  }

  private kick(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
    return this.publish(ws);
  }
}
