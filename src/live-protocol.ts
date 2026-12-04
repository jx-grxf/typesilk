// What the account's live socket (/api/live) carries between a page and the account's UserHub.
// The page only ever reports its own status and answers invites; everything else comes over HTTP.

export const PRESENCE_STATUSES = ["online", "typing", "racing"] as const;
export type PresenceStatus = (typeof PRESENCE_STATUSES)[number];

/** How long a race invite waits for an answer. */
export const INVITE_MS = 2 * 60_000;

export type FriendPresence = { username: string; status: PresenceStatus };

export type IncomingInvite = {
  id: string;
  from: string;
  fromName: string | null;
  code: string;
  /** Milliseconds left when the message was sent; the page counts down from its own clock. */
  expiresIn: number;
};

export type OutgoingState = "waiting" | "accepted" | "declined" | "expired";

export type OutgoingInvite = { id: string; to: string; code: string; expiresIn: number; state: OutgoingState };

export type LiveMessage =
  | {
      t: "hello";
      friends: FriendPresence[];
      requests: number;
      invites: IncomingInvite[];
      outgoing: OutgoingInvite | null;
    }
  | { t: "presence"; username: string; status: PresenceStatus | null }
  /** The friend list changed: who is online, and how many requests wait, from scratch. */
  | { t: "friends"; friends: FriendPresence[]; requests: number }
  | { t: "requests"; count: number }
  | { t: "invites"; invites: IncomingInvite[] }
  | { t: "outgoing"; outgoing: OutgoingInvite | null };

export type LiveClientMessage = { t: "status"; status: PresenceStatus } | { t: "answer"; id: string; accept: boolean };

export const isPresenceStatus = (value: unknown): value is PresenceStatus =>
  typeof value === "string" && (PRESENCE_STATUSES as readonly string[]).includes(value);

/** The status a person shows across all their open tabs: racing beats typing beats just being there. */
export function strongestStatus(statuses: Iterable<PresenceStatus>): PresenceStatus | null {
  let best: PresenceStatus | null = null;
  for (const status of statuses) {
    if (best === null || PRESENCE_STATUSES.indexOf(status) > PRESENCE_STATUSES.indexOf(best)) best = status;
  }
  return best;
}
