import { FRIEND_CODE, type FriendsView } from "./friends-data";
import { localDay } from "./profile";

// The browser half of /api/friends. Every call resolves to data or an error code, "offline" when
// the server couldn't be asked, so the page can say what happened instead of throwing.

export type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function call<T>(path: string, method = "GET", body?: unknown): Promise<Result<T>> {
  try {
    const response = await fetch(path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await response.json()) as T & { error?: string };
    return response.ok ? { ok: true, data } : { ok: false, error: data.error ?? "server_error" };
  } catch {
    return { ok: false, error: "offline" };
  }
}

const named = (username: string): string => encodeURIComponent(username.toLowerCase());

/** The shared streaks are counted up to your own today, not the server's. */
export const loadFriends = () => call<FriendsView>(`/api/friends?today=${localDay()}`);

export const askFriend = (username: string) =>
  call<{ status: "pending" | "friends" }>("/api/friends/requests", "POST", { username });

export const answerFriend = (username: string, accept: boolean) =>
  call<{ status: string }>(`/api/friends/requests/${named(username)}/${accept ? "accept" : "decline"}`, "POST");

export const withdrawFriend = (username: string) =>
  call<{ status: string }>(`/api/friends/requests/${named(username)}`, "DELETE");

export const removeFriend = (username: string) => call<{ status: string }>(`/api/friends/${named(username)}`, "DELETE");

export const newInviteCode = () => call<{ code: string }>("/api/friends/code", "POST");

export const inviteOwner = (code: string) =>
  call<{ username: string; displayName: string | null; level: number | null }>(`/api/friends/code/${code}`);

export const acceptInvite = (code: string) =>
  call<{ status: "friends"; username: string }>(`/api/friends/code/${code}`, "POST");

/** What each error code means to the person who caused it. */
export const FRIEND_ERRORS: Record<string, string> = {
  not_found: "Nobody has that username.",
  self: "That's you.",
  already_friends: "You're already friends.",
  limit: "That's the limit for friends or open requests.",
  username_required: "Pick a username first.",
  signin_required: "Sign in first.",
  rate_limited: "That was a lot at once. Try again in a minute.",
  offline: "The server can't be reached. Try again.",
  server_error: "Something went wrong. Try again.",
};

export const friendError = (code: string): string => FRIEND_ERRORS[code] ?? FRIEND_ERRORS.server_error!;

const INVITE_KEY = "typesilk.invite";

/** An invite opened while signed out waits in this tab through the trip to the sign-in provider. */
export function rememberInvite(code: string): void {
  try {
    sessionStorage.setItem(INVITE_KEY, code);
  } catch {
    // without storage the link has to be opened again after signing in
  }
}

/** The invite waiting from before a sign-in, handed out once. */
export function takeInvite(): string | null {
  try {
    const code = sessionStorage.getItem(INVITE_KEY);
    sessionStorage.removeItem(INVITE_KEY);
    return code && FRIEND_CODE.test(code) ? code : null;
  } catch {
    return null;
  }
}
