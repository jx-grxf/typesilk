import "@fontsource-variable/newsreader/opsz.css";
import "@fontsource-variable/newsreader/opsz-italic.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "@fontsource-variable/jetbrains-mono/wght-italic.css";
import "./styles/tokens.css";
import "./styles/typing.css";
import "./styles/app.css";
import "./styles/profile.css";
import {
  currentAccount,
  friendRequestCount,
  loadAccount,
  onAccountDeleted,
  onBeforeSignOut,
  prepareTicket,
} from "./account";
import {
  fillAvatar,
  onAccountChange,
  openNames,
  openSignIn,
  openVisibility,
  renderPresenceSlot,
  renderPublicProfileSlot,
} from "./account-view";
import { awardBadges } from "./badges";
import { commands } from "./commands";
import { CustomTextDialog } from "./custom-text";
import { dailyNumber } from "./daily";
import { $, prefersReducedMotion, withTransition } from "./dom";
import { takeInvite } from "./friends-api";
import { showFriendsButton } from "./friends-badge";
import { followPointer } from "./glass";
import { listenForKeys } from "./keyboard";
import { startLive } from "./live";
import { mountLiveNotice } from "./live-notice";
import { closeMenus } from "./menu";
import { Palette } from "./palette";
import { levelOf } from "./profile";
import { ProfilePage } from "./profile-page";
import { ProfileStore } from "./profile-store";
import { watchScrollEdges } from "./scroll-edges";
import { TypingSession } from "./session";
import { loadSettings, type Settings, saveSettings, shownTheme } from "./settings";
import { buildSetupBar, type SetupBar } from "./setup-bar";
import { Sound } from "./sound";
import { applySpringTokens } from "./spring";
import { buildQuickTools, type QuickTools, renderTopBar } from "./top-bar";
import { buildPanel, type Segment } from "./ui";
import { LANGUAGES, type Language } from "./words";

// changing any of these throws away the current test
const TEST_KEYS: (keyof Settings)[] = [
  "mode",
  "time",
  "count",
  "quoteLength",
  "customText",
  "customShuffle",
  "language",
  "wordList",
  "punctuation",
  "numbers",
  "textSize",
  "layout",
  "font",
];

const settings = loadSettings();
const entryParams = new URLSearchParams(location.search);
// language landing pages link here; the bare URL stays the canonical one
const requestedLanguage = entryParams.get("lang");
if (requestedLanguage && Object.hasOwn(LANGUAGES, requestedLanguage)) {
  settings.language = requestedLanguage as Language;
  saveSettings(settings);
}
if (entryParams.get("mode") === "daily") {
  if (settings.mode !== "daily") settings.lastMode = settings.mode;
  settings.mode = "daily";
  saveSettings(settings);
}
if (location.search) history.replaceState(null, "", location.pathname);

const root = document.documentElement;
const { soft: springSoft } = applySpringTokens(root);
// asking the system for less transparency draws every control flat, whatever the glass setting says
const lessTransparency = window.matchMedia("(prefers-reduced-transparency: reduce)");
const store = new ProfileStore();
store.watchVisibility();
const sound = new Sound();
sound.warmUp();
const panelEl = $("panel");

let segments: Segment[] = [];
let setupBar: SetupBar | undefined;
let quickTools: QuickTools | undefined;

const session = new TypingSession(settings, store, sound, springSoft, {
  beforeRestart: () => {
    if (profilePage.isOpen) profilePage.hide();
  },
  afterRun: (firstToday) => renderTopBar(store.profile, settings, firstToday),
});

const profilePage = new ProfilePage(
  () => ({ profile: store.profile, language: settings.language }),
  () => {
    if (session.running) void session.restart();
    if (panelOpen()) setPanel(false);
  },
);

const customText = new CustomTextDialog(
  settings,
  () => {
    if (panelOpen()) setPanel(false);
    if (session.running) void session.restart();
  },
  (patch) => change(patch),
);

const palette = new Palette(
  $("palette"),
  $<HTMLInputElement>("palette-input"),
  $("palette-list"),
  $("palette-hl"),
  () =>
    commands({
      settings,
      level: levelOf(store.profile.xp),
      hasWeakKeys: session.weakKeys.length > 0,
      change,
      restart: () => void session.restart(),
      showProfile: () => profilePage.show(),
      openCustom: () => customText.open(),
      openSettings: () => setPanel(true),
      previewTheme: (theme) => {
        root.dataset.theme = theme;
      },
      previewSound: (pack) => void sound.use(pack).then(() => sound.preview()),
    }),
  () => applySettings(),
);

function panelOpen(): boolean {
  return document.body.classList.contains("panel-open");
}

function setPanel(open: boolean): void {
  if (open) closeMenus();
  const wasOpen = panelOpen();
  document.body.classList.toggle("panel-open", open);
  panelEl.inert = !open;
  // a dialog takes the focus, so a screen reader lands in it; closing hands the keys back to the test
  if (open && !wasOpen) panelEl.focus({ preventScroll: true });
  if (!open && wasOpen && panelEl.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  // rows slide in one after another, so the panel reads top to bottom as it opens
  if (open) [...$("panel-body").children].forEach((row, i) => (row as HTMLElement).style.setProperty("--i", String(i)));
  if (open) requestAnimationFrame(() => segments.forEach((seg) => seg.sync()));
}

function openPalette(): void {
  closeMenus();
  if (panelOpen()) setPanel(false);
  // a timed run would keep counting behind the palette
  if (session.running) void session.restart();
  palette.open();
}

function applySettings(): void {
  root.dataset.theme = shownTheme(settings.theme, levelOf(store.profile.xp));
  root.dataset.size = settings.textSize;
  root.dataset.layout = settings.layout;
  root.dataset.font = settings.font;
  root.dataset.caret = settings.caret;
  root.dataset.glass = settings.glass && !lessTransparency.matches ? "on" : "off";
  sound.enabled = settings.sound;
  sound.setVolume(settings.volume);
  void sound.use(settings.soundPack);
  const { stage } = session;
  stage.layout = settings.layout;
  stage.caretStyle = settings.caret;
  stage.setMotion(prefersReducedMotion ? "off" : settings.caretMotion);
  stage.letterFx = settings.letterFx && !prefersReducedMotion;
  $("flow-track").style.display = settings.flowLine ? "" : "none";
  setupBar?.sync();
}

function change(patch: Partial<Settings>): void {
  if (patch.mode === "daily" && settings.mode !== "daily") patch = { ...patch, lastMode: settings.mode };
  if (patch.mode === "custom" && settings.customText.trim() === "" && !("customText" in patch)) customText.open();
  Object.assign(settings, patch);
  saveSettings(settings);
  // a theme change crossfades the whole page instead of repainting colour by colour
  if ("theme" in patch) void withTransition(applySettings);
  else applySettings();
  if ("soundPack" in patch) void sound.use(settings.soundPack).then(() => sound.preview());
  renderTopBar(store.profile, settings);
  if ("theme" in patch) quickTools?.sync();
  if ("ghost" in patch) session.syncGhost();
  if (TEST_KEYS.some((key) => key in patch)) {
    session.prefetchRanked();
    void session.restart();
  } else if ("caret" in patch) session.redrawCaret();
}

function buildControls(): void {
  setupBar = buildSetupBar($("controls-left"), $("controls-right"), settings, change, () => customText.open());
  segments = [...setupBar.segments];
  quickTools = buildQuickTools({
    settings,
    level: () => levelOf(store.profile.xp),
    change,
    preview: (theme) => {
      root.dataset.theme = theme ?? shownTheme(settings.theme, levelOf(store.profile.xp));
    },
    openPalette,
  });
}

const profileReset = {
  prompt: (): string => (store.signedIn() ? "clear on every device?" : "really?"),
  run: async (): Promise<boolean> => {
    if (!(await store.reset())) return false;
    void session.restart();
    return true;
  },
};

listenForKeys({ settings, session, palette, customText, profilePage, panelOpen, setPanel, openPalette, change });
followPointer();
watchScrollEdges();

let lastPointer = { x: -1, y: -1 };
window.addEventListener("pointermove", (event) => {
  if (!document.body.classList.contains("focus")) return;
  if (lastPointer.x >= 0 && Math.hypot(event.clientX - lastPointer.x, event.clientY - lastPointer.y) > 6) {
    document.body.classList.add("pointer-awake");
  }
  lastPointer = { x: event.clientX, y: event.clientY };
});
window.addEventListener("keydown", () => document.body.classList.remove("pointer-awake"));

window.addEventListener("resize", () => {
  segments.forEach((seg) => seg.sync());
  session.remeasure();
});

// "type" leaves the daily for the mode from before it; the logo and the profile's back link don't
$("type-link").addEventListener("click", () => {
  if (settings.mode === "daily") change({ mode: settings.lastMode });
});
$("daily-link").addEventListener("click", (event) => {
  (event.currentTarget as HTMLElement).blur();
  if (settings.mode === "daily") void session.restart();
  else change({ mode: "daily" });
});
$("open-settings").addEventListener("click", (event) => {
  (event.currentTarget as HTMLElement).blur();
  setPanel(true);
});
$("close-settings").addEventListener("click", () => setPanel(false));
$("backdrop").addEventListener("click", () => {
  setPanel(false);
  palette.close();
  customText.close();
});

// touch screens get a note instead of a test they can't take, until a real key arrives
if (window.matchMedia("(hover: none) and (pointer: coarse)").matches) {
  document.body.classList.add("touch");
  const noticeKeyboard = (event: KeyboardEvent): void => {
    // a phone's on-screen keyboard fires keys too, but only into a field it opened for
    if ((event.target as HTMLElement).matches?.("input, textarea")) return;
    document.body.classList.add("has-keyboard");
    window.removeEventListener("keydown", noticeKeyboard, { capture: true });
  };
  window.addEventListener("keydown", noticeKeyboard, { capture: true });
}

async function boot(): Promise<void> {
  if (/Mac|iPhone|iPad/.test(navigator.platform)) {
    document.querySelectorAll(".palette-key").forEach((key) => {
      key.textContent = "⌘k";
    });
    $("custom-key").textContent = "⌘ enter";
  }
  const version = $<HTMLAnchorElement>("version");
  version.textContent = `v${__APP_VERSION__}`;
  version.href = `https://github.com/jx-grxf/typesilk/releases/tag/v${__APP_VERSION__}`;
  buildControls();
  segments.push(...buildPanel($("panel-body"), settings, change, profileReset, () => levelOf(store.profile.xp)));
  applySettings();
  renderTopBar(store.profile, settings);
  await session.fontsReady();
  // badges for what someone already did before badges existed, without a fanfare
  if (awardBadges(store.profile, null).length > 0) store.save();
  segments.forEach((seg) => seg.sync());
  session.newTest();
  if (location.pathname === "/me") profilePage.show(false);
}

function renderAccountChrome(): void {
  const user = currentAccount();
  startLive(user);
  mountLiveNotice();
  showFriendsButton($<HTMLAnchorElement>("friends-button"), user, friendRequestCount());
  const button = $("profile-button");
  fillAvatar(button.querySelector<HTMLElement>(".mini-avatar")!);
  button.classList.toggle("signed-in", user !== null);
  button.querySelector<HTMLElement>(".profile-label")!.textContent =
    user?.displayName ?? user?.username ?? "your profile";
  profilePage.refresh();
  renderPublicProfileSlot($("public-profile-slot"));
  renderPresenceSlot($("presence-slot"));
  if (settings.mode === "daily") prepareTicket(dailyNumber(), settings.language);
  session.prefetchRanked();
}

function syncAccount(): void {
  const user = currentAccount();
  if (user) store.connect(user.id);
  else store.disconnect();
}

store.onChange(() => {
  // badges for totals that only add up across devices, earned quietly like the ones at boot
  if (awardBadges(store.profile, null).length > 0) store.save();
  renderTopBar(store.profile, settings);
  // a synced profile can bring the level a saved theme needs
  root.dataset.theme = shownTheme(settings.theme, levelOf(store.profile.xp));
  profilePage.refresh();
});
onBeforeSignOut(() => store.flush());
onAccountDeleted(() => store.release());

// a boot that fails part way still shows the page, and the error still reaches the console
void boot().finally(() => document.body.classList.add("ready"));

/** An invite link opened before signing in picks up again once the account has a name and has answered who sees it. */
function followInvite(): void {
  const user = currentAccount();
  if (!user?.username || !user.visibilityAsked) return;
  const code = takeInvite();
  if (code) location.assign(`/friends/${code}`);
}

onAccountChange(() => {
  syncAccount();
  renderAccountChrome();
  followInvite();
});
void loadAccount().then((reached) => {
  // offline is not signed out: keep showing the account's stats from the last visit
  if (reached) syncAccount();
  renderAccountChrome();
  const signin = entryParams.get("signin");
  const user = currentAccount();
  if (signin === "failed") openSignIn("That sign-in didn't work. Try again.");
  else if (signin === "blocked") openSignIn("This account is blocked from the board.");
  else if (signin === "timeout") openSignIn("This account is on a timeout. Try again later.");
  else if (signin === "friends" && !user) openSignIn("Sign in to add friends.");
  else if (user && !user.username) openNames(entryParams.get("name") ?? "");
  else if (user && !user.visibilityAsked) openVisibility();
  else followInvite();
});

// the dev server serves modules that change on every save, so only the built site works offline
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => undefined));
}
