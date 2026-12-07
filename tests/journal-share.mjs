/**
 * v17 later share: a finished journal entry can be shared or made private later.
 *   node tests/journal-share.mjs samsung
 *   node tests/journal-share.mjs pixel
 * Share or make private a finished journal entry later, then sync it to the other phone.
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
const port = target === "pixel" ? 8802 : 8801;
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


const box = (page) => page.locator("textarea[data-save='journal-live']");
const cardFor = (page, words) => page.locator("article.card", { hasText: words }).first();

async function shareEntry(page, words, other) {
  const card = cardFor(page, words);
  await press(card.locator("[data-action='ask-share']"));
  await page.waitForSelector("[data-action='confirm-share']");
  const sheet = await page.locator(".sheet").innerText();
  check(sheet.includes(`Share with ${other}`), `Share sheet did not name ${other}`);
  await press(page.locator("[data-action='confirm-share']"));
  await page.waitForFunction(() => !document.querySelector("[data-action='confirm-share']"), null, { timeout: 15000 });
}

async function unshareEntry(page, words, other) {
  const card = cardFor(page, words);
  await press(card.locator("[data-action='ask-unshare']"));
  await page.waitForSelector("[data-action='confirm-unshare']");
  const sheet = await page.locator(".sheet").innerText();
  check(/may already have read/i.test(sheet), "Make private sheet did not warn that the other person may already have read it");
  check(sheet.includes(other), `Make private sheet did not name ${other}`);
  await press(page.locator("[data-action='confirm-unshare']"));
  await page.waitForFunction(() => !document.querySelector("[data-action='confirm-unshare']"), null, { timeout: 15000 });
}

try {
  const t0 = Date.now() - 4 * 86400000;
  const oldPrivate = {
    id: "j-old",
    by: "brandon",
    text: "An older private line from last week",
    finished: true,
    finishedAt: t0,
    visibility: "private",
    share: false,
    at: t0,
    updatedAt: t0,
  };

  /* ---------- 1. Brandon shares later, Tabby sees it, it stays shared after reopen ---------- */
  const tabby = await phone("tabby", { route: "#/journal" });
  const brandon = await phone("brandon", { seed: { v: 1, days: {}, questions: [], journal: [oldPrivate], updatedAt: t0 }, synced: true, route: "#/journal" });
  await sync(tabby.page);
  await sync(brandon.page);
  const first = await text(brandon.page);
  check(first.includes("An older private line from last week"), "Brandon cannot see his older private entry");
  check(first.includes("Share with Tabby"), "Older private entry has no Share with Tabby button");
  check(first.includes("You can share it any time"), "Older private entry does not say it can still be shared");
  check(!(await text(tabby.page)).includes("An older private line from last week"), "Tabby could read Brandon's private entry before he shared it");

  await typeInto(box(brandon.page), "A new line I forgot to share");
  await press(brandon.page.locator("[data-action='finish-journal']"));
  await brandon.page.waitForSelector("[data-saved-card]");
  await open(brandon.page, "#/journal");
  check((await text(brandon.page)).includes("A new line I forgot to share"), "The new finished entry is missing");
  check((await cardFor(brandon.page, "A new line I forgot to share").locator("[data-action='ask-share']").count()) === 1, "The new private entry has no Share with Tabby button");

  await shareEntry(brandon.page, "A new line I forgot to share", "Tabby");
  await settle(brandon.page, tabby.page);
  await open(tabby.page, "#/journal");
  check((await text(tabby.page)).includes("A new line I forgot to share"), "Tabby cannot read the entry Brandon shared later");
  await open(brandon.page, "#/journal");
  const afterShare = await text(brandon.page);
  check(afterShare.includes("Shared with Tabby"), "Brandon's entry did not switch to Shared after he shared it later");
  check((await cardFor(brandon.page, "A new line I forgot to share").locator("[data-action='ask-unshare']").count()) === 1, "Shared entry has no Make private button");
  check((await cardFor(brandon.page, "A new line I forgot to share").locator("[data-action='ask-share']").count()) === 0, "Share button stayed on after it was shared");
  await open(brandon.page, "#/journal");
  check((await text(brandon.page)).includes("A new line I forgot to share"), "The shared entry vanished after reopening");
  check((await cardFor(brandon.page, "A new line I forgot to share").locator("[data-action='ask-unshare']").count()) === 1, "The entry did not stay shared after reopening");
  const blobShared = await storedBlob();
  check(blobShared.includes("A new line I forgot to share"), "The shared entry was not written to the encrypted state.json");
  check(!blobShared.includes("An older private line from last week"), "The still-private older entry was stored in the clear");

  /* ---------- 2. Share the older entry too, then make the new one private again ---------- */
  await shareEntry(brandon.page, "An older private line from last week", "Tabby");
  await settle(brandon.page, tabby.page);
  await open(tabby.page, "#/journal");
  check((await text(tabby.page)).includes("An older private line from last week"), "Tabby cannot read the older entry after it was shared later");

  await open(brandon.page, "#/journal");
  await unshareEntry(brandon.page, "A new line I forgot to share", "Tabby");
  check((await text(brandon.page)).includes("may already have read") || (await text(brandon.page)).includes("cannot be taken back"), "After making it private, Brandon is not told she may already have seen it");
  await settle(brandon.page, tabby.page);
  await open(tabby.page, "#/journal");
  const tabbyAfter = await text(tabby.page);
  check(!tabbyAfter.includes("A new line I forgot to share"), "Tabby can still read the entry after Brandon made it private");
  check(tabbyAfter.includes("An older private line from last week"), "Tabby lost the older entry that is still shared");
  await open(brandon.page, "#/journal");
  const brandonAfter = await text(brandon.page);
  check(brandonAfter.includes("A new line I forgot to share"), "Brandon lost his own entry after making it private");
  check((await cardFor(brandon.page, "A new line I forgot to share").locator("[data-action='ask-share']").count()) === 1, "The private-again entry has no Share button");
  const blobPrivate = await storedBlob();
  check(!blobPrivate.includes("A new line I forgot to share"), "The entry made private again was stored in the clear");
  check(blobPrivate.includes("An older private line from last week"), "The still-shared older entry disappeared from state.json");

  await tabby.context.close();
  await brandon.context.close();

  /* ---------- 3. Tabby can share a finished private entry later too ---------- */
  const tabby2 = await phone("tabby", { route: "#/journal" });
  const brandon2 = await phone("brandon", { route: "#/journal" });
  await sync(tabby2.page);
  await sync(brandon2.page);
  await typeInto(box(tabby2.page), "Tabby's private line, shared later");
  await press(tabby2.page.locator("[data-action='finish-journal']"));
  await tabby2.page.waitForSelector("[data-saved-card]");
  await open(tabby2.page, "#/journal");
  await settle(tabby2.page, brandon2.page);
  await open(brandon2.page, "#/journal");
  check(!(await text(brandon2.page)).includes("Tabby's private line, shared later"), "Brandon could read Tabby's private entry before she shared it");
  await shareEntry(tabby2.page, "Tabby's private line, shared later", "Brandon");
  await settle(tabby2.page, brandon2.page);
  await open(brandon2.page, "#/journal");
  check((await text(brandon2.page)).includes("Tabby's private line, shared later"), "Brandon cannot read the entry Tabby shared later");
  await open(brandon2.page, "#/journal");
  check((await text(brandon2.page)).includes("Tabby's private line, shared later"), "Tabby's later-shared entry vanished after Brandon reopened the app");
  await open(tabby2.page, "#/journal");
  await unshareEntry(tabby2.page, "Tabby's private line, shared later", "Brandon");
  await settle(tabby2.page, brandon2.page);
  await open(brandon2.page, "#/journal");
  check(!(await text(brandon2.page)).includes("Tabby's private line, shared later"), "Brandon can still read Tabby's entry after she made it private");
  await tabby2.context.close();
  await brandon2.context.close();
} catch (err) {
  bugs.push(String((err && err.stack) || err));
} finally {
  await browser.close();
  server.close();
}

if (bugs.length) {
  console.error(`JOURNAL SHARE FAILED on ${deviceName} (${checks} checks)`);
  for (const bug of bugs) console.error(" -", bug);
  process.exit(1);
}
console.log(`JOURNAL SHARE CLEAN on ${deviceName} (${checks} checks)`);
