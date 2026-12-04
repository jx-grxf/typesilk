import "@fontsource-variable/newsreader/opsz.css";
import "@fontsource-variable/newsreader/opsz-italic.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "@fontsource-variable/jetbrains-mono/wght-italic.css";
import "./styles/tokens.css";
import "./styles/typing.css";
import "./styles/app.css";
import "./styles/profile.css";
import "./styles/design.css";
import type { Days } from "./activity";
import { BADGES, medal } from "./badges";
import { renderCard } from "./card";
import { followPointer } from "./glass";
import { renderHeatmap } from "./heatmap";
import { renderActivity } from "./profile-view";
import { renderResults } from "./results";
import { DEFAULTS, type Settings, THEMES } from "./settings";
import { buildSetupBar } from "./setup-bar";
import { applySpringTokens, SPRINGS, Spring } from "./spring";
import type { KeyStats } from "./training";
import { buildPanel, type Segment, segment, toggleWord } from "./ui";

const root = document.documentElement;
applySpringTokens(root);
// the load event waits for every stylesheet; WebKit can run this module before they apply
const stylesReady: Promise<void> =
  document.readyState === "complete"
    ? Promise.resolve()
    : new Promise((resolve) => window.addEventListener("load", () => resolve(), { once: true }));
followPointer();
const segments: Segment[] = [];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", html = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html) node.innerHTML = html;
  return node;
}

function section(title: string, note: string, ...children: HTMLElement[]): HTMLElement {
  const node = el("section", "ds-section");
  node.append(el("h2", "", title), el("p", "ds-note", note), ...children);
  return node;
}

function luminance(color: string): number {
  const probe = el("i");
  probe.style.color = color;
  document.body.append(probe);
  const [r, g, b] = getComputedStyle(probe)
    .color.match(/[\d.]+/g)!
    .map(Number)
    .map((c) => c / 255) as [number, number, number];
  probe.remove();
  const f = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

const ROLES: [string, string][] = [
  ["--bg", "the page"],
  ["--ink", "typed text, primary text, values"],
  ["--muted", "secondary text, labels, the active word"],
  ["--dim", "untyped text and other large quiet text"],
  ["--rule", "hairlines between rows and sections, never text"],
  ["--accent", "caret, mistakes, records, the selected item"],
];

function colours(): HTMLElement {
  const grid = el("div", "ds-swatches");
  const paint = (): void => {
    grid.replaceChildren();
    const style = getComputedStyle(root);
    const bg = luminance(style.getPropertyValue("--bg"));
    for (const [token, use] of ROLES) {
      const value = style.getPropertyValue(token).trim();
      const l = luminance(value);
      const ratio = (Math.max(l, bg) + 0.05) / (Math.min(l, bg) + 0.05);
      const card = el("div", "ds-swatch");
      const chip = el("span", "ds-chip");
      chip.style.background = `var(${token})`;
      card.append(
        chip,
        el(
          "div",
          "",
          `<b>${token}</b><span>${value}${token === "--bg" ? "" : ` · ${ratio.toFixed(1)}:1`}</span><small>${use}</small>`,
        ),
      );
      grid.append(card);
    }
  };
  paint();
  void stylesReady.then(paint);
  root.addEventListener("ds-theme", paint);
  return grid;
}

function type(): HTMLElement {
  const wrap = el("div", "ds-type");
  wrap.append(
    el("div", "hero", '<span class="hero-number">246</span><span class="hero-unit">wpm</span>'),
    el("p", "ds-title", "Your typing"),
    el("p", "coach", "<p>Your weakest keys are <b>d l o</b>. <kbd>t</kbd> trains them.</p>"),
    el("p", "", "Body text at 16px for settings, rows and hints."),
    el("p", "ds-label", "labels and captions, italic and muted"),
    el("p", "ds-figures", "Figures: 0123456789 · 98% · 1,240 words"),
  );
  return wrap;
}

function typing(): HTMLElement {
  const line = el("div", "ds-typing");
  const word = (text: string, classes: string[], wordClass = ""): string =>
    `<span class="word ${wordClass}">${[...text].map((ch, i) => `<span class="l ${classes[i] ?? ""}">${ch}</span>`).join("")}</span>`;
  line.innerHTML = [
    word("quick", ["ok", "ok", "ok", "ok", "ok"]),
    word("brown", ["ok", "bad", "ok", "missed", "missed"], "flawed"),
    word("fox", ["ok", "ok", "ok", "bad x"]).replace("</span></span>", '</span><span class="l bad x">e</span></span>'),
    word("jumps", ["ok", "ok"], "active"),
    word("over", []),
    word("the", []),
  ].join("");
  const legend = el(
    "p",
    "ds-note",
    "typed · wrong letter · missed letters with the word underlined · an extra letter · the active word · untyped",
  );
  const carets = el("div", "ds-carets");
  for (const shape of ["line", "block", "underline"])
    carets.append(el("span", `ds-caret ${shape}`, `<i></i><span>a</span><small>${shape}</small>`));
  const wrap = el("div");
  wrap.append(line, legend, carets);
  return wrap;
}

function springCurve(stiffness: number, damping: number): string {
  const spring = new Spring(0, stiffness, damping);
  spring.target = 1;
  const points: string[] = [];
  for (let i = 0; i <= 90; i++) {
    points.push(`${(i / 90) * 300},${100 - spring.x * 80}`);
    spring.step(1 / 90);
  }
  return points.join(" ");
}

function motion(): HTMLElement {
  const wrap = el("div", "ds-motion");
  for (const [name, [k, d]] of Object.entries(SPRINGS)) {
    const card = el("div", "ds-spring");
    card.innerHTML = `<svg viewBox="0 0 300 110" aria-hidden="true"><line x1="0" x2="300" y1="20" y2="20" class="grid"/><polyline points="${springCurve(k, d)}"/></svg>
      <b>${name === "soft" ? "--spring" : "--spring-snappy"}</b><small>stiffness ${k}, damping ${d}. ${name === "soft" ? "Views, panels, things that arrive." : "Underlines, highlights, things that follow you."}</small>
      <div class="ds-track"><i style="transition-timing-function: var(${name === "soft" ? "--spring" : "--spring-snappy"}); transition-duration: var(${name === "soft" ? "--spring-ms" : "--spring-snappy-ms"})"></i></div>`;
    wrap.append(card);
  }
  const play = el("button", "share", "play");
  play.type = "button";
  play.addEventListener("click", () => wrap.classList.toggle("moved"));
  const durations = el(
    "p",
    "ds-note",
    "Fades: <b>--fast</b> 160 ms for colour and hover, <b>--fade</b> 280 ms for overlays, <b>--theme</b> 500 ms for a theme change. Nothing loops while you type, and reduced motion turns movement off.",
  );
  const outer = el("div");
  outer.append(wrap, play, durations);
  return outer;
}

function sampleKeys(): KeyStats {
  const stats: KeyStats = {};
  [..."abcdefghijklmnopqrstuvwxyz"].forEach((key, i) => {
    stats[key] = { hits: 60, misses: (i * 7) % 5, time: 60 * 130, timed: 60 };
  });
  stats.q = { hits: 40, misses: 12, time: 40 * 180, timed: 40 };
  return stats;
}

function sampleDays(): Days {
  const days: Days = {};
  const today = new Date();
  for (let i = 0; i < 200; i++) {
    if ((i * 37) % 100 > 52) continue;
    const date = new Date(today);
    date.setDate(today.getDate() - i);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    const words = 60 + ((i * 131) % 1400);
    days[key] = { words, runs: Math.ceil(words / 90), ms: words * 600, best: 70 + (i % 40) };
  }
  return days;
}

function components(): HTMLElement {
  const wrap = el("div", "ds-components");
  const seg = segment(
    ["time", "words", "quote", "zen"].map((v) => ({ label: v, value: v })),
    "time",
    () => {},
  );
  segments.push(seg);
  const segRow = el("div", "ds-row");
  segRow.append(
    seg.root,
    toggleWord("punctuation", true, () => {}),
    toggleWord("numbers", false, () => {}),
  );

  const stats = el(
    "div",
    "stats ds-stats",
    ["accuracy|98%", "raw|112", "consistency|91%"]
      .map((s) => {
        const [label, value] = s.split("|");
        return `<div class="stat"><span class="stat-label">${label}</span><span class="stat-value">${value}</span></div>`;
      })
      .join(""),
  );

  const palette = el("div", "ds-palette");
  palette.innerHTML = `<div class="ds-palette-input">theme</div>
    <div class="pal-row current"><span class="pal-group">theme</span><span class="pal-label">noir</span></div>
    <div class="pal-row" aria-selected="true"><span class="pal-group">theme</span><span class="pal-label">paper</span></div>
    <div class="pal-row"><span class="pal-group">theme</span><span class="pal-label">forest</span></div>`;

  const panel = el("div", "ds-panel");
  const settings: Settings = { ...DEFAULTS };
  segments.push(
    ...buildPanel(
      panel,
      settings,
      () => {},
      { prompt: () => "really?", run: async () => true },
      () => 12,
    ),
  );

  const card = el("img", "ds-card");
  card.alt = "Result card in the current theme";
  const paintCard = (): void => {
    void stylesReady
      .then(() =>
        renderCard({
          wpm: 112,
          accuracy: 98,
          raw: 116,
          consistency: 91,
          seconds: 30,
          series: [80, 96, 104, 110, 108, 115, 112, 118, 114, 112],
          setup: "time 30 · english",
          date: new Date(),
        }),
      )
      .then((blob) => {
        if (card.src) URL.revokeObjectURL(card.src);
        card.src = URL.createObjectURL(blob);
      })
      .catch(() => {
        card.alt = "The result card couldn't be drawn in this browser.";
      });
  };
  paintCard();
  root.addEventListener("ds-theme", paintCard);

  const label = (text: string): HTMLElement => el("h3", "ds-component", text);
  wrap.append(
    label("Segments and toggle words"),
    segRow,
    label("Stat rows"),
    stats,
    label("Command palette rows"),
    palette,
    label("Settings rows"),
    panel,
    label("Badges"),
    medals(),
    label("Key heatmap"),
    renderHeatmap(sampleKeys(), "english"),
    label("Activity"),
    renderActivity(sampleDays()),
    label("Result card"),
    card,
  );
  return wrap;
}

const FLAME =
  '<svg class="flame" viewBox="0 0 16 20" aria-hidden="true"><path d="M8 1c.6 3.2 3.4 4.9 4.9 7.8 1.6 3.2.4 7.9-4.9 9.7-5.3-1.8-6.5-6.5-4.9-9.7.7 1.6 1.8 2.4 2.9 2.6C5.2 8.4 6.3 4.2 8 1z"/></svg>';

const CHIP = `<span class="chip ds-chip-sample"><span class="chip-face"><span class="goal-ring" style="--goal: 0.62"><svg viewBox="0 0 40 40" aria-hidden="true"><circle class="goal-track" cx="20" cy="20" r="19" /><circle class="goal-fill" cx="20" cy="20" r="19" pathLength="100" /></svg></span><span class="mini-avatar">Y</span></span><span class="chip-text"><span class="profile-label">your profile</span><span class="chip-meta"><span><b>level 12</b></span><span class="ds-streak">${FLAME}<b>9</b></span></span><span class="level-track"><span class="level-fill" style="transform: scaleX(0.4)"></span></span></span></span>`;

/** Buttons, keycaps, the nav track, toggles and a menu, as the app draws them. */
function controls(): HTMLElement {
  const wrap = el("div", "ds-components");
  const label = (text: string): HTMLElement => el("h3", "ds-component", text);
  const buttons = el(
    "div",
    "ds-row",
    `<button class="btn primary large" type="button"><kbd class="key">tab</kbd> one more</button>
    <button class="btn" type="button"><kbd class="key">c</kbd> copy image</button>
    <button class="btn quiet" type="button">cancel</button>
    <button class="btn small" type="button">edit name</button>
    <button class="btn danger" type="button">delete my account</button>`,
  );
  const nav = el(
    "nav",
    "nav-pills",
    '<a href="#" aria-current="page">type</a><button type="button">daily #33 <i class="live-dot"></i></button><a href="#">race</a><a href="#">leaderboard</a>',
  );
  const navRow = el("div", "ds-row");
  navRow.append(nav, el("div", "", CHIP));
  const keys = el(
    "p",
    "hint",
    '<kbd class="key">tab</kbd> restart <kbd class="key">esc</kbd> settings <kbd class="key">⌘k</kbd> commands',
  );
  const toggles = el("div", "ds-row");
  toggles.append(
    toggleWord("punctuation", true, () => {}),
    toggleWord("numbers", false, () => {}),
  );
  const menu = el(
    "div",
    "menu open ds-menu",
    `<div class="menu-list">${[
      ["zen", "no clock and no count; shift enter ends it", true],
      ["custom", "type a text of your own", false],
      ["perfect", "one mistake ends the run", false],
    ]
      .map(
        ([name, note, on], i) =>
          `<button class="menu-item${i === 1 ? " active" : ""}" type="button" role="menuitemradio" aria-checked="${on}"><span class="menu-text"><b>${name}</b><small>${note}</small></span></button>`,
      )
      .join("")}</div>`,
  );
  const themes = el(
    "div",
    "menu open ds-menu theme-menu",
    `<div class="menu-list">${THEMES.slice(0, 4)
      .map(
        (theme, i) =>
          `<button class="menu-item" type="button" role="menuitemradio" aria-checked="${i === 0}"><span class="menu-swatch" data-theme="${theme}"><span>Aa</span><i></i></span><span class="menu-text"><b>${theme}</b></span></button>`,
      )
      .join("")}</div>`,
  );
  const menus = el("div", "ds-row ds-menus");
  menus.append(menu, themes);
  wrap.append(
    label("Buttons"),
    buttons,
    label("Navigation and the profile chip"),
    navRow,
    label("Keycaps"),
    keys,
    label("Toggles"),
    toggles,
    label("Menus"),
    menus,
  );
  return wrap;
}

/** The real setup bar, on its own settings, so it can be played with here. */
function setup(): HTMLElement {
  const wrap = el("div", "ds-setup");
  const left = el("div", "ds-setup-left");
  const right = el("div", "ds-setup-right");
  wrap.append(left, right);
  const settings: Settings = { ...DEFAULTS };
  const bar = buildSetupBar(
    left,
    right,
    settings,
    (patch) => {
      Object.assign(settings, patch);
      bar.sync();
    },
    () => {},
  );
  segments.push(...bar.segments);
  requestAnimationFrame(() => bar.sync());
  return wrap;
}

/** The top of a results page with a made-up run, drawn by renderResults itself. */
function results(): HTMLElement {
  const wrap = el("div", "ds-results");
  const series = [62, 88, 97, 104, 109, 101, 112, 118, 115, 120, 117, 123, 119, 116, 121];
  renderResults(wrap, {
    wpm: 116.4,
    raw: 121.2,
    accuracy: 97.6,
    consistency: 88,
    seconds: 15,
    series,
    reward: {
      isBest: true,
      recorded: true,
      previousBest: 112,
      xpGained: 64,
      levelBefore: 11,
      levelAfter: 12,
      froze: false,
    },
    counted: true,
    xp: 4200,
    failedAt: null,
    weakKeys: [],
    weakPairs: [],
    trend: null,
    progress: [],
    streakDays: 9,
    source: null,
    keys: sampleKeys(),
    language: "english",
    setup: "time 15 · english",
    daily: null,
    badges: [],
    replay: null,
    percentile: { topPercent: 12, total: 4210 },
  });
  // only the number, the verdict, the actions and the chart; the coach and heatmap have their own entries
  wrap.querySelectorAll(".heatmap, .coach").forEach((node) => node.remove());
  return wrap;
}

/** One specimen per theme, each drawn by its own tokens through data-theme. */
function themeWall(): HTMLElement {
  const grid = el("div", "ds-wall");
  for (const theme of THEMES) {
    const card = el("div", "ds-specimen");
    card.dataset.theme = theme;
    card.innerHTML = `<div class="ds-specimen-head"><b>${theme}</b><span class="live-dot"></span></div>
      <p class="ds-specimen-words"><span class="l ok">ty</span><span class="l bad">o</span><span class="ds-caret-bar"></span><span class="ds-next">ping glides</span></p>`;
    const modes = segment(
      ["time", "words", "quote"].map((value) => ({ label: value, value })),
      "time",
      () => {},
    );
    segments.push(modes);
    const actions = el("div", "ds-row", '<button class="btn primary" type="button">one more</button>');
    actions.append(toggleWord("numbers", true, () => {}));
    card.append(modes.root, actions);
    grid.append(card);
  }
  return grid;
}

function medals(): HTMLElement {
  const row = el("div", "ds-medals");
  for (const id of ["sixty", "hundred", "one-fifty", "two-hundred"]) {
    const badge = BADGES.find((b) => b.id === id)!;
    const pair = el("div", "ds-medal");
    pair.append(medal(badge, true), medal(badge, false, [2, 3]));
    pair.append(el("small", "", `${badge.rarity}: earned, and locked with progress`));
    row.append(pair);
  }
  return row;
}

function header(): HTMLElement {
  const head = el("header", "ds-head");
  head.append(el("a", "logo", "typesilk"), el("h1", "", "Design"));
  (head.firstElementChild as HTMLAnchorElement).href = "/";
  const controls = el("div", "ds-controls");
  const theme = segment(
    THEMES.map((value) => ({ label: value, value })),
    "noir",
    (value) => {
      root.dataset.theme = value;
      root.dispatchEvent(new Event("ds-theme"));
    },
  );
  const font = segment(
    [
      { label: "serif", value: "serif" },
      { label: "mono", value: "mono" },
    ],
    "serif",
    (value) => {
      root.dataset.font = value;
      requestAnimationFrame(() => segments.forEach((s) => s.sync()));
      root.dispatchEvent(new Event("ds-theme"));
    },
  );
  const glass = segment(
    [
      { label: "glass", value: "on" },
      { label: "flat", value: "off" },
    ],
    "on",
    (value) => {
      root.dataset.glass = value;
    },
  );
  segments.push(theme, font, glass);
  controls.append(theme.root, font.root, glass.root);
  head.append(controls);
  return head;
}

const principles = el("ol", "ds-principles");
principles.innerHTML = [
  "<b>Type is the interface.</b> Headline-sized letters carry the test; size and weight make the hierarchy, figures are lining and tabular.",
  "<b>One colour for what matters.</b> The accent marks the caret, mistakes, records and the selected item, and nothing else.",
  "<b>Hairlines between things, glass on what you steer with.</b> Rows and sections are split by 1 px rules. Controls are glass: a lit edge that follows any radius, a lens on two springs for the chosen option, a 106 % swell when pressed. Pages and cards stay paper.",
  "<b>Everything that moves, moves on a spring.</b> Positions retarget one spring instead of restarting an animation; colours fade fast.",
  "<b>Numbers are measured.</b> Every figure on screen comes from your keystrokes; there are no estimates and no decoration that pretends to be data.",
]
  .map((item) => `<li>${item}</li>`)
  .join("");

const main = el("main", "ds");
main.append(
  header(),
  section(
    "Principles",
    "The material is a printed page: ink on paper, set large, with one colour for what matters.",
    principles,
  ),
  section(
    "Colour",
    "Six roles per theme, defined in src/styles/tokens.css. Ratios are against --bg; text below 24 px uses --muted or --ink.",
    colours(),
  ),
  section(
    "Type",
    "Newsreader for everything by default, JetBrains Mono as the alternative. Italic marks labels and asides.",
    type(),
  ),
  section("Typing states", "The letters you type and the caret, as they look during a run.", typing()),
  section("Motion", "Two springs, computed in src/spring.ts and handed to CSS as linear() curves.", motion()),
  section(
    "Controls",
    "Anything you can press is glass with an edge and at least a 38 px target (44 px on touch). The chosen option is a lens that magnifies the labels it passes; drag it or click. The accent marks state: a toggle that is on, an open daily, a record. Switch to flat in the header to compare.",
    controls(),
  ),
  section(
    "Setup",
    "The setup under the test, live: three modes on the track, the rest in a menu that says what each one does.",
    setup(),
  ),
  section(
    "Results",
    "The number first, then how it compares: a tag against your best, net and raw apart, and a standing when the server has one. Move over the chart, or click it and use the arrow keys.",
    results(),
  ),
  section(
    "Every theme",
    "Each card sets data-theme on itself, so it is drawn by that theme's tokens whatever the page uses.",
    themeWall(),
  ),
  section("Components", "Rendered by the same code the app uses.", components()),
);
document.body.append(main);
void document.fonts.ready.then(() => {
  segments.forEach((s) => s.sync());
  document.body.classList.add("ready");
});
window.addEventListener("resize", () => segments.forEach((s) => s.sync()));
