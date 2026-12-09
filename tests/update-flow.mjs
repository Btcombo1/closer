/**
 * v18 update flow: a phone that already has the app installed must pick up the next version on its own,
 * without losing typed words, even when the server tells the browser to keep files for 10 minutes.
 *   node tests/update-flow.mjs samsung
 *   node tests/update-flow.mjs pixel
 */
import { createServer } from "node:http";
import { readFile, writeFile, cp, mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { tmpdir } from "node:os";
import { chromium, devices } from "playwright-core";

const target = process.argv[2] === "pixel" ? "pixel" : "samsung";
const deviceName = target === "pixel" ? "Pixel 5" : "Galaxy S9+";
const src = new URL("..", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const bugs = [];
let checks = 0;
function check(ok, message) {
  checks += 1;
  if (!ok) bugs.push(message);
}

const root = await mkdtemp(join(tmpdir(), "closer-upd-"));
for (const name of ["index.html", "manifest.json", "sw.js", "js", "css", "fonts", "icons"]) await cp(join(src, name), join(root, name), { recursive: true });

let swPlainStale = false; // when true, plain sw.js requests keep returning the old file (a stuck update check)
let oldSw = "";
const port = target === "pixel" ? 8808 : 8807;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const file = join(root, decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname));
  try {
    let buf = await readFile(file);
    if (url.pathname === "/sw.js" && swPlainStale && !url.searchParams.has("v")) buf = Buffer.from(oldSw);
    // Like GitHub Pages: the browser may keep every file for 10 minutes.
    res.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream", "cache-control": "public, max-age=600" });
    res.end(buf);
  } catch {
    res.writeHead(404);
    res.end("missing");
  }
});
await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${port}`;

function chromePath() {
  for (const path of ["/usr/local/bin/google-chrome", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"]) if (existsSync(path)) return path;
  return undefined;
}
const executablePath = chromePath();
const browser = await chromium.launch(executablePath ? { executablePath, headless: true } : { headless: true });

async function release(version) {
  // Publish "version" the way a deploy does: new sw.js and new app.js.
  let sw = await readFile(join(root, "sw.js"), "utf8");
  sw = sw.replace(/closer-v\d+/, `closer-v${version}`);
  await writeFile(join(root, "sw.js"), sw);
  let app = await readFile(join(root, "js/app.js"), "utf8");
  app = app.replace(/const APP_VERSION = "\d+";/, `const APP_VERSION = "${version}";`);
  await writeFile(join(root, "js/app.js"), app);
}

async function installed(label) {
  const context = await browser.newContext({ ...devices[deviceName] });
  await context.addInitScript(() => {
    if (!localStorage.getItem("closer.settings")) localStorage.setItem("closer.settings", JSON.stringify({ profile: "brandon", setupDone: true, skipSync: true, seenGuide: true, authorKey: "k", journalKey: "k" }));
  });
  const page = await context.newPage();
  page.on("pageerror", (err) => bugs.push(`${label} page error: ${err}`));
  await page.goto(`${origin}/#/journal`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#app h1");
  await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 });
  // Open it a second time, like a phone that has had the app installed for days.
  await page.goto(`${origin}/blank-for-test.html`).catch(() => {});
  await page.goto(`${origin}/#/journal`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#app h1");
  await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 });
  return { context, page };
}
async function waitForReload(page, originBefore, ms) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    await page.waitForTimeout(500);
    const now = await page.evaluate(() => performance.timeOrigin).catch(() => null);
    if (now && now !== originBefore) return true;
  }
  return false;
}

try {
  const baseVersion = Number((await readFile(join(root, "sw.js"), "utf8")).match(/closer-v(\d+)/)[1]);
  const next = baseVersion + 80;

  /* ---------- 1. Normal update: phone resumes, finds the new version, reloads once, keeps typed words ---------- */
  const a = await installed("update");
  const typed = "Words typed just before the update arrived";
  await a.page.locator("textarea[data-save='journal-live']").fill(typed);
  const origin1 = await a.page.evaluate(() => performance.timeOrigin);
  await release(next);
  await a.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  // The phone finds the new version and reloads by itself, after a pause in typing. Nobody taps anything.
  const reloaded = await waitForReload(a.page, origin1, 60000);
  check(reloaded, "The installed app never reloaded onto the new version by itself");
  await a.page.waitForSelector("#app h1");
  await a.page.goto(`${origin}/#/settings`, { waitUntil: "domcontentloaded" });
  await a.page.waitForSelector("#app h1");
  check((await a.page.locator("#app").innerText()).includes(`Version ${next}.`), "After the automatic reload the app is not on the new version");
  const cacheApp = await a.page.evaluate(async (v) => {
    const c = await caches.open(`closer-v${v}`);
    const hit = await c.match("./js/app.js");
    return hit ? await hit.text() : "";
  }, next);
  check(cacheApp.includes(`APP_VERSION = "${next}"`), "The new version cached an old app.js (the browser's own 10 minute copy was used)");
  check(!(await a.page.evaluate(async () => (await caches.keys()).some((k) => k === "closer-v18"))), "The old version's files were not cleared");
  await a.page.goto(`${origin}/#/journal`, { waitUntil: "domcontentloaded" });
  await a.page.waitForSelector("textarea[data-save='journal-live']");
  check((await a.page.locator("textarea[data-save='journal-live']").inputValue()) === typed, "Words typed just before the update were lost");
  await a.context.close();

  /* ---------- 2. Stuck update check: the browser keeps seeing the old worker, but the app still forces itself up to date ---------- */
  oldSw = await readFile(join(root, "sw.js"), "utf8");
  const forced = next + 1;
  const b = await installed("forced");
  swPlainStale = true;
  await release(forced);
  await b.page.locator("textarea[data-save='journal-live']").fill("Typed before a forced update");
  const origin2 = await b.page.evaluate(() => performance.timeOrigin);
  await b.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const reloadedForced = await waitForReload(b.page, origin2, 60000);
  check(reloadedForced, "A stuck update was never forced through");
  await b.page.waitForSelector("#app h1");
  await b.page.goto(`${origin}/#/settings`, { waitUntil: "domcontentloaded" });
  await b.page.waitForSelector("#app h1");
  check((await b.page.locator("#app").innerText()).includes(`Version ${forced}.`), "After a forced update the app is not on the new version");
  await b.page.goto(`${origin}/#/journal`, { waitUntil: "domcontentloaded" });
  await b.page.waitForSelector("textarea[data-save='journal-live']");
  check((await b.page.locator("textarea[data-save='journal-live']").inputValue()) === "Typed before a forced update", "Words typed before a forced update were lost");
  await b.context.close();
} catch (err) {
  bugs.push(String((err && err.stack) || err));
} finally {
  await browser.close();
  server.close();
  await rm(root, { recursive: true, force: true });
}
if (bugs.length) {
  console.error(`UPDATE FLOW FAILED on ${deviceName} (${checks} checks)`);
  for (const bug of bugs) console.error(" -", bug);
  process.exit(1);
}
console.log(`UPDATE FLOW CLEAN on ${deviceName} (${checks} checks)`);
