/**
 * v18 quiet sync: two phones that are idle must stop writing to GitHub.
 *   node tests/sync-quiet.mjs samsung
 *   node tests/sync-quiet.mjs pixel
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium, devices } from "playwright-core";
import { decryptJson, generateJournalKey } from "../js/crypto.js";

const target = process.argv[2] === "pixel" ? "pixel" : "samsung";
const deviceName = target === "pixel" ? "Pixel 5" : "Galaxy S9+";
const root = new URL("..", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const port = target === "pixel" ? 8804 : 8803;
const bugs = [];
let checks = 0;
function check(ok, message) {
  checks += 1;
  if (!ok) bugs.push(message);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/blank.html") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end("<!doctype html><title>blank</title>");
  }
  const file = join(root, decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname));
  try {
    const buf = await readFile(file);
    res.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream", "cache-control": "no-cache" });
    res.end(buf);
  } catch {
    res.writeHead(404);
    res.end("missing");
  }
});
await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));

const files = new Map([["README.md", { sha: "readme", b64: Buffer.from("Closer data\n").toString("base64") }]]);
let seq = 1;
let puts = 0;
const putBodies = [];
let queue = Promise.resolve();
function enqueue(fn) {
  const run = queue.then(fn, fn);
  queue = run.then(() => undefined, () => undefined);
  return run;
}
async function handle(route) {
  const req = route.request();
  const url = new URL(req.url());
  if (req.method() === "GET" && url.pathname === "/repos/Btcombo1/closer-data") return route.fulfill({ json: { default_branch: "main", private: true } });
  const match = url.pathname.match(/\/contents\/(.+)$/);
  const name = match ? decodeURIComponent(match[1]) : "";
  if (!name) return route.fulfill({ status: 404, json: { message: "Not Found" } });
  if (req.method() === "GET") {
    return enqueue(async () => {
      const item = files.get(name);
      if (!item) return route.fulfill({ status: 404, json: { message: "Not Found" } });
      return route.fulfill({ json: { sha: item.sha, content: item.b64, encoding: "base64" } });
    });
  }
  if (req.method() === "PUT") {
    const body = JSON.parse(req.postData() || "{}");
    return enqueue(async () => {
      const current = files.get(name);
      if (current && body.sha && body.sha !== current.sha) return route.fulfill({ status: 409, json: { message: "conflict" } });
      puts += 1;
      putBodies.push(body.content);
      const sha = `sha-${seq++}`;
      files.set(name, { sha, b64: body.content });
      return route.fulfill({ json: { content: { sha }, commit: { sha } } });
    });
  }
  return route.fulfill({ status: 404, json: { message: "Not Found" } });
}

function chromePath() {
  for (const path of ["/usr/local/bin/google-chrome", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"]) {
    if (existsSync(path)) return path;
  }
  return undefined;
}
const executablePath = chromePath();
const browser = await chromium.launch(executablePath ? { executablePath, headless: true } : { headless: true });
const origin = `http://127.0.0.1:${port}`;
const token = "github_pat_words123456789";
const passphrase = "shared-secret-for-tests";

function watch(page, who) {
  page.on("pageerror", (err) => bugs.push(`${who} page error: ${err}`));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (/Failed to load resource|status of 404|net::ERR/i.test(text)) return;
    bugs.push(`${who} console: ${text}`);
  });
}

/** A phone. skewMs moves this phone's clock, like a real phone set a few minutes off. */
async function phone(profile, { skewMs = 0, seed = null, extraLocal = null, synced = true, route = "#/today" } = {}) {
  const key = await generateJournalKey();
  const context = await browser.newContext({ ...devices[deviceName], serviceWorkers: "block" });
  await context.route("https://api.github.com/**", handle);
  await context.addInitScript((skew) => {
    if (!skew) return;
    const real = Date.now.bind(Date);
    Date.now = () => real() + skew;
  }, skewMs);
  const settings = synced
    ? { profile, token, passphrase, setupDone: true, authorKey: key, journalKey: key, seenGuide: true }
    : { profile, setupDone: true, skipSync: true, authorKey: key, journalKey: key, seenGuide: true };
  await context.addInitScript((saved) => {
    if (!localStorage.getItem("closer.settings")) localStorage.setItem("closer.settings", JSON.stringify(saved));
  }, settings);
  const page = await context.newPage();
  watch(page, profile);
  if (seed || extraLocal) {
    await page.goto(`${origin}/blank.html`);
    await page.evaluate(
      async ({ seed, extraLocal }) => {
        if (extraLocal) for (const [k, v] of Object.entries(extraLocal)) localStorage.setItem(k, v);
        if (!seed) return;
        await new Promise((resolve, reject) => {
          const req = indexedDB.open("closer", 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
            if (!db.objectStoreNames.contains("photos")) db.createObjectStore("photos");
          };
          req.onsuccess = () => {
            const tx = req.result.transaction("kv", "readwrite");
            tx.objectStore("kv").put(seed, "state");
            tx.oncomplete = () => {
              req.result.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
          req.onerror = () => reject(req.error);
        });
      },
      { seed, extraLocal }
    );
  }
  await page.goto(`${origin}/${route}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#app h1");
  return { context, page };
}

async function press(locator) {
  const el = locator.first();
  await el.evaluate((node) => node.scrollIntoView({ block: "center" }));
  try {
    await el.tap({ timeout: 2500 });
  } catch {
    const point = await el.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await el.page().touchscreen.tap(point.x, point.y);
  }
}

/** Type like a person: tap into the box, then key strokes. */
async function typeInto(locator, text) {
  const el = locator.first();
  await press(el);
  await el.fill("");
  await el.pressSequentially(text, { delay: 5 });
  await el.page().waitForTimeout(700);
}

async function sync(page) {
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  const started = Date.now();
  let last = "";
  while (Date.now() - started < 20000) {
    last = await page.locator("[data-sync-note]").first().evaluate((el) => el.textContent || "").catch(() => "");
    if (last.startsWith("Synced")) return;
    if (/^(401|403|404)/.test(last)) throw new Error(last);
    await page.waitForTimeout(100);
  }
  throw new Error(`sync timeout ${last}`);
}

async function settle(...pages) {
  for (let i = 0; i < 2; i++) for (const p of pages) await sync(p);
}

const text = (page) => page.locator("#app").innerText();
/** Close the app and open it again on a screen, like reopening it on the phone. */
async function open(page, hash) {
  await page.goto(`${origin}/blank.html`);
  await page.goto(`${origin}/${hash}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#app h1");
}
async function openThread(page, words) {
  await open(page, "#/ask");
  const btn = page.locator("button.list-btn", { hasText: words }).first();
  await btn.waitFor({ timeout: 15000 });
  const target = await btn.getAttribute("data-go");
  await press(btn);
  try {
    await page.waitForFunction((t) => location.hash === t, target, { timeout: 4000 });
  } catch {
    if (await page.evaluate((t) => location.hash !== t, target)) await press(page.locator("button.list-btn", { hasText: words }));
    await page.waitForFunction((t) => location.hash === t, target, { timeout: 4000 });
  }
  await page.waitForFunction(() => document.querySelector("#app h1")?.textContent?.trim() !== "Ask Brandon");
  await page.waitForTimeout(150);
}
async function storedBlob() {
  const stored = files.get("state.json");
  return JSON.stringify(await decryptJson(JSON.parse(Buffer.from(stored.b64, "base64").toString("utf8")), passphrase));
}


/** The Journal box must exist, be visible, editable, and take real taps and typing. */
async function boxWorks(page, label, words) {
  const el = box(page);
  check((await el.count()) === 1, `${label}: there is not exactly one Journal box (${await el.count()})`);
  if (!(await el.count())) return;
  await el.first().scrollIntoViewIfNeeded();
  check(await el.first().isVisible(), `${label}: the Journal box is not visible`);
  check(await el.first().isEditable(), `${label}: the Journal box is read-only or disabled`);
  const covered = await el.first().evaluate((node) => {
    const r = node.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + Math.min(r.height / 2, 20));
    return top === node;
  });
  check(covered, `${label}: something covers the Journal box so taps miss it`);
  await typeInto(el, words);
  check((await el.first().inputValue()) === words, `${label}: typing did not land in the box`);
}

const cardText = (page, words) => page.locator('article.card', { hasText: words }).first().innerText();
const box = (page) => page.locator("textarea[data-save='journal-live']");
try {
  const tabby = await phone("tabby", { route: "#/journal" });
  const brandon = await phone("brandon", { route: "#/journal" });
  await sync(tabby.page);
  await sync(brandon.page);
  // Tabby: a finished private entry and an unfinished draft. Brandon: the same. These are the encrypted kinds.
  for (const who of [tabby, brandon]) {
    await typeInto(box(who.page), "A finished private line");
    await press(who.page.locator("[data-action='finish-journal']"));
    await who.page.waitForSelector("[data-saved-card]");
    await open(who.page, "#/journal");
    await typeInto(box(who.page), "An unfinished draft");
  }
  await settle(tabby.page, brandon.page);
  await settle(tabby.page, brandon.page);
  const before = puts;
  for (let i = 0; i < 6; i++) {
    await sync(tabby.page);
    await sync(brandon.page);
  }
  const extra = puts - before;
  if (extra) {
    const states = [];
    for (const b64 of putBodies.slice(-3)) states.push(await decryptJson(JSON.parse(Buffer.from(b64, "base64").toString("utf8")), passphrase));
    const flat = (o, pre = "", out = {}) => { for (const [k, v] of Object.entries(o || {})) { if (v && typeof v === "object") flat(v, pre + k + ".", out); else out[pre + k] = v; } return out; };
    const a = flat(states[states.length - 2]);
    const b = flat(states[states.length - 1]);
    const diff = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).slice(0, 12);
    console.log("DIFF KEYS", diff.map((k) => `${k}: ${String(a[k]).slice(0, 20)} -> ${String(b[k]).slice(0, 20)}`));
  }
  check(extra === 0, `Idle phones kept writing to GitHub: ${extra} writes in 12 syncs with nothing changed`);

  // Finishing on one phone shows as finished on the other, stays finished after reopening, and a later sync does not undo it.
  const t2 = await phone("tabby", { route: "#/journal" });
  const b2 = await phone("brandon", { route: "#/journal" });
  await sync(t2.page);
  await sync(b2.page);
  await typeInto(box(t2.page), "Tabby finished and shared line");
  await t2.page.locator("input[data-save='journal-share']").check();
  await press(t2.page.locator("[data-action='finish-journal']"));
  await t2.page.waitForSelector("[data-saved-card]");
  await settle(t2.page, b2.page);
  await open(b2.page, "#/journal");
  const bSees = await b2.page.locator("#app").innerText();
  check(bSees.includes("Tabby finished and shared line"), "Brandon's phone did not get the finished entry");
  check(/Finished/.test(await cardText(b2.page, "Tabby finished and shared line")), "Brandon's phone does not show the entry as Finished");
  await open(t2.page, "#/journal");
  check(/Finished/.test(await cardText(t2.page, "Tabby finished and shared line")), "Tabby's own phone does not show the entry as Finished");
  for (let i = 0; i < 3; i++) await settle(t2.page, b2.page);
  await open(t2.page, "#/journal");
  await open(b2.page, "#/journal");
  check(/Finished/.test(await cardText(t2.page, "Tabby finished and shared line")), "A later sync undid Tabby's finished entry");
  check(/Finished/.test(await cardText(b2.page, "Tabby finished and shared line")), "A later sync undid the finished entry on Brandon's phone");
  await typeInto(box(b2.page), "Brandon finished line");
  await b2.page.locator("input[data-save='journal-share']").check();
  await press(b2.page.locator("[data-action='finish-journal']"));
  await b2.page.waitForSelector("[data-saved-card]");
  await settle(t2.page, b2.page);
  await open(t2.page, "#/journal");
  check(/Finished/.test(await cardText(t2.page, "Brandon finished line")), "Tabby's phone does not show Brandon's finished entry as Finished");
  await open(b2.page, "#/journal");
  check(/Finished/.test(await cardText(b2.page, "Brandon finished line")), "Brandon's own phone does not show his entry as Finished after reopening");
  await t2.context.close();
  await b2.context.close();
} catch (err) {
  bugs.push(String((err && err.stack) || err));
} finally {
  await browser.close();
  server.close();
}
if (bugs.length) {
  console.error(`SYNC QUIET FAILED on ${deviceName} (${checks} checks)`);
  for (const bug of bugs) console.error(" -", bug);
  process.exit(1);
}
console.log(`SYNC QUIET CLEAN on ${deviceName} (${checks} checks)`);
