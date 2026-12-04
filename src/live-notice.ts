import "./styles/live.css";
import { avatarNode } from "./avatar";
import { answerInvite, onLive, ownStatus, type PendingInvite, pendingInvites } from "./live";

// The race invite, bottom right on any open typesilk page. It waits while this tab is in a run,
// so nobody is pulled out mid-test, and goes once it is answered or runs out.

let box: HTMLElement | null = null;
let shownId: string | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;

const clock = (ms: number): string => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

function build(invite: PendingInvite): HTMLElement {
  const notice = document.createElement("aside");
  notice.className = "live-notice";
  notice.setAttribute("role", "status");

  const face = document.createElement("span");
  face.className = "live-notice-face";
  face.append(avatarNode(invite.from));

  const text = document.createElement("p");
  const name = document.createElement("strong");
  name.textContent = invite.fromName ?? invite.from;
  const time = document.createElement("span");
  time.className = "live-notice-time";
  // a countdown read out every second would drown the screen reader
  time.setAttribute("aria-hidden", "true");
  text.append(name, " wants to race", time);

  const later = document.createElement("button");
  later.type = "button";
  later.className = "btn small quiet";
  later.textContent = "not now";
  later.addEventListener("click", () => answerInvite(invite.id, false));

  const join = document.createElement("button");
  join.type = "button";
  join.className = "btn small primary";
  join.textContent = "race";
  join.addEventListener("click", () => {
    answerInvite(invite.id, true);
    location.assign(`/race/${invite.code}`);
  });

  const actions = document.createElement("div");
  actions.className = "live-notice-actions";
  actions.append(later, join);
  notice.append(face, text, actions);
  return notice;
}

function tick(): void {
  const invite = pendingInvites().find((other) => other.id === shownId);
  if (!invite) return render();
  const time = box?.querySelector<HTMLElement>(".live-notice-time");
  if (time) time.textContent = clock(invite.deadline - Date.now());
}

function hide(): void {
  if (ticker) clearInterval(ticker);
  ticker = null;
  shownId = null;
  const leaving = box;
  box = null;
  if (!leaving) return;
  leaving.classList.remove("open");
  setTimeout(() => leaving.remove(), 300);
}

function render(): void {
  // in a run the invite waits; it shows the moment the run is over, if it is still good
  const invite = ownStatus() === "online" ? pendingInvites()[0] : undefined;
  if (!invite) return hide();
  if (invite.id === shownId) return;
  hide();
  shownId = invite.id;
  box = build(invite);
  document.body.append(box);
  tick();
  ticker = setInterval(tick, 1000);
  // no focus grab: on the test page the next key belongs to the words
  requestAnimationFrame(() => box?.classList.add("open"));
}

let mounted = false;

/** Shows race invites on this page from now on. Safe to call more than once. */
export function mountLiveNotice(): void {
  if (mounted || typeof document === "undefined") return;
  mounted = true;
  onLive((change) => {
    if (change === "invites" || change === "status") render();
  });
  render();
}
