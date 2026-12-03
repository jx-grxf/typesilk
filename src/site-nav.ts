// The top navigation of the subpages. Plain data and strings with no DOM, so vite.config.ts can
// render it into the HTML at build time and the pages need no script to show it.

export type SiteSection = "type" | "daily" | "race" | "stats" | "me";

export const SITE_LINKS: readonly { section: SiteSection; href: string; label: string }[] = [
  { section: "type", href: "/", label: "type" },
  { section: "daily", href: "/daily", label: "daily" },
  { section: "race", href: "/race", label: "race" },
  { section: "stats", href: "/stats", label: "stats" },
  { section: "me", href: "/me", label: "profile" },
];

export const isSiteSection = (value: string): value is SiteSection => SITE_LINKS.some((link) => link.section === value);

/** The nav with `active` marked as the current page, and an empty slot chrome.ts fills with the account. */
export function siteNavHtml(active: SiteSection | null): string {
  const links = SITE_LINKS.map(({ section, href, label }) => {
    const current = section === active ? ' aria-current="page"' : "";
    return `<a href="${href}"${current}>${label}</a>`;
  }).join("");
  return `<nav class="site-nav" aria-label="typesilk">${links}<a class="site-account" href="/me" hidden></a></nav>`;
}
