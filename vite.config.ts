/// <reference types="vitest/config" />
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import { configDefaults } from "vitest/config";
import { isSiteSection, siteNavHtml } from "./src/site-nav.ts";
import { themeBootScript } from "./src/themes.ts";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

const ICONS = `<meta name="theme-color" content="#0d0c0b" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="icon" href="/favicon-48.png" sizes="48x48" type="image/png" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />`;

const FOOTERS: Record<string, string> = {
  en: `<footer class="page-foot">
      <span><a href="https://johannesgrof.me">Johannes Grof</a></span>
      <nav aria-label="legal"><a href="/about">about</a><a href="/de" hreflang="de" lang="de">deutsch</a><a href="https://github.com/jx-grxf/typesilk">github</a><a href="/privacy">privacy</a><a href="/impressum">imprint</a><a href="/terms">terms</a></nav>
    </footer>`,
  de: `<footer class="page-foot">
      <span><a href="https://johannesgrof.me/de/">Johannes Grof</a></span>
      <nav aria-label="Rechtliches"><a href="/de">über typesilk</a><a href="/about" hreflang="en" lang="en">english</a><a href="https://github.com/jx-grxf/typesilk">GitHub</a><a href="/datenschutz">Datenschutz</a><a href="/impressum">Impressum</a><a href="/nutzungsbedingungen">Nutzungsbedingungen</a></nav>
    </footer>`,
};

/**
 * Fills the markers the HTML files share, so the favicons, the theme boot script, the subpage nav
 * and the footer are written once:
 *   <!-- shell:icons -->         theme colour and icons
 *   <!-- shell:head -->          the same plus the theme boot script, for pages without the app
 *   <!-- shell:nav daily -->     the subpage nav with that section marked (type, daily, race, stats, me or none)
 *   <!-- shell:footer en -->     the footer in English or German
 * An unknown marker fails the build rather than leaving a comment where a footer should be.
 */
function htmlShell(): Plugin {
  const boot = `<script>\n      ${themeBootScript().replace(/\n/g, "\n      ")}\n    </script>`;
  return {
    name: "typesilk-html-shell",
    transformIndexHtml: {
      order: "pre",
      handler(html, { filename }) {
        return html.replace(/<!-- shell:(\w+)(?: (\w+))? -->/g, (marker, kind: string, arg?: string) => {
          if (kind === "icons" && !arg) return ICONS;
          if (kind === "head" && !arg) return `${ICONS}\n    ${boot}`;
          if (kind === "nav" && arg && (arg === "none" || isSiteSection(arg)))
            return siteNavHtml(arg === "none" ? null : arg);
          if (kind === "footer" && arg && Object.hasOwn(FOOTERS, arg)) return FOOTERS[arg]!;
          throw new Error(`${filename}: unknown marker ${marker}`);
        });
      },
    },
  };
}

/**
 * /me is the app itself, but its content lives in one browser's storage, so it gets a real
 * file with noindex. Every other unknown path can then be a real 404.
 */
function profilePage(): Plugin {
  const canonical = /<link rel="canonical"[^>]*>/;
  return {
    name: "typesilk-profile-page",
    apply: "build",
    closeBundle() {
      const app = readFileSync("dist/index.html", "utf8");
      if (!canonical.test(app)) throw new Error("index.html lost its canonical link");
      writeFileSync("dist/me.html", app.replace(canonical, '<meta name="robots" content="noindex" />'));
    },
  };
}

/**
 * The admin page has no HTML file: the worker serves its shell only behind the gate and points
 * at these two fixed names. A dist/admin.html would be a static file anyone could fetch.
 */
function adminAssets(): Plugin {
  return {
    name: "typesilk-admin-assets",
    apply: "build",
    closeBundle() {
      if (existsSync("dist/admin.html")) throw new Error("dist/admin.html must not exist");
      for (const file of ["dist/assets/admin.js", "dist/assets/admin.css"]) {
        if (!existsSync(file)) throw new Error(`${file} is missing; the worker's admin page links to it`);
      }
    },
  };
}

const adminFile = (names: readonly string[] | undefined, ext: string): string | null =>
  names?.some((name) => name === `admin.${ext}` || name.endsWith(`/admin.${ext}`)) ? `assets/admin.${ext}` : null;

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [htmlShell(), profilePage(), adminAssets()],
  // the Playwright smoke tests run in a browser against the build, see playwright.config.ts
  test: { exclude: [...configDefaults.exclude, "e2e/**"] },
  build: {
    rollupOptions: {
      input: {
        main: "index.html",
        design: "design.html",
        about: "about.html",
        de: "de.html",
        es: "es.html",
        fr: "fr.html",
        notFound: "404.html",
        daily: "daily.html",
        privacy: "privacy.html",
        datenschutz: "datenschutz.html",
        terms: "terms.html",
        nutzungsbedingungen: "nutzungsbedingungen.html",
        impressum: "impressum.html",
        publicProfile: "u.html",
        race: "race.html",
        friends: "friends.html",
        stats: "stats.html",
        admin: "src/admin.ts",
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === "admin" ? "assets/admin.js" : "assets/[name]-[hash].js"),
        assetFileNames: (asset) => adminFile(asset.names, "css") ?? "assets/[name]-[hash][extname]",
      },
    },
  },
});
