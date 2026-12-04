import { friendError } from "./friends-api";
import { inviteToRace } from "./live";

// The "race" button next to a friend who is online, on /friends and on /race. It opens a room,
// sends the invite and takes you into the room to wait.

const RACE_ERRORS: Record<string, (name: string) => string> = {
  not_online: (name) => `${name} just went offline.`,
  not_found: (name) => `${name} isn't a friend any more.`,
  timed_out: () => "Races are on a timeout for this device.",
};

export function raceButton(
  friend: { username: string; displayName: string | null },
  report: (text: string) => void,
): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.className = "btn small";
  node.textContent = "race";
  const name = friend.displayName ?? friend.username;
  node.setAttribute("aria-label", `race ${name}`);
  node.addEventListener("click", async () => {
    node.disabled = true;
    node.textContent = "opening…";
    const result = await inviteToRace(friend.username);
    if (result.ok) {
      location.assign(`/race/${result.data.code}`);
      return;
    }
    node.disabled = false;
    node.textContent = "race";
    const reason = RACE_ERRORS[result.error];
    report(reason ? reason(name) : friendError(result.error));
  });
  return node;
}
