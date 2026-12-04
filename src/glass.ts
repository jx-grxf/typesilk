// The light inside a glass control follows the pointer. One listener for the page; it only writes
// two custom properties on the control under the pointer, and does nothing on touch screens or
// with glass turned off.

const GLASS =
  ".btn, .seg, .nav-pills, .site-nav, .tools, .chip, .site-account, .toggle-word, .theme-card, .board-kinds, .board-languages, .race-options";

let started = false;

export function followPointer(): void {
  if (started || typeof window === "undefined" || window.matchMedia("(hover: none)").matches) return;
  started = true;
  let lit: HTMLElement | null = null;
  document.addEventListener(
    "pointermove",
    (event) => {
      const target =
        document.documentElement.dataset.glass === "off"
          ? null
          : ((event.target as Element).closest?.<HTMLElement>(GLASS) ?? null);
      if (lit && lit !== target) {
        lit.style.removeProperty("--mx");
        lit.style.removeProperty("--my");
      }
      lit = target;
      if (!target) return;
      const box = target.getBoundingClientRect();
      target.style.setProperty("--mx", `${Math.round(event.clientX - box.left)}px`);
      target.style.setProperty("--my", `${Math.round(event.clientY - box.top)}px`);
    },
    { passive: true },
  );
}
