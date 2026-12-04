import { z } from "zod";
import { RACE_CODE } from "../src/race-protocol";
import { BACKSPACE, CLEAR_WORD } from "../src/replay";
import { LANGUAGES, type Language } from "../src/words";
import { fail, readJson } from "./http";
import { validDisplayName } from "./names";

// Every schema carries the error code its endpoint has always answered with. A request that fails
// validation gets that code and status, so the browser and the tests see the same answers as before.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DEVICE_HASH = /^[0-9a-f]{64}$/;
const RECORD_KEY = /^[a-z0-9:]{1,64}$/;

export const MAX_DAILY_KEYS = 8000;
export const MAX_RACE_KEYS = 8000;
export const MAX_RACE_GAP_MS = 60_000;

export const languageSchema = z.custom<Language>(
  (value) => typeof value === "string" && Object.hasOwn(LANGUAGES, value),
);
export const userIdSchema = z.string().regex(UUID);
export const deviceIdSchema = z.string().regex(UUID);
const integer = z.number().refine(Number.isInteger);

/** POST /api/me. The username rules depend on the account, so the handler checks those. */
export const namesBody = z.object({
  displayName: z
    .unknown()
    .optional()
    .transform((value, ctx) => {
      const name = validDisplayName(value);
      if (!name) ctx.addIssue({ code: "custom", message: "bad_display_name" });
      return name ?? "";
    }),
  username: z.unknown().optional(),
});

/** POST /api/me/public */
export const publicBody = z.object({ public: z.boolean() });

/** POST /api/me/presence */
export const presenceBody = z.object({ show: z.boolean() });

/** POST /api/friends/requests. The handler looks the name up, so the length cap is all this checks. */
export const usernameBody = z.object({ username: z.string().max(40) });

/** POST /api/daily/ticket. Whether the daily is today's depends on the clock, so the handler checks that. */
export const ticketBody = z.object({ language: languageSchema, daily: integer });

/** POST /api/daily/runs, first pass: the ticket is checked before the log, so a bad ticket answers bad_ticket. */
export const runBody = z.object({
  ticket: z.unknown().optional(),
  keys: z.unknown().optional(),
  gaps: z.unknown().optional(),
});

/** The daily's key log. A longer "key" would type several letters for the price of one and dodge the accuracy count. */
export const dailyLog = z
  .object({
    keys: z
      .array(z.string().refine((key) => key.length === 1 || key === CLEAR_WORD))
      .min(1)
      .max(MAX_DAILY_KEYS),
    gaps: z.array(z.number().nonnegative()),
  })
  .refine((log) => log.keys.length === log.gaps.length);

/** POST /api/runs/ticket. Which setups rank is the handler's call, so a wrong one answers not_ranked. */
export const rankedTicketBody = z.object({ mode: z.string(), length: integer, language: languageSchema });

/** POST /api/runs, first pass, for the same reason as the daily's. */
export const rankedRunBody = z.object({
  ticket: z.unknown().optional(),
  attempt: z.unknown().optional(),
  keys: z.unknown().optional(),
  gaps: z.unknown().optional(),
});

/** GET /api/percentile/...?wpm= */
export const percentileQuery = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,4})?$/)
  .transform(Number);

/** A race finish. Gaps are whole milliseconds and a single pause can't stretch past a minute. */
export const raceLog = z
  .object({
    keys: z
      .array(z.string().refine((key) => key === BACKSPACE || key === CLEAR_WORD || [...key].length === 1))
      .min(1)
      .max(MAX_RACE_KEYS),
    gaps: z.array(integer.pipe(z.number().min(0).max(MAX_RACE_GAP_MS))),
  })
  .refine((log) => log.keys.length === log.gaps.length);

/** POST /api/profile */
export const profileBody = z.object({ device: deviceIdSchema, epoch: integer, profile: z.unknown().optional() });

/** POST /api/admin/timeout. Zero hours lifts a timeout early. */
export const timeoutBody = z.intersection(
  z.object({ hours: z.union([z.literal(0), z.literal(1), z.literal(24)]) }),
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("user"), target: userIdSchema }),
    z.object({ kind: z.literal("device"), target: z.string().regex(DEVICE_HASH) }),
  ]),
);

/** POST /api/admin/kick */
export const kickBody = z.object({ code: z.string().regex(RACE_CODE), player: userIdSchema });

/** POST /api/admin/daily-flag */
export const dailyFlagBody = z.object({
  user: userIdSchema,
  daily: integer.pipe(z.number().min(0)),
  language: languageSchema,
  flagged: z.boolean(),
});

/** POST /api/admin/remove-best */
export const removeBestBody = z.object({ user: userIdSchema, key: z.string().regex(RECORD_KEY) });

const ERROR_CODE = /^[a-z_]+$/;

export type Parsed<T> = { ok: true; data: T } | { ok: false; response: Response };

/** Validates a value; a failure answers with the code of the first issue that names one, else `fallback`. */
export function check<T>(schema: z.ZodType<T>, value: unknown, fallback = "bad_request", status = 400): Parsed<T> {
  const result = schema.safeParse(value);
  if (result.success) return { ok: true, data: result.data };
  const named = result.error.issues.find((issue) => ERROR_CODE.test(issue.message));
  return { ok: false, response: fail(named?.message ?? fallback, status) };
}

/** Reads a JSON object body within `maxBytes` and validates it. Anything that isn't one is a bad_request. */
export async function parseBody<T>(request: Request, schema: z.ZodType<T>, maxBytes?: number): Promise<Parsed<T>> {
  const body = await readJson(request, maxBytes);
  if (!body) return { ok: false, response: fail("bad_request", 400) };
  return check(schema, body);
}
