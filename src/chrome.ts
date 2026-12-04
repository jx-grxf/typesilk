import { type Account, currentAccount, friendRequestCount, loadAccount } from "./account";
import { avatarNode } from "./avatar";
import { dailyNumber } from "./daily-number";
import { showFriendsButton } from "./friends-badge";
import { followPointer } from "./glass";
import { startLive } from "./live";
import { mountLiveNotice } from "./live-notice";

// Runtime half of the subpage chrome. The links come from site-nav.ts at build time; this fills
// the account slot so a signed-in visitor sees who they are on /daily, /race and /u/name.

/** The friends and account links, moved out of the nav's track to the end of the bar, where the app keeps its chip. */
function slot(): HTMLAnchorElement | null {
  const link = document.querySelector<HTMLAnchorElement>(".site-account");
  const friends = document.querySelector<HTMLAnchorElement>(".site-friends");
  const head = link?.closest(".page-head");
  if (friends && head && friends.parentElement !== head) head.append(friends);
  if (link && head && link.parentElement !== head) head.append(link);
  return link;
}

/** Shows the account's keyprint and name in the nav, or nothing when signed out. */
export function showAccount(account: Account | null): void {
  startLive(account);
  mountLiveNotice();
  const link = slot();
  if (!link) return;
  const friends = document.querySelector<HTMLAnchorElement>(".site-friends");
  if (friends) showFriendsButton(friends, account, friendRequestCount());
  const name = account?.displayName ?? account?.username;
  if (!account || !name) {
    link.hidden = true;
    link.replaceChildren();
    return;
  }
  const face = document.createElement("span");
  face.className = "site-face";
  face.append(avatarNode(account.username ?? account.id));
  const label = document.createElement("span");
  label.className = "site-name";
  label.textContent = name;
  link.replaceChildren(face, label);
  link.title = `Signed in as ${name}`;
  link.hidden = false;
}

/** Asks the server who is signed in and shows it. Pages that already loaded the account call showAccount instead. */
export async function loadChromeAccount(): Promise<void> {
  if (!slot()) return;
  if (await loadAccount()) showAccount(currentAccount());
}

// every subpage imports this file for its account chip, so the glass light starts here too
followPointer();

// the nav names today's daily the way the app's nav does; the unit tests load this file without a page
if (typeof document !== "undefined") {
  for (const link of document.querySelectorAll<HTMLAnchorElement>(".site-nav a[data-today]")) {
    link.textContent = `daily #${dailyNumber()}`;
  }
}
