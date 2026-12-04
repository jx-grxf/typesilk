// Tells the bars when content scrolls under them, for the results and /me. The scroller gets
// fade-top and fade-bottom for its mask, and the body under-top and under-bottom for the bars'
// glass. It only listens to scrolling and to the calls below, never to typing, and it leaves the
// classes alone during a run.

let pending = 0;

function visibleScroller(): HTMLElement | null {
  const body = document.body;
  if (body.classList.contains("show-profile")) return document.getElementById("profile");
  if (body.classList.contains("show-results")) return document.getElementById("results");
  return null;
}

function update(): void {
  pending = 0;
  const body = document.body;
  if (body.classList.contains("running")) return;
  const scroller = visibleScroller();
  let top = false;
  let bottom = false;
  if (scroller) {
    const inner = getComputedStyle(scroller).overflowY !== "visible";
    if (inner) {
      top = scroller.scrollTop > 1;
      bottom = scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1;
    } else {
      // a narrow /me flows with the page, so the page scrolls under the top bar and nothing under the bottom
      top = (document.scrollingElement?.scrollTop ?? 0) > 1;
    }
    scroller.classList.toggle("fade-top", inner && top);
    scroller.classList.toggle("fade-bottom", inner && bottom);
  }
  body.classList.toggle("under-top", top);
  body.classList.toggle("under-bottom", bottom);
}

/** Looks again on the next frame, after a view was drawn or swapped. */
export function refreshScrollEdges(): void {
  if (!pending) pending = requestAnimationFrame(update);
}

export function watchScrollEdges(): void {
  for (const id of ["results", "profile"]) {
    document.getElementById(id)?.addEventListener("scroll", refreshScrollEdges, { passive: true });
  }
  window.addEventListener("scroll", refreshScrollEdges, { passive: true });
  window.addEventListener("resize", refreshScrollEdges);
}
