import { cookie, randomToken, readCookie, sha256 } from "./http";

const DEVICE_COOKIE = "__Host-typesilk_device";
const DEVICE_SECONDS = 30 * 24 * 3600;
const DEVICE_ID = /^[A-Za-z0-9_-]{43}$/;

export type RaceDevice = { id: string; hash: string; fresh: boolean };

/** Guests have no account to time out, so a race join is tied to a random cookie. Only its hash is stored. */
export async function raceDevice(request: Request): Promise<RaceDevice> {
  const stored = readCookie(request, DEVICE_COOKIE);
  const id = stored && DEVICE_ID.test(stored) ? stored : randomToken();
  return { id, hash: await sha256(`device:${id}`), fresh: id !== stored };
}

export const deviceCookie = (device: RaceDevice): string => cookie(DEVICE_COOKIE, device.id, DEVICE_SECONDS);

export async function deviceTimedOut(db: D1Database, hash: string, now = Date.now()): Promise<boolean> {
  return (
    (await db.prepare("SELECT 1 FROM device_timeouts WHERE device_hash = ? AND until > ?").bind(hash, now).first()) !==
    null
  );
}
