import { accountDialogOpen, closeAccountDialog, trapDialogFocus } from "./account-view";
import type { CustomTextDialog } from "./custom-text";
import { eventTime } from "./dom";
import { menuKey, menuOpen } from "./menu";
import type { Palette } from "./palette";
import type { ProfilePage } from "./profile-page";
import { shareResult } from "./results";
import { toggleReplay } from "./run-replay";
import type { TypingSession } from "./session";
import type { Settings } from "./settings";

export { eventTime };

export type KeyboardContext = {
  settings: Settings;
  session: TypingSession;
  palette: Palette;
  customText: CustomTextDialog;
  profilePage: ProfilePage;
  panelOpen(): boolean;
  setPanel(open: boolean): void;
  openPalette(): void;
  change(patch: Partial<Settings>): void;
};

/**
 * The button, link or field someone moved to with the keyboard. A button that merely kept the
 * focus after a click doesn't count, so space and enter still type and restart as before.
 */
function focusedControl(): HTMLElement | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body || !active.matches(":focus-visible")) return null;
  return active.matches("a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])") ? active : null;
}

/** Keeps tab inside an open dialog: past the last control it wraps to the first, and back. */
function trapFocus(event: KeyboardEvent, dialog: HTMLElement): void {
  const items = [
    ...dialog.querySelectorAll<HTMLElement>("a[href], button:not(:disabled), input:not(:disabled), [tabindex='0']"),
  ].filter((item) => item.offsetParent !== null);
  const first = items[0];
  const last = items[items.length - 1];
  if (!first || !last) return;
  const inside = dialog.contains(document.activeElement) && document.activeElement !== dialog;
  if (event.shiftKey && (document.activeElement === first || !inside)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (document.activeElement === last || !inside)) {
    event.preventDefault();
    first.focus();
  }
}

/** One listener for the whole page; whatever is open on top gets the keys first. */
export function listenForKeys(ctx: KeyboardContext): void {
  const { session, palette, customText, profilePage } = ctx;
  window.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (accountDialogOpen()) {
      if (event.key === "Escape") closeAccountDialog();
      trapDialogFocus(event);
      return;
    }
    if (palette.isOpen || customText.isOpen) return;
    // an open menu takes its own keys; any other key closes it and carries on to the test
    if (menuOpen() && menuKey(event)) return;

    const now = eventTime(event);
    const key = event.key.toLowerCase();
    const mod = event.metaKey || event.ctrlKey;
    if (mod && (key === "k" || (event.shiftKey && key === "p"))) {
      event.preventDefault();
      ctx.openPalette();
      return;
    }
    if (profilePage.isOpen) {
      if (event.key === "Escape" || event.key === "Tab") {
        event.preventDefault();
        profilePage.hide();
        if (event.key === "Tab") void session.restart();
      }
      return;
    }

    if (ctx.panelOpen()) {
      if (event.key === "Escape") ctx.setPanel(false);
      else if (event.key === "Tab") trapFocus(event, document.getElementById("panel")!);
      return;
    }

    // a control reached with the keyboard keeps its keys: tab moves on, enter and space press it,
    // escape hands the keys back to the test, and any other key does that and types
    const focused = focusedControl();
    if (focused) {
      if (event.key === "Tab" || event.key === "Enter" || event.key === " ") return;
      if (event.key.startsWith("Arrow") || event.key === "Home" || event.key === "End") return;
      focused.blur();
      if (event.key === "Escape") {
        event.preventDefault();
        return;
      }
    }
    // shift tab from the test, outside a run, walks into the page's controls instead of restarting
    if (event.key === "Tab" && event.shiftKey && !session.running && !focused) return;

    if (event.key === "Tab") {
      event.preventDefault();
      void session.restart();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (session.running) {
        if (session.openEnded) session.finish(session.elapsed(now));
        else void session.restart();
      } else {
        ctx.setPanel(true);
      }
      return;
    }
    if (session.state === "done") {
      if (event.key === "Enter") void session.restart();
      // nobody stops typing the instant a run ends, and t, c, s and r are common letters
      if (!session.shortcutsReady(now)) return;
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
      if (key === "t" && plain) ctx.change({ mode: "train" });
      if (key === "c" && plain) void shareResult("copy");
      if (key === "s" && plain) void shareResult("save");
      if (key === "r" && plain) toggleReplay();
      return;
    }
    if (session.state === "busy") return;

    if (event.key === "Enter" && event.shiftKey && ctx.settings.mode === "zen" && session.running) {
      event.preventDefault();
      session.finish(session.elapsed(now));
      return;
    }

    const altGraph = event.getModifierState("AltGraph");
    if (event.key === "Backspace") {
      event.preventDefault();
      session.typeBackspace(event.ctrlKey || event.altKey, event.code, now);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !altGraph) return;
    if (event.key === " ") {
      event.preventDefault();
      session.typeSpace(event.code, now);
      return;
    }
    if (event.key.length === 1 && !event.repeat) {
      event.preventDefault();
      session.typeChar(event.key, event.code, now);
    }
  });
}
