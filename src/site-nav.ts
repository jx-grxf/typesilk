// The top navigation of the subpages. Plain data and strings with no DOM, so vite.config.ts can
// render it into the HTML at build time and the pages need no script to show it.

export type SiteSection = "type" | "today" | "daily" | "race" | "stats" | "me";

/**
 * The same names and order as the app's nav: "leaderboard" is always /daily, the board page, and
 * "daily" only ever means typing today's daily, which the app's nav and the board page start.
 */
export const SITE_LINKS: readonly { section: SiteSection; href: string; label: string; short?: string }[] = [
  { section: "type", href: "/", label: "type" },
  // chrome.ts adds today's number, as the app's nav shows it
  { section: "today", href: "/?mode=daily", label: "daily" },
  { section: "race", href: "/race", label: "race" },
  { section: "daily", href: "/daily", label: "leaderboard", short: "board" },
  { section: "stats", href: "/stats", label: "stats" },
  { section: "me", href: "/me", label: "profile" },
];

export const isSiteSection = (value: string): value is SiteSection => SITE_LINKS.some((link) => link.section === value);

/** The nav with `active` marked as the current page, and an empty slot chrome.ts fills with the account. */
export function siteNavHtml(active: SiteSection | null): string {
  const links = SITE_LINKS.map(({ section, href, label, short }) => {
    const current = section === active ? ' aria-current="page"' : "";
    // a phone shows the short name; the link keeps the full one for screen readers
    if (short)
      return `<a href="${href}"${current} aria-label="${label}"><span class="nav-full">${label}</span><span class="nav-short" aria-hidden="true">${short}</span></a>`;
    const today = section === "today" ? " data-today" : "";
    return `<a href="${href}"${current}${today}>${label}</a>`;
  }).join("");
  return `<nav class="site-nav" aria-label="typesilk">${links}<a class="site-account" href="/me" hidden></a></nav>`;
}
