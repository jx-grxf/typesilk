import {
  currentAccount,
  deleteAccount,
  PROVIDER_NAMES,
  saveNames,
  savePresence,
  savePublicProfile,
  signInProviders,
  signOut,
  submitDaily,
} from "./account";
import { avatarNode } from "./avatar";
import type { RunLog } from "./replay";
import { toggleWord } from "./ui";
import type { Language } from "./words";

const NAME_ERRORS: Record<string, string> = {
  bad_username: "Use 3 to 20 characters: a to z, 0 to 9, - and _. Some names are blocked.",
  username_taken: "That username is taken.",
  username_locked: "Your username can't be changed.",
  bad_display_name: "Use 1 to 32 characters. Some names are blocked.",
  rate_limited: "Too many tries. Wait a minute.",
  offline: "Couldn't reach the server. Try again.",
};

const dialog = (): HTMLElement => document.getElementById("account-dialog")!;

export const accountDialogOpen = (): boolean => document.body.classList.contains("account-open");

let afterChange: () => void = () => {};

export function onAccountChange(listener: () => void): void {
  afterChange = listener;
}

export function closeAccountDialog(): void {
  document.body.classList.remove("account-open");
  dialog().inert = true;
}

function showDialog(...children: HTMLElement[]): void {
  dialog().replaceChildren(...children);
  dialog().inert = false;
  document.body.classList.add("account-open");
  dialog().querySelector<HTMLElement>("a, button, input:not(:disabled)")?.focus();
}

/** Keeps tab inside the open dialog, because the page behind it has its own use for the key. */
export function trapDialogFocus(event: KeyboardEvent): void {
  if (event.key !== "Tab") return;
  const items = [...dialog().querySelectorAll<HTMLElement>("a, button, input:not(:disabled)")];
  const first = items[0];
  const last = items[items.length - 1];
  if (!first || !last) return;
  const inside = dialog().contains(document.activeElement);
  if (event.shiftKey && (document.activeElement === first || !inside)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (document.activeElement === last || !inside)) {
    event.preventDefault();
    first.focus();
  }
}

function text<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  content: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = content;
  return node;
}

/** The providers, and whether this browser keeps the sign-in: a year from the last visit, or until it closes. */
function signInLinks(): HTMLElement {
  const row = text("p", "signin-links", "");
  const links = signInProviders().map((provider) => {
    const link = text("a", "btn", `Sign in with ${PROVIDER_NAMES[provider]}`);
    link.href = `/api/auth/${provider}`;
    return { provider, link };
  });
  const stay = text("button", "toggle-word signin-stay", "stay signed in");
  stay.type = "button";
  stay.setAttribute("aria-pressed", "true");
  stay.title = "Keeps you signed in on this device for a year after your last visit";
  stay.addEventListener("click", () => {
    const on = stay.getAttribute("aria-pressed") !== "true";
    stay.setAttribute("aria-pressed", String(on));
    stay.title = on
      ? "Keeps you signed in on this device for a year after your last visit"
      : "Signs you out when the browser closes";
    for (const { provider, link } of links) link.href = `/api/auth/${provider}${on ? "" : "?stay=0"}`;
  });
  row.append(...links.map(({ link }) => link), stay);
  return row;
}

function closeButton(label: string): HTMLButtonElement {
  const button = text("button", "btn quiet account-close", label);
  button.type = "button";
  button.addEventListener("click", closeAccountDialog);
  return button;
}

function agreement(): HTMLElement {
  const note = text("p", "account-note", "Signing in means you accept the ");
  const terms = text("a", "", "terms");
  terms.href = "/terms";
  const privacy = text("a", "", "privacy notice");
  privacy.href = "/privacy";
  note.append(terms, " and the ", privacy, ".");
  return note;
}

export function openSignIn(message = "Sign in to rank on the daily and see your stats on every device."): void {
  const foot = document.createElement("div");
  foot.className = "account-foot";
  foot.append(closeButton("close"));
  showDialog(
    text("h2", "account-title", "Sign in"),
    text("p", "account-note", `${message} Typing never needs an account.`),
    signInLinks(),
    agreement(),
    foot,
  );
}

function field(
  label: string,
  name: string,
  value: string,
  note: string,
): { row: HTMLElement; input: HTMLInputElement } {
  const row = text("label", "account-field", "");
  const input = document.createElement("input");
  input.name = name;
  input.value = value;
  input.autocomplete = "off";
  input.spellcheck = false;
  // this isn't a login, so password managers shouldn't offer to fill it
  input.setAttribute("data-1p-ignore", "");
  input.setAttribute("data-lpignore", "true");
  input.setAttribute("data-bwignore", "");
  row.append(text("span", "account-label", label), input, text("small", "", note));
  return { row, input };
}

export function openNames(suggested = ""): void {
  const user = currentAccount();
  if (!user) return;
  const form = document.createElement("form");
  const locked = user.username !== null;
  const username = field(
    "Username",
    "board-address",
    user.username ??
      suggested
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "")
        .slice(0, 20),
    locked ? "Your address on the board. It stays as it is." : "Your address on the board. You can't change it later.",
  );
  username.input.disabled = locked;
  const display = field("Display name", "board-name", user.displayName ?? "", "What people see next to your speed.");
  const error = text("p", "account-error", "");
  error.setAttribute("role", "alert");
  const submit = text("button", "btn primary account-save", "save");
  submit.type = "submit";
  const foot = document.createElement("div");
  foot.className = "account-foot";
  foot.append(closeButton("not now"), submit);
  form.append(
    text("h2", "account-title", locked ? "Your name" : "Pick a name"),
    username.row,
    display.row,
    error,
    foot,
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit.disabled = true;
    void saveNames(username.input.value, display.input.value).then((code) => {
      submit.disabled = false;
      if (code) {
        error.textContent = NAME_ERRORS[code] ?? "That didn't work. Try again.";
        return;
      }
      closeAccountDialog();
      afterChange();
      // a new name is a new account, which still has to say who sees its profile
      if (!locked && !currentAccount()?.visibilityAsked) openVisibility();
    });
  });
  showDialog(form);
  (locked ? display : username).input.focus();
}

/** Drawn here from the name, so no picture is stored and no other host is asked for one. */
export function fillAvatar(node: HTMLElement): void {
  const user = currentAccount();
  if (user) node.replaceChildren(avatarNode(user.username ?? user.id));
  else node.textContent = "Y";
}

/**
 * Asked once per account: friends always see the profile, everyone only if the person says so.
 * Neither answer is preselected, and either one counts as answered.
 */
export function openVisibility(): void {
  const user = currentAccount();
  if (!user?.username) return;
  const error = text("p", "account-error", "");
  error.setAttribute("role", "alert");
  const choose = (everyone: boolean) => async () => {
    for (const node of foot.querySelectorAll("button")) node.disabled = true;
    const code = await savePublicProfile(everyone);
    for (const node of foot.querySelectorAll("button")) node.disabled = false;
    if (code) {
      error.textContent = code === "offline" ? "Couldn't reach the server. Try again." : "That didn't work. Try again.";
      return;
    }
    closeAccountDialog();
    afterChange();
  };
  const foot = document.createElement("div");
  foot.className = "account-choices";
  const friends = text("button", "btn", "friends only");
  friends.type = "button";
  friends.addEventListener("click", choose(false));
  const everyone = text("button", "btn", "everyone");
  everyone.type = "button";
  everyone.addEventListener("click", choose(true));
  foot.append(friends, everyone);
  const title = text("h2", "account-title", "Who sees your profile?");
  title.tabIndex = -1;
  showDialog(
    title,
    text(
      "p",
      "account-note",
      "Your friends see your level, records, badges and the days you typed. Everyone means the same page is open to anyone with the address " +
        `/u/${user.username}. Search engines are asked not to list it, and letter stats stay private either way.`,
    ),
    text("p", "account-note", "You can change it any time from your profile or the command palette."),
    error,
    foot,
  );
  // neither answer is the default, so neither starts focused
  title.focus();
}

/** Flips whether /u/name shows this account's profile. Nothing is public until this is called. */
export async function togglePublicProfile(): Promise<void> {
  const user = currentAccount();
  if (!user?.username) return;
  const code = await savePublicProfile(!user.publicProfile);
  if (code) console.warn("public profile not changed", code);
  afterChange();
}

export function signOutNow(): void {
  void signOut().then(() => afterChange());
}

export function openDeleteAccount(): void {
  const foot = document.createElement("div");
  foot.className = "account-foot";
  const remove = text("button", "btn danger", "delete my account");
  remove.type = "button";
  remove.addEventListener("click", () => {
    void deleteAccount().then((done) => {
      if (done) {
        closeAccountDialog();
        afterChange();
      } else {
        note.textContent = "That didn't work. Try again.";
      }
    });
  });
  foot.append(closeButton("keep it"), remove);
  const note = text(
    "p",
    "account-note",
    "This removes your account, your ranked runs and the stats synced to it. This browser keeps the runs typed here.",
  );
  showDialog(text("h2", "account-title", "Delete your account?"), note, foot);
}

function linkButton(label: string, action: () => void): HTMLButtonElement {
  const button = text("button", "btn small", label);
  button.type = "button";
  button.addEventListener("click", action);
  return button;
}

const publicUrl = (username: string): string => `${location.origin}/u/${username}`;

/** The system share sheet where there is one, the clipboard everywhere else. */
function shareButton(username: string): HTMLButtonElement {
  const button = linkButton("share", () => {
    const url = publicUrl(username);
    const shared =
      typeof navigator.share === "function"
        ? navigator.share({ title: `${username} on typesilk`, url }).then(() => "share")
        : navigator.clipboard.writeText(url).then(() => "link copied");
    void shared
      .then((label) => {
        button.textContent = label;
      })
      .catch(() => {
        button.textContent = "share";
      })
      .finally(() =>
        setTimeout(() => {
          button.textContent = "share";
        }, 1600),
      );
  });
  return button;
}

/** Public profile controls: a toggle, and once it's on, the page and a share button. Used on /me and in settings. */
export function publicProfileControls(): HTMLElement[] {
  const user = currentAccount();
  if (!user) return [linkButton("sign in first", () => openSignIn())];
  if (!user.username) return [linkButton("pick a name first", () => openNames())];
  const toggle = linkButton(user.publicProfile ? "make private" : "make public", () => void togglePublicProfile());
  if (!user.publicProfile) return [toggle];
  const view = text("a", "btn small", "public page");
  view.href = `/u/${user.username}`;
  return [view, shareButton(user.username), toggle];
}

/** The settings row's control; the panel is built before the account loads, so it's filled in here. */
export function renderPublicProfileSlot(slot: HTMLElement): void {
  slot.replaceChildren(...publicProfileControls());
}

/** Whether friends see this account online. On by default; turning it off also stops race invites. */
export function renderPresenceSlot(slot: HTMLElement): void {
  const user = currentAccount();
  if (!user) return slot.replaceChildren(linkButton("sign in first", () => openSignIn()));
  if (!user.username) return slot.replaceChildren(linkButton("pick a name first", () => openNames()));
  const toggle = toggleWord("visible", user.showPresence, (show) => {
    void savePresence(show).then((code) => {
      if (code) toggle.setAttribute("aria-pressed", String(!show));
    });
  });
  slot.replaceChildren(toggle);
}

/** The row on the profile page: how to sign in, or who you are and how to leave. */
export function renderAccountRow(root: HTMLElement): void {
  const user = currentAccount();
  const row = document.createElement("section");
  row.className = "account-row";
  if (!user) {
    if (signInProviders().length === 0) return;
    row.append(text("span", "", "Rank on the daily and sync your stats:"), signInLinks(), agreement());
  } else {
    const who = text("span", "account-who", "");
    who.append(avatarNode(user.username ?? user.id), user.displayName ?? "");
    const heading = root.querySelector(".profile-head h2");
    if (heading && user.displayName) heading.textContent = user.displayName;
    root.querySelector(".profile-head .avatar")?.replaceChildren(avatarNode(user.username ?? user.id));
    if (user.username) who.append(text("small", "", `@${user.username}`));
    const actions = document.createElement("span");
    actions.className = "account-actions";
    const board = text("a", "btn small", "daily board");
    board.href = "/daily";
    const remove = linkButton("delete account", openDeleteAccount);
    actions.append(
      board,
      ...(user.username ? publicProfileControls() : []),
      linkButton("edit name", () => openNames()),
      linkButton("sign out", signOutNow),
      remove,
    );
    row.append(who, actions);
  }
  root.querySelector(".profile-back")?.after(row);
}

/** A line under the daily's result. The run itself is already saved locally either way. */
export function showDailyRank(results: HTMLElement, daily: number, language: Language, log: RunLog): void {
  const line = text("p", "daily-rank", "");
  results.querySelector(".headline")?.append(line);
  const boardLink = (): HTMLAnchorElement => {
    const link = text("a", "btn small", "See the board");
    link.href = `/daily?day=${daily}&lang=${language}`;
    return link;
  };
  const user = currentAccount();
  if (!user) {
    if (signInProviders().length === 0) {
      line.remove();
      return;
    }
    line.append(
      linkButton("Sign in", () => openSignIn()),
      " before your next daily to rank on the board.",
    );
    return;
  }
  if (!user.username) {
    line.append(
      linkButton("Pick a name", () => openNames()),
      " before your next daily to rank on the board.",
    );
    return;
  }
  line.textContent = "Checking your run…";
  void submitDaily(daily, language, log).then((rank) => {
    if (!rank) {
      line.textContent = "This run couldn't be ranked.";
      return;
    }
    if (rank.hidden) {
      line.textContent = "Your first try is being reviewed and isn't on the board yet.";
      return;
    }
    const place = `#${rank.rank} of ${rank.total}`;
    line.textContent = rank.first
      ? `You're ${place} on this daily. `
      : `Your first try stands at ${place}, ${Math.round(rank.wpm)} wpm. `;
    line.append(boardLink());
  });
}
