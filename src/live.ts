import type { Account } from "./account";
import type { Result } from "./friends-api";
import type {
  FriendPresence,
  IncomingInvite,
  LiveClientMessage,
  LiveMessage,
  OutgoingInvite,
  PresenceStatus,
} from "./live-protocol";

// This tab's line to the account's hub: friends' status as it changes, requests waiting, and race
// invites both ways. Only signed-in accounts with a name connect. A dropped line comes back on its
// own, a little later each time, and the page keeps showing the last thing it heard meanwhile.

export type LiveChange = "presence" | "friends" | "requests" | "invites" | "outgoing" | "status";
/** Invites carry a deadline on this tab's clock, so a countdown never trusts the server's. */
export type PendingInvite = Omit<IncomingInvite, "expiresIn"> & { deadline: number };
export type SentInvite = Omit<OutgoingInvite, "expiresIn"> & { deadline: number };

const RETRY_FIRST_MS = 2000;
const RETRY_MAX_MS = 60_000;

let socket: WebSocket | null = null;
let accountId: string | null = null;
let retryMs = RETRY_FIRST_MS;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let status: PresenceStatus = "online";
let requests: number | null = null;
let invites: PendingInvite[] = [];
let outgoing: SentInvite | null = null;
const presence = new Map<string, PresenceStatus>();
const listeners = new Set<(change: LiveChange) => void>();

const emit = (change: LiveChange): void => {
  for (const listener of listeners) listener(change);
};

export function onLive(listener: (change: LiveChange) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const friendStatus = (username: string): PresenceStatus | null => presence.get(username) ?? null;
export const friendsOnline = (): FriendPresence[] =>
  [...presence]
    .map(([username, status]) => ({ username, status }))
    .sort((a, b) => a.username.localeCompare(b.username));
/** Requests waiting as the hub last said, or null before it said anything. */
export const liveRequests = (): number | null => requests;
export const pendingInvites = (): PendingInvite[] => invites.filter((invite) => invite.deadline > Date.now());
export const sentInvite = (): SentInvite | null => outgoing;
export const ownStatus = (): PresenceStatus => status;
export const isLive = (): boolean => socket?.readyState === WebSocket.OPEN;

function setFriends(friends: FriendPresence[]): void {
  presence.clear();
  for (const friend of friends) presence.set(friend.username, friend.status);
}

const pending = (list: IncomingInvite[], now = Date.now()): PendingInvite[] =>
  list.map(({ expiresIn, ...invite }) => ({ ...invite, deadline: now + expiresIn }));

const sent = (invite: OutgoingInvite | null): SentInvite | null => {
  if (!invite) return null;
  const { expiresIn, ...rest } = invite;
  return { ...rest, deadline: Date.now() + expiresIn };
};

function receive(message: LiveMessage): void {
  switch (message.t) {
    case "hello":
      setFriends(message.friends);
      requests = message.requests;
      invites = pending(message.invites);
      outgoing = sent(message.outgoing);
      for (const change of ["presence", "requests", "invites", "outgoing"] as const) emit(change);
      return;
    case "presence":
      if (message.status) presence.set(message.username, message.status);
      else presence.delete(message.username);
      return emit("presence");
    case "friends":
      setFriends(message.friends);
      requests = message.requests;
      emit("presence");
      emit("requests");
      return emit("friends");
    case "requests":
      requests = message.count;
      return emit("requests");
    case "invites":
      invites = pending(message.invites);
      return emit("invites");
    case "outgoing":
      outgoing = sent(message.outgoing);
      return emit("outgoing");
  }
}

function send(message: LiveClientMessage): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function open(): void {
  retryTimer = null;
  const url = new URL("/api/live", location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const line = new WebSocket(url);
  socket = line;
  line.addEventListener("open", () => {
    retryMs = RETRY_FIRST_MS;
    if (status !== "online") send({ t: "status", status });
  });
  line.addEventListener("message", (event) => {
    try {
      receive(JSON.parse(String(event.data)) as LiveMessage);
    } catch {
      // a message this page doesn't understand changes nothing it shows
    }
  });
  line.addEventListener("close", () => {
    if (socket !== line) return;
    socket = null;
    if (accountId === null) return;
    retryTimer = setTimeout(open, retryMs);
    retryMs = Math.min(RETRY_MAX_MS, retryMs * 2);
  });
}

function stop(): void {
  accountId = null;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  const line = socket;
  socket = null;
  line?.close(1000, "signed out");
  presence.clear();
  requests = null;
  invites = [];
  outgoing = null;
  for (const change of ["presence", "requests", "invites", "outgoing"] as const) emit(change);
}

/** Connects for an account with a name, and hangs up for anyone else. Calling it again for the same account does nothing. */
export function startLive(account: Account | null): void {
  if (typeof WebSocket === "undefined") return;
  const id = account?.username ? account.id : null;
  if (id === accountId) return;
  stop();
  if (!id) return;
  accountId = id;
  open();
}

/** What this tab is doing; the hub shows friends the busiest of all the account's tabs. */
export function setLiveStatus(next: PresenceStatus): void {
  if (next === status) return;
  status = next;
  send({ t: "status", status });
  emit("status");
}

export function answerInvite(id: string, accept: boolean): void {
  invites = invites.filter((invite) => invite.id !== id);
  send({ t: "answer", id, accept });
  emit("invites");
}

/** Opens a room and asks the friend into it; resolves to the room's code. */
export async function inviteToRace(username: string): Promise<Result<{ code: string }>> {
  try {
    const response = await fetch("/api/live/invite", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username }),
    });
    const data = (await response.json()) as { code?: string; error?: string };
    return response.ok && data.code
      ? { ok: true, data: { code: data.code } }
      : { ok: false, error: data.error ?? "server_error" };
  } catch {
    return { ok: false, error: "offline" };
  }
}
