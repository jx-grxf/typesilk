// The top navigation of the subpages. Plain data and strings with no DOM, so vite.config.ts can
// render it into the HTML at build time and the pages need no script to show it.

const FRIENDS_ICON =
  '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8" cy="7" r="3"/><path d="M2.5 16.5c.7-3 2.8-4.6 5.5-4.6s4.8 1.6 5.5 4.6"/><path d="M13 4.3a3 3 0 0 1 0 5.4"/><path d="M15 12.3c1.4.6 2.3 2 2.6 4.2"/></svg>';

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

/** The nav with `active` marked as the current page, and empty slots chrome.ts fills with friends and the account. */
export function siteNavHtml(active: SiteSection | null): string {
  const links = SITE_LINKS.map(({ section, href, label, short }) => {
    const current = section === active ? ' aria-current="page"' : "";
    // a phone shows the short name; the link keeps the full one for screen readers
    if (short)
      return `<a href="${href}"${current} aria-label="${label}"><span class="nav-full">${label}</span><span class="nav-short" aria-hidden="true">${short}</span></a>`;
    const today = section === "today" ? " data-today" : "";
    return `<a href="${href}"${current}${today}>${label}</a>`;
  }).join("");
  return `<nav class="site-nav" aria-label="typesilk">${links}<a class="site-friends btn icon" href="/friends" aria-label="friends" hidden>${FRIENDS_ICON}</a><a class="site-account" href="/me" hidden></a></nav>`;
}
