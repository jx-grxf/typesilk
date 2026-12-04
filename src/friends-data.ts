import { CODE_ALPHABET } from "./race-protocol";

export const FRIEND_CODE_LENGTH = 8;
export const FRIEND_CODE = new RegExp(`^[${CODE_ALPHABET}]{${FRIEND_CODE_LENGTH}}$`);
export const MAX_FRIENDS = 200;
export const MAX_OUTGOING_REQUESTS = 50;

/** The figures a friends list shows, kept up to date on every profile sync. */
export type FriendCard = { level: number; streakDays: number; lastDay: string | null; words: number };

export type Friend = {
  username: string;
  displayName: string | null;
  since: number;
  card: FriendCard | null;
  /** Races won and lost against this friend. */
  wins: number;
  losses: number;
  /** Days in a row both of you typed. */
  streak: number;
};

export type FriendRequest = { username: string; displayName: string | null; at: number };

export type FriendsView = {
  /** The code in your invite link. */
  code: string;
  friends: Friend[];
  incoming: FriendRequest[];
  outgoing: FriendRequest[];
};

/** How the viewer of /u/name stands to its owner. */
export type Relation = "self" | "friend" | "incoming" | "outgoing" | "none";

const DAY_MS = 86_400_000;

export function previousDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
}

/**
 * Days in a row on which both typed, ending today, or yesterday while neither has typed today
 * yet, so the flame doesn't go out in the morning.
 */
export function sharedStreak(mine: ReadonlySet<string>, theirs: ReadonlySet<string>, today: string): number {
  let day = mine.has(today) && theirs.has(today) ? today : previousDay(today);
  let streak = 0;
  while (mine.has(day) && theirs.has(day)) {
    streak++;
    day = previousDay(day);
  }
  return streak;
}

/** A personal streak still counts on the day after the last one typed, the same as the app shows it. */
export function liveStreak(card: FriendCard, today: string): number {
  if (!card.lastDay) return 0;
  return card.lastDay === today || card.lastDay === previousDay(today) ? card.streakDays : 0;
}
