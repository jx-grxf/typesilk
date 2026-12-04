import { type Account, currentAccount, loadAccount } from "./account";
import { avatarNode } from "./avatar";
import { showAccount } from "./chrome";
import { raceButton } from "./friend-race";
import {
  acceptInvite,
  answerFriend,
  askFriend,
  friendError,
  inviteOwner,
  loadFriends,
  newInviteCode,
  rememberInvite,
  removeFriend,
  withdrawFriend,
} from "./friends-api";
import { showFriendsButton } from "./friends-badge";
import { FRIEND_CODE, type Friend, type FriendRequest, type FriendsView } from "./friends-data";
import { friendStatus, liveRequests, onLive } from "./live";

const root = document.getElementById("friends")!;
const status = document.getElementById("friends-status")!;
const FLAME =
  '<svg viewBox="0 0 16 20" aria-hidden="true"><path d="M8 1c.6 3.2 3.4 4.9 4.9 7.8 1.6 3.2.4 7.9-4.9 9.7-5.3-1.8-6.5-6.5-4.9-9.7.7 1.6 1.8 2.4 2.9 2.6C5.2 8.4 6.3 4.2 8 1z"/></svg>';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(label: string, onClick: (node: HTMLButtonElement) => void, className = "btn"): HTMLButtonElement {
  const node = el("button", className, label);
  node.type = "button";
  node.addEventListener("click", () => onClick(node));
  return node;
}

/** A button that asks once more before it does something that can't be taken back. */
function confirmButton(label: string, ask: string, run: (node: HTMLButtonElement) => void): HTMLButtonElement {
  let armed = 0;
  const disarm = (node: HTMLButtonElement): void => {
    armed = 0;
    node.textContent = label;
    node.classList.remove("danger");
  };
  return button(
    label,
    (node) => {
      if (armed) {
        clearTimeout(armed);
        disarm(node);
        run(node);
        return;
      }
      node.textContent = ask;
      node.classList.add("danger");
      armed = window.setTimeout(() => disarm(node), 3000);
    },
    "btn small",
  );
}

function face(username: string): HTMLElement {
  const node = el("span", "friend-face");
  node.setAttribute("aria-hidden", "true");
  node.append(avatarNode(username));
  return node;
}

const nameOf = (person: { username: string; displayName: string | null }): string =>
  person.displayName ?? person.username;

function say(text: string): void {
  status.textContent = text;
}

function codeFromPath(): string | null {
  const code = location.pathname.split("/")[2]?.toUpperCase() ?? "";
  return FRIEND_CODE.test(code) ? code : null;
}

/** Name and a line under it. Only friends link to their profile: a stranger's private one would be a 404. */
function who(
  person: { username: string; displayName: string | null },
  meta: string | (HTMLElement | string)[],
  linked = false,
): HTMLElement {
  const box = el("span", "friend-who");
  const link = el(linked ? "a" : "b", "", nameOf(person));
  if (link instanceof HTMLAnchorElement) link.href = `/u/${person.username}`;
  const small = el("small");
  if (typeof meta === "string") small.textContent = meta;
  else small.append(...meta);
  box.append(link, small);
  return box;
}

function friendMeta(friend: Friend): (HTMLElement | string)[] {
  const parts: (HTMLElement | string)[] = [];
  if (friend.card) parts.push(`level ${friend.card.level}`);
  if (friend.streak > 0) {
    const streak = el("span", "friend-streak");
    streak.innerHTML = FLAME;
    streak.append(` ${friend.streak} ${friend.streak === 1 ? "day" : "days"} together`);
    parts.push(streak);
  }
  if (friend.wins + friend.losses > 0) parts.push(`${friend.wins}–${friend.losses} in races`);
  if (parts.length === 0) parts.push(friend.username);
  return parts.flatMap((part, i) => (i === 0 ? [part] : [" · ", part]));
}

/** The status word, the lit ring and the race button follow the friend's presence without a reload. */
function paintPresence(row: HTMLElement, friend: Friend): void {
  const status = friendStatus(friend.username);
  row.classList.toggle("online", status !== null);
  const word = row.querySelector<HTMLElement>(".friend-status");
  if (word) {
    word.hidden = status === null;
    word.textContent = status ?? "";
  }
  const actions = row.querySelector<HTMLElement>(".friend-actions");
  const race = actions?.querySelector(".friend-race");
  if (status && !race) {
    const button = raceButton(friend, say);
    button.classList.add("friend-race");
    actions?.prepend(button);
  }
  if (!status && race) race.remove();
}

function friendRow(friend: Friend): HTMLLIElement {
  const row = el("li");
  row.dataset.username = friend.username;
  const actions = el("span", "friend-actions");
  actions.append(
    confirmButton("remove", "really? your link changes too", async (node) => {
      node.disabled = true;
      const result = await removeFriend(friend.username);
      if (!result.ok) {
        node.disabled = false;
        say(friendError(result.error));
        return;
      }
      say(`${nameOf(friend)} is no longer a friend. Your link is new, so the old one won't bring them back.`);
      await refresh();
    }),
  );
  row.append(face(friend.username), who(friend, [el("span", "friend-status"), ...friendMeta(friend)], true), actions);
  paintPresence(row, friend);
  return row;
}

function requestRow(request: FriendRequest): HTMLLIElement {
  const row = el("li");
  const actions = el("span", "friend-actions");
  const answer = async (accept: boolean): Promise<void> => {
    for (const node of actions.querySelectorAll("button")) node.disabled = true;
    const result = await answerFriend(request.username, accept);
    if (!result.ok) {
      say(friendError(result.error));
      for (const node of actions.querySelectorAll("button")) node.disabled = false;
      return;
    }
    say(accept ? `You and ${nameOf(request)} are friends now.` : `Declined ${nameOf(request)}.`);
    await refresh();
  };
  actions.append(
    button("accept", () => void answer(true), "btn small"),
    button("decline", () => void answer(false), "btn small"),
  );
  row.append(face(request.username), who(request, "wants to be friends"), actions);
  return row;
}

function sentRow(request: FriendRequest): HTMLLIElement {
  const row = el("li");
  const actions = el("span", "friend-actions");
  actions.append(
    button(
      "take back",
      async (node) => {
        node.disabled = true;
        const result = await withdrawFriend(request.username);
        if (!result.ok) {
          node.disabled = false;
          say(friendError(result.error));
          return;
        }
        say(`Took back the request to ${nameOf(request)}.`);
        await refresh();
      },
      "btn small",
    ),
  );
  row.append(face(request.username), who(request, "hasn't answered yet"), actions);
  return row;
}

function section(title: string, count: number | null, ...children: HTMLElement[]): HTMLElement {
  const box = el("section", "friends-section");
  const head = el("h2", "", title);
  if (count !== null) head.append(" ", el("small", "", String(count)));
  box.append(head, ...children);
  return box;
}

function addSection(view: FriendsView): HTMLElement {
  const form = el("form", "friends-add");
  const input = el("input");
  input.name = "username";
  input.placeholder = "their username";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("autocapitalize", "none");
  input.setAttribute("aria-label", "Username");
  input.maxLength = 20;
  const send = el("button", "btn", "Send request");
  send.type = "submit";
  const error = el("p", "friends-add-error");
  error.setAttribute("role", "alert");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = input.value.trim().replace(/^@/, "");
    if (!name) return;
    send.disabled = true;
    error.textContent = "";
    const result = await askFriend(name);
    send.disabled = false;
    if (!result.ok) {
      error.textContent = friendError(result.error);
      return;
    }
    input.value = "";
    const view = await refresh();
    const person = view && [...view.friends, ...view.outgoing].find((p) => p.username === name.toLowerCase());
    const shown = person ? nameOf(person) : name;
    say(result.data.status === "friends" ? `You and ${shown} are friends now.` : `Request sent to ${shown}.`);
  });
  form.append(input, send);

  const url = `${location.origin}/friends/${view.code}`;
  const link = el("div", "friends-link");
  const code = el("code", "", url.replace(/^https?:\/\//, ""));
  const copy = button(
    "copy",
    async (node) => {
      try {
        await navigator.clipboard.writeText(url);
        node.textContent = "copied";
      } catch {
        getSelection()?.selectAllChildren(code);
        node.textContent = "selected";
      }
      setTimeout(() => {
        node.textContent = "copy";
      }, 1600);
    },
    "btn small friends-copy",
  );
  const renew = confirmButton("new link", "old one stops working?", async (node) => {
    node.disabled = true;
    const result = await newInviteCode();
    node.disabled = false;
    if (!result.ok) {
      say(friendError(result.error));
      return;
    }
    say("Your old link no longer works.");
    await refresh();
  });
  const tools = el("span", "friend-actions");
  tools.append(copy, renew);
  link.append(el("p", "", "Or send your link, which makes friends in one click:"), code, tools);
  return section("Add a friend", null, form, error, link);
}

let shown: FriendsView | null = null;

function render(view: FriendsView): void {
  shown = view;
  // a list that changes underneath keeps what was being typed into the add field
  const typing = root.querySelector<HTMLInputElement>("input");
  const draft = typing?.value ?? "";
  const focused = typing !== null && document.activeElement === typing;
  const parts: HTMLElement[] = [];
  if (view.incoming.length > 0) {
    const list = el("ul", "friend-list");
    list.append(...view.incoming.map(requestRow));
    parts.push(section("Requests", view.incoming.length, list));
  }
  parts.push(addSection(view));
  const friends = el("ul", "friend-list");
  friends.append(...view.friends.map(friendRow));
  parts.push(
    view.friends.length > 0
      ? section("Your friends", view.friends.length, friends)
      : section("Your friends", null, el("p", "friends-note", "Nobody yet. Send your link or ask by username.")),
  );
  if (view.outgoing.length > 0) {
    const list = el("ul", "friend-list");
    list.append(...view.outgoing.map(sentRow));
    parts.push(section("Sent", view.outgoing.length, list));
  }
  root.replaceChildren(...parts);
  const input = root.querySelector<HTMLInputElement>("input");
  if (input && draft) input.value = draft;
  if (input && focused) input.focus();
  const badge = document.querySelector<HTMLAnchorElement>(".site-friends");
  if (badge) showFriendsButton(badge, currentAccount(), view.incoming.length);
}

async function refresh(): Promise<FriendsView | null> {
  const result = await loadFriends();
  if (!result.ok) {
    say(friendError(result.error));
    return null;
  }
  render(result.data);
  return result.data;
}

/** The top of an invite link: who sent it and, signed in, the button that makes you friends. */
async function showInvite(code: string, user: Account | null, view: FriendsView | null): Promise<boolean> {
  const owner = await inviteOwner(code);
  if (!owner.ok) {
    say(owner.error === "not_found" ? "This link doesn't work anymore. Ask for a new one." : friendError(owner.error));
    return false;
  }
  const person = owner.data;
  const box = el("div", "friends-invite");
  const text = el("div", "friends-invite-text");
  text.append(
    el("b", "", nameOf(person)),
    el("span", "friends-note", person.level ? `level ${person.level} · invited you` : "invited you"),
  );
  box.append(face(person.username), text);
  if (user?.username && person.username === user.username.toLowerCase()) {
    say("This is your own link. Send it to someone you want to add.");
    return false;
  }
  if (view?.friends.some((friend) => friend.username === person.username)) {
    history.replaceState(null, "", "/friends");
    text.lastElementChild!.textContent = "You're already friends.";
    const profile = el("a", "btn", "See profile");
    profile.href = `/u/${person.username}`;
    box.append(profile);
    root.before(box);
    say("");
    return true;
  }
  if (!user?.username) {
    rememberInvite(code);
    const signin = el("a", "btn primary", user ? "Pick a username" : "Sign in to add");
    signin.href = user ? "/" : "/?signin=friends";
    box.append(signin);
    root.prepend(box);
    say("");
    return true;
  }
  const add = button(
    `Add ${nameOf(person)}`,
    async (node) => {
      node.disabled = true;
      const result = await acceptInvite(code);
      if (!result.ok) {
        node.disabled = false;
        say(friendError(result.error));
        return;
      }
      history.replaceState(null, "", "/friends");
      box.remove();
      say(`You and ${nameOf(person)} are friends now.`);
      await refresh();
    },
    "btn primary",
  );
  box.append(add);
  root.before(box);
  say("");
  return true;
}

async function boot(): Promise<void> {
  const reached = await loadAccount();
  const user = currentAccount();
  showAccount(user);
  if (!reached) {
    say(friendError("offline"));
    return;
  }
  const code = codeFromPath();
  const loaded = user?.username ? await loadFriends() : null;
  const view = loaded?.ok ? loaded.data : null;
  if (code && (await showInvite(code, user, view)) && !user?.username) return;
  if (!user) {
    say("");
    const signin = el("a", "btn primary", "Sign in");
    signin.href = "/?signin=friends";
    const box = el("section", "friends-section friends-signin");
    box.append(
      el("p", "friends-note", "Friends need an account, so you can find each other by name. Typing never does."),
      signin,
    );
    root.replaceChildren(box);
    return;
  }
  if (!user.username) {
    say("Pick a username first, so friends can find you.");
    return;
  }
  if (!view) {
    say(friendError(loaded && !loaded.ok ? loaded.error : "offline"));
    return;
  }
  if (!code) say("");
  render(view);
}

onLive((change) => {
  if (!shown) return;
  if (change === "presence") {
    for (const row of root.querySelectorAll<HTMLElement>(".friend-list li[data-username]")) {
      const friend = shown.friends.find((other) => other.username === row.dataset.username);
      if (friend) paintPresence(row, friend);
    }
  }
  // a new request or friend shows up without a reload; the count alone can't say who it is
  if (change === "friends" || (change === "requests" && liveRequests() !== shown.incoming.length)) void refresh();
});

void boot();
