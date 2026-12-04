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

// Chromium can bend what is behind a floating panel with an SVG displacement map in
// backdrop-filter. Safari can't, so it keeps the plain blur from glass.css and nothing flickers.
// The map follows Snell's law over a rounded bezel and is drawn once per panel size.

type Brands = { userAgentData?: { brands?: { brand: string }[] } };

const SVG = "http://www.w3.org/2000/svg";
const INDEX = 1.5;
const BEZEL = 22;
const MAX_FILTERS = 24;

const filters = new Map<string, SVGFilterElement>();
const watched = new WeakSet<HTMLElement>();
const waits = new WeakMap<HTMLElement, number>();
let defs: SVGSVGElement | null = null;
let sizes: ResizeObserver | undefined;
let bend: number[] | undefined;

function canRefract(): boolean {
  if (typeof window === "undefined" || document.documentElement.dataset.glass === "off") return false;
  if (window.matchMedia("(prefers-reduced-transparency: reduce)").matches) return false;
  return (navigator as Navigator & Brands).userAgentData?.brands?.some((b) => b.brand === "Chromium") ?? false;
}

/** How far light is bent across the bezel, from the rim (0) inward, for a squircle profile. 1 at the rim. */
function bendProfile(samples = 64): number[] {
  const values: number[] = [];
  for (let i = 0; i < samples; i++) {
    const t = (i + 0.5) / samples;
    const slope = (1 - t) ** 3 * (1 - (1 - t) ** 4) ** -0.75;
    const incidence = Math.atan(slope);
    values.push(Math.tan(incidence - Math.asin(Math.sin(incidence) / INDEX)));
  }
  const max = Math.max(...values);
  return values.map((value) => value / max);
}

/** A displacement map at half size: red and green carry the inward pull, 128 is none. */
function mapFor(width: number, height: number, radius: number): string {
  bend ??= bendProfile();
  const w = Math.ceil(width / 2);
  const h = Math.ceil(height / 2);
  const r = Math.min(radius / 2, w / 2, h / 2);
  const bezel = Math.min(BEZEL / 2, r + 4, w / 2, h / 2);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const context = canvas.getContext("2d")!;
  const image = context.createImageData(w, h);
  const data = image.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const cx = x + 0.5 - w / 2;
      const cy = y + 0.5 - h / 2;
      const px = Math.abs(cx) - (w / 2 - r);
      const py = Math.abs(cy) - (h / 2 - r);
      const outside = Math.hypot(Math.max(px, 0), Math.max(py, 0)) + Math.min(Math.max(px, py), 0) - r;
      const depth = -outside;
      let dx = 0;
      let dy = 0;
      if (depth > 0 && depth < bezel) {
        let nx = 0;
        let ny = 0;
        if (px > 0 && py > 0) {
          const length = Math.hypot(px, py) || 1;
          nx = (Math.sign(cx) * px) / length;
          ny = (Math.sign(cy) * py) / length;
        } else if (px > py) nx = Math.sign(cx);
        else ny = Math.sign(cy);
        const strength = bend[Math.min(bend.length - 1, Math.floor((depth / bezel) * bend.length))]!;
        dx = -nx * strength;
        dy = -ny * strength;
      }
      const i = (y * w + x) * 4;
      data[i] = Math.round(128 + dx * 127);
      data[i + 1] = Math.round(128 + dy * 127);
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  return canvas.toDataURL("image/png");
}

function filterFor(width: number, height: number, radius: number): string {
  const id = `glass-bend-${width}x${height}x${Math.round(radius)}`;
  const known = filters.get(id);
  if (known) return id;
  if (!defs) {
    defs = document.createElementNS(SVG, "svg");
    defs.setAttribute("aria-hidden", "true");
    defs.setAttribute("width", "0");
    defs.setAttribute("height", "0");
    defs.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none";
    document.body.append(defs);
  }
  if (filters.size >= MAX_FILTERS) {
    const [oldest, node] = filters.entries().next().value as [string, SVGFilterElement];
    node.remove();
    filters.delete(oldest);
  }
  const filter = document.createElementNS(SVG, "filter");
  filter.id = id;
  for (const [name, value] of [
    ["x", "0"],
    ["y", "0"],
    ["width", String(width)],
    ["height", String(height)],
    ["filterUnits", "userSpaceOnUse"],
    ["color-interpolation-filters", "sRGB"],
  ] as const)
    filter.setAttribute(name, value);
  filter.innerHTML = `<feGaussianBlur in="SourceGraphic" stdDeviation="12" result="blur"/>
    <feColorMatrix in="blur" type="saturate" values="1.8" result="tinted"/>
    <feImage href="${mapFor(width, height, radius)}" x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="none" result="map"/>
    <feDisplacementMap in="tinted" in2="map" scale="${BEZEL}" xChannelSelector="R" yChannelSelector="G"/>`;
  defs.append(filter);
  filters.set(id, filter);
  return id;
}

function applyBend(panel: HTMLElement): void {
  const width = Math.round(panel.offsetWidth);
  const height = Math.round(panel.offsetHeight);
  if (!canRefract() || width < 48 || height < 48) {
    panel.style.removeProperty("backdrop-filter");
    return;
  }
  const radius = Number.parseFloat(getComputedStyle(panel).borderTopLeftRadius) || 0;
  panel.style.backdropFilter = `url(#${filterFor(width, height, radius)})`;
}

/**
 * Bends the backdrop of a floating panel (a menu, the palette) at its rim, in Chromium only.
 * While the panel changes size it falls back to the plain blur and gets a new map once it rests.
 */
export function refract(panel: HTMLElement): void {
  if (!canRefract()) {
    panel.style.removeProperty("backdrop-filter");
    return;
  }
  if (!watched.has(panel)) {
    watched.add(panel);
    sizes ??= new ResizeObserver((entries) => {
      for (const { target } of entries) {
        const node = target as HTMLElement;
        node.style.removeProperty("backdrop-filter");
        clearTimeout(waits.get(node));
        waits.set(
          node,
          window.setTimeout(() => applyBend(node), 140),
        );
      }
    });
    sizes.observe(panel);
    return;
  }
  applyBend(panel);
}
