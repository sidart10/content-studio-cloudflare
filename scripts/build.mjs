// Builds dist/public:
//   index.html    the redesigned app (#52): src/app/index.html + tokens.css + app.css, modules under /app/
//   classic.html  today's Studio (src/page/studio.html, the artifact's views with the review page kit inlined), kept
//                 until each of its views is replaced; reached from the More tab
// plus the home-screen bits (manifest, icons, iOS meta) and the db shim (public/studio-db.js) that feeds both pages.
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const out = "dist/public";
rmSync("dist", { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync("public", out, { recursive: true });
cpSync("src/app", `${out}/app`, { recursive: true, filter: (p) => !p.endsWith("index.html") });

// One id for this build: a hash of every source file the pages are made of. studio-fresh.js compares it with
// /version.json, so an app left open (the iPhone home-screen app) moves itself to a new deploy.
const sources = ["public", "src/app", "src/page"].flatMap((d) => readdirSync(d, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile()).map((e) => `${e.parentPath}/${e.name}`)).sort();
const hash = createHash("sha256");
for (const f of sources) hash.update(f).update(readFileSync(f));
const build = hash.digest("hex").slice(0, 12);
writeFileSync(`${out}/version.json`, JSON.stringify({ build }) + "\n");

const head = ({ title = "Studio", themeDark = "#0a0a0c", themeLight = "#efe7d6", extra = "", ownChrome = false } = {}) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="${themeDark}" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="${themeLight}" media="(prefers-color-scheme: light)">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Studio">
<title>${title}</title>
<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">
<link rel="icon" href="/icons/icon-192.png" type="image/png">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
${extra}${ownChrome ? `<script>window.STUDIO_OWN_CHROME = true</script>\n` : ""}<script>window.STUDIO_BUILD = "${build}"</script>
<script src="/studio-db.js"></script>
<script src="/studio-push.js" defer></script>
<script src="/studio-fresh.js" defer></script>
</head>
<body>
`;
const foot = "\n</body>\n</html>\n";

// The redesigned app
const app = readFileSync("src/app/index.html", "utf8");
writeFileSync(`${out}/index.html`, head({
  ownChrome: true,
  extra: `<link rel="stylesheet" href="/app/tokens.css">\n<link rel="stylesheet" href="/app/app.css">\n<link rel="modulepreload" href="/app/app.js">\n`,
}) + app + foot);

// The classic page, with a way back
const classicHead = head({ title: "Studio · classic", themeDark: "#0c0c0c", themeLight: "#0c0c0c", extra: `<style>
#cs-banner { position: sticky; top: 0; z-index: 50; background: #b3261e; color: #fff; padding: calc(env(safe-area-inset-top, 0px) + 10px) 16px 10px; font: 600 14px/1.35 system-ui, -apple-system, sans-serif }
#cs-banner div + div { margin-top: 4px }
#cs-fresh { font: 500 11px/1.3 system-ui, -apple-system, sans-serif; letter-spacing: .06em; text-transform: uppercase; color: var(--quiet, #8f8f8f) }
#cs-fresh.stale { color: #ff6b5e }
#cs-back { position: fixed; z-index: 60; right: 16px; bottom: calc(env(safe-area-inset-bottom, 0px) + 16px); min-height: 44px; padding: 0 18px; border-radius: 999px; display: inline-flex; align-items: center;
  font: 600 15px/1 -apple-system, system-ui, sans-serif; color: #fff; text-decoration: none; background: rgba(40, 40, 44, .6); -webkit-backdrop-filter: blur(20px) saturate(180%); backdrop-filter: blur(20px) saturate(180%);
  box-shadow: inset 0 1px 0 rgba(255,255,255,.2), 0 8px 24px rgba(0,0,0,.4) }
</style>
` });
const page = readFileSync("src/page/studio.html", "utf8").replace(/^<meta name="viewport"[^>]*>\s*/, "");
writeFileSync(`${out}/classic.html`, classicHead + `<a id="cs-back" href="/#/more">New Studio</a>\n` + page + foot);

console.log(`built ${out}/index.html and ${out}/classic.html`);
