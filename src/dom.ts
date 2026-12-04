export const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

export const prefersReducedMotion =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;

/**
 * Prefers the browser's hardware-adjacent event.timeStamp when it shares performance.now()'s clock,
 * falling back cleanly if a synthetic event or legacy engine hands back 0 or an epoch timestamp.
 */
export function eventTime(event: Pick<Event, "timeStamp">): number {
  const now = performance.now();
  const ts = event.timeStamp;
  if (Number.isFinite(ts) && ts > 0 && Math.abs(now - ts) < 1000) return ts;
  return now;
}

/** Swaps views as one morph where the browser supports it; elsewhere the change is instant. */
export function withTransition(update: () => void): Promise<void> {
  if (prefersReducedMotion || !document.startViewTransition) {
    update();
    return Promise.resolve();
  }
  const transition = document.startViewTransition(update);
  // a transition the browser drops (the viewport changed size, say) only loses its animation
  transition.ready.catch(() => undefined);
  return transition.updateCallbackDone;
}
