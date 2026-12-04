// A small menu that opens from a button: the specialty modes, the language and the theme. It is an
// overlay, so it gets a surface; it opens on --spring-snappy and gets out of the way the moment
// someone starts typing, because a key that isn't for the menu closes it and goes to the test.

import { refract } from "./glass";

export type MenuItem = {
  value: string;
  label: string;
  note?: string;
  /** A theme name: the row shows a swatch drawn in that theme. */
  swatch?: string;
  /** Why it can't be picked yet, or null once it can. */
  locked?: string | null;
};

let open: Menu | null = null;

export const menuOpen = (): boolean => open !== null;

export function closeMenus(): void {
  open?.close(false);
}

/** Keys go to an open menu first. Returns true when the menu used the key. */
export function menuKey(event: KeyboardEvent): boolean {
  return open?.key(event) ?? false;
}

export class Menu {
  readonly root = document.createElement("div");
  private readonly list = document.createElement("div");
  private readonly highlight = document.createElement("span");
  private rows: HTMLButtonElement[] = [];
  private items: MenuItem[] = [];
  private index = 0;
  private current = "";

  constructor(
    readonly trigger: HTMLButtonElement,
    label: string,
    private readonly onPick: (value: string) => void,
    private readonly onPreview?: (value: string | null) => void,
  ) {
    this.root.className = "menu";
    this.root.inert = true;
    this.list.className = "menu-list";
    this.list.setAttribute("role", "menu");
    this.list.setAttribute("aria-label", label);
    this.highlight.className = "menu-hl";
    this.highlight.setAttribute("aria-hidden", "true");
    this.list.append(this.highlight);
    this.root.append(this.list);
    document.body.append(this.root);
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "false");
    trigger.addEventListener("click", () => (this.isOpen ? this.close(false) : this.open()));
    this.list.addEventListener("pointermove", (event) => {
      const row = (event.target as HTMLElement).closest<HTMLButtonElement>(".menu-item");
      const at = row ? this.rows.indexOf(row) : -1;
      if (at >= 0 && at !== this.index) this.select(at, false);
    });
  }

  get isOpen(): boolean {
    return open === this;
  }

  set(items: MenuItem[], current: string): void {
    this.items = items;
    this.current = current;
    this.rows.forEach((row) => row.remove());
    this.rows = items.map((item, i) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "menu-item";
      row.setAttribute("role", "menuitemradio");
      row.setAttribute("aria-checked", String(item.value === current));
      row.tabIndex = -1;
      if (item.swatch) {
        const swatch = document.createElement("span");
        swatch.className = "menu-swatch";
        swatch.dataset.theme = item.swatch;
        swatch.setAttribute("aria-hidden", "true");
        swatch.innerHTML = "<span>Aa</span><i></i>";
        row.append(swatch);
      }
      const text = document.createElement("span");
      text.className = "menu-text";
      const name = document.createElement("b");
      name.textContent = item.label;
      text.append(name);
      const note = item.locked ?? item.note;
      if (note) {
        const small = document.createElement("small");
        small.textContent = note;
        text.append(small);
      }
      row.append(text);
      if (item.locked) {
        row.disabled = true;
        row.classList.add("locked");
      }
      row.addEventListener("click", () => this.pick(i));
      this.list.append(row);
      return row;
    });
  }

  open(): void {
    if (open && open !== this) open.close(false);
    open = this;
    this.place();
    this.root.inert = false;
    this.root.classList.add("open");
    refract(this.root);
    this.trigger.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", this.outside, true);
    window.addEventListener("resize", this.dismiss);
    const at = Math.max(
      0,
      this.items.findIndex((item) => item.value === this.current),
    );
    this.select(at, true);
  }

  /**
   * `refocus` hands focus back to the button, for someone who opened it from the keyboard.
   * A pick keeps the preview on screen, so the change it makes doesn't flash the old look first.
   */
  close(refocus: boolean, revert = true): void {
    if (open !== this) return;
    open = null;
    this.root.classList.remove("open");
    this.root.inert = true;
    this.trigger.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", this.outside, true);
    window.removeEventListener("resize", this.dismiss);
    if (revert) this.onPreview?.(null);
    if (refocus) this.trigger.focus();
    else if (this.root.contains(document.activeElement) || document.activeElement === this.trigger) {
      (document.activeElement as HTMLElement).blur();
    }
  }

  key(event: KeyboardEvent): boolean {
    const count = this.rows.length;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      let next = this.index;
      for (let tries = 0; tries < count; tries++) {
        next = (next + step + count) % count;
        if (!this.rows[next]?.disabled) break;
      }
      this.select(next, true);
      return true;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      this.pick(this.index);
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      this.close(true);
      return true;
    }
    // anything else is typing: the menu steps aside and the key goes on to the test
    this.close(false);
    return false;
  }

  private pick(at: number): void {
    const item = this.items[at];
    if (!item || item.locked) return;
    this.current = item.value;
    this.close(false, false);
    this.onPick(item.value);
  }

  private select(at: number, focus: boolean): void {
    const row = this.rows[at];
    if (!row) return;
    this.index = at;
    this.rows.forEach((other) => other.classList.toggle("active", other === row));
    this.highlight.style.transform = `translate(${row.offsetLeft}px, ${row.offsetTop}px)`;
    this.highlight.style.width = `${row.offsetWidth}px`;
    this.highlight.style.height = `${row.offsetHeight}px`;
    this.highlight.classList.add("on");
    if (focus) row.focus({ preventScroll: true });
    const item = this.items[at];
    if (item && !item.locked) this.onPreview?.(item.value);
  }

  /** Opens towards the side with more room, so it works with the setup at the bottom or on top. */
  private place(): void {
    const box = this.trigger.getBoundingClientRect();
    const above = box.top > window.innerHeight / 2;
    this.root.dataset.side = above ? "above" : "below";
    this.root.style.top = above ? "" : `${box.bottom + 8}px`;
    this.root.style.bottom = above ? `${window.innerHeight - box.top + 8}px` : "";
    const width = this.root.offsetWidth || 300;
    const left = Math.min(Math.max(box.left - 4, 12), window.innerWidth - width - 12);
    this.root.style.left = `${left}px`;
    this.root.style.transformOrigin = `${box.left + box.width / 2 - left}px ${above ? "100%" : "0"}`;
  }

  private outside = (event: PointerEvent): void => {
    const target = event.target as Node;
    if (this.root.contains(target) || this.trigger.contains(target)) return;
    this.close(false);
  };

  private dismiss = (): void => this.close(false);
}
