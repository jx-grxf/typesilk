import type { Account } from "./account";

// The friends button in the app's tools and in the subpages' bar: there once the account has a
// name, with the number of requests waiting in the accent, like the daily's dot before you typed it.

export function showFriendsButton(link: HTMLAnchorElement, account: Account | null, requests: number): void {
  link.hidden = !account?.username;
  let count = link.querySelector<HTMLElement>(".friends-count");
  if (!count) {
    count = document.createElement("span");
    count.className = "friends-count";
    count.setAttribute("aria-hidden", "true");
    link.append(count);
  }
  count.hidden = requests === 0;
  count.textContent = requests > 9 ? "9+" : String(requests);
  const waiting = requests === 1 ? "1 request waiting" : `${requests} requests waiting`;
  link.setAttribute("aria-label", requests > 0 ? `friends, ${waiting}` : "friends");
  link.title = requests > 0 ? `Friends: ${waiting}` : "Friends";
}
