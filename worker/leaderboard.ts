import { implausibleReason } from "../src/activity";
import { consistency, rollingWpm } from "../src/engine";
import {
  isRankedSetup,
  MIN_PERCENTILE_RUNS,
  RANKED_ATTEMPTS,
  type RankedMode,
  type RankedSetup,
  rankedWords,
  setupRecordKey,
  topPercent,
} from "../src/ranked";
import { replay } from "../src/replay";
import type { Language } from "../src/words";
import { currentUser, type SessionUser } from "./auth";
import { type Env, fail, json, sha256 } from "./http";
import { check, dailyLog, parseBody, percentileQuery, rankedRunBody, rankedTicketBody } from "./schemas";
import { signTicket, verifyTicket } from "./ticket";

type RankedTicket = {
  kind: "ranked";
  user: string;
  mode: RankedMode;
  length: number;
  language: Language;
  seed: number;
  issuedAt: number;
};

const TICKET_MS = 2 * 3600 * 1000;
const CLOCK_TOLERANCE_MS = 5000;
const BOARD_SIZE = 100;
const BOARD_CACHE_SECONDS = 30;
const PERCENTILE_CACHE_SECONDS = 60;

// its own key, so a daily ticket can never pass as a ranked one or the other way round
const rankedSecret = (env: Env): string => `${env.TICKET_SECRET!}:ranked`;

const edgeCache = (): Cache | undefined => (typeof caches === "undefined" ? undefined : caches.default);

export const parseSetup = (mode: string, length: string, language: string): RankedSetup | null =>
  isRankedSetup(mode, Number(length), language)
    ? { mode: mode as RankedMode, length: Number(length), language: language as Language }
    : null;

const boardPath = (setup: RankedSetup): string => `/api/leaderboard/${setup.mode}/${setup.length}/${setup.language}`;
const histogramPath = (setup: RankedSetup): string =>
  `/api/percentile/${setup.mode}/${setup.length}/${setup.language}/histogram`;

/** Who counts on the boards and in the numbers: no banned accounts, and none sitting out a timeout. */
const VISIBLE = "users.banned_at IS NULL AND (users.timeout_until IS NULL OR users.timeout_until <= ?)";

/** POST /api/runs/ticket with { mode, length, language }: the seed the browser builds its words from. */
export async function issueRankedTicket(request: Request, env: Env, user: SessionUser): Promise<Response> {
  if (!user.username) return fail("username_required", 409);
  const parsed = await parseBody(request, rankedTicketBody);
  if (!parsed.ok) return parsed.response;
  const { mode, length, language } = parsed.data;
  if (!isRankedSetup(mode, length, language)) return fail("not_ranked", 400);
  const ticket: RankedTicket = {
    kind: "ranked",
    user: user.id,
    mode: mode as RankedMode,
    length,
    language,
    seed: crypto.getRandomValues(new Uint32Array(1))[0]!,
    issuedAt: Date.now(),
  };
  return json({ ticket: await signTicket(ticket, rankedSecret(env)), seed: ticket.seed, issuedAt: ticket.issuedAt });
}

async function runPosition(
  env: Env,
  setup: RankedSetup,
  wpm: number,
  now: number,
): Promise<{ rank: number; total: number }> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS total, COALESCE(SUM(ranked_runs.wpm > ?), 0) AS ahead
     FROM ranked_runs JOIN users ON users.id = ranked_runs.user_id
     WHERE ranked_runs.mode = ? AND ranked_runs.length = ? AND ranked_runs.language = ? AND ${VISIBLE}`,
  )
    .bind(wpm, setup.mode, setup.length, setup.language, now)
    .first<{ total: number; ahead: number }>();
  return { rank: (row?.ahead ?? 0) + 1, total: row?.total ?? 0 };
}

async function boardRank(env: Env, setup: RankedSetup, wpm: number, now: number): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS ahead FROM setup_bests JOIN users ON users.id = setup_bests.user_id
     WHERE setup_bests.mode = ? AND setup_bests.length = ? AND setup_bests.language = ? AND setup_bests.wpm > ?
       AND users.username IS NOT NULL AND ${VISIBLE}`,
  )
    .bind(setup.mode, setup.length, setup.language, wpm, now)
    .first<{ ahead: number }>();
  return (row?.ahead ?? 0) + 1;
}

/** POST /api/runs with { ticket, attempt, keys, gaps }: replays the run and ranks it if it holds up. */
export async function submitRankedRun(request: Request, env: Env, user: SessionUser): Promise<Response> {
  const parsed = await parseBody(request, rankedRunBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;
  const ticket = await verifyTicket<RankedTicket>(body.ticket, rankedSecret(env));
  const now = Date.now();
  if (
    ticket?.kind !== "ranked" ||
    ticket.user !== user.id ||
    !isRankedSetup(ticket.mode, ticket.length, ticket.language) ||
    !Number.isInteger(ticket.seed) ||
    !Number.isInteger(ticket.issuedAt) ||
    now - ticket.issuedAt > TICKET_MS ||
    !Number.isInteger(body.attempt) ||
    (body.attempt as number) < 0 ||
    (body.attempt as number) >= RANKED_ATTEMPTS
  ) {
    return fail("bad_ticket", 400);
  }
  const checked = check(dailyLog, { keys: body.keys, gaps: body.gaps }, "bad_log");
  if (!checked.ok) return checked.response;
  const log = checked.data;
  const setup: RankedSetup = { mode: ticket.mode, length: ticket.length, language: ticket.language };

  const limitMs = setup.mode === "time" ? setup.length * 1000 : undefined;
  const result = replay(rankedWords(setup, ticket.seed, body.attempt as number), log, limitMs);
  if (!result.finished) return fail("not_finished", 422);
  if (now - ticket.issuedAt + CLOCK_TOLERANCE_MS < result.durationMs) return fail("bad_ticket", 400);
  if (implausibleReason(log.gaps.slice(1), result.rawWpm)) return fail("implausible", 422);

  const run = await env.DB.prepare(
    `INSERT INTO ranked_runs (user_id, mode, length, language, wpm, raw_wpm, accuracy, consistency, chars, duration_ms, ticket_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (ticket_hash) DO NOTHING RETURNING id`,
  )
    .bind(
      user.id,
      setup.mode,
      setup.length,
      setup.language,
      result.wpm,
      result.rawWpm,
      result.accuracy,
      consistency(rollingWpm(result.samples)),
      Math.round((result.wpm * 5 * result.durationMs) / 60000),
      Math.round(result.durationMs),
      await sha256(String(body.ticket)),
      now,
    )
    .first<{ id: number }>();
  if (!run) return fail("ticket_used", 409);

  // a best the admin removed stays removed: a run at that speed or above counts, but never tops the board
  const removed = await env.DB.prepare("SELECT 1 FROM removed_bests WHERE user_id = ? AND record_key = ? AND wpm <= ?")
    .bind(user.id, setupRecordKey(setup), result.wpm)
    .first();
  let personalBest = false;
  if (!removed) {
    const best = await env.DB.prepare(
      `INSERT INTO setup_bests (user_id, mode, length, language, run_id, wpm, raw_wpm, accuracy, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, mode, length, language) DO UPDATE SET
         run_id = excluded.run_id, wpm = excluded.wpm, raw_wpm = excluded.raw_wpm,
         accuracy = excluded.accuracy, created_at = excluded.created_at
       WHERE excluded.wpm > setup_bests.wpm`,
    )
      .bind(user.id, setup.mode, setup.length, setup.language, run.id, result.wpm, result.rawWpm, result.accuracy, now)
      .run();
    personalBest = best.meta.changes > 0;
  }
  const position = await runPosition(env, setup, result.wpm, now);
  return json({
    accepted: true,
    wpm: result.wpm,
    rawWpm: result.rawWpm,
    accuracy: result.accuracy,
    ...position,
    topPercent: position.total >= MIN_PERCENTILE_RUNS ? topPercent(position.rank, position.total) : null,
    personalBest,
    boardRank: personalBest ? await boardRank(env, setup, result.wpm, now) : null,
  });
}

type BoardEntry = {
  rank: number;
  username: string;
  displayName: string;
  wpm: number;
  rawWpm: number;
  accuracy: number;
  createdAt: number;
};
type PublicBoard = { total: number; entries: BoardEntry[] };

type BoardRow = {
  username: string;
  display_name: string | null;
  wpm: number;
  raw_wpm: number;
  accuracy: number;
  created_at: number;
};

const BOARD_WHERE = `setup_bests.mode = ? AND setup_bests.length = ? AND setup_bests.language = ?
  AND users.username IS NOT NULL AND ${VISIBLE}
  AND NOT EXISTS (SELECT 1 FROM removed_bests WHERE removed_bests.user_id = setup_bests.user_id
    AND removed_bests.record_key = ? AND removed_bests.wpm <= setup_bests.wpm)`;

async function loadBoard(env: Env, setup: RankedSetup, now: number): Promise<PublicBoard> {
  const args = [setup.mode, setup.length, setup.language, now, setupRecordKey(setup)];
  const [list, count] = await env.DB.batch([
    env.DB.prepare(
      `SELECT users.username, users.display_name, setup_bests.wpm, setup_bests.raw_wpm, setup_bests.accuracy, setup_bests.created_at
       FROM setup_bests JOIN users ON users.id = setup_bests.user_id
       WHERE ${BOARD_WHERE}
       ORDER BY setup_bests.wpm DESC, setup_bests.accuracy DESC, setup_bests.created_at ASC
       LIMIT ?`,
    ).bind(...args, BOARD_SIZE),
    env.DB.prepare(
      `SELECT COUNT(*) AS total FROM setup_bests JOIN users ON users.id = setup_bests.user_id WHERE ${BOARD_WHERE}`,
    ).bind(...args),
  ]);
  return {
    total: (count!.results[0] as { total: number } | undefined)?.total ?? 0,
    entries: (list!.results as BoardRow[]).map((row, index) => ({
      rank: index + 1,
      username: row.username,
      displayName: row.display_name ?? row.username,
      wpm: row.wpm,
      rawWpm: row.raw_wpm,
      accuracy: row.accuracy,
      createdAt: row.created_at,
    })),
  };
}

/** Keeps one D1 read per setup and half a minute for everyone; `load` runs on a miss. */
async function cached<T>(request: Request, path: string, seconds: number, load: () => Promise<T>): Promise<T> {
  const cache = edgeCache();
  const key = new Request(new URL(path, request.url));
  const hit = await cache?.match(key);
  if (hit) return (await hit.json()) as T;
  const value = await load();
  await cache?.put(
    key,
    new Response(JSON.stringify(value), { headers: { "Cache-Control": `public, max-age=${seconds}` } }),
  );
  return value;
}

/** Drops a setup's cached board and percentile, so an admin's change shows at once. */
export async function forgetSetup(request: Request, setup: RankedSetup): Promise<void> {
  const cache = edgeCache();
  if (!cache) return;
  await Promise.all([
    cache.delete(new Request(new URL(boardPath(setup), request.url))),
    cache.delete(new Request(new URL(histogramPath(setup), request.url))),
  ]);
}

/** GET /api/leaderboard/:mode/:length/:language: the fastest verified run per account, all time. */
export async function readLeaderboard(request: Request, env: Env, setup: RankedSetup): Promise<Response> {
  const now = Date.now();
  const board = await cached(request, boardPath(setup), BOARD_CACHE_SECONDS, () => loadBoard(env, setup, now));
  const user = await currentUser(request, env);
  let you: { rank: number; wpm: number; accuracy: number } | null = null;
  if (user?.username) {
    const mine = await env.DB.prepare(
      `SELECT setup_bests.wpm, setup_bests.accuracy FROM setup_bests JOIN users ON users.id = setup_bests.user_id
       WHERE setup_bests.user_id = ? AND ${BOARD_WHERE}`,
    )
      .bind(user.id, setup.mode, setup.length, setup.language, now, setupRecordKey(setup))
      .first<{ wpm: number; accuracy: number }>();
    if (mine) you = { ...mine, rank: await boardRank(env, setup, mine.wpm, now) };
  }
  return json({ ...setup, total: board.total, you, entries: board.entries });
}

/** Runs per whole wpm, so any speed's percentile is a sum over a few hundred rows at most. */
type Histogram = [wpm: number, runs: number][];

async function loadHistogram(env: Env, setup: RankedSetup, now: number): Promise<Histogram> {
  const { results } = await env.DB.prepare(
    `SELECT CAST(ranked_runs.wpm AS INTEGER) AS speed, COUNT(*) AS runs
     FROM ranked_runs JOIN users ON users.id = ranked_runs.user_id
     WHERE ranked_runs.mode = ? AND ranked_runs.length = ? AND ranked_runs.language = ? AND ${VISIBLE}
     GROUP BY speed`,
  )
    .bind(setup.mode, setup.length, setup.language, now)
    .all<{ speed: number; runs: number }>();
  return results.map((row) => [row.speed, row.runs]);
}

/** Where `wpm` lands among the runs: runs in a faster whole-wpm step are ahead, the run itself joins the count. */
export function percentileOf(histogram: Histogram, wpm: number): { rank: number; total: number; topPercent: number } {
  const step = Math.floor(wpm);
  let total = 0;
  let ahead = 0;
  for (const [speed, runs] of histogram) {
    total += runs;
    if (speed > step) ahead += runs;
  }
  return { rank: ahead + 1, total, topPercent: topPercent(ahead + 1, total + 1) };
}

/** GET /api/percentile/:mode/:length/:language?wpm=: open to guests, since it only compares a number. */
export async function readPercentile(request: Request, env: Env, setup: RankedSetup, url: URL): Promise<Response> {
  const wpm = percentileQuery.safeParse(url.searchParams.get("wpm"));
  if (!wpm.success) return fail("bad_request", 400);
  const histogram = await cached(request, histogramPath(setup), PERCENTILE_CACHE_SECONDS, () =>
    loadHistogram(env, setup, Date.now()),
  );
  const position = percentileOf(histogram, wpm.data);
  return json({
    ...position,
    topPercent: position.total >= MIN_PERCENTILE_RUNS ? position.topPercent : null,
  });
}
