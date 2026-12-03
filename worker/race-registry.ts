import type { RaceFinish, RacePhase } from "../src/race-protocol";

export type RoomPlayer = {
  id: string;
  name: string;
  ready: boolean;
  chars: number;
  finish: RaceFinish | null;
  left: boolean;
  /** Hash of the device cookie, so the admin page can time out a guest. */
  device: string | null;
  user: string | null;
};

export type RoomSnapshot = {
  code: string;
  phase: RacePhase;
  round: number;
  players: RoomPlayer[];
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
};

export type FlagReason = "unfinished" | "raw_wpm" | "rhythm" | "too_fast";

export type FinishFlag = {
  code: string;
  round: number;
  name: string;
  user: string | null;
  device: string | null;
  wpm: number;
  rawWpm: number;
  accuracy: number;
  durationMs: number;
  elapsedMs: number;
  reason: FlagReason;
};

const FLAG_DAYS = 30;

/** Writes can arrive out of order, so an older snapshot never overwrites a newer one. */
export async function publishRoom(db: D1Database, room: RoomSnapshot): Promise<void> {
  await db
    .prepare(
      `INSERT INTO race_rooms (code, phase, round, players, created_at, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (code) DO UPDATE SET phase = excluded.phase, round = excluded.round, players = excluded.players,
       updated_at = excluded.updated_at, expires_at = excluded.expires_at
     WHERE excluded.updated_at >= race_rooms.updated_at`,
    )
    .bind(
      room.code,
      room.phase,
      room.round,
      JSON.stringify(room.players),
      room.createdAt,
      room.updatedAt,
      room.expiresAt,
    )
    .run();
}

/** Also clears rows whose room went away without its alarm getting to drop them. */
export async function dropRoom(db: D1Database, code: string, now = Date.now()): Promise<void> {
  await db.prepare("DELETE FROM race_rooms WHERE code = ? OR expires_at < ?").bind(code, now).run();
}

export async function flagFinish(db: D1Database, flag: FinishFlag, now = Date.now()): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO race_flags (code, round, name, user_id, device_hash, wpm, raw_wpm, accuracy, duration_ms, elapsed_ms, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        flag.code,
        flag.round,
        flag.name,
        flag.user,
        flag.device,
        flag.wpm,
        flag.rawWpm,
        flag.accuracy,
        Math.round(flag.durationMs),
        Math.round(flag.elapsedMs),
        flag.reason,
        now,
      ),
    db.prepare("DELETE FROM race_flags WHERE created_at < ?").bind(now - FLAG_DAYS * 86_400_000),
  ]);
}
