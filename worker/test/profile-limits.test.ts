import { beforeEach, describe, expect, it } from "vitest";
import { MAX_RAW_WPM } from "../../src/activity";
import { emptyProfile } from "../../src/profile";
import worker from "../index";
import { withinLimits } from "../profile-limits";
import { type Harness, harness, OTHER_ID, request } from "./harness";

const PHONE = "11111111-1111-4111-8111-111111111111";
const LAPTOP = "22222222-2222-4222-8222-222222222222";
const best = (wpm: number) => ({ wpm, accuracy: 98, series: [] });

let h: Harness;

beforeEach(async () => {
  h = await harness();
  h.sqlite.prepare("UPDATE users SET public_profile = 1 WHERE id = ?").run(OTHER_ID);
});

const sync = (device: string, profile: unknown) =>
  worker.fetch(
    request("/api/profile", {
      method: "POST",
      token: "other-token",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device, epoch: 0, profile }),
    }),
    h.env,
  );

const stored = (device: string) =>
  JSON.parse(
    (h.sqlite.prepare("SELECT data FROM profile_shares WHERE device = ?").get(device) as { data: string }).data,
  ) as {
    bests: Record<string, unknown>;
    history: { wpm: number }[];
    dailies: Record<string, unknown>;
    days: Record<string, { best: number }>;
  };

describe("profile sync", () => {
  it("drops bests, history, dailies and day bests over the speed limit before storing", async () => {
    const response = await sync(PHONE, {
      tests: 3,
      bests: { "time:30:english": best(MAX_RAW_WPM + 1), "time:15:english": best(MAX_RAW_WPM) },
      history: [
        { key: "time:30:english", wpm: 400 },
        { key: "time:15:english", wpm: 120 },
      ],
      dailies: { "100:english": { wpm: 300, accuracy: 99 }, "101:english": { wpm: 110, accuracy: 99 } },
      days: { "2026-12-01": { words: 50, runs: 2, ms: 60_000, best: 900 } },
    });
    expect(response.status).toBe(200);
    const share = stored(PHONE);
    expect(Object.keys(share.bests)).toEqual(["time:15:english"]);
    expect(share.history.map((entry) => entry.wpm)).toEqual([120]);
    expect(Object.keys(share.dailies)).toEqual(["101:english"]);
    expect(share.days["2026-12-01"]!.best).toBe(MAX_RAW_WPM);
  });

  it("holds shares stored before the limit to it when another device reads them", async () => {
    h.sqlite
      .prepare("INSERT INTO profile_shares (user_id, device, data, updated_at) VALUES (?, ?, ?, 1)")
      .run(OTHER_ID, LAPTOP, JSON.stringify({ bests: { "time:30:english": best(320), "time:60:english": best(150) } }));
    const response = await worker.fetch(request(`/api/profile?device=${PHONE}`, { token: "other-token" }), h.env);
    const body = (await response.json()) as { profile: { bests: Record<string, { wpm: number }> } };
    expect(Object.keys(body.profile.bests)).toEqual(["time:60:english"]);
  });

  it("never serves an old over-the-limit best on the public profile", async () => {
    h.sqlite.prepare("INSERT INTO profile_shares (user_id, device, data, updated_at) VALUES (?, ?, ?, 1)").run(
      OTHER_ID,
      LAPTOP,
      JSON.stringify({
        bests: { "time:30:english": best(320), "time:60:english": best(150) },
        history: [{ key: "time:30:english", wpm: 320 }],
      }),
    );
    const body = (await (await worker.fetch(request("/api/u/someone"), h.env)).json()) as {
      bests: Record<string, unknown>;
      recent: number[];
    };
    expect(Object.keys(body.bests)).toEqual(["time:60:english"]);
    expect(body.recent).toEqual([]);
  });
});

describe("withinLimits", () => {
  it("keeps everything at or under the limit", () => {
    const profile = emptyProfile();
    profile.bests["time:30:english"] = best(MAX_RAW_WPM);
    profile.history = [{ key: "time:30:english", wpm: MAX_RAW_WPM }];
    expect(withinLimits(structuredClone(profile))).toEqual(profile);
  });

  it("hides a removed best at its speed and above, and only for that setup", () => {
    const profile = emptyProfile();
    profile.bests = { "time:30:english": best(200), "time:60:english": best(200) };
    profile.history = [
      { key: "time:30:english", wpm: 200 },
      { key: "time:30:english", wpm: 150 },
      { key: "time:60:english", wpm: 200 },
    ];
    const limited = withinLimits(profile, [{ record_key: "time:30:english", wpm: 180 }]);
    expect(Object.keys(limited.bests)).toEqual(["time:60:english"]);
    expect(limited.history).toEqual([
      { key: "time:30:english", wpm: 150 },
      { key: "time:60:english", wpm: 200 },
    ]);
  });
});
