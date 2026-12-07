/**
 * v16 Journal box: both people can always write in the Journal.
 *   node tests/journal-box.mjs samsung
 *   node tests/journal-box.mjs pixel
 * Brandon reported there was no place to enter in the Journal (v15). He had no box at all.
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
const port = target === "pixel" ? 8800 : 8799;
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


const box = (page) => page.locator("textarea[data-save='journal-live']");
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
const stamp = Date.now();
const emptyBase = { v: 1, days: {}, questions: [], updatedAt: stamp };
function seedState(journal) {
  return { ...emptyBase, journal };
}

try {
  /* ---------- 1. Brandon, fresh day, nothing written by anyone ---------- */
  const b1 = await phone("brandon", { route: "#/journal" });
  await sync(b1.page);
  await boxWorks(b1.page, "Brandon fresh day", "Brandon's first journal line");
  check((await text(b1.page)).includes("This phone is Brandon"), "Brandon's journal does not say it is Brandon's phone");
  await open(b1.page, "#/journal");
  check((await box(b1.page).inputValue()) === "Brandon's first journal line", "Brandon's draft vanished after closing and reopening");
  await press(b1.page.locator("[data-action='finish-journal']"));
  await b1.page.waitForSelector("[data-saved-card]");
  await open(b1.page, "#/journal");
  await sync(b1.page);
  await boxWorks(b1.page, "Brandon after finishing one entry", "A second line the same day");
  check((await text(b1.page)).includes("Brandon's first journal line"), "Brandon's finished entry is not listed");
  await b1.context.close();

  /* ---------- 2. Tabby's shared entry on the day, with and without a response ---------- */
  const t0 = stamp - 60000;
  const tabbyShared = { id: "j-t1", by: "tabby", text: "Tabby shared line today", finished: true, finishedAt: t0, visibility: "shared", share: true, at: t0 - 1000, updatedAt: t0 };
  const b2 = await phone("brandon", { seed: seedState([tabbyShared]), synced: false, route: "#/journal" });
  await boxWorks(b2.page, "Brandon with Tabby's shared entry", "My own words, not a reply");
  check((await b2.page.locator("textarea[data-save='journal-ack']").count()) === 1, "Brandon lost the response box under Tabby's entry");
  await b2.page.locator("textarea[data-save='journal-ack']").waitFor();
  await open(b2.page, "#/journal");
  check((await box(b2.page).inputValue()) === "My own words, not a reply", "Brandon's own draft vanished beside Tabby's entry");
  await b2.context.close();

  /* ---------- 3. Brandon with a finished entry of Tabby's AND his own finished entry ---------- */
  const brandonDone = { id: "j-b1", by: "brandon", text: "Brandon finished line", finished: true, finishedAt: t0, visibility: "private", share: false, at: t0 - 500, updatedAt: t0 };
  const b3 = await phone("brandon", { seed: seedState([tabbyShared, brandonDone]), synced: false, route: "#/journal" });
  await boxWorks(b3.page, "Brandon with his own finished entry", "Still room for more");
  check((await b3.page.locator("textarea[data-save='journal-ack']").count()) === 1, "Brandon's own entry wrongly got a response box, or Tabby's lost it");
  await b3.context.close();

  /* ---------- 4. The Dec 3 draft case: an old unfinished Brandon draft ---------- */
  const dec3 = { id: "j-dec3b", by: "brandon", text: "Dec 3 draft words", finished: false, share: false, visibility: "private", at: stamp - 4 * 86400000, updatedAt: stamp - 4 * 86400000 };
  const b4 = await phone("brandon", { seed: seedState([dec3]), synced: false, route: "#/journal" });
  check((await box(b4.page).inputValue()) === "Dec 3 draft words", "The Dec 3 draft is not in the box to continue");
  await typeInto(box(b4.page), "Dec 3 draft words, and more on Dec 7");
  await open(b4.page, "#/journal");
  check((await box(b4.page).inputValue()) === "Dec 3 draft words, and more on Dec 7", "Continuing the Dec 3 draft did not stick");
  check((await b4.page.locator("textarea[data-save='journal-live']").count()) === 1, "More than one box for the Dec 3 draft");
  await b4.context.close();

  /* ---------- 5. Deleted entries (tombstones) never hide the box ---------- */
  const gone = { id: "j-gone", by: "brandon", text: "", removed: true, removedAt: t0, finished: false, updatedAt: t0, at: t0 - 5 };
  const goneAck = { ...tabbyShared, id: "j-t2", ack: { removed: true, removedAt: t0, by: "brandon", text: "", updatedAt: t0 } };
  const b5 = await phone("brandon", { seed: seedState([gone, goneAck]), synced: false, route: "#/journal" });
  await boxWorks(b5.page, "Brandon with deleted entries", "Typed past a tombstone");
  await open(b5.page, "#/journal");
  check((await box(b5.page).inputValue()) === "Typed past a tombstone", "Words typed beside a deleted entry vanished");
  await b5.context.close();

  /* ---------- 6. Two phones: sync merge, Brandon shares, Tabby reads, both keep their boxes ---------- */
  const tabby = await phone("tabby", { route: "#/journal" });
  const brandon = await phone("brandon", { route: "#/journal" });
  await sync(tabby.page);
  await sync(brandon.page);
  await typeInto(tabby.page.locator("textarea[data-save='journal-live']"), "Tabby writes while Brandon writes");
  await tabby.page.locator("input[data-save='journal-share']").check();
  await press(tabby.page.locator("[data-action='finish-journal']"));
  await tabby.page.waitForSelector("[data-saved-card]");
  await typeInto(box(brandon.page), "Brandon writes for Tabby to read");
  await brandon.page.locator("input[data-save='journal-share']").check();
  await press(brandon.page.locator("[data-action='finish-journal']"));
  await brandon.page.waitForSelector("[data-saved-card]");
  await settle(tabby.page, brandon.page);
  await open(brandon.page, "#/journal");
  await open(tabby.page, "#/journal");
  const tText = await text(tabby.page);
  const bText = await text(brandon.page);
  check(tText.includes("Brandon writes for Tabby to read"), "Tabby cannot read Brandon's shared journal entry");
  check(bText.includes("Tabby writes while Brandon writes"), "Brandon cannot read Tabby's shared journal entry");
  await boxWorks(brandon.page, "Brandon after sync merge", "Brandon, after the merge");
  await boxWorks(tabby.page, "Tabby after sync merge", "Tabby, after the merge");
  check((await tabby.page.locator("textarea[data-save='journal-ack']").count()) === 0, "Tabby was given a response box under Brandon's entry");
  check((await brandon.page.locator("textarea[data-save='journal-ack']").count()) === 1, "Brandon lost his response box under Tabby's entry");
  // A private entry of Brandon's stays private
  await typeInto(box(brandon.page), "Brandon private line");
  await press(brandon.page.locator("[data-action='finish-journal']"));
  await brandon.page.waitForSelector("[data-saved-card]");
  await settle(tabby.page, brandon.page);
  await open(tabby.page, "#/journal");
  check(!(await text(tabby.page)).includes("Brandon private line"), "Brandon's private journal line leaked to Tabby");
  const blob = await storedBlob();
  check(!blob.includes("Brandon private line"), "Brandon's private line was sent in plain text to the shared file");
  await tabby.context.close();
  await brandon.context.close();

  /* ---------- 7. Delete own entry from the box, then keep writing ---------- */
  const b7 = await phone("brandon", { route: "#/journal" });
  await typeInto(box(b7.page), "Soon to be deleted");
  await press(b7.page.locator("[data-action='ask-delete']").first());
  const confirm = b7.page.locator("[data-action='confirm-delete']");
  if (await confirm.count()) await press(confirm);
  await open(b7.page, "#/journal");
  await sync(b7.page);
  await boxWorks(b7.page, "Brandon after deleting his own entry", "New words after a delete");
  await b7.context.close();

  /* ---------- 8. Old service worker cache never hides the box ---------- */
  const swContext = await browser.newContext({ ...devices[deviceName] });
  await swContext.route("https://api.github.com/**", handle);
  await swContext.addInitScript(() => {
    if (!localStorage.getItem("closer.settings")) localStorage.setItem("closer.settings", JSON.stringify({ profile: "brandon", setupDone: true, skipSync: true, seenGuide: true, authorKey: "k", journalKey: "k" }));
  });
  const swPage = await swContext.newPage();
  watch(swPage, "sw");
  await swPage.goto(`${origin}/blank.html`);
  await swPage.evaluate(async () => {
    const c = await caches.open("closer-v15");
    await c.put("./js/app.js", new Response("/* old v15 app with no box */", { headers: { "content-type": "text/javascript" } }));
  });
  await swPage.goto(`${origin}/#/journal`, { waitUntil: "domcontentloaded" });
  await swPage.waitForSelector("#app h1");
  check((await box(swPage).count()) === 1, "With a stale v15 cache present, Brandon still has no box");
  await swContext.close();
} catch (err) {
  bugs.push(String((err && err.stack) || err));
} finally {
  await browser.close();
  server.close();
}

if (bugs.length) {
  console.error(`JOURNAL BOX FAILED on ${deviceName} (${checks} checks)`);
  for (const bug of bugs) console.error(" -", bug);
  process.exit(1);
}
console.log(`JOURNAL BOX CLEAN on ${deviceName} (${checks} checks)`);
