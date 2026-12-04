import { type Badge, medal } from "./badges";
import { type CardData, copyCard, saveCard } from "./card";
import { niceMax } from "./chart-scale";
import { prefersReducedMotion } from "./dom";
import { renderHeatmap } from "./heatmap";
import { levelOf, levelProgress, type RunReward } from "./profile";
import type { RunLog } from "./replay";
import { buildReplay } from "./run-replay";
import { refreshScrollEdges } from "./scroll-edges";
import { themesOpenedBetween } from "./settings";
import { Spring } from "./spring";
import type { KeyStats } from "./training";
import type { Language } from "./words";

export type ResultData = {
  wpm: number;
  raw: number;
  accuracy: number;
  consistency: number;
  seconds: number;
  series: number[];
  reward: RunReward;
  /** False when the rhythm or raw speed looked scripted, so the run set no record. */
  counted: boolean;
  xp: number;
  failedAt: { word: number; total: number } | null;
  weakKeys: string[];
  weakPairs: string[];
  trend: number | null;
  progress: number[];
  streakDays: number;
  /** Author and work of a quote. */
  source: string | null;
  keys: KeyStats;
  language: Language;
  /** Short name of the setup for the share image, like "time 30 · english". */
  setup: string;
  /** Set on the daily: whether this was the first try, and what that first try was. */
  daily: { number: number; first: boolean; firstWpm: number | null } | null;
  badges: Badge[];
  /** The text and every key of the run; null in zen, where there is no text to replay against. */
  replay: { words: string[]; log: RunLog } | null;
  /** Per-run bigram timings/misses and backspace count, used for the one-line run insight. */
  runPairs?: KeyStats;
  backspaces?: number;
  /** Where the run stands among everyone's in the same setup, when the server knows. */
  percentile?: Percentile | null;
};

export type Percentile = { topPercent: number; total: number; boardRank?: number | null };

export type RunInsightInput = {
  accuracy: number;
  consistency: number;
  seconds: number;
  series: number[];
  backspaces: number;
  isBest: boolean;
  failed: boolean;
  runPairs?: KeyStats;
};

export type InsightClause = { text: string; highlight?: string };

/** Derives a brief, measured one-liner from this run's own rhythm and letter pairs. */
export function buildRunInsight(input: RunInsightInput): InsightClause[] | null {
  const { accuracy, consistency, seconds, series, backspaces, isBest, failed, runPairs } = input;
  const pairEntries = runPairs ? Object.entries(runPairs) : [];

  const worstPair = pairEntries
    .filter(([, s]) => s.misses >= 2 || (s.misses >= 1 && (failed || accuracy < 99)))
    .sort((a, b) => {
      if (b[1].misses !== a[1].misses) return b[1].misses - a[1].misses;
      const rateA = a[1].misses / Math.max(1, a[1].hits + a[1].misses);
      const rateB = b[1].misses / Math.max(1, b[1].hits + b[1].misses);
      return rateB - rateA;
    })[0]?.[0];

  if (failed) {
    if (worstPair) return [{ text: "tripped on ", highlight: worstPair }];
    if (consistency > 0 && consistency < 68) return [{ text: "rushed the cadence" }];
    return null;
  }

  let rhythm: string | null = null;
  if (isBest && accuracy >= 99.95 && backspaces === 0) {
    rhythm = "cleanest best yet";
  } else if (accuracy >= 99.95 && backspaces === 0 && seconds >= 5) {
    rhythm = "untouched";
  } else if (series.length >= 4) {
    const mid = Math.floor(series.length / 2);
    const first = series.slice(0, mid);
    const second = series.slice(series.length - mid);
    const avg = (list: number[]) => list.reduce((sum, v) => sum + v, 0) / list.length;
    const delta = avg(second) - avg(first);
    if (delta >= 8) rhythm = "strong finish";
    else if (delta <= -10) rhythm = "fast start, faded late";
    else if (consistency >= 88) rhythm = "steady rhythm";
    else if (consistency >= 78) rhythm = "even cadence";
    else if (consistency < 62) rhythm = "uneven bursts";
  } else if (consistency >= 86) {
    rhythm = "steady rhythm";
  }

  let detail: InsightClause | null = null;
  if (worstPair) {
    detail = { text: "tripped on ", highlight: worstPair };
  } else {
    const timedPairs = pairEntries.filter(([, s]) => s.hits >= 2 && s.misses === 0 && s.timed >= 2);
    if (timedPairs.length >= 3) {
      const meanGap = timedPairs.reduce((sum, [, s]) => sum + s.time / s.timed, 0) / timedPairs.length;
      const fastest = timedPairs.map(([pair, s]) => ({ pair, avg: s.time / s.timed })).sort((a, b) => a.avg - b.avg)[0];
      if (fastest && fastest.avg <= meanGap * 0.85) {
        detail = { text: "cleanest on ", highlight: fastest.pair };
      }
    }
  }

  if (!detail && rhythm === "untouched") {
    detail = { text: "zero backspaces" };
  } else if (!detail && backspaces >= 5) {
    detail = { text: `${backspaces} corrections` };
  }

  const clauses: InsightClause[] = [];
  if (rhythm) clauses.push({ text: rhythm });
  if (detail) clauses.push(detail);
  return clauses.length > 0 ? clauses : null;
}

/** Quiet, theme-tinted silk shimmer motes for a new personal best; cleans itself up once faded. */
function playBestShimmer(host: HTMLElement): void {
  if (prefersReducedMotion || typeof HTMLCanvasElement === "undefined") return;
  const canvas = document.createElement("canvas");
  canvas.className = "pb-shimmer";
  canvas.setAttribute("aria-hidden", "true");
  host.append(canvas);

  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext("2d");
  } catch {
    ctx = null;
  }
  if (!ctx) {
    canvas.remove();
    return;
  }

  const start = performance.now();
  const styles = getComputedStyle(host);
  const accent = styles.getPropertyValue("--accent").trim() || "#ff4f1f";
  const ink = styles.getPropertyValue("--ink").trim() || "#f3eee3";

  type Mote = {
    x: number;
    y: number;
    vx: number;
    vy: number;
    r: number;
    delay: number;
    life: number;
    alpha: number;
    accent: boolean;
  };
  let motes: Mote[] = [];
  let width = 0;
  let height = 0;

  const init = (): boolean => {
    const rect = host.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return false;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = rect.width;
    height = rect.height;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    motes = Array.from({ length: 22 }, (_, i) => ({
      x: width * (0.04 + Math.random() * 0.68),
      y: height * (0.28 + Math.random() * 0.54),
      vx: (Math.random() - 0.5) * 18,
      vy: -(14 + Math.random() * 24),
      r: 1 + Math.random() * 1.4,
      delay: i * 16 + Math.random() * 120,
      life: 1050 + Math.random() * 650,
      alpha: 0.2 + Math.random() * 0.32,
      accent: i % 4 !== 0,
    }));
    return true;
  };

  const draw = (now: number): void => {
    if (!canvas.isConnected) return;
    if (width === 0 && !init()) {
      if (now - start < 500) requestAnimationFrame(draw);
      else canvas.remove();
      return;
    }
    const elapsed = now - start;
    ctx.clearRect(0, 0, width, height);
    let alive = false;
    for (const m of motes) {
      const age = elapsed - m.delay;
      if (age < 0) {
        alive = true;
        continue;
      }
      if (age >= m.life) continue;
      alive = true;
      const t = age / m.life;
      const ease = 1 - (1 - t) ** 2;
      const fade = Math.sin(Math.PI * Math.min(1, t)) * (1 - t * 0.35);
      const px = m.x + m.vx * ease * 0.9;
      const py = m.y + m.vy * ease * 1.1;
      ctx.globalAlpha = m.alpha * fade;
      ctx.fillStyle = m.accent ? accent : ink;
      ctx.beginPath();
      ctx.arc(px, py, m.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (alive && elapsed < 2200) requestAnimationFrame(draw);
    else canvas.remove();
  };
  requestAnimationFrame(draw);
}

function unlocked(badges: Badge[]): HTMLElement {
  const wrap = document.createElement("section");
  wrap.className = "unlocked";
  const title = document.createElement("p");
  title.className = "unlocked-title";
  title.textContent = badges.length === 1 ? "New badge" : `${badges.length} new badges`;
  wrap.append(title);
  badges.forEach((badge, i) => {
    const row = document.createElement("div");
    row.className = `unlocked-badge ${badge.rarity}`;
    row.style.setProperty("--i", String(i));
    row.append(medal(badge, true));
    const text = document.createElement("div");
    text.innerHTML = `<b>${badge.name}</b><span>${badge.description}</span><small>${badge.rarity}</small>`;
    row.append(text);
    wrap.append(row);
  });
  return wrap;
}

let currentCard: CardData | null = null;

/** Keyboard path to the same actions as the buttons. */
export function shareResult(action: "copy" | "save"): Promise<void> | null {
  if (!currentCard) return null;
  return action === "copy" ? copyCard(currentCard) : saveCard(currentCard);
}

function actionButton(label: string, key: string, done: string, action: "copy" | "save"): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn share";
  const idle = `<kbd class="key">${key}</kbd> ${label}`;
  button.innerHTML = idle;
  button.addEventListener("click", () => {
    button.blur();
    shareResult(action)
      ?.then(() => {
        button.textContent = done;
      })
      .catch(() => {
        button.textContent = "not allowed here";
      })
      .finally(() =>
        setTimeout(() => {
          button.innerHTML = idle;
        }, 1600),
      );
  });
  return button;
}

const SVG = "http://www.w3.org/2000/svg";
const HEIGHT = 180;
const PAD = { left: 36, right: 8, top: 14, bottom: 26 };

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

type ChartLabels = {
  title: string;
  description: string;
  /** What the summary's average is taken over, since it isn't the net speed of the run. */
  average: string;
  tick(i: number): string;
  point(i: number): string;
};

/**
 * A line of words per minute you can read point by point: move the pointer over it, or click it
 * and use the arrow keys. A hairline cursor and a dot follow on --spring-snappy, and the caption
 * reads out the exact point; it goes back to the summary when you leave.
 */
export function buildChart(series: number[], labels: ChartLabels): HTMLElement {
  const wrap = document.createElement("figure");
  wrap.className = "chart";
  const caption = document.createElement("figcaption");
  const title = document.createElement("span");
  title.className = "chart-title";
  title.textContent = labels.title;
  const readout = document.createElement("span");
  readout.className = "chart-readout";
  readout.setAttribute("aria-hidden", "true");
  caption.append(title, readout);

  // drawn at about the width it will show at, so the labels keep their size on a phone too
  const WIDTH = Math.round(Math.min(1200, Math.max(340, window.innerWidth - 40)));
  const root = svg("svg", { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, "aria-label": labels.description });
  const plotW = WIDTH - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const max = niceMax(Math.max(...series));
  const xAt = (i: number): number => PAD.left + (series.length > 1 ? (i / (series.length - 1)) * plotW : 0);
  const yAt = (v: number): number => PAD.top + plotH * (1 - v / max);

  for (const tick of [0, max / 2, max]) {
    root.append(svg("line", { x1: PAD.left, x2: WIDTH - PAD.right, y1: yAt(tick), y2: yAt(tick), class: "grid" }));
    const label = svg("text", { x: PAD.left - 10, y: yAt(tick) + 4, "text-anchor": "end", class: "axis" });
    label.textContent = String(Math.round(tick));
    root.append(label);
  }
  const step = series.length <= 12 ? 2 : series.length <= 30 ? 5 : series.length <= 60 ? 10 : 20;
  for (let index = 0; index < series.length; index++) {
    if (index !== 0 && (index + 1) % step !== 0) continue;
    const last = index === series.length - 1;
    const label = svg("text", {
      x: xAt(index),
      y: HEIGHT - 6,
      "text-anchor": index === 0 ? "start" : last ? "end" : "middle",
      class: "axis",
    });
    label.textContent = labels.tick(index);
    root.append(label);
  }

  const d = series.map((v, i) => `${i ? "L" : "M"}${xAt(i).toFixed(1)} ${yAt(v).toFixed(1)}`).join("");
  const line = svg("path", { d, class: "line", pathLength: 1 });
  const cursor = svg("g", { class: "cursor" });
  cursor.append(svg("line", { x1: 0, x2: 0, y1: PAD.top, y2: PAD.top + plotH, class: "cross" }));
  const dot = svg("circle", { r: 5.5, class: "dot" });
  root.append(line, cursor, dot);

  const average = series.reduce((sum, v) => sum + v, 0) / series.length;
  const peak = Math.max(...series);
  const summary = `${labels.average} ${Math.round(average)} · peak ${Math.round(peak)} wpm`;
  readout.textContent = summary;

  // pointer and keys scrub through the points; the role makes it a control a screen reader can step through
  root.setAttribute("role", "slider");
  root.setAttribute("tabindex", "0");
  root.setAttribute("aria-valuemin", "1");
  root.setAttribute("aria-valuemax", String(series.length));
  let index = -1;
  const show = (at: number): void => {
    index = Math.max(0, Math.min(series.length - 1, at));
    const value = series[index] ?? 0;
    cursor.style.transform = `translateX(${xAt(index)}px)`;
    dot.style.transform = `translate(${xAt(index)}px, ${yAt(value)}px)`;
    readout.innerHTML = `<span>${labels.point(index)}</span><b>${Math.round(value)}</b> wpm`;
    root.setAttribute("aria-valuenow", String(index + 1));
    root.setAttribute("aria-valuetext", `${labels.point(index)}, ${Math.round(value)} words per minute`);
    wrap.classList.add("hover");
  };
  const leave = (): void => {
    wrap.classList.remove("hover");
    readout.textContent = summary;
  };
  const fromPointer = (event: PointerEvent): number => {
    const rect = root.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * WIDTH;
    return Math.round(((x - PAD.left) / plotW) * (series.length - 1));
  };
  root.addEventListener("pointermove", (event) => show(fromPointer(event)));
  root.addEventListener("pointerdown", (event) => show(fromPointer(event)));
  root.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "mouse" && document.activeElement !== root) leave();
  });
  root.addEventListener("focus", () => show(index < 0 ? series.length - 1 : index));
  root.addEventListener("blur", leave);
  root.addEventListener("keydown", (event) => {
    const moves: Record<string, number> = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      ArrowDown: index - 1,
      ArrowUp: index + 1,
      Home: 0,
      End: series.length - 1,
    };
    const next = moves[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    show(next);
  });

  wrap.append(caption, root);
  const details = document.createElement("details");
  const rows = series.map((v, i) => `<tr><td>${labels.point(i)}</td><td>${Math.round(v)}</td></tr>`).join("");
  details.innerHTML = `<summary>view as table</summary><table><thead><tr><th>point</th><th>wpm</th></tr></thead><tbody>${rows}</tbody></table>`;
  wrap.append(details);
  return wrap;
}

function stat(label: string, value: string, note = ""): HTMLElement {
  const node = document.createElement("div");
  node.className = "stat";
  node.innerHTML = `<span class="stat-label">${label}${note ? `<small>${note}</small>` : ""}</span><span class="stat-value">${value}</span>`;
  return node;
}

const number = new Intl.NumberFormat("en-GB");

/**
 * Fills the standing slot on the results page. The server may answer after the page is drawn,
 * so this can be called again later; null or undefined leaves the slot empty.
 */
export function showPercentile(
  root: HTMLElement,
  percentile: Percentile | null | undefined,
  boardHref = "/daily?board=all-time",
): void {
  const slot = root.querySelector<HTMLElement>(".percentile-slot");
  if (!slot) return;
  if (!percentile || percentile.total <= 0) {
    slot.replaceChildren();
    slot.hidden = true;
    return;
  }
  const top = Math.max(1, Math.round(percentile.topPercent));
  const row = stat("standing", `top ${top}%`, `of ${number.format(percentile.total)} runs`);
  row.classList.add("run-percentile");
  if (percentile.boardRank) {
    const label = row.querySelector(".stat-label");
    if (label) {
      const board = document.createElement("a");
      board.href = boardHref;
      board.textContent = `#${percentile.boardRank} all time`;
      label.append(" · ", board);
    }
  }
  slot.hidden = false;
  slot.replaceChildren(row);
}

function countUp(node: HTMLElement, target: number): void {
  if (prefersReducedMotion) {
    node.textContent = String(target);
    return;
  }
  const spring = new Spring(0, 90, 18);
  spring.target = target;
  let last = performance.now();
  const frame = (now: number): void => {
    spring.step(Math.min((now - last) / 1000, 1 / 30));
    last = now;
    node.textContent = String(Math.max(0, Math.round(spring.x)));
    if (!spring.settled && node.isConnected) requestAnimationFrame(frame);
    else node.textContent = String(target);
  };
  requestAnimationFrame(frame);
}

/** A sentence for what the number alone doesn't say; the comparison with your best has its own tag. */
function badgeText(data: ResultData): string | null {
  const { reward, failedAt, daily } = data;
  if (daily?.first) return `Daily #${daily.number} done. Same words for everyone today.`;
  if (daily)
    return `Practice run. Your first try at daily #${daily.number} was ${Math.round(daily.firstWpm ?? 0)} wpm.`;
  if (failedAt) return `Broken at word ${failedAt.word} of ${failedAt.total}.`;
  if (!data.counted) return "not counted";
  if (reward.previousBest === null) {
    return reward.recorded ? "First run in this setup. Your ghost is ready." : "Too short to count as a record.";
  }
  return null;
}

/** "new best +4" in the accent, or how far this run sits from the record in this setup. */
function bestTag(data: ResultData): HTMLElement | null {
  const { reward } = data;
  if (!data.counted || data.daily || data.failedAt || reward.previousBest === null) return null;
  const delta = Math.round(data.wpm - reward.previousBest);
  const tag = document.createElement("span");
  tag.className = `best-tag${reward.isBest ? " best" : ""}`;
  if (reward.isBest) tag.innerHTML = `new best <b>+${Math.max(delta, 1)}</b>`;
  else if (delta === 0) tag.textContent = "level with your best";
  else tag.innerHTML = `<b>−${Math.abs(delta)}</b> vs best ${Math.round(reward.previousBest)}`;
  tag.title = `Your best in ${data.setup} was ${Math.round(reward.previousBest)} wpm`;
  return tag;
}

export function renderResults(root: HTMLElement, data: ResultData): void {
  root.replaceChildren();
  root.scrollTop = 0;
  refreshScrollEdges();
  // a screen reader hears one short line, not the whole page of results
  const announce = document.getElementById("result-announce");
  if (announce) {
    const best = data.reward.isBest ? ", a new best" : "";
    announce.textContent = `${Math.round(data.wpm)} words per minute, ${Math.round(data.accuracy)}% accuracy${best}.`;
  }

  const top = document.createElement("div");
  top.className = "result-top";

  const headline = document.createElement("div");
  headline.className = "headline";
  const eyebrow = document.createElement("p");
  eyebrow.className = "eyebrow";
  eyebrow.textContent = data.setup;
  const hero = document.createElement("div");
  hero.className = `hero ${data.reward.isBest ? "best" : ""}`;
  const number = document.createElement("span");
  number.className = "hero-number";
  number.textContent = "0";
  const unit = document.createElement("span");
  unit.className = "hero-unit";
  unit.innerHTML = "wpm<small>net</small>";
  unit.title = "Net words per minute: correct letters of finished words, five to a word";
  hero.append(number, unit);
  headline.append(eyebrow, hero);
  const tag = bestTag(data);
  const sentence = badgeText(data);
  if (tag || sentence) {
    const line = document.createElement("div");
    line.className = "verdict";
    if (tag) line.append(tag);
    if (sentence) {
      const badge = document.createElement("p");
      badge.className = "badge";
      badge.textContent = sentence;
      if (!data.counted && !data.daily && !data.failedAt) {
        badge.classList.add("quiet");
        badge.title = "Too fast or too even for a person typing, so it sets no record.";
      }
      line.append(badge);
    }
    headline.append(line);
  }
  if (data.source) {
    const source = document.createElement("p");
    source.className = "source";
    source.textContent = data.source;
    headline.append(source);
  }

  const stats = document.createElement("div");
  stats.className = "stats";
  const percentile = document.createElement("div");
  percentile.className = "percentile-slot";
  percentile.hidden = true;
  stats.append(
    percentile,
    stat("accuracy", `${Math.round(data.accuracy)}%`),
    stat("raw", `${Math.round(data.raw)}<small>wpm</small>`, "every key, mistakes too"),
    stat("consistency", `${Math.round(data.consistency)}%`),
    stat("time", `${Math.round(data.seconds)}s`),
  );
  const insight = buildRunInsight({
    accuracy: data.accuracy,
    consistency: data.consistency,
    seconds: data.seconds,
    series: data.series,
    backspaces: data.backspaces ?? 0,
    isBest: data.reward.isBest && data.counted,
    failed: data.failedAt !== null,
    runPairs: data.runPairs,
  });
  if (insight) {
    const line = document.createElement("p");
    line.className = "run-insight";
    insight.forEach((clause, i) => {
      if (i > 0) line.append(" · ");
      line.append(clause.text);
      if (clause.highlight) {
        const pair = document.createElement("code");
        pair.textContent = clause.highlight;
        line.append(pair);
      }
    });
    stats.append(line);
  }
  top.append(headline, stats);
  showPercentile(stats, data.percentile);

  const coach = document.createElement("div");
  coach.className = "coach";
  if (data.weakKeys.length > 0) {
    const caps = data.weakKeys.map((key) => `<b>${key}</b>`).join(" ");
    coach.innerHTML = `<p>Your weakest keys are ${caps}. <kbd class="key">t</kbd> trains them.</p>`;
  } else {
    coach.innerHTML = "<p>Your weak keys show up after a few runs.</p>";
  }
  if (data.weakPairs.length > 0) {
    const pairs = document.createElement("p");
    pairs.innerHTML = `Your slowest pairs are ${data.weakPairs.map((pair) => `<b>${pair}</b>`).join(" ")}. Training mixes them in.`;
    coach.append(pairs);
  }
  if (data.trend !== null) {
    const trend = document.createElement("p");
    const rounded = Math.round(data.trend);
    trend.textContent = `${rounded >= 0 ? "Up" : "Down"} ${Math.abs(rounded)} wpm over your last five runs.`;
    coach.append(trend);
  }

  const xp = document.createElement("div");
  xp.className = "xp";
  const level = levelOf(data.xp);
  const levelUp = data.reward.levelAfter > data.reward.levelBefore;
  const days = data.streakDays === 1 ? "1 day" : `${data.streakDays} days`;
  const opened = levelUp ? themesOpenedBetween(data.reward.levelBefore, data.reward.levelAfter) : [];
  const levelText = !levelUp
    ? `Level ${level}`
    : opened.length > 0
      ? `Level ${level}, new. The ${opened.join(" and ")} theme is yours`
      : `Level ${level}, new`;
  xp.innerHTML = `<div class="xp-row"><span>${levelText}</span><span>${days} streak${data.reward.froze ? ", a freeze covered yesterday" : ""}</span><span>+${data.reward.xpGained} xp</span></div><div class="xp-track"><div class="xp-fill"></div></div>`;
  const fill = xp.querySelector<HTMLElement>(".xp-fill")!;
  fill.style.transform = "scaleX(0)";
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      fill.style.transform = `scaleX(${levelProgress(data.xp)})`;
    }),
  );

  // what to do next is a row of real buttons; the session listens for data-action="again"
  const again = document.createElement("div");
  again.className = "again";
  const next = document.createElement("button");
  next.type = "button";
  next.className = "btn primary large";
  next.dataset.action = "again";
  next.innerHTML = '<kbd class="key">tab</kbd> one more';
  const share = document.createElement("span");
  share.className = "share-row";
  share.append(actionButton("copy image", "c", "copied", "copy"), actionButton("save image", "s", "saved", "save"));
  again.append(next, share);
  currentCard = {
    wpm: data.wpm,
    accuracy: data.accuracy,
    raw: data.raw,
    consistency: data.consistency,
    seconds: data.seconds,
    series: data.series,
    setup: data.setup,
    date: new Date(),
  };

  // what to do next sits under the number, so nobody has to scroll past the charts to find it
  const parts: HTMLElement[] = [top, xp, again];
  if (data.badges.length > 0) parts.push(unlocked(data.badges));
  if (data.series.length >= 2) {
    parts.push(
      buildChart(data.series, {
        title: "Speed during this run",
        description: "Words per minute for each second of the run",
        average: "per-second average",
        tick: (i) => `${i + 1}s`,
        point: (i) => `second ${i + 1}`,
      }),
    );
  }
  if (data.replay && data.replay.log.keys.length > 0) parts.push(buildReplay(data.replay.words, data.replay.log));
  parts.push(coach, renderHeatmap(data.keys, data.language));
  if (data.progress.length >= 3) {
    parts.push(
      buildChart(data.progress, {
        title: "Your progress in this setup",
        description: "Words per minute of each past run in this setup",
        average: "average of these runs",
        tick: (i) => `#${i + 1}`,
        point: (i) => `run ${i + 1}`,
      }),
    );
  }
  parts.forEach((part, i) => {
    part.classList.add("rise");
    part.style.animationDelay = `${i * 70}ms`;
  });
  root.append(...parts);
  countUp(number, Math.round(data.wpm));
  if (data.reward.isBest && data.counted && !data.failedAt) {
    playBestShimmer(headline);
  }
}
