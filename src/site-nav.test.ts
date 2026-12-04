import { describe, expect, it } from "vitest";
import { siteNavHtml } from "./site-nav";

describe("siteNavHtml", () => {
  it("calls /daily the leaderboard, in the app's order, with a short name for phones", () => {
    const html = siteNavHtml("daily");
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
    expect(hrefs).toEqual(["/", "/?mode=daily", "/race", "/daily", "/stats", "/me", "/friends", "/me"]);
    expect(html).toContain('<a href="/daily" aria-current="page" aria-label="leaderboard">');
    expect(html).toContain('<span class="nav-short" aria-hidden="true">board</span>');
    // "daily" only ever starts today's test, as in the app's nav; the board stays "leaderboard"
    expect(html).toContain('<a href="/?mode=daily" data-today>daily</a>');
  });
});
