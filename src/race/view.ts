import { currentAccount } from "../account";
import { avatarNode } from "../avatar";
import type { Badge } from "../badges";
import { askFriend, friendError } from "../friends-api";
import {
  type ClientMessage,
  maxChars,
  RACE_CODE,
  RACE_LENGTHS,
  RACE_NOTES,
  type RaceNote,
  type RacePlayer,
  type RoomState,
} from "../race-protocol";
import { LANGUAGES, type Language } from "../words";

// The room's DOM: the start page, the lobby, the head-to-head tracks while racing, and the result.
// Every function builds nodes from a room state and hands user actions back through `send`.

type Send = (message: ClientMessage) => void;

// the results are drawn again on every room message, so what an ask came to is kept here
const friendAsks = new Map<string, string>();

/** "add friend" next to a signed-in opponent, when you have a name yourself. */
function addFriendButton(username: string): HTMLButtonElement {
  const settled = friendAsks.get(username);
  const node = button(
    settled ?? "add friend",
    async () => {
      node.disabled = true;
      const result = await askFriend(username);
      const label = result.ok
        ? result.data.status === "friends"
          ? "friends"
          : "request sent"
        : result.error === "already_friends"
          ? "friends"
          : null;
      if (label) {
        friendAsks.set(username, label);
        node.textContent = label;
        return;
      }
      node.disabled = false;
      node.title = friendError(result.ok ? "server_error" : result.error);
    },
    "btn small race-add-friend",
  );
  node.disabled = settled !== undefined;
  return node;
}

const NOT_COUNTED =
  "A run is not counted when the server's replay doesn't finish the text, looks scripted, or is faster than the time since the start.";

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function button(label: string, onClick: () => void, className = "btn"): HTMLButtonElement {
  const node = el("button", className, label);
  node.type = "button";
  node.addEventListener("click", () => {
    node.blur();
    onClick();
  });
  return node;
}

function face(player: Pick<RacePlayer, "name">, className = "race-face"): HTMLElement {
  const node = el("span", className);
  node.setAttribute("aria-hidden", "true");
  node.append(avatarNode(player.name));
  return node;
}

/** Finds a room code in what someone typed or pasted: the code itself, or a whole /race/CODE link. */
export function codeFrom(text: string): string {
  const linked = /\/race\/([a-z0-9]{6})(?![a-z0-9])/i.exec(text);
  const raw = (linked?.[1] ?? text).toUpperCase().replace(/[^A-Z0-9]/g, "");
  return raw.slice(0, 6);
}

/** /race: open a room, or join one with a code or a link someone sent. */
export function startView(setStatus: (text: string) => void): HTMLElement {
  const wrap = el("div", "race-start");

  const host = el("section", "race-path");
  host.append(
    el("h2", "", "Start a race"),
    el("p", "race-note", "Get a room with its own link and code, then send it to whoever you want to race."),
  );
  const create = button(
    "Create room",
    () => {
      create.disabled = true;
      create.textContent = "Opening…";
      setStatus("Opening a room.");
      void fetch("/api/race", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
        .then(async (response) => {
          if (response.status === 429) throw new Error("Too many rooms opened. Try again in a minute.");
          if (!response.ok) throw new Error("The room couldn't be opened. Try again.");
          const { code } = (await response.json()) as { code: string };
          location.assign(`/race/${code}`);
        })
        .catch((error: Error) => {
          create.disabled = false;
          create.textContent = "Create room";
          setStatus(error.message);
        });
    },
    "btn primary large",
  );
  host.append(create);

  const guest = el("section", "race-path");
  guest.append(el("h2", "", "Join a race"), el("p", "race-note", "Type the six-letter code, or paste the link."));
  const join = el("form", "race-join");
  const input = el("input", "race-code-input");
  input.name = "code";
  input.placeholder = "code";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.inputMode = "text";
  input.enterKeyHint = "go";
  input.setAttribute("autocapitalize", "characters");
  input.setAttribute("aria-label", "Room code or link");
  const go = el("button", "btn", "Join");
  go.type = "submit";
  go.disabled = true;
  join.append(input, go);
  const enter = (code: string): void => {
    if (RACE_CODE.test(code)) location.assign(`/race/${code}`);
    else setStatus("A code is six letters and digits, without 0, 1, I, L or O.");
  };
  input.addEventListener("input", () => {
    const code = codeFrom(input.value);
    if (input.value !== code) input.value = code;
    go.disabled = code.length < 6;
    join.classList.toggle("complete", RACE_CODE.test(code));
  });
  // a pasted link or full code goes straight in; there is nothing left to type
  input.addEventListener("paste", (event) => {
    const code = codeFrom(event.clipboardData?.getData("text") ?? "");
    if (!RACE_CODE.test(code)) return;
    event.preventDefault();
    input.value = code;
    go.disabled = false;
    join.classList.add("complete");
    enter(code);
  });
  join.addEventListener("submit", (event) => {
    event.preventDefault();
    enter(codeFrom(input.value));
  });
  guest.append(join);

  wrap.append(host, el("span", "race-or", "or"), guest);
  return wrap;
}

/** Guests pick a name for the room; signed-in people race under their display name. */
export function nameForm(
  stored: string,
  setStatus: (text: string) => void,
  enter: (name: string) => void,
): { form: HTMLFormElement; input: HTMLInputElement } {
  const form = el("form", "race-join race-name");
  const input = el("input");
  input.name = "race-name";
  input.placeholder = "your name";
  input.maxLength = 32;
  input.value = stored;
  input.autocomplete = "off";
  input.setAttribute("aria-label", "Your name in the race");
  input.setAttribute("data-1p-ignore", "");
  input.setAttribute("data-lpignore", "true");
  const go = el("button", "btn primary", "Enter the room");
  go.type = "submit";
  form.append(input, go);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = input.value.replace(/\s+/g, " ").trim();
    if (!name) return setStatus("Pick a name your friend will see.");
    form.remove();
    enter(name);
  });
  return { form, input };
}

/** The host can send the other player out of the room; they can't come back into it. */
function removeButton(state: RoomState, player: RacePlayer, send: Send): HTMLButtonElement | null {
  if (state.host !== state.you || player.id === state.you || player.left) return null;
  const node = button("remove", () => send({ t: "kick", id: player.id }), "btn quiet race-remove");
  node.setAttribute("aria-label", `Remove ${player.name} from the room`);
  return node;
}

function tag(text: string, className = ""): HTMLElement {
  return el("span", `race-tag ${className}`.trim(), text);
}

function playerCard(state: RoomState, player: RacePlayer | undefined, send: Send): HTMLElement {
  const card = el("div", "race-card");
  if (!player) {
    card.classList.add("empty");
    const placeholder = el("span", "race-face");
    placeholder.setAttribute("aria-hidden", "true");
    card.append(
      placeholder,
      el("b", "race-card-name", "Waiting for a friend"),
      el("span", "race-card-state", "send them the link or the code"),
    );
    return card;
  }
  card.classList.toggle("is-ready", player.ready);
  card.classList.toggle("left", player.left);
  const tags = el("span", "race-tags");
  if (player.id === state.you) tags.append(tag("you"));
  if (player.id === state.host) tags.append(tag("host"));
  const status = el("span", "race-card-state");
  const dot = el("i", "race-state-dot");
  status.append(dot, player.left ? "left the room" : player.ready ? "ready" : "not ready yet");
  card.append(face(player), el("b", "race-card-name", player.name), tags, status);
  const removable = removeButton(state, player, send);
  if (removable) card.append(removable);
  return card;
}

function inviteCard(state: RoomState): HTMLElement {
  const card = el("section", "race-invite");
  const link = `${location.origin}/race/${state.code}`;
  const head = el("p", "race-label", "Invite");
  const code = el("p", "race-code", state.code);
  code.setAttribute("aria-label", `Room code ${state.code.split("").join(" ")}`);
  const row = el("div", "race-invite-row");
  const shown = el("span", "race-link-text", link.replace(/^https?:\/\//, ""));
  const live = el("span", "visually-hidden");
  live.setAttribute("aria-live", "polite");
  const copy = button(
    "Copy link",
    () => {
      void navigator.clipboard
        ?.writeText(link)
        .then(() => {
          copy.textContent = "Copied";
          copy.classList.add("done");
          live.textContent = "Link copied";
          setTimeout(() => {
            copy.textContent = "Copy link";
            copy.classList.remove("done");
          }, 1800);
        })
        .catch(() => {
          shown.textContent = link;
          setTimeout(() => window.getSelection()?.selectAllChildren(shown), 0);
        });
    },
    "btn primary race-copy",
  );
  row.append(shown, copy, live);
  card.append(head, code, row);
  return card;
}

export function lobbyView(state: RoomState, send: Send): HTMLElement[] {
  const isHost = state.host === state.you;
  const mine = state.players.find((p) => p.id === state.you);
  const other = state.players.find((p) => p.id !== state.you);

  const players = el("section", "race-players");
  players.setAttribute("aria-label", "players");
  players.append(playerCard(state, mine, send), el("span", "race-vs", "vs"), playerCard(state, other, send));

  const setup = el("section", "race-setup");
  const options = <T>(
    label: string,
    values: readonly T[],
    current: T,
    name: (value: T) => string,
    pick: (value: T) => void,
  ): HTMLElement => {
    const row = el("div", "race-setup-row");
    const list = el("div", "race-options");
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", label);
    for (const value of values) {
      const option = button(name(value), () => pick(value), "race-option");
      option.setAttribute("aria-pressed", String(current === value));
      option.disabled = !isHost;
      list.append(option);
    }
    row.append(el("span", "race-label", label), list);
    return row;
  };
  setup.append(
    options("language", Object.keys(LANGUAGES) as Language[], state.setup.language, String, (language) =>
      send({ t: "setup", setup: { ...state.setup, language } }),
    ),
    options(
      "length",
      RACE_LENGTHS,
      state.setup.words,
      (n) => `${n} words`,
      (words) => send({ t: "setup", setup: { ...state.setup, words } }),
    ),
  );
  if (!isHost) setup.append(el("p", "race-note", "The host picks these."));

  const ready = mine?.ready ?? false;
  const alone = !other || other.left;
  const go = el("div", "race-go");
  const start = button("", () => send({ t: "ready", ready: !ready }), ready ? "btn large" : "btn primary large");
  start.innerHTML = ready ? 'Not ready <kbd class="key">enter</kbd>' : 'Start race <kbd class="key">enter</kbd>';
  const note = alone
    ? ready
      ? "You're ready. It starts as soon as your friend joins and presses start."
      : "It starts once your friend is in and you've both pressed start."
    : ready
      ? `Waiting for ${other.name} to press start.`
      : other.ready
        ? `${other.name} is ready. Press start and the countdown begins.`
        : "It starts when you've both pressed start.";
  go.append(start, el("span", "race-note", note));
  return [inviteCard(state), players, setup, go];
}

/** The head-to-head above the stage: a face, a name, live speed and a bar for each player. */
export function tracksView(state: RoomState, send: Send): HTMLElement {
  const list = el("ul", "race-tracks");
  const ordered = [...state.players].sort((a, b) => Number(b.id === state.you) - Number(a.id === state.you));
  for (const player of ordered) {
    const row = el("li");
    row.dataset.id = player.id;
    row.classList.toggle("you", player.id === state.you);
    const who = el("span", "race-who");
    who.append(face(player), el("b", "", player.id === state.you ? `${player.name} (you)` : player.name));
    const speed = el("span", "race-live");
    speed.innerHTML = '<b class="race-live-wpm">0</b> wpm';
    const track = el("span", "race-track");
    track.append(el("span", "race-fill"));
    row.append(who, speed, track);
    const removable = removeButton(state, player, send);
    if (removable) row.append(removable);
    list.append(row);
  }
  return list;
}

/**
 * Fills each track to the player's share of the text and shows their speed so far. Your own
 * progress comes from the engine, the other's from the room; `elapsedMs` counts from the start.
 */
export function paintTracks(
  container: HTMLElement,
  state: RoomState,
  words: string[],
  ownChars: number | null,
  elapsedMs: number,
  ownFlow = 0,
  cleanStreak = false,
): void {
  if (words.length === 0) return;
  const total = maxChars(words);
  for (const player of state.players) {
    const row = container.querySelector<HTMLElement>(`.race-tracks li[data-id="${player.id}"]`);
    if (!row) continue;
    const isYou = player.id === state.you;
    const chars = isYou && ownChars !== null ? ownChars : player.chars;
    const fill = row.querySelector<HTMLElement>(".race-fill");
    if (fill) fill.style.transform = `scaleX(${Math.min(chars / total, 1)})`;
    if (isYou) {
      const activeFlow = cleanStreak && ownFlow >= 0.25 && !row.classList.contains("finished");
      row.classList.toggle("in-flow", activeFlow);
      row.style.setProperty("--flow", activeFlow ? Math.min(1, ownFlow).toFixed(2) : "0");
    }
    const speed = row.querySelector<HTMLElement>(".race-live-wpm");
    // a finished player's speed stays where it was at the line instead of sinking with the clock
    if (!speed || row.classList.contains("finished")) continue;
    // the first second swings too wildly to be worth showing, like the test's live stats
    speed.textContent = elapsedMs >= 1000 ? String(Math.round(chars / 5 / (elapsedMs / 60000))) : "0";
    if (chars >= total - 1) {
      row.classList.add("finished");
      row.classList.remove("in-flow");
    }
  }
}

/** Updates a player's post-race quick note on their result card without rebuilding the view. */
export function paintRaceNote(container: HTMLElement, playerId: string, note: RaceNote): void {
  const slot = container.querySelector<HTMLElement>(`.race-result[data-id="${playerId}"] .race-quick-reply`);
  if (!slot) return;
  slot.textContent = note;
  slot.hidden = false;
  slot.classList.remove("fresh");
  void slot.offsetWidth;
  slot.classList.add("fresh");
}

export function resultsView(
  state: RoomState,
  earned: Badge[],
  send: Send,
  notes: ReadonlyMap<string, RaceNote> = new Map(),
): HTMLElement[] {
  const ranked = [...state.players].sort((a, b) => (a.finish?.place ?? 99) - (b.finish?.place ?? 99));
  const winner = ranked.find((p) => p.finish?.place === 1);
  const second = ranked.find((p) => p.finish?.place === 2);
  const headline = el("div", "race-headline");
  const title = !winner ? "No counted finish" : winner.id === state.you ? "You won" : `${winner.name} won`;
  headline.append(el("p", "race-winner", title));
  if (winner && second) {
    const margin = ((second.finish!.ms - winner.finish!.ms) / 1000).toFixed(2);
    headline.append(el("p", "race-margin", `by ${margin} seconds`));
  }
  headline.classList.toggle("won", winner?.id === state.you);

  const board = el("section", "race-results");
  board.setAttribute("aria-label", "result");
  for (const player of ranked) {
    const card = el("article", "race-result");
    card.dataset.id = player.id;
    card.classList.toggle("you", player.id === state.you);
    card.classList.toggle("winner", player.finish?.place === 1);
    const finish = player.finish;
    const place = finish?.place
      ? finish.place === 1
        ? "winner"
        : "second"
      : player.left
        ? "left"
        : finish
          ? "not counted"
          : "didn't finish";
    const head = el("div", "race-result-head");
    head.append(
      face(player),
      el("b", "race-card-name", player.id === state.you ? `${player.name} (you)` : player.name),
      tag(place, finish?.place === 1 ? "accent" : ""),
    );
    const me = currentAccount()?.username?.toLowerCase();
    if (me && player.id !== state.you && player.username && player.username !== me)
      head.append(addFriendButton(player.username));
    const figures = el("dl", "race-figures");
    const figure = (label: string, value: string, unit = ""): HTMLElement => {
      const node = el("div");
      const dd = el("dd", "", value);
      if (unit) dd.append(el("small", "", unit));
      node.append(el("dt", "", label), dd);
      return node;
    };
    figures.append(
      figure("speed", finish ? String(Math.round(finish.wpm)) : "–", finish ? "wpm" : ""),
      figure("accuracy", finish ? `${Math.round(finish.accuracy)}%` : "–"),
      figure("time", finish ? (finish.ms / 1000).toFixed(2) : "–", finish ? "s" : ""),
    );
    const reply = el("p", "race-quick-reply", notes.get(player.id) ?? "");
    reply.setAttribute("aria-live", "polite");
    reply.hidden = !notes.has(player.id);
    card.append(head, figures, reply);
    board.append(card);
  }
  const parts: HTMLElement[] = [headline, board];
  if (ranked.some((p) => p.finish && !p.finish.place)) parts.push(el("p", "race-note", NOT_COUNTED));
  if (earned.length > 0)
    parts.push(el("p", "race-badge", `New badge: ${earned.map((badge) => badge.name).join(", ")}`));

  if (state.players.some((p) => p.id !== state.you)) {
    const quick = el("div", "race-quick-notes");
    quick.setAttribute("role", "group");
    quick.setAttribute("aria-label", "quick note");
    const mine = notes.get(state.you);
    const buttons: HTMLButtonElement[] = [];
    for (const note of RACE_NOTES) {
      const node = button(
        note,
        () => {
          send({ t: "note", note });
          for (const other of buttons) other.setAttribute("aria-pressed", String(other === node));
        },
        "btn small race-quick-btn",
      );
      node.setAttribute("aria-pressed", String(mine === note));
      buttons.push(node);
      quick.append(node);
    }
    parts.push(quick);
  }

  const go = el("div", "race-go");
  if (state.host === state.you) {
    const rematch = button("", () => send({ t: "rematch" }), "btn primary large");
    rematch.innerHTML = 'Rematch <kbd class="key">enter</kbd>';
    go.append(rematch);
  } else {
    go.append(el("span", "race-note", "Waiting for the host to start a rematch."));
  }
  const leave = el("a", "btn quiet large", "Back to typing");
  leave.href = "/";
  go.append(leave);
  parts.push(go);
  return parts;
}
