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
  await expect(page.locator("#words")).toContainText("hello");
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

const pages: [string, RegExp][] = [
  ["/daily", /Daily/],
  ["/daily?board=all-time&mode=words&length=50&lang=german", /All time/],
  ["/stats", /Stats/],
  ["/race", /Race a friend/],
  ["/about", /typesilk/],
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

test("subpages share the nav with the current page marked", async ({ page }) => {
  await page.goto("/daily");
  const nav = page.locator(".site-nav");
  await expect(nav.getByRole("link", { name: "daily" })).toHaveAttribute("aria-current", "page");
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
