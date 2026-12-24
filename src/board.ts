import { avatarNode } from "./avatar";
import { loadChromeAccount } from "./chrome";
import { dailyNumber } from "./daily";
import { RANKED_LENGTHS, type RankedMode, type RankedSetup, rankedSetup } from "./ranked";
import { browserStorage } from "./storage";
import { SETTINGS_KEY } from "./themes";
import { LANGUAGES, type Language } from "./words";

type Entry = { rank: number; username: string; displayName: string; wpm: number; accuracy: number };
type Board = {
  total: number;
  you: { rank: number; wpm: number; accuracy: number } | null;
  entries: Entry[];
};

const LANGUAGE_NAMES = Object.keys(LANGUAGES) as Language[];

type StoredSettings = { language?: string; mode?: string; time?: number; count?: number };

function storedSettings(): StoredSettings {
  try {
    return JSON.parse(browserStorage.getItem(SETTINGS_KEY) ?? "{}") as StoredSettings;
  } catch (error) {
    console.warn("settings unreadable", error);
    return {};
  }
}

function storedLanguage(): Language {
  const stored = storedSettings().language;
  return stored && Object.hasOwn(LANGUAGES, stored) ? (stored as Language) : "english";
}

const params = new URLSearchParams(location.search);
const requestedLanguage = params.get("lang");
const language: Language =
  requestedLanguage && Object.hasOwn(LANGUAGES, requestedLanguage) ? (requestedLanguage as Language) : storedLanguage();
const requestedDay = Number(params.get("day"));
const today = dailyNumber();
const day = Number.isInteger(requestedDay) && requestedDay >= 1 && requestedDay <= today + 1 ? requestedDay : today;

const pageUrl = (nextDay: number, nextLanguage: Language): string => `/daily?day=${nextDay}&lang=${nextLanguage}`;

const allTime = params.get("board") === "all-time";

/** The setup in the address, else the one last typed if it ranks, else time 30. */
function chosenSetup(): RankedSetup {
  const mode = params.get("mode");
  const length = Number(params.get("length"));
  if ((mode === "time" || mode === "words") && (RANKED_LENGTHS[mode] as readonly number[]).includes(length))
    return { mode, length, language };
  const stored = storedSettings();
  const typed = rankedSetup({
    mode: stored.mode ?? "time",
    time: Number(stored.time ?? 30),
    count: Number(stored.count ?? 50),
    language,
    wordList: "200",
    punctuation: false,
    numbers: false,
  });
  return typed ?? { mode: "time", length: 30, language };
}

const setup = chosenSetup();
const allTimeUrl = (next: RankedSetup): string =>
  `/daily?board=all-time&mode=${next.mode}&length=${next.length}&lang=${next.language}`;

function link(href: string, label: string, current: boolean): HTMLAnchorElement {
  const node = document.createElement("a");
  node.href = href;
  node.textContent = label;
  if (current) node.setAttribute("aria-current", "true");
  return node;
}

function renderAllTimeChrome(): void {
  const [daily, all] = document.querySelectorAll<HTMLAnchorElement>("#board-kinds a");
  daily?.removeAttribute("aria-current");
  all?.setAttribute("aria-current", "true");
  if (all) all.href = allTimeUrl(setup);
  if (daily) daily.href = pageUrl(today, setup.language);
  document.title = "All-time typing leaderboard | typesilk";
  document.getElementById("board-title")!.textContent = "All time";
  document.getElementById("board-lead")!.textContent =
    "The fastest run each typist has made on a plain setup: the short word list, no punctuation, no numbers. The server replays every keystroke before it ranks a run.";
  const start = document.getElementById("board-start") as HTMLAnchorElement;
  start.href = "/";
  start.textContent = "Type a test";
  const setups = document.getElementById("board-setups")!;
  setups.hidden = false;
  for (const mode of Object.keys(RANKED_LENGTHS) as RankedMode[]) {
    for (const length of RANKED_LENGTHS[mode]) {
      const current = mode === setup.mode && length === setup.length;
      setups.append(link(allTimeUrl({ ...setup, mode, length }), `${mode} ${length}`, current));
    }
  }
  const languages = document.getElementById("board-languages")!;
  for (const name of LANGUAGE_NAMES) {
    languages.append(link(allTimeUrl({ ...setup, language: name }), name, name === setup.language));
  }
}

function renderChrome(): void {
  if (allTime) {
    renderAllTimeChrome();
    return;
  }
  const all = document.querySelectorAll<HTMLAnchorElement>("#board-kinds a")[1];
  if (all) all.href = allTimeUrl(setup);
  document.getElementById("board-title")!.textContent = `Daily #${day}`;
  const languages = document.getElementById("board-languages")!;
  for (const name of LANGUAGE_NAMES) {
    const link = document.createElement("a");
    link.href = pageUrl(day, name);
    link.textContent = name;
    if (name === language) link.setAttribute("aria-current", "true");
    languages.append(link);
  }
  const days = document.getElementById("board-days")!;
  if (day > 1) {
    const previous = document.createElement("a");
    previous.href = pageUrl(day - 1, language);
    previous.textContent = `← #${day - 1}`;
    days.append(previous);
  }
  if (day < today) {
    const next = document.createElement("a");
    next.href = pageUrl(day + 1, language);
    next.textContent = `#${day + 1} →`;
    days.append(next);
  }
}

function row(entry: Entry): HTMLElement {
  const node = document.createElement("li");
  const rank = document.createElement("span");
  rank.className = "board-rank";
  rank.textContent = String(entry.rank);
  const who = document.createElement("span");
  who.className = "board-who";
  const face = document.createElement("span");
  face.className = "board-face";
  face.append(avatarNode(entry.username));
  const name = document.createElement("b");
  name.textContent = entry.displayName;
  const handle = document.createElement("small");
  handle.textContent = `@${entry.username}`;
  who.append(face, name, handle);
  const speed = document.createElement("span");
  speed.className = "board-wpm";
  speed.textContent = String(Math.round(entry.wpm));
  const accuracy = document.createElement("span");
  accuracy.className = "board-acc";
  accuracy.textContent = `${Math.floor(entry.accuracy)}%`;
  node.append(rank, who, speed, accuracy);
  return node;
}

/** A row of tabs too wide for a phone scrolls sideways, and fades out on the side that has more. */
function fadeOverflow(nav: HTMLElement): void {
  const update = (): void => {
    const more = nav.scrollWidth - nav.clientWidth;
    const start = nav.scrollLeft > 1;
    const end = more > 1 && nav.scrollLeft < more - 1;
    nav.dataset.fade = start && end ? "both" : start ? "start" : end ? "end" : "none";
  };
  nav.addEventListener("scroll", update, { passive: true });
  new ResizeObserver(update).observe(nav);
  // a chosen option past the edge of a narrow track would be invisible, so the track starts at it
  const current = nav.querySelector<HTMLElement>("[aria-current]");
  if (current && nav.scrollWidth > nav.clientWidth) {
    const offset = current.getBoundingClientRect().left - nav.getBoundingClientRect().left;
    nav.scrollLeft += offset - (nav.clientWidth - current.offsetWidth) / 2;
  }
  update();
}

async function load(): Promise<void> {
  const status = document.getElementById("board-status")!;
  const list = document.getElementById("board-list")!;
  // column heads over an empty list would read as a broken table
  const columns = document.querySelector<HTMLElement>(".board-columns")!;
  columns.hidden = true;
  status.classList.remove("empty");
  status.textContent = "Loading…";
  try {
    const response = await fetch(
      allTime ? `/api/leaderboard/${setup.mode}/${setup.length}/${setup.language}` : `/api/daily/${day}/${language}`,
    );
    if (!response.ok) throw new Error(String(response.status));
    const board = (await response.json()) as Board;
    list.replaceChildren(...board.entries.map(row));
    columns.hidden = board.entries.length === 0;
    // your own row stands out when you made the list
    const you = board.you;
    if (you) {
      const mine = board.entries.findIndex((entry) => entry.rank === you.rank && entry.wpm === you.wpm);
      list.children[mine]?.classList.add("you");
    }
    if (board.you) {
      status.textContent = `You're #${board.you.rank} of ${board.total}, ${Math.round(board.you.wpm)} wpm.`;
    } else if (board.total === 0) {
      status.textContent = "Nobody is on this board yet.";
      status.classList.add("empty");
    } else {
      status.textContent = board.total === 1 ? "1 typist." : `${board.total} typists.`;
    }
  } catch (error) {
    console.warn("board unavailable", error);
    status.textContent = "The board isn't available right now.";
    status.classList.add("empty");
  }
}

renderChrome();
for (const id of ["board-kinds", "board-setups", "board-languages"]) fadeOverflow(document.getElementById(id)!);
void load();
void loadChromeAccount();
