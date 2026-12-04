import { avatarNode } from "../avatar";
import { raceButton } from "../friend-race";
import { friendsOnline, onLive, type SentInvite, sentInvite } from "../live";
import type { RoomState } from "../race-protocol";

// The friend half of /race: who is online to race right now, under the two ways to start, and in
// a room, what became of the invite that opened it.

/** Friends online with a race button each; it follows presence until the page is left. */
export function friendsOnlineView(report: (text: string) => void): HTMLElement {
  const section = document.createElement("section");
  section.className = "race-friends";
  const title = document.createElement("h2");
  title.textContent = "Friends online";
  const list = document.createElement("ul");
  list.className = "race-friend-list";
  const empty = document.createElement("p");
  empty.className = "race-note";
  empty.append("Nobody's online right now. ");
  const link = document.createElement("a");
  link.href = "/friends";
  link.textContent = "Your friends";
  empty.append(link);
  section.append(title, list, empty);

  const paint = (): void => {
    const online = friendsOnline();
    empty.hidden = online.length > 0;
    list.replaceChildren(
      ...online.map((friend) => {
        const row = document.createElement("li");
        const face = document.createElement("span");
        face.className = "race-friend-face";
        face.setAttribute("aria-hidden", "true");
        face.append(avatarNode(friend.username));
        const who = document.createElement("span");
        who.className = "race-friend-who";
        const name = document.createElement("b");
        name.textContent = friend.username;
        const status = document.createElement("small");
        status.textContent = friend.status;
        who.append(name, status);
        row.append(face, who, raceButton({ username: friend.username, displayName: null }, report));
        return row;
      }),
    );
  };
  onLive((change) => {
    if (change === "presence") paint();
  });
  paint();
  return section;
}

const WORDS: Record<SentInvite["state"], (name: string) => string> = {
  waiting: (name) => `Invite sent to ${name}. It stays open for two minutes.`,
  accepted: (name) => `${name} is on the way.`,
  declined: (name) => `${name} can't race right now.`,
  expired: (name) => `No answer from ${name}. Send the link, or invite someone else.`,
};

/** A line in the lobby about the invite that opened this room, or null when there wasn't one. */
export function inviteLine(room: RoomState): HTMLElement | null {
  const invite = sentInvite();
  if (!invite || invite.code !== room.code) return null;
  // once the friend is in, the player card says it all
  if (room.players.filter((player) => !player.left).length > 1) return null;
  const line = document.createElement("p");
  line.className = "race-invite-line";
  line.setAttribute("role", "status");
  line.textContent = WORDS[invite.state](invite.to);
  return line;
}
