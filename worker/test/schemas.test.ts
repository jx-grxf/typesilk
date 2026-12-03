import { describe, expect, it } from "vitest";
import { BACKSPACE, CLEAR_WORD } from "../../src/replay";
import {
  check,
  dailyFlagBody,
  dailyLog,
  kickBody,
  namesBody,
  parseBody,
  profileBody,
  raceLog,
  runBody,
  ticketBody,
  timeoutBody,
} from "../schemas";

const USER = "11111111-2222-4333-8444-555555555555";

async function errorOf(result: ReturnType<typeof check>): Promise<string | null> {
  return result.ok ? null : ((await result.response.json()) as { error: string }).error;
}

describe("schemas", () => {
  it("names the field that failed with its own code", async () => {
    expect(check(namesBody, { displayName: "Hans Huber" })).toMatchObject({
      ok: true,
      data: { displayName: "Hans Huber" },
    });
    expect(await errorOf(check(namesBody, {}))).toBe("bad_display_name");
    expect(await errorOf(check(namesBody, { displayName: "  " }))).toBe("bad_display_name");
  });

  it("lets a run body through with anything missing, so the ticket is judged first", () => {
    expect(check(runBody, {}).ok).toBe(true);
  });

  it("holds the daily log to one letter per key and finite gaps", () => {
    expect(check(dailyLog, { keys: ["a", CLEAR_WORD], gaps: [0, 12.5] }).ok).toBe(true);
    expect(check(dailyLog, { keys: ["ab"], gaps: [0] }).ok).toBe(false);
    expect(check(dailyLog, { keys: ["a"], gaps: [JSON.parse("1e999")] }).ok).toBe(false);
    expect(check(dailyLog, { keys: ["a"], gaps: [-1] }).ok).toBe(false);
    expect(check(dailyLog, { keys: ["a", "b"], gaps: [0] }).ok).toBe(false);
    expect(check(dailyLog, { keys: [], gaps: [] }).ok).toBe(false);
  });

  it("holds a race log to whole, bounded gaps and allows backspace", () => {
    expect(check(raceLog, { keys: ["ü", BACKSPACE, CLEAR_WORD], gaps: [0, 60_000, 5] }).ok).toBe(true);
    expect(check(raceLog, { keys: ["a"], gaps: [1.5] }).ok).toBe(false);
    expect(check(raceLog, { keys: ["a"], gaps: [60_001] }).ok).toBe(false);
    expect(check(raceLog, [["a"], [0]]).ok).toBe(false);
  });

  it("accepts only known languages and whole daily numbers for a ticket", () => {
    expect(check(ticketBody, { language: "german", daily: 12 }).ok).toBe(true);
    expect(check(ticketBody, { language: "__proto__", daily: 12 }).ok).toBe(false);
    expect(check(ticketBody, { language: "german", daily: 1.5 }).ok).toBe(false);
  });

  it("checks profile uploads", () => {
    expect(check(profileBody, { device: USER, epoch: 0, profile: {} }).ok).toBe(true);
    expect(check(profileBody, { device: "laptop", epoch: 0 }).ok).toBe(false);
  });

  it.each([
    [{ kind: "user", target: USER, hours: 24 }, true],
    [{ kind: "device", target: "a".repeat(64), hours: 0 }, true],
    [{ kind: "device", target: USER, hours: 1 }, false],
    [{ kind: "user", target: USER, hours: 2 }, false],
    [{ kind: "group", target: USER, hours: 1 }, false],
  ])("checks the timeout %j", (body, ok) => {
    expect(check(timeoutBody, body).ok).toBe(ok);
  });

  it("checks the other admin bodies", () => {
    expect(check(kickBody, { code: "ABCDEF", player: USER }).ok).toBe(true);
    expect(check(kickBody, { code: "abc", player: USER }).ok).toBe(false);
    expect(check(dailyFlagBody, { user: USER, daily: 3, language: "english", flagged: true }).ok).toBe(true);
    expect(check(dailyFlagBody, { user: USER, daily: -1, language: "english", flagged: true }).ok).toBe(false);
  });

  it("answers bad_request for a body that isn't a JSON object", async () => {
    const result = await parseBody(new Request("https://typesilk.com", { method: "POST", body: "[1]" }), ticketBody);
    expect(await errorOf(result)).toBe("bad_request");
  });
});
