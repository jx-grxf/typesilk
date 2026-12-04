import { expect, type Page, test } from "@playwright/test";

async function openApp(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await page.addInitScript((stored) => localStorage.setItem("typesilk.settings", JSON.stringify(stored)), {
    mode: "custom",
    customText: "hello world",
    sound: false,
    ...settings,
  });
  await page.goto("/");
  await expect(page.locator("body")).toHaveClass(/ready/);
}

test("the settings are a dialog that takes the focus and gives the keys back", async ({ page }) => {
  await openApp(page);
  await page.locator("#open-settings").click();
  const panel = page.locator("#panel");
  await expect(panel).toHaveAttribute("role", "dialog");
  await expect(panel).toHaveAttribute("aria-modal", "true");
  await expect(panel).toBeFocused();
  await page.keyboard.press("Tab");
  await expect
    .poll(() => page.evaluate(() => document.getElementById("panel")!.contains(document.activeElement)))
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator("body")).not.toHaveClass(/panel-open/);
  await page.keyboard.type("he");
  await expect(page.locator("body")).toHaveClass(/running/);
});

test("the themes are cards, and a locked one says which level opens it", async ({ page }) => {
  await openApp(page);
  await page.locator("#open-settings").click();
  const cards = page.locator("#panel .theme-card");
  await expect(cards).toHaveCount(9);
  const rosso = cards.filter({ hasText: "rosso" });
  await expect(rosso).toContainText("level 30");
  await expect(rosso).toHaveAttribute("aria-disabled", "true");
  // aria-disabled keeps it focusable for screen readers, so a click reaches it and does nothing
  await rosso.dispatchEvent("click");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "noir");
  await cards.filter({ hasText: "klein" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "klein");
  await expect(cards.filter({ hasText: "klein" })).toHaveAttribute("aria-pressed", "true");
});

test("stacked settings segments stay on one clean pill row", async ({ page }) => {
  await openApp(page);
  await page.locator("#open-settings").click();
  const rows = await page.locator("#panel .row.stacked .seg").evaluateAll((segs) =>
    segs.map((seg) => {
      const buttons = [...seg.querySelectorAll<HTMLButtonElement>(":scope > button")];
      const tops = new Set(buttons.map((b) => b.offsetTop));
      return {
        count: buttons.length,
        lines: tops.size,
        overflow: seg.scrollWidth > seg.clientWidth + 1,
      };
    }),
  );
  expect(rows.length).toBeGreaterThanOrEqual(2);
  for (const row of rows) {
    expect(row.lines).toBe(1);
    expect(row.overflow).toBe(false);
  }
});

test("the palette is a combobox that points at the chosen row", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("ControlOrMeta+k");
  const input = page.locator("#palette-input");
  await expect(input).toHaveAttribute("role", "combobox");
  await expect(input).toHaveAttribute("aria-expanded", "true");
  const first = await input.getAttribute("aria-activedescendant");
  expect(first).toBeTruthy();
  await expect(page.locator(`#${first}`)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  const second = await input.getAttribute("aria-activedescendant");
  expect(second).not.toBe(first);
  await expect(page.locator(`#${second}`)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(input).toHaveAttribute("aria-expanded", "false");
});

test("tab restarts a run from the test", async ({ page }) => {
  await openApp(page);
  await page.keyboard.type("he");
  await expect(page.locator("body")).toHaveClass(/running/);
  await page.keyboard.press("Tab");
  await expect(page.locator("body")).not.toHaveClass(/running/);
  await expect(page.locator("#hud")).not.toBeEmpty();
});

test("shift tab walks into the controls, and escape hands the keys back", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "WebKit tabs only to fields unless full keyboard access is on");
  await openApp(page);
  // shift tab from the idle test steps into the page instead of restarting it
  await page.keyboard.press("Shift+Tab");
  const first = await page.evaluate(() => document.activeElement?.outerHTML ?? "");
  expect(first).not.toMatch(/^<body/);
  await page.keyboard.press("Shift+Tab");
  const second = await page.evaluate(() => document.activeElement?.outerHTML ?? "");
  expect(second).not.toBe(first);
  // escape hands the keys back to the test
  await page.keyboard.press("Escape");
  await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.keyboard.type("h");
  await expect(page.locator("body")).toHaveClass(/running/);
});

test("a board without rows hides its column heads", async ({ page }) => {
  await page.goto("/daily");
  await expect(page.locator("#board-status")).toHaveClass(/empty/);
  await expect(page.locator(".board-columns")).toBeHidden();
});

test("the y axis of a chart only shows whole numbers", async ({ page }) => {
  const text = "the quick brown fox jumps over the lazy dog";
  await openApp(page, { customText: text });
  await page.keyboard.type(text, { delay: 60 });
  await expect(page.locator("body")).toHaveClass(/show-results/);
  const ticks = await page.locator("#results .chart").first().locator("text.axis").allTextContents();
  const numbers = ticks.filter((tick) => /^\d/.test(tick) && !tick.endsWith("s"));
  expect(numbers.length).toBeGreaterThanOrEqual(3);
  for (const tick of numbers) expect(tick).toMatch(/^\d+$/);
  await expect(page.locator("#results .chart-readout").first()).toContainText("per-second average");
});

test.describe("on a small phone", () => {
  test.use({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

  async function fitsTheScreen(page: Page): Promise<void> {
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth).toBeLessThanOrEqual(320);
  }

  for (const path of ["/", "/me", "/daily", "/stats", "/race"]) {
    test(`${path} fits 320 px`, async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem("typesilk.settings", JSON.stringify({ sound: false })));
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await fitsTheScreen(page);
    });
  }

  test("/me scrolls as a page, with the colophon after the profile", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("typesilk.settings", JSON.stringify({ sound: false })));
    await page.goto("/me");
    await expect(page.locator("body")).toHaveClass(/show-profile/);
    const [profileBottom, colophonTop] = await page.evaluate(() => {
      const scroll = document.scrollingElement!.scrollTop;
      const profile = document.getElementById("profile")!.getBoundingClientRect();
      const colophon = document.querySelector(".colophon")!.getBoundingClientRect();
      return [profile.bottom + scroll, colophon.top + scroll];
    });
    expect(colophonTop).toBeGreaterThanOrEqual(profileBottom - 1);
    const back = await page.locator("#profile > .profile-back").boundingBox();
    const head = await page.locator("#profile .profile-head").boundingBox();
    // the arrow lines up with the text below, the surface grows into the margin
    expect(Math.abs(back!.x + 18 - head!.x)).toBeLessThanOrEqual(1);
  });

  test("the 404 wraps a long address and has no tab hint on a touch screen", async ({ page }) => {
    await page.goto("/404");
    await expect(page.locator(".nf-hint")).toBeHidden();
    await fitsTheScreen(page);
  });

  test("the board's tabs keep one line and fade where they scroll", async ({ page }) => {
    await page.goto("/daily");
    const languages = page.locator("#board-languages");
    await expect(languages.locator("a")).toHaveCount(4);
    const heights = await languages.locator("a").evaluateAll((links) => links.map((link) => link.clientHeight));
    expect(new Set(heights).size).toBe(1);
    await expect(languages).toHaveAttribute("data-fade", /end|none/);
  });
});
