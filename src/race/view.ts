import type { Badge } from "../badges";
import {
  type ClientMessage,
  maxChars,
  RACE_CODE,
  RACE_LENGTHS,
  type RacePlayer,
  type RoomState,
} from "../race-protocol";
import { LANGUAGES, type Language } from "../words";

// The room's DOM: the start form, the lobby, the tracks while racing, and the results. Every
// function here builds nodes from a room state and hands user actions back through `send`.

type Send = (message: ClientMessage) => void;

const NOT_COUNTED =
  "A run is not counted when the server's replay doesn't finish the text, looks scripted, or is faster than the time since the start.";

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function button(label: string, onClick: () => void, className = "race-button"): HTMLButtonElement {
  const node = el("button", className, label);
  node.type = "button";
  node.addEventListener("click", () => {
    node.blur();
    onClick();
  });
  return node;
}

/** /race: open a room, or type in a code someone sent. */
export function startView(setStatus: (text: string) => void): HTMLElement {
  const actions = el("div", "race-start");
  const create = button("Open a room", () => {
    create.disabled = true;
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
        setStatus(error.message);
      });
  });
  const join = el("form", "race-join");
  const input = el("input");
  input.name = "code";
  input.placeholder = "code";
  input.maxLength = 6;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", "Room code");
  const go = el("button", "race-button", "Join");
  go.type = "submit";
  join.append(input, go);
  join.addEventListener("submit", (event) => {
    event.preventDefault();
    const code = input.value.trim().toUpperCase();
    if (RACE_CODE.test(code)) location.assign(`/race/${code}`);
    else setStatus("A code is six letters and digits.");
  });
  actions.append(create, join);
  return actions;
}

/** Guests pick a name for the room; signed-in people race under their display name. */
export function nameForm(
  stored: string,
  setStatus: (text: string) => void,
  enter: (name: string) => void,
): { form: HTMLFormElement; input: HTMLInputElement } {
  const form = el("form", "race-join");
  const input = el("input");
  input.name = "race-name";
  input.placeholder = "your name";
  input.maxLength = 32;
  input.value = stored;
  input.autocomplete = "off";
  input.setAttribute("aria-label", "Your name in the race");
  input.setAttribute("data-1p-ignore", "");
  input.setAttribute("data-lpignore", "true");
  const go = el("button", "race-button", "Enter the room");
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
  const node = button("remove", () => send({ t: "kick", id: player.id }), "race-link race-remove");
  node.setAttribute("aria-label", `Remove ${player.name} from the room`);
  return node;
}

function matchup(state: RoomState, send: Send): HTMLElement {
  const line = el("div", "race-matchup");
  const side = (player: RacePlayer | undefined, waiting: string): HTMLElement => {
    const node = el("div", "race-side");
    if (!player) {
      node.classList.add("empty");
      node.append(el("b", "", waiting), el("small", "", "send the link"));
      return node;
    }
    node.classList.toggle("is-ready", player.ready);
    const tags = [
      player.id === state.you ? "you" : "",
      player.id === state.host ? "host" : "",
      player.ready ? "ready" : "not ready",
    ].filter(Boolean);
    const small = el("small", "", tags.join(" · "));
    const removable = removeButton(state, player, send);
    if (removable) small.append(" · ", removable);
    node.append(el("b", "", player.name), small);
    return node;
  };
  const mine = state.players.find((p) => p.id === state.you);
  const other = state.players.find((p) => p.id !== state.you);
  line.append(side(mine, "you"), el("span", "race-vs", "vs"), side(other, "waiting…"));
  return line;
}

export function lobbyView(state: RoomState, send: Send): HTMLElement[] {
  const isHost = state.host === state.you;

  const share = el("div", "race-share");
  const link = `${location.origin}/race/${state.code}`;
  const code = el("p", "race-code", state.code);
  code.setAttribute("aria-label", `Room code ${state.code.split("").join(" ")}`);
  const copy = button(
    "copy link",
    () => {
      void navigator.clipboard
        ?.writeText(link)
        .then(() => {
          copy.textContent = "copied";
        })
        .catch(() => {
          copy.textContent = link;
        });
    },
    "race-link",
  );
  share.append(code, copy);

  const setup = el("dl", "race-setup");
  const options = <T>(
    label: string,
    values: readonly T[],
    current: T,
    name: (value: T) => string,
    pick: (value: T) => void,
  ): HTMLElement => {
    const row = el("div");
    const list = el("dd", "race-options");
    for (const value of values) {
      const option = button(name(value), () => pick(value), "race-option");
      option.setAttribute("aria-pressed", String(current === value));
      option.disabled = !isHost;
      list.append(option);
    }
    row.append(el("dt", "", label), list);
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

  const ready = state.players.find((p) => p.id === state.you)?.ready ?? false;
  const go = el("div", "race-go");
  go.append(
    button(ready ? "not ready" : "ready", () => send({ t: "ready", ready: !ready }), "race-start-button"),
    el(
      "span",
      "race-note",
      state.players.length < 2
        ? "enter toggles ready; it starts once you're both in and ready"
        : "enter toggles ready; it starts when you're both ready",
    ),
  );
  return [share, matchup(state, send), setup, go];
}

export function tracksView(state: RoomState, send: Send): HTMLElement {
  const list = el("ul", "race-tracks");
  for (const player of state.players) {
    const row = el("li");
    row.dataset.id = player.id;
    const track = el("span", "race-track");
    track.append(el("span", "race-fill"));
    row.append(el("b", "", player.id === state.you ? `${player.name} (you)` : player.name), track);
    const removable = removeButton(state, player, send);
    if (removable) row.append(removable);
    list.append(row);
  }
  return list;
}

/** Fills each track to the player's share of the text. Your own comes from the engine, the other's from the room. */
export function paintTracks(container: HTMLElement, state: RoomState, words: string[], ownChars: number | null): void {
  if (words.length === 0) return;
  const total = maxChars(words);
  for (const player of state.players) {
    const fill = container.querySelector<HTMLElement>(`.race-tracks li[data-id="${player.id}"] .race-fill`);
    const chars = player.id === state.you && ownChars !== null ? ownChars : player.chars;
    if (fill) fill.style.transform = `scaleX(${Math.min(chars / total, 1)})`;
  }
}

export function resultsView(state: RoomState, earned: Badge[], send: Send): HTMLElement[] {
  const ranked = [...state.players].sort((a, b) => (a.finish?.place ?? 99) - (b.finish?.place ?? 99));
  const winner = ranked.find((p) => p.finish?.place === 1);
  const second = ranked.find((p) => p.finish?.place === 2);
  const headline = el("div", "race-headline");
  const title = !winner ? "No counted finish" : winner.id === state.you ? "You won" : `${winner.name} won`;
  headline.append(el("p", "race-winner", title));
  if (winner && second)
    headline.append(el("p", "race-note", `by ${((second.finish!.ms - winner.finish!.ms) / 1000).toFixed(2)} seconds`));

  const list = el("ol", "race-results");
  for (const player of ranked) {
    const row = el("li");
    row.classList.toggle("you", player.id === state.you);
    const finish = player.finish;
    const place = finish?.place
      ? finish.place === 1
        ? "first"
        : "second"
      : player.left
        ? "left"
        : finish
          ? "not counted"
          : "didn't finish";
    row.append(
      el("span", "race-place", place),
      el("b", "", player.id === state.you ? `${player.name} (you)` : player.name),
      el("span", "race-figure race-wpm", finish ? `${Math.round(finish.wpm)}` : "–"),
      el("span", "race-figure", finish ? `${Math.round(finish.accuracy)}%` : ""),
      el("span", "race-figure", finish ? `${(finish.ms / 1000).toFixed(2)}s` : ""),
    );
    list.append(row);
  }
  const parts: HTMLElement[] = [headline, list];
  if (ranked.some((p) => p.finish && !p.finish.place)) {
    parts.push(el("p", "race-note", NOT_COUNTED));
  }
  if (earned.length > 0)
    parts.push(el("p", "race-badge", `New badge: ${earned.map((badge) => badge.name).join(", ")}`));
  const go = el("div", "race-go");
  if (state.host === state.you)
    go.append(
      button("rematch", () => send({ t: "rematch" }), "race-start-button"),
      el("span", "race-note", "or press enter"),
    );
  else go.append(el("span", "race-note", "Waiting for the host to start a rematch."));
  parts.push(go);
  return parts;
}
