import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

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
  plugins: [profilePage(), adminAssets()],
  build: {
    rollupOptions: {
      input: { main: "index.html", design: "design.html", about: "about.html", de: "de.html", notFound: "404.html", daily: "daily.html", privacy: "privacy.html", datenschutz: "datenschutz.html", terms: "terms.html", nutzungsbedingungen: "nutzungsbedingungen.html", impressum: "impressum.html", publicProfile: "u.html", race: "race.html", admin: "src/admin.ts" },
      output: {
        entryFileNames: (chunk) => (chunk.name === "admin" ? "assets/admin.js" : "assets/[name]-[hash].js"),
        assetFileNames: (asset) => adminFile(asset.names, "css") ?? "assets/[name]-[hash][extname]",
      },
    },
  },
});
