import { RANKED_ATTEMPTS, type RankedSetup, setupId } from "./ranked";
import type { RunLog } from "./replay";
import type { Language } from "./words";

export type Account = {
  id: string;
  username: string | null;
  displayName: string | null;
  publicProfile: boolean;
  /** False until the account has said who may see its profile. */
  visibilityAsked: boolean;
  showPresence: boolean;
};
export type Provider = "github" | "google";
export type DailyRank = { wpm: number; accuracy: number; rank: number; total: number; first: boolean; hidden: boolean };
/** Where a run lands among everyone's verified runs on its setup. Null while the setup has too few. */
export type Percentile = { topPercent: number; total: number };
export type RankedOutcome = Percentile & { personalBest: boolean; boardRank: number | null };
/** The ticket's words for one test: `attempt` picks them from the ticket's seed. */
export type RankedAttempt = { setup: RankedSetup; ticket: string; seed: number; attempt: number };
type RankedTicket = { ticket: string; seed: number; issuedAt: number; used: number };

export const PROVIDER_NAMES: Record<Provider, string> = { github: "GitHub", google: "Google" };

let account: Account | null = null;
let providers: Provider[] = [];
let requests = 0;
const tickets = new Map<string, Promise<string | null>>();
const rankedTickets = new Map<string, Promise<RankedTicket | null>>();
const readyTickets = new Map<string, RankedTicket>();
let beforeSignOut: () => Promise<void> = async () => {};
let accountLoaded = false;
let markLoaded: () => void = () => {};
const loaded = new Promise<void>((resolve) => {
  markLoaded = () => {
    accountLoaded = true;
    resolve();
  };
});
let afterDelete: () => void = () => {};

export const currentAccount = (): Account | null => account;
export const signInProviders = (): Provider[] => providers;
/** Friend requests waiting for an answer, as of the last time the account was loaded. */
export const friendRequestCount = (): number => requests;

/** Runs while the session still exists, so anything waiting can still be sent. */
export function onBeforeSignOut(task: () => Promise<void>): void {
  beforeSignOut = task;
}

export function onAccountDeleted(task: () => void): void {
  afterDelete = task;
}

async function post(
  path: string,
  body: unknown = {},
  method = "POST",
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const response = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { ok: response.ok, status: response.status, data: (await response.json()) as Record<string, unknown> };
}

/**
 * The site works without any of this, so a failed request just leaves you signed out.
 * Resolves to false when the server couldn't be asked, which is not the same as being signed out.
 */
export async function loadAccount(): Promise<boolean> {
  try {
    return await fetchAccount();
  } finally {
    markLoaded();
  }
}

async function fetchAccount(): Promise<boolean> {
  try {
    const response = await fetch("/api/me");
    if (!response.ok) return false;
    const me = (await response.json()) as { user: Account | null; requests?: number; providers: Provider[] };
    account = me.user;
    providers = me.providers;
    requests = me.requests ?? 0;
    return true;
  } catch (error) {
    console.warn("account unavailable", error);
    return false;
  }
}

/** Resolves to an error code, or null when the name was saved. */
export async function saveNames(username: string, displayName: string): Promise<string | null> {
  try {
    const { ok, data } = await post("/api/me", { username, displayName });
    if (!ok) return String(data.error);
    account = data.user as Account;
    forgetTickets();
    return null;
  } catch {
    return "offline";
  }
}

/** Resolves to an error code, or null once the profile's visibility is saved. */
export async function savePublicProfile(on: boolean): Promise<string | null> {
  try {
    const { ok, data } = await post("/api/me/public", { public: on });
    if (!ok) return String(data.error);
    if (account) account = { ...account, publicProfile: on, visibilityAsked: true };
    return null;
  } catch {
    return "offline";
  }
}

/** Resolves to an error code, or null once friends see, or no longer see, when this account is online. */
export async function savePresence(show: boolean): Promise<string | null> {
  try {
    const { ok, data } = await post("/api/me/presence", { show });
    if (!ok) return String(data.error);
    if (account) account = { ...account, showPresence: show };
    return null;
  } catch {
    return "offline";
  }
}

export async function signOut(): Promise<void> {
  await beforeSignOut().catch(() => {});
  await post("/api/logout");
  account = null;
  forgetTickets();
}

export async function deleteAccount(): Promise<boolean> {
  const { ok, status } = await post("/api/me", {}, "DELETE");
  // 401 means the session is already gone, for example deleted from another device
  const gone = ok || status === 401;
  if (gone) {
    account = null;
    forgetTickets();
    afterDelete();
  }
  return gone;
}

/** Asked for before the first key, because the server won't rank a run older than its ticket. */
export function prepareTicket(daily: number, language: Language): void {
  if (!account?.username) return;
  const key = `${daily}:${language}`;
  if (tickets.has(key)) return;
  tickets.set(
    key,
    post("/api/daily/ticket", { daily, language })
      .then(({ ok, data }) => (ok ? String(data.ticket) : null))
      .catch(() => null),
  );
}

/** Null means the run could not be ranked: no ticket, offline, or the server said no. */
export async function submitDaily(daily: number, language: Language, log: RunLog): Promise<DailyRank | null> {
  const ticket = await tickets.get(`${daily}:${language}`);
  if (!ticket) return null;
  try {
    const { ok, data } = await post("/api/daily/runs", { ticket, keys: log.keys, gaps: log.gaps });
    return ok ? (data as DailyRank) : null;
  } catch {
    return null;
  }
}

function forgetTickets(): void {
  tickets.clear();
  rankedTickets.clear();
  readyTickets.clear();
}

// a ticket lives two hours on the server; one that old is swapped before the run could outlast it
const RANKED_TICKET_MS = 90 * 60 * 1000;

/** Fetches a ticket for the setup unless a fresh one is on its way or waiting. */
export function prepareRankedTicket(setup: RankedSetup): Promise<RankedTicket | null> {
  const id = setupId(setup);
  const ready = readyTickets.get(id);
  if (ready && Date.now() - ready.issuedAt > RANKED_TICKET_MS) dropRankedTicket(id);
  const pending = rankedTickets.get(id);
  if (pending) return pending;
  const request = loaded
    .then(async () => {
      if (!account?.username) return null;
      const { ok, data } = await post("/api/runs/ticket", setup);
      if (!ok) return null;
      const ticket = { ticket: String(data.ticket), seed: Number(data.seed), issuedAt: Number(data.issuedAt), used: 0 };
      if (rankedTickets.get(id) === request) readyTickets.set(id, ticket);
      return ticket;
    })
    .catch(() => null);
  rankedTickets.set(id, request);
  // a failed request is asked again on the next test, not cached as a no
  void request.then((ticket) => {
    if (!ticket && rankedTickets.get(id) === request) rankedTickets.delete(id);
  });
  return request;
}

function dropRankedTicket(id: string): void {
  rankedTickets.delete(id);
  readyTickets.delete(id);
}

/** True when a valid ticket for this setup is already sitting in memory with attempts left. */
function hasReadyRankedTicket(id: string): boolean {
  const ready = readyTickets.get(id);
  return ready !== undefined && ready.used < RANKED_ATTEMPTS && Date.now() - ready.issuedAt <= RANKED_TICKET_MS;
}

/** Waits a moment for the ticket, so the first test after a change of setup can rank too. */
export async function awaitRankedTicket(setup: RankedSetup, ms: number): Promise<void> {
  const id = setupId(setup);
  if (hasReadyRankedTicket(id)) return;
  if (accountLoaded && !account?.username) return;
  await Promise.race([prepareRankedTicket(setup), new Promise((resolve) => setTimeout(resolve, ms))]);
}

/** The next set of ranked words for a test, or null when there is no ticket yet and the test is a practice one. */
export function takeRankedAttempt(setup: RankedSetup): RankedAttempt | null {
  const id = setupId(setup);
  const ready = readyTickets.get(id);
  if (!ready || ready.used >= RANKED_ATTEMPTS || Date.now() - ready.issuedAt > RANKED_TICKET_MS) {
    if (ready) dropRankedTicket(id);
    void prepareRankedTicket(setup);
    return null;
  }
  const attempt: RankedAttempt = { setup, ticket: ready.ticket, seed: ready.seed, attempt: ready.used++ };
  // when the last attempt on this ticket is handed out, fetch the next one in the background so Tab stays instant
  if (ready.used >= RANKED_ATTEMPTS) {
    dropRankedTicket(id);
    void prepareRankedTicket(setup);
  }
  return attempt;
}

async function fetchPercentile(setup: RankedSetup, wpm: number): Promise<Percentile | null> {
  try {
    const response = await fetch(
      `/api/percentile/${setup.mode}/${setup.length}/${setup.language}?wpm=${Math.max(0, Math.min(999, wpm)).toFixed(2)}`,
    );
    if (!response.ok) return null;
    const data = (await response.json()) as { topPercent: number | null; total: number };
    return data.topPercent === null ? null : { topPercent: data.topPercent, total: data.total };
  } catch {
    return null;
  }
}

/**
 * Ranks a run on its setup's board when it was typed on a ticket, otherwise only places it among
 * everyone's runs. Guests get the second. Null when the server can't be asked or knows too few runs.
 */
export async function rankRun(
  setup: RankedSetup,
  attempt: RankedAttempt | null,
  log: RunLog,
  wpm: number,
): Promise<RankedOutcome | null> {
  if (attempt) {
    // a ticket ranks one run, whatever the server says about it
    dropRankedTicket(setupId(setup));
    void prepareRankedTicket(setup);
    try {
      const { ok, data } = await post("/api/runs", {
        ticket: attempt.ticket,
        attempt: attempt.attempt,
        keys: log.keys,
        gaps: log.gaps,
      });
      if (ok && data.topPercent !== null) {
        return {
          topPercent: Number(data.topPercent),
          total: Number(data.total),
          personalBest: data.personalBest === true,
          boardRank: typeof data.boardRank === "number" ? data.boardRank : null,
        };
      }
      if (ok) return null;
    } catch {
      // offline: the percentile below fails the same way and says nothing
    }
  }
  const percentile = await fetchPercentile(setup, wpm);
  return percentile && { ...percentile, personalBest: false, boardRank: null };
}
