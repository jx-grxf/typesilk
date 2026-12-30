import { expect, type Page, test } from "@playwright/test";

/** Uncaught exceptions, unhandled rejections and console errors. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

async function openApp(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await page.addInitScript((stored) => localStorage.setItem("typesilk.settings", JSON.stringify(stored)), {
    mode: "time",
    sound: false,
    ...settings,
  });
  await page.goto("/");
  await expect(page.locator("body")).toHaveClass(/ready/);
}

const storedMode = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("typesilk.settings") ?? "{}").mode as string);

/** Where the thumb sits and how wide it is, against the button it should cover. */
const thumbOver = (page: Page, label: string) =>
  page.evaluate((text) => {
    const thumb = document.querySelector<HTMLElement>(".mode-seg .seg-thumb")!;
    const button = [...document.querySelectorAll<HTMLElement>(".mode-seg > button")].find(
      (node) => node.textContent === text,
    )!;
    return {
      x: Number.parseFloat(thumb.style.translate),
      width: Number.parseFloat(thumb.style.width),
      left: button.offsetLeft,
      buttonWidth: button.offsetWidth,
      moving: thumb.classList.contains("moving"),
    };
  }, label);

test("the booted page carries no animation that would stop the glass from blurring", async ({ page }) => {
  await openApp(page);
  // an opacity animation on body makes it a backdrop root in Chromium, and no blur inside it shows
  expect(await page.evaluate(() => getComputedStyle(document.body).animationName)).toBe("none");
});

test("/design draws every section, the result card included, without errors", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/design");
  await expect(page.locator("body")).toHaveClass(/ready/);
  await expect(page.locator("img.ds-card")).toHaveAttribute("src", /^blob:/);
  await page.waitForLoadState("networkidle");
  expect(errors).toEqual([]);
});

test("the thumb stretches on its springs, rests on the option and stops its loop", async ({ page }) => {
  const errors = watchErrors(page);
  await openApp(page);
  const before = await thumbOver(page, "time");
  expect(before.x).toBeCloseTo(before.left, 0);

  await page.locator(".mode-seg > button", { hasText: "quote" }).click();
  // sampled frame by frame: the edge in front runs ahead, so the thumb gets wider than either option
  const widest = await page.evaluate(async () => {
    const thumb = document.querySelector<HTMLElement>(".mode-seg .seg-thumb")!;
    let max = 0;
    for (let i = 0; i < 20; i++) {
      await new Promise(requestAnimationFrame);
      max = Math.max(max, Number.parseFloat(thumb.style.width));
    }
    return max;
  });
  const after = await thumbOver(page, "quote");
  expect(widest).toBeGreaterThan(Math.max(before.buttonWidth, after.buttonWidth) + 4);

  await expect.poll(async () => (await thumbOver(page, "quote")).moving).toBe(false);
  const rest = await thumbOver(page, "quote");
  expect(rest.x).toBeCloseTo(rest.left, 0);
  expect(rest.width).toBeCloseTo(rest.buttonWidth, 0);
  expect(await storedMode(page)).toBe("quote");
  expect(errors).toEqual([]);
});

test("the thumb can be dragged along the track and drops on the nearest option", async ({ page }) => {
  const errors = watchErrors(page);
  await openApp(page);
  const seg = page.locator(".mode-seg");
  const from = (await seg.locator("> button", { hasText: "time" }).boundingBox())!;
  const to = (await seg.locator("> button", { hasText: "quote" }).boundingBox())!;
  const y = from.y + from.height / 2;
  await page.mouse.move(from.x + from.width / 2, y);
  await page.mouse.down();
  for (let step = 1; step <= 10; step++) {
    await page.mouse.move(from.x + from.width / 2 + ((to.x - from.x) * step) / 10, y);
  }
  await expect(seg.locator(".seg-thumb")).toHaveClass(/dragging/);
  await page.mouse.up();
  await expect(seg.locator("> button", { hasText: "quote" })).toHaveAttribute("aria-pressed", "true");
  expect(await storedMode(page)).toBe("quote");
  await expect.poll(async () => (await thumbOver(page, "quote")).moving).toBe(false);
  expect(errors).toEqual([]);
});

test("a click on the chosen option stays a click and nothing moves", async ({ page }) => {
  await openApp(page);
  await page.locator(".mode-seg > button", { hasText: "time" }).click();
  expect(await storedMode(page)).toBe("time");
  await expect(page.locator(".mode-seg .seg-thumb")).not.toHaveClass(/dragging/);
});

test("the glass thumb carries a copy of the labels; flat controls don't", async ({ page }) => {
  await openApp(page);
  const lens = page.locator(".mode-seg .seg-lens");
  await expect(lens.locator("> span")).toHaveCount(await page.locator(".mode-seg > button").count());
  await expect(lens).toHaveAttribute("aria-hidden", "true");
  // the copy has no box of its own, only its labels do, so it is checked by its display
  await expect(lens).toHaveCSS("display", "block");
  await page.evaluate(() => {
    document.documentElement.dataset.glass = "off";
  });
  await expect(lens).toHaveCSS("display", "none");
});

test("asking for less transparency draws the controls flat", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "only Chromium knows prefers-reduced-transparency");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
  });
  await openApp(page);
  await expect(page.locator("html")).toHaveAttribute("data-glass", "off");
  await page.goto("/daily");
  await expect(page.locator("html")).toHaveAttribute("data-glass", "off");
});

test("the bars get their band and the results fade once the results scroll", async ({ page }) => {
  const text = Array.from({ length: 6 }, () => "the quick brown fox jumps over the lazy dog").join(" ");
  await openApp(page, { mode: "custom", customText: text });
  await page.keyboard.type(text, { delay: 12 });
  await expect(page.locator("body")).toHaveClass(/show-results/);
  await expect(page.locator("#result-announce")).toContainText(/words per minute, \d+% accuracy/);
  await expect(page.locator("#results")).not.toHaveAttribute("aria-live");
  await page.locator("#results").evaluate((node) => node.scrollBy(0, 300));
  await expect(page.locator("body")).toHaveClass(/under-top/);
  await expect(page.locator("#results")).toHaveClass(/fade-top/);
  await page.locator("#results").evaluate((node) => node.scrollTo(0, 0));
  await expect(page.locator("body")).not.toHaveClass(/under-top/);
});
