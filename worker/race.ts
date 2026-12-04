import { CODE_ALPHABET, CODE_LENGTH, RACE_CODE } from "../src/race-protocol";
import { sessionAccount, timedOut } from "./auth";
import { type Env, fail, json } from "./http";
import { validDisplayName } from "./names";
import { deviceCookie, deviceTimedOut, raceDevice } from "./timeouts";

export { RaceRoom } from "./race-room";

// The HTTP side of races: opening a room, joining one over a WebSocket, and the admin's removal.
// The room itself, with its rules and the replay of each finish, is the Durable Object in race-room.ts.

export function newRaceCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  // 256 isn't a multiple of 31; the bias it leaves is a fraction of a percent and harmless for a room code
  return [...bytes].map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join("");
}

const roomOf = (env: Env, code: string): DurableObjectStub => env.RACE.get(env.RACE.idFromName(code));

/** POST /api/race: opens a room and returns its code. Timed-out accounts and devices can't open rooms either. */
export async function createRace(request: Request, env: Env): Promise<Response> {
  const device = await raceDevice(request);
  const user = env.TICKET_SECRET ? await sessionAccount(request, env) : null;
  if (timedOut(user?.timeout_until) || (await deviceTimedOut(env.DB, device.hash))) return fail("timed_out", 403);
  const code = await openRoom(env);
  if (!code) return fail("server_error", 500);
  return json({ code }, 200, device.fresh ? { "Set-Cookie": deviceCookie(device) } : {});
}

/** Claims a fresh room and returns its code, or null when three codes in a row were taken. */
export async function openRoom(env: Env): Promise<string | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = newRaceCode();
    const response = await roomOf(env, code).fetch("https://race/init", { method: "POST", body: code });
    if (response.ok) return code;
  }
  return null;
}

/**
 * GET /api/race/:code with a WebSocket upgrade. The name comes from the account, or else from ?name.
 * A timed-out account can't fall back to racing as a guest, and a timed-out device can't either.
 */
export async function joinRace(request: Request, env: Env, url: URL, code: string): Promise<Response> {
  if (!RACE_CODE.test(code)) return fail("not_found", 404);
  if (request.headers.get("Upgrade") !== "websocket") return fail("upgrade_required", 426);
  // a page elsewhere could open a socket with this visitor's cookies; only our own pages may
  if (request.headers.get("Origin") !== url.origin) return fail("forbidden", 403);
  const device = await raceDevice(request);
  const user = env.TICKET_SECRET ? await sessionAccount(request, env) : null;
  if (timedOut(user?.timeout_until) || (await deviceTimedOut(env.DB, device.hash))) return fail("timed_out", 403);
  const name = user?.display_name ?? user?.username ?? validDisplayName(url.searchParams.get("name"));
  if (!name) return fail("bad_name", 400);
  // display names can carry non-ASCII letters, which HTTP headers reject unless encoded
  const forward = new Request("https://race/join", {
    headers: {
      Upgrade: "websocket",
      "X-Race-Name": encodeURIComponent(name),
      "X-Race-Device": device.hash,
      "X-Race-User": user?.id ?? "",
      "X-Race-Username": user?.username ?? "",
    },
  });
  const response = await roomOf(env, code).fetch(forward);
  if (!device.fresh || response.status !== 101) return response;
  return new Response(null, {
    status: 101,
    webSocket: response.webSocket,
    headers: { "Set-Cookie": deviceCookie(device) },
  });
}

/** Admin only: removes a player from a live room, the same way the host can. */
export async function removeFromRace(env: Env, code: string, player: string): Promise<boolean> {
  const response = await roomOf(env, code).fetch("https://race/remove", { method: "POST", body: player });
  return response.ok;
}
