import { loadChromeAccount } from "./chrome";

type Highlight = {
  username: string;
  displayName: string;
  wpm: number;
  accuracy: number;
  mode: string;
  length: number;
  language: string;
  createdAt: number;
};

export type CommunityStats = {
  generatedAt: number;
  totals: {
    verifiedRuns: number;
    dailyRuns: number;
    rankedRuns: number;
    accounts: number;
    words: number;
    chars: number;
    activeToday: number;
  };
  fastest: { today: Highlight | null; allTime: Highlight | null };
  speed: { average: number | null; median: number | null };
  distribution: { bucket: string; runs: number }[];
  languages: { language: string; runs: number; average: number }[];
  missedKeys: { key: string; presses: number; missRate: number }[];
};

const SVG = "http://www.w3.org/2000/svg";
const number = new Intl.NumberFormat("en");
const share = (part: number, whole: number): string =>
  whole === 0 ? "0%" : `${Math.round((part / whole) * 1000) / 10}%`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

function section(title: string, ...children: Node[]): HTMLElement {
  const node = el("section");
  node.append(el("h2", "", title), ...children);
  return node;
}

/** "1 verified run", "2 verified runs": the noun follows the count. */
export function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/** The page's answer: how fast people type here, as the mean and the middle run. */
function speed(stats: CommunityStats): HTMLElement {
  const list = el("dl", "stats-speed");
  for (const [label, value] of [
    ["average", stats.speed.average],
    ["median", stats.speed.median],
  ] as const) {
    const item = el("div");
    const figure = el("dd", "", value === null ? "–" : String(Math.round(value)));
    if (value !== null) figure.append(el("small", "", "wpm"));
    item.append(el("dt", "", label), figure);
    list.append(item);
  }
  return list;
}

function figures(totals: CommunityStats["totals"]): HTMLElement {
  const list = el("dl", "stats-figures");
  const items: [string, number][] = [
    [plural(totals.verifiedRuns, "verified run", "verified runs"), totals.verifiedRuns],
    [plural(totals.accounts, "typist", "typists"), totals.accounts],
    [plural(totals.words, "word typed", "words typed"), totals.words],
    ["typed in the last day", totals.activeToday],
  ];
  for (const [label, value] of items) {
    const item = el("div");
    item.append(el("dt", "", label), el("dd", "", number.format(value)));
    list.append(item);
  }
  return list;
}

export function setupLabel(run: Pick<Highlight, "mode" | "length" | "language">): string {
  return run.mode === "daily"
    ? `daily #${run.length} · ${run.language}`
    : `${run.mode} ${run.length} · ${run.language}`;
}

function fastest(stats: CommunityStats): HTMLElement {
  const list = el("ol", "stats-rows");
  for (const [label, run] of [
    ["today", stats.fastest.today],
    ["all time", stats.fastest.allTime],
  ] as const) {
    const row = el("li");
    row.append(el("span", "stats-label", label));
    if (run) {
      const who = el("span", "stats-who");
      who.append(el("b", "", run.displayName), " ", el("small", "", `@${run.username}`));
      row.append(
        who,
        el("span", "stats-setup", setupLabel(run)),
        el("span", "stats-value", `${Math.round(run.wpm)} wpm`),
      );
    } else {
      row.append(el("span", "stats-who stats-empty", "No verified run yet."));
    }
    list.append(row);
  }
  return list;
}

const CHART = { width: 640, height: 190, top: 8, bottom: 44, gap: 2 };

/** Runs per speed step as columns on a shared baseline, one ink, each with its count on hover. */
export function distributionChart(rows: CommunityStats["distribution"]): SVGSVGElement {
  const total = rows.reduce((sum, row) => sum + row.runs, 0);
  const max = Math.max(1, ...rows.map((row) => row.runs));
  const plot = CHART.height - CHART.top - CHART.bottom;
  const slot = CHART.width / rows.length;
  const width = Math.min(56, slot - 18);
  const root = svg("svg", {
    viewBox: `0 0 ${CHART.width} ${CHART.height}`,
    role: "img",
    "aria-label": `Verified runs by speed: ${rows.map((row) => `${row.bucket} wpm ${row.runs}`).join(", ")}`,
    class: "stats-chart",
  });
  const baseline = CHART.top + plot;
  rows.forEach((row, index) => {
    const x = index * slot + (slot - width) / 2;
    const height = row.runs === 0 ? 0 : Math.max(3, (row.runs / max) * plot);
    const group = svg("g", { class: "stats-column" });
    const title = svg("title", {});
    title.textContent = `${row.bucket} wpm: ${number.format(row.runs)} ${row.runs === 1 ? "run" : "runs"}`;
    // a taller invisible target, so a short column is as easy to hover as a tall one
    group.append(title, svg("rect", { x: index * slot, y: CHART.top, width: slot, height: plot, class: "stats-hit" }));
    if (height > 0) {
      const r = Math.min(4, width / 2, height);
      group.append(
        svg("path", {
          d: `M${x},${baseline} V${baseline - height + r} Q${x},${baseline - height} ${x + r},${baseline - height} H${x + width - r} Q${x + width},${baseline - height} ${x + width},${baseline - height + r} V${baseline} Z`,
          class: "stats-bar",
        }),
      );
    }
    const label = svg("text", { x: x + width / 2, y: baseline + 20, "text-anchor": "middle", class: "stats-tick" });
    label.textContent = row.bucket;
    const part = svg("text", { x: x + width / 2, y: baseline + 38, "text-anchor": "middle", class: "stats-share" });
    part.textContent = share(row.runs, total);
    group.append(label, part);
    root.append(group);
  });
  root.append(svg("line", { x1: 0, x2: CHART.width, y1: baseline, y2: baseline, class: "stats-baseline" }));
  return root;
}

/** A hairline row per item with a thin bar for its share of the largest. */
function barRows(rows: { label: string; value: number; text: string }[], className: string): HTMLElement {
  const max = Math.max(1, ...rows.map((row) => row.value));
  const list = el("ol", `stats-rows ${className}`);
  for (const row of rows) {
    const item = el("li");
    const bar = el("span", "stats-bar-track");
    const fill = el("span", "stats-bar-fill");
    fill.style.width = `${(row.value / max) * 100}%`;
    bar.append(fill);
    item.append(el("span", "stats-label", row.label), bar, el("span", "stats-value", row.text));
    list.append(item);
  }
  return list;
}

function render(stats: CommunityStats): HTMLElement[] {
  const parts: HTMLElement[] = [speed(stats), figures(stats.totals)];
  parts.push(section("Fastest", fastest(stats)));
  const runs = stats.distribution.reduce((sum, row) => sum + row.runs, 0);
  parts.push(
    section(
      "Speed",
      runs === 0
        ? el("p", "stats-empty", "No verified runs yet.")
        : (() => {
            const figure = el("figure", "stats-figure");
            figure.append(
              distributionChart(stats.distribution),
              el(
                "figcaption",
                "",
                `${number.format(runs)} ${plural(runs, "verified run", "verified runs")} by words per minute.`,
              ),
            );
            return figure;
          })(),
    ),
  );
  const languageRuns = stats.languages.reduce((sum, row) => sum + row.runs, 0);
  parts.push(
    section(
      "Languages",
      stats.languages.length === 0
        ? el("p", "stats-empty", "No verified runs yet.")
        : barRows(
            stats.languages.map((row) => ({
              label: row.language,
              value: row.runs,
              text: `${share(row.runs, languageRuns)} · ${Math.round(row.average)} wpm`,
            })),
            "stats-languages",
          ),
    ),
  );
  parts.push(
    section(
      "Most missed letters",
      stats.missedKeys.length === 0
        ? el("p", "stats-empty", "Not enough synced keystrokes yet.")
        : barRows(
            stats.missedKeys.map((row) => ({
              label: row.key,
              value: row.missRate,
              text: `${row.missRate}% of ${number.format(row.presses)}`,
            })),
            "stats-keys",
          ),
    ),
  );
  return parts;
}

async function load(): Promise<void> {
  const status = document.getElementById("stats-status")!;
  const root = document.getElementById("stats")!;
  try {
    const response = await fetch("/api/stats");
    if (!response.ok) throw new Error(String(response.status));
    const stats = (await response.json()) as CommunityStats;
    root.replaceChildren(...render(stats));
    root.hidden = false;
    status.textContent = `As of ${new Date(stats.generatedAt).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" })}.`;
  } catch (error) {
    console.warn("stats unavailable", error);
    status.textContent = "The stats aren't available right now.";
  }
}

if (typeof document !== "undefined" && document.getElementById("stats")) {
  void load();
  void loadChromeAccount();
}
