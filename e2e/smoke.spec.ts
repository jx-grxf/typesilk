import { expect, type Page, test } from "@playwright/test";

/** Collects uncaught exceptions and unhandled rejections; a smoke test fails on any of them. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

/** Starts the app on a fixed custom text, so the run is short and needs no word list. */
async function openApp(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await page.addInitScript(
    (stored) => {
      localStorage.setItem("typesilk.settings", JSON.stringify(stored));
    },
    { mode: "custom", customText: "hello world", sound: false, ...settings },
  );
  await page.goto("/");
  await expect(page.locator("body")).toHaveClass(/ready/);
  const custom = (settings.mode ?? "custom") === "custom";
  if (custom) await expect(page.locator("#words")).toContainText(String(settings.customText ?? "hello").split(" ")[0]!);
}

test("types a short test to the results", async ({ page }) => {
  const errors = watchErrors(page);
  await openApp(page);
  await page.keyboard.type("hello world", { delay: 40 });
  await expect(page.locator("body")).toHaveClass(/show-results/);
  await expect(page.locator("#results")).toContainText(/wpm/i);
  await expect(page.locator("#results")).toContainText("100%");
  expect(errors).toEqual([]);
});

test("the one-more button starts a fresh test from the results", async ({ page }) => {
  const errors = watchErrors(page);
  await openApp(page);
  await page.keyboard.type("hello world", { delay: 40 });
  await expect(page.locator("body")).toHaveClass(/show-results/);
  await page.locator('#results [data-action="again"]').click();
  await expect(page.locator("body")).not.toHaveClass(/show-results/);
  await expect(page.locator("#idle-note")).toContainText("english");
  expect(errors).toEqual([]);
});

test("the speed chart follows the pointer and the arrow keys", async ({ page }) => {
  const errors = watchErrors(page);
  const text = "the quick brown fox jumps over the lazy dog";
  await openApp(page, { customText: text });
  await page.keyboard.type(text, { delay: 95 });
  await expect(page.locator("body")).toHaveClass(/show-results/);

  const chart = page.locator("#results .chart").first();
  const svg = chart.locator("svg");
  const readout = chart.locator(".chart-readout");
  await svg.scrollIntoViewIfNeeded();
  await expect(readout).toContainText("average");

  const box = await svg.boundingBox();
  if (!box) throw new Error("chart has no box");
  await svg.hover({ position: { x: box.width * 0.98, y: box.height / 2 } });
  await expect(chart).toHaveClass(/hover/);
  await expect(readout).toContainText(/second \d+/);
  await expect(readout).toContainText("wpm");
  const last = await svg.getAttribute("aria-valuenow");
  expect(Number(last)).toBeGreaterThanOrEqual(2);

  await svg.click({ position: { x: box.width * 0.98, y: box.height / 2 } });
  await page.keyboard.press("ArrowLeft");
  await expect(svg).toHaveAttribute("aria-valuenow", String(Number(last) - 1));
  await page.keyboard.press("Home");
  await expect(svg).toHaveAttribute("aria-valuenow", "1");
  await expect(readout).toContainText("second 1");
  expect(errors).toEqual([]);
});

test("specialty modes live in a menu next to the main ones", async ({ page }) => {
  const errors = watchErrors(page);
  await openApp(page, { mode: "time" });
  const more = page.locator("#more-modes");
  const menu = page.locator(".menu.mode-menu");
  await expect(more).toHaveText(/more/);

  await more.click();
  await expect(menu).toHaveClass(/open/);
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(menu.getByRole("menuitemradio")).toHaveCount(5);
  await page.keyboard.press("Escape");
  await expect(menu).not.toHaveClass(/open/);
  await expect(more).toBeFocused();

  await more.click();
  await menu.getByRole("menuitemradio", { name: /zen/ }).click();
  await expect(menu).not.toHaveClass(/open/);
  await expect(more).toHaveText(/zen/);
  const mode = await page.evaluate(() => JSON.parse(localStorage.getItem("typesilk.settings") ?? "{}").mode);
  expect(mode).toBe("zen");

  // the first key of a run puts an open menu away and still counts
  await page.locator(".mode-seg button", { hasText: "words" }).click();
  await expect(page.locator("#hud")).toHaveText("0/50");
  await more.click();
  await expect(menu).toHaveClass(/open/);
  await page.keyboard.type("h");
  await expect(menu).not.toHaveClass(/open/);
  await expect(page.locator("body")).toHaveClass(/running/);
  expect(errors).toEqual([]);
});

test("the top bar switches theme and sound in one click each", async ({ page }) => {
  const errors = watchErrors(page);
  await openApp(page);
  await page.locator("#theme-button").click();
  const menu = page.locator(".menu.theme-menu");
  await expect(menu).toHaveClass(/open/);
  await expect(menu.getByRole("menuitemradio", { name: /rosso/ })).toBeDisabled();
  await menu.getByRole("menuitemradio", { name: /forest/ }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "forest");
  const theme = await page.evaluate(() => JSON.parse(localStorage.getItem("typesilk.settings") ?? "{}").theme);
  expect(theme).toBe("forest");

  const sound = page.locator("#sound-button");
  await expect(sound).toHaveAttribute("aria-pressed", "false");
  await sound.click();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  const on = await page.evaluate(() => JSON.parse(localStorage.getItem("typesilk.settings") ?? "{}").sound);
  expect(on).toBe(true);
  expect(errors).toEqual([]);
});

test("liquid glass is on by default and turns off in the settings", async ({ page }) => {
  const errors = watchErrors(page);
  await openApp(page);
  await expect(page.locator("html")).toHaveAttribute("data-glass", "on");
  await page.locator("#open-settings").click();
  const row = page.locator("#panel .row", { hasText: "Liquid glass" });
  await row.getByRole("button", { name: "off" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-glass", "off");
  const glass = await page.evaluate(() => JSON.parse(localStorage.getItem("typesilk.settings") ?? "{}").glass);
  expect(glass).toBe(false);
  expect(errors).toEqual([]);
});

test("pace ghost targets and procedural sound packs work end-to-end", async ({ page }) => {
  const errors = watchErrors(page);
  await openApp(page, { ghost: false, customText: "hello world today" });

  await page.locator("#open-settings").click();
  const ghostRow = page.locator("#panel .row", { hasText: "Ghost" });
  await expect(ghostRow.getByRole("button", { name: "off" })).toHaveAttribute("aria-pressed", "true");
  await ghostRow.getByRole("button", { name: "90 wpm" }).click();

  const packRow = page.locator("#panel .row", { hasText: "Pack" });
  await packRow.getByRole("button", { name: "silk" }).click();
  await page.keyboard.press("Escape");

  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("typesilk.settings") ?? "{}"));
  expect(stored.ghost).toBe("90");
  expect(stored.soundPack).toBe("silk");

  await page.keyboard.type("hello ", { delay: 30 });
  await expect(page.locator("#ghost")).toHaveClass(/on/);
  expect(errors).toEqual([]);
});

test("the subpages read the glass setting before their first paint", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("typesilk.settings", JSON.stringify({ glass: false })));
  await page.goto("/daily");
  await expect(page.locator("html")).toHaveAttribute("data-glass", "off");
});

test("opens settings, then switches theme from the command palette", async ({ page }) => {
  const errors = watchErrors(page);
  await openApp(page);

  await page.locator("#open-settings").click();
  await expect(page.locator("body")).toHaveClass(/panel-open/);
  await expect(page.locator("#panel")).not.toHaveAttribute("inert");
  await page.keyboard.press("Escape");
  await expect(page.locator("body")).not.toHaveClass(/panel-open/);

  await page.keyboard.press("ControlOrMeta+k");
  const input = page.locator("#palette-input");
  await expect(input).toBeFocused();
  await input.fill("paper");
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "paper");
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("typesilk.settings") ?? "{}").theme);
  expect(stored).toBe("paper");
  expect(errors).toEqual([]);
});

test("a length picked in the palette switches to its mode", async ({ page }) => {
  const errors = watchErrors(page);
  await openApp(page, { mode: "words", count: 25, time: 30 });
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator("#palette-input").fill("15 seconds");
  await page.keyboard.press("Enter");
  await expect(page.locator("#hud")).toHaveText("15");
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("typesilk.settings") ?? "{}"));
  expect(stored).toMatchObject({ mode: "time", time: 15 });
  expect(errors).toEqual([]);
});

const pages: [string, RegExp][] = [
  ["/daily", /Daily/],
  ["/daily?board=all-time&mode=words&length=50&lang=german", /All time/],
  ["/stats", /Average typing speed/],
  ["/race", /Race a friend/],
  ["/about", /typesilk/],
  ["/es", /Test de mecanografía/],
  ["/fr", /Test de dactylographie/],
  ["/design", /typesilk/],
  ["/404", /No page at this address/],
];

for (const [path, heading] of pages) {
  test(`renders ${path} without errors`, async ({ page }) => {
    const errors = watchErrors(page);
    const response = await page.goto(path);
    expect(response?.status()).toBeLessThan(500);
    await expect(page.locator("body")).toContainText(heading);
    await page.waitForLoadState("networkidle");
    expect(errors).toEqual([]);
  });
}

test("runs without saving when the browser blocks site data", async ({ page }) => {
  const errors = watchErrors(page);
  // what Chromium does when site data is blocked, as Opera GX and Brave offer in one click
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Access is denied for this document.", "SecurityError");
      },
    });
  });
  for (const path of ["/", "/me", "/race"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await expect(page.locator("body")).toBeVisible();
  }
  await page.goto("/");
  await expect(page.locator("body")).toHaveClass(/ready/);
  await expect(page.locator("#words")).not.toBeEmpty();
  expect(errors).toEqual([]);
});

test("subpages share the nav with the current page marked", async ({ page }) => {
  await page.goto("/daily");
  const nav = page.locator(".site-nav");
  await expect(nav.getByRole("link", { name: "leaderboard" })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "race" })).not.toHaveAttribute("aria-current", "page");
  await page.goto("/race");
  await expect(page.locator(".site-nav").getByRole("link", { name: "race" })).toHaveAttribute("aria-current", "page");
});

test("keeps a saved theme on the static pages", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("typesilk.settings", JSON.stringify({ theme: "klein" })));
  await page.goto("/about");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "klein");
});

test("the daily page switches to the all-time board and keeps the setup in the address", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/daily");
  await page.locator("#board-kinds").getByRole("link", { name: "all time" }).click();
  await expect(page.locator("h1")).toHaveText("All time");
  await page.locator("#board-setups").getByRole("link", { name: "words 100" }).click();
  await expect(page).toHaveURL(/board=all-time&mode=words&length=100/);
  await expect(page.locator("#board-setups [aria-current]")).toHaveText("words 100");
  await expect(page.locator("#board-status")).toContainText("isn't available");
  await page.locator("#board-kinds").getByRole("link", { name: "daily" }).click();
  await expect(page.locator("h1")).toContainText("Daily #");
  expect(errors).toEqual([]);
});

test("type in the nav leaves the daily for the mode from before it", async ({ page }) => {
  const errors = watchErrors(page);
  await openApp(page, { mode: "words", count: 25 });
  await page.locator("#daily-link").click();
  await expect(page.locator("#daily-link")).toHaveAttribute("aria-current", "page");
  await page.locator("#type-link").click();
  await expect(page.locator("#type-link")).toHaveAttribute("aria-current", "page");
  await expect(page.locator("#daily-link")).toHaveAttribute("aria-current", "false");
  await expect(page.locator("#hud")).toHaveText("0/25");
  expect(errors).toEqual([]);
});

test("a ranked setup still runs offline, without a ticket", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => {
    localStorage.setItem("typesilk.settings", JSON.stringify({ mode: "words", count: 25, sound: false }));
  });
  await page.goto("/");
  await expect(page.locator("body")).toHaveClass(/ready/);
  const words = await page.locator("#words .word").evaluateAll((nodes) => nodes.map((node) => node.textContent ?? ""));
  expect(words).toHaveLength(25);
  await page.keyboard.type(words.join(" "), { delay: 15 });
  await expect(page.locator("body")).toHaveClass(/show-results/);
  await expect(page.locator(".run-percentile")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a pasted race link becomes the room code", async ({ page }) => {
  await page.goto("/race");
  const input = page.locator(".race-code-input");
  await input.fill("https://typesilk.com/race/k7p2qx");
  await expect(input).toHaveValue("K7P2QX");
  await expect(page.locator(".race-join button[type=submit]")).toBeEnabled();
  await input.press("Enter");
  await page.waitForURL(/\/race\/K7P2QX$/);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });

  /**
   * Nothing on the page may be wider than the screen. A phone widens its layout viewport to fit
   * wide content, so the page is measured against the screen's width, not against innerWidth.
   */
  async function fitsTheScreen(page: Page): Promise<void> {
    const width = page.viewportSize()!.width;
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth).toBeLessThanOrEqual(width);
  }

  test("home explains the keyboard and still reaches the rest of the site", async ({ page }) => {
    const errors = watchErrors(page);
    await page.addInitScript(() => localStorage.setItem("typesilk.settings", JSON.stringify({ sound: false })));
    await page.goto("/");
    await expect(page.locator("body")).toHaveClass(/touch/);
    const note = page.locator("#touch-note");
    await expect(note).toBeVisible();
    for (const href of ["/daily", "/me", "/race", "/about"]) {
      await expect(note.locator(`a[href="${href}"]`)).toBeVisible();
    }
    await expect(page.locator("#typing")).toBeHidden();
    await fitsTheScreen(page);

    await page.locator("#theme-button").tap();
    await page.locator(".menu.theme-menu").getByRole("menuitemradio", { name: /paper/ }).tap();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "paper");
    expect(errors).toEqual([]);
  });

  test("a long missing address doesn't widen the 404 page", async ({ page }) => {
    // vite preview answers unknown paths with the app, so this one gets the 404 page as the worker would serve it
    await page.route("**/a-long-address-that-names-nothing-at-all", async (route) =>
      route.fulfill({ response: await route.fetch({ url: new URL("/404", route.request().url()).href }) }),
    );
    await page.goto("/a-long-address-that-names-nothing-at-all");
    await expect(page.locator(".nf-typed")).toBeVisible();
    await page.waitForTimeout(400);
    await fitsTheScreen(page);
  });

  test("the chosen setup on the all-time board sits inside its track", async ({ page }) => {
    await page.goto("/daily?board=all-time&mode=words&length=100");
    const track = page.locator("#board-setups");
    const chosen = track.locator("[aria-current]");
    await expect(chosen).toHaveText("words 100");
    const [box, at] = await Promise.all([track.boundingBox(), chosen.boundingBox()]);
    expect(at!.x).toBeGreaterThanOrEqual(box!.x - 1);
    expect(at!.x + at!.width).toBeLessThanOrEqual(box!.x + box!.width + 1);
  });

  for (const path of ["/daily", "/race", "/stats", "/about", "/design"]) {
    test(`${path} fits the screen`, async ({ page }) => {
      const errors = watchErrors(page);
      await page.goto(path);
      await expect(page.locator(".page-head, .ds-head").first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      await fitsTheScreen(page);
      expect(errors).toEqual([]);
    });
  }
});

test.describe("on the smallest phone", () => {
  test.use({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

  test("the keyboard note ends above the footer links and the top bar keeps to two rows", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("typesilk.settings", JSON.stringify({ sound: false })));
    await page.goto("/");
    await expect(page.locator("#touch-note")).toBeVisible();
    // the note rises into place, so it is measured where it comes to rest
    await page
      .locator("#touch-note")
      .evaluate((note) => Promise.all(note.getAnimations({ subtree: true }).map((animation) => animation.finished)));
    const lastLink = await page.locator(".touch-links a").last().boundingBox();
    const footer = await page.locator(".colophon").boundingBox();
    expect(lastLink!.y + lastLink!.height).toBeLessThanOrEqual(footer!.y);
    const [logo, chip] = await Promise.all([
      page.locator(".top .logo").boundingBox(),
      page.locator("#profile-button").boundingBox(),
    ]);
    expect(Math.abs(logo!.y + logo!.height / 2 - (chip!.y + chip!.height / 2))).toBeLessThan(12);
  });
});

test("esc on the profile goes back, and the hint says so", async ({ page }) => {
  await openApp(page);
  await page.locator("#profile-button").click();
  await expect(page.locator("body")).toHaveClass(/show-profile/);
  await expect(page.locator("#esc-label")).toHaveText("back");
  await page.keyboard.press("Escape");
  await expect(page.locator("body")).not.toHaveClass(/show-profile/);
  await expect(page.locator("#esc-label")).toHaveText("settings");
});

test("a track of options is one tab stop that the arrow keys walk", async ({ page }) => {
  await openApp(page, { mode: "time", time: 30 });
  const modes = page.locator(".mode-seg > button");
  await expect(modes.filter({ hasText: "time" })).toHaveAttribute("tabindex", "0");
  await expect(modes.filter({ hasText: "words" })).toHaveAttribute("tabindex", "-1");
  await modes.filter({ hasText: "time" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(modes.filter({ hasText: "words" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#hud")).toHaveText(/\/\d+$/);
  await expect(modes.filter({ hasText: "words" })).toHaveAttribute("tabindex", "0");
});

test.describe("offline", () => {
  test.use({ serviceWorkers: "allow" });

  test("the service worker installs and keeps the app and the word lists", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("typesilk.settings", JSON.stringify({ sound: false })));
    await page.goto("/");
    await expect(page.locator("body")).toHaveClass(/ready/);
    const cached = await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      const cache = await caches.open("typesilk");
      return (await cache.keys()).map((request) => new URL(request.url).pathname);
    });
    expect(cached).toContain("/");
    expect(cached).toContain("/words/english.txt");
    expect(cached.some((path) => path.startsWith("/assets/"))).toBe(true);
  });
});

test("the friends page explains itself without a server behind it", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/friends");
  await expect(page.locator("h1")).toHaveText("Friends");
  await expect(page.locator("#friends-status")).not.toHaveText("Loading…");
  expect(errors).toEqual([]);
});
