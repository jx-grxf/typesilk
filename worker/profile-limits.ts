import { MAX_RAW_WPM } from "../src/activity";
import type { Profile } from "../src/profile";

export type RemovedBest = { record_key: string; wpm: number };

/**
 * Net speed can't beat raw speed, so anything over the raw limit was not typed by a person.
 * A best the admin removed stays removed at that speed and above, since the device that holds it
 * would otherwise send it again with its next sync.
 */
export function withinLimits(profile: Profile, removed: RemovedBest[] = []): Profile {
  const floor = new Map(removed.map((entry) => [entry.record_key, entry.wpm]));
  for (const [key, best] of Object.entries(profile.bests)) {
    const removedAt = floor.get(key);
    if (best.wpm > MAX_RAW_WPM || (removedAt !== undefined && best.wpm >= removedAt)) delete profile.bests[key];
  }
  profile.history = profile.history.filter((entry) => {
    const removedAt = floor.get(entry.key);
    return entry.wpm <= MAX_RAW_WPM && (removedAt === undefined || entry.wpm < removedAt);
  });
  for (const [key, daily] of Object.entries(profile.dailies)) {
    if (daily.wpm > MAX_RAW_WPM) delete profile.dailies[key];
  }
  for (const day of Object.values(profile.days)) day.best = Math.min(day.best, MAX_RAW_WPM);
  return profile;
}

export async function removedBests(db: D1Database, userId: string): Promise<RemovedBest[]> {
  const { results } = await db
    .prepare("SELECT record_key, wpm FROM removed_bests WHERE user_id = ?")
    .bind(userId)
    .all<RemovedBest>();
  return results;
}
