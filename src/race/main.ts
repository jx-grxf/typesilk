import "@fontsource-variable/jetbrains-mono/wght.css";
import "../styles/typing.css";
import { currentAccount, loadAccount } from "../account";
import { awardBadges, type Badge } from "../badges";
import { loadChromeAccount, showAccount } from "../chrome";
import { onLive, setLiveStatus } from "../live";
import { recordRace } from "../profile";
import { ProfileStore } from "../profile-store";
import { RACE_CODE, type RaceNote, type RoomState, raceWords, type ServerMessage } from "../race-protocol";
import { loadSettings } from "../settings";
import { browserStorage } from "../storage";
import { friendsOnlineView, inviteLine } from "./friends-online";
import { RaceRunner } from "./runner";
import { type CloseReason, RaceSocket } from "./socket";
import { lobbyView, nameForm, paintRaceNote, paintTracks, resultsView, startView, tracksView } from "./view";

// The race page: wires the socket, the runner and the views together and keeps the room's state.

const NAME_KEY = "typesilk.raceName";
const PROGRESS_EVERY_MS = 150;

const CLOSED: Record<CloseReason, string> = {
  removed: "You were removed from this room.",
  refused: "This room is full, already racing, or doesn't exist. Open a new one.",
  kicked: "The room closed the connection. Reload to rejoin.",
  dropped: "The connection dropped. Reload to rejoin.",
};

const main = document.getElementById("race")!;
const status = document.getElementById("race-status")!;
const store = new ProfileStore();
const settings = loadSettings();

let room: RoomState | null = null;
let sentChars = 0;
let progressTimer = 0;
let recordedRound = 0;
let earned: Badge[] = [];
let startedAt = 0;
const roundNotes = new Map<string, RaceNote>();

const socket = new RaceSocket({ message: receive, close: closed });
const runner = new RaceRunner({
  finish: (log) => {
    socket.send({ t: "finish", log });
    setStatus("The server is checking your run.");
  },
});

function setStatus(text: string): void {
  status.textContent = text;
}

function readStoredName(): string {
  try {
    return browserStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

function storeName(name: string): void {
  try {
    browserStorage.setItem(NAME_KEY, name);
  } catch {
    // private windows may refuse; the name is asked again next time
  }
}

function askName(code: string): void {
  const { form, input } = nameForm(readStoredName(), setStatus, (name) => {
    storeName(name);
    connect(code, name);
  });
  status.before(form);
  input.focus();
}

function connect(code: string, name: string | null): void {
  setStatus("Joining the room.");
  socket.connect(code, name);
}

function closed(reason: CloseReason): void {
  clearInterval(progressTimer);
  setLiveStatus("online");
  if (reason === "removed") {
    room = null;
    main.querySelectorAll(".race-view").forEach((node) => node.remove());
    runner.root.hidden = true;
    runner.racing = false;
    document.body.classList.remove("racing");
  }
  setStatus(CLOSED[reason]);
}

const me = () => room?.players.find((p) => p.id === room!.you);
const opponent = () => room?.players.find((p) => p.id !== room!.you && !p.left);

function receive(message: ServerMessage): void {
  if (message.t === "error") {
    console.warn("race error", message.code);
    return;
  }
  if (message.t === "progress") {
    const player = room?.players.find((p) => p.id === message.id);
    if (player) player.chars = message.chars;
    paint();
    runner.showOpponent(opponent());
    return;
  }
  if (message.t === "note") {
    roundNotes.set(message.id, message.note);
    paintRaceNote(main, message.id, message.note);
    return;
  }
  const previous = room;
  room = message;
  if (message.phase !== "done") roundNotes.clear();
  if (message.phase === "countdown" && message.seed !== null && previous?.round !== message.round) startRound(message);
  render(previous);
}

function startRound(state: RoomState): void {
  sentChars = 0;
  earned = [];
  if (!runner.root.isConnected) status.before(runner.root);
  runner.start(raceWords(state.seed!, state.setup));
  runner.showOpponent(opponent());
  runner.kick();
}

function render(previous: RoomState | null): void {
  if (!room) return;
  setStatus("");
  main.querySelectorAll(".race-view").forEach((node) => node.remove());
  const view = document.createElement("div");
  view.className = "race-view";
  const send = socket.send.bind(socket);
  if (room.phase === "lobby") view.append(...lobbyView(room, send));
  const invited = room.phase === "lobby" ? inviteLine(room) : null;
  if (invited) view.append(invited);
  const live = room.phase === "countdown" || room.phase === "racing";
  setLiveStatus(live ? "racing" : "online");
  if (live) {
    view.append(tracksView(room, send));
    queueMicrotask(paint);
  }
  view.dataset.phase = room.phase;
  if (room.phase === "done") {
    recordResult(room);
    view.append(...resultsView(room, earned, send, roundNotes));
  }
  runner.root.hidden = !live;
  runner.racing = room.phase === "racing";
  document.body.classList.toggle("racing", live);
  document.body.classList.add("in-room");
  if (!runner.root.isConnected) status.before(runner.root);
  // the head-to-head sits above the text while racing; everything else reads top to bottom
  if (live) runner.root.before(view);
  else status.before(view);
  if (room.phase === "countdown") runner.countdown(room.startsIn ?? 0);
  if (room.phase === "racing") {
    runner.stopCountdown();
    runner.showOpponent(opponent());
    runner.kick();
  }
  if (room.phase === "racing" && previous?.phase !== "racing") {
    startedAt = performance.now();
    clearInterval(progressTimer);
    progressTimer = window.setInterval(sendProgress, PROGRESS_EVERY_MS);
  }
  if (room.phase !== "racing") clearInterval(progressTimer);
}

function paint(): void {
  if (!room) return;
  const elapsed = room.phase === "racing" && startedAt > 0 ? performance.now() - startedAt : 0;
  paintTracks(
    main,
    room,
    runner.words,
    runner.words.length > 0 ? runner.correctChars : null,
    elapsed,
    runner.flowValue,
    runner.cleanStreak,
  );
}

function sendProgress(): void {
  // the speeds keep moving while nobody types, so the tracks repaint on the same beat
  paint();
  if (runner.words.length === 0 || runner.done) return;
  const chars = runner.correctChars;
  if (chars === sentChars) return;
  sentChars = chars;
  socket.send({ t: "progress", chars });
}

/** Counts the race on the profile once, with the margin when this side won against a counted finish. */
function recordResult(state: RoomState): void {
  if (recordedRound === state.round) return;
  const mine = me()?.finish;
  if (!mine?.place) return;
  recordedRound = state.round;
  const other = state.players.find((p) => p.id !== state.you);
  const won = mine.place === 1 && other !== undefined;
  const margin = won && other.finish?.place ? other.finish.ms - mine.ms : null;
  recordRace(store.profile, won, margin);
  earned = awardBadges(store.profile, null);
  store.save();
}

document.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement;
  if (target.closest("input, textarea")) return;
  if (event.key === "Enter" && room?.phase === "lobby") {
    event.preventDefault();
    socket.send({ t: "ready", ready: !(me()?.ready ?? false) });
    return;
  }
  if (event.key === "Enter" && room?.phase === "done" && room.host === room.you) {
    event.preventDefault();
    socket.send({ t: "rematch" });
    return;
  }
  if (runner.key(event)) paint();
});

async function boot(): Promise<void> {
  store.watchVisibility();
  runner.applyLook(settings);
  await document.fonts.ready;
  const code = (location.pathname.split("/")[2] ?? "").toUpperCase();
  if (!RACE_CODE.test(code)) {
    const start = startView(setStatus);
    status.before(start);
    await loadChromeAccount();
    if (currentAccount()?.username) start.append(friendsOnlineView(setStatus));
    return;
  }
  document.title = `Race ${code} | typesilk`;
  const reached = await loadAccount();
  const user = currentAccount();
  showAccount(user);
  if (reached && user) {
    store.connect(user.id);
    if (user.displayName ?? user.username) return connect(code, null);
  }
  askName(code);
}

onLive((change) => {
  if (change === "outgoing" && room?.phase === "lobby") render(room);
});

void boot();
