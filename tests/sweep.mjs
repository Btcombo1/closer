/**
 * v18 full sweep: every screen on both phones, with syncing, looking for errors, broken text and lost words.
 *   node tests/sweep.mjs samsung
 *   node tests/sweep.mjs pixel
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium, devices } from "playwright-core";
import { decryptJson, generateJournalKey } from "../js/crypto.js";
import { DAYS } from "../js/program.js";

const target = process.argv[2] === "pixel" ? "pixel" : "samsung";
const deviceName = target === "pixel" ? "Pixel 5" : "Galaxy S9+";
const root = new URL("..", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const port = target === "pixel" ? 8810 : 8809;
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



const BAD = /\bundefined\b|\bNaN\b|\[object Object\]|\bnull\b/;
const seen = new Map();

async function visit(page, who, hash) {
  await page.goto(`${origin}/${hash}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#app", { timeout: 15000 });
  await page.waitForTimeout(120);
  const body = await page.locator("#app").innerText();
  const label = `${who} ${hash}`;
  check(body.trim().length > 15, `${label}: the screen is empty`);
  check((await page.locator("#app h1, #app h2").count()) > 0, `${label}: the screen has no heading`);
  const bad = body.match(BAD);
  check(!bad, `${label}: shows broken text "${bad && bad[0]}"`);
  check(!/went wrong/i.test(body), `${label}: shows the trouble screen`);
  // Every box on the screen can be typed in and keeps the words after a sync and a reopen.
  const boxes = await page.locator("#app textarea[data-save]").count();
  seen.set(label, boxes);
  return body;
}

async function crawl(page, who, starts) {
  const queue = [...starts];
  const done = new Set();
  while (queue.length && done.size < 140) {
    const hash = queue.shift();
    if (done.has(hash)) continue;
    done.add(hash);
    await visit(page, who, hash);
    const targets = await page.locator("#app [data-go]").evaluateAll((els) => els.map((e) => e.getAttribute("data-go")));
    const navs = await page.locator("nav [data-go]").evaluateAll((els) => els.map((e) => e.getAttribute("data-go")));
    for (const t of [...targets, ...navs]) if (t && t.startsWith("#/") && !done.has(t) && !queue.includes(t)) queue.push(t);
  }
  return done;
}

try {
  const tabby = await phone("tabby", { route: "#/today" });
  const brandon = await phone("brandon", { route: "#/today" });
  await sync(tabby.page);
  await sync(brandon.page);
  const routes = ["#/today", "#/path", "#/words", "#/ask", "#/journal", "#/dates", "#/calendar", "#/goals", "#/album", "#/presence", "#/settings", "#/about", "#/pair", "#/projects", "#/keepsake", "#/just", "#/more", "#/timeline", "#/recover", "#/skipped"];
  const dayRoutes = DAYS.map((d) => `#/path/${d.id}`);
  const starts = [...routes, ...dayRoutes];

  // Put something in every shared area first, so the screens have real content to show.
  await typeInto(tabby.page.locator("textarea[data-save='journal-live']").first(), "Sweep: a journal line from Tabby").catch(() => {});
  await visit(tabby.page, "tabby", "#/journal");
  await typeInto(tabby.page.locator("textarea[data-save='journal-live']"), "Sweep: a journal line from Tabby");
  await tabby.page.locator("input[data-save='journal-share']").check();
  await press(tabby.page.locator("[data-action='finish-journal']"));
  await tabby.page.waitForSelector("[data-saved-card]");
  await visit(brandon.page, "brandon", "#/journal");
  await typeInto(brandon.page.locator("textarea[data-save='journal-live']"), "Sweep: a journal line from Brandon");
  await press(brandon.page.locator("[data-action='finish-journal']"));
  await brandon.page.waitForSelector("[data-saved-card]");
  await visit(tabby.page, "tabby", "#/ask");
  await typeInto(tabby.page.locator("textarea[data-save='ask-live']"), "Sweep: a question for Brandon");
  await press(tabby.page.locator("[data-action='finish-ask']"));
  await tabby.page.waitForSelector("[data-saved-card]");
  await settle(tabby.page, brandon.page);
  // Skip one step so the Skipped screens have content too.
  await visit(brandon.page, "brandon", "#/today");
  await press(brandon.page.locator("[data-action='skip-step']"));
  await brandon.page.waitForTimeout(800);
  await settle(tabby.page, brandon.page);

  const tDone = await crawl(tabby.page, "tabby", starts);
  const bDone = await crawl(brandon.page, "brandon", starts);
  check(tDone.size > 60, `Tabby's sweep reached only ${tDone.size} screens`);
  check(bDone.size > 60, `Brandon's sweep reached only ${bDone.size} screens`);

  // Words typed into every box that exists on the main screens survive a sync and a reopen.
  for (const [who, p] of [["tabby", tabby], ["brandon", brandon]]) {
    for (const hash of ["#/today", "#/journal", "#/ask", "#/goals", "#/calendar", "#/just"]) {
      await visit(p.page, who, hash);
      const boxes = p.page.locator("#app textarea[data-save]:visible");
      const n = await boxes.count();
      for (let i = 0; i < Math.min(n, 3); i++) {
        const el = boxes.nth(i);
        const kind = await el.getAttribute("data-save");
        if (!/^(answer|part|ex|journal-live|ask-live|addition|closure)/.test(kind || "")) continue;
        const marker = `sweep ${who} ${hash} ${kind} ${i}`;
        const existing = await el.inputValue();
        if (existing) continue; // never overwrite something already written
        await typeInto(el, marker);
        await sync(p.page);
        await visit(p.page, who, hash);
        const again = p.page.locator(`#app textarea[data-save="${kind}"]`);
        let found = false;
        for (let j = 0; j < (await again.count()); j++) if ((await again.nth(j).inputValue()).includes(marker)) found = true;
        check(found, `${who} ${hash}: words typed in the ${kind} box were gone after a sync and reopen`);
      }
    }
  }

  // After all that, both phones agree and nothing leaks.
  await settle(tabby.page, brandon.page);
  const tJ = await visit(tabby.page, "tabby", "#/journal");
  const bJ = await visit(brandon.page, "brandon", "#/journal");
  check(tJ.includes("Sweep: a journal line from Tabby"), "Tabby lost her own journal line during the sweep");
  check(bJ.includes("Sweep: a journal line from Tabby"), "Brandon cannot read the line Tabby shared");
  check(!tJ.includes("Sweep: a journal line from Brandon"), "Tabby can read Brandon's private line");
  check(bJ.includes("Sweep: a journal line from Brandon"), "Brandon lost his own journal line during the sweep");
  const bAsk = await visit(brandon.page, "brandon", "#/ask");
  check(bAsk.includes("Sweep: a question for Brandon"), "Brandon cannot see Tabby's question");
  const blob = await storedBlob();
  check(!blob.includes("Sweep: a journal line from Brandon"), "Brandon's private line reached the shared file in the clear");
  await tabby.context.close();
  await brandon.context.close();
} catch (err) {
  bugs.push(String((err && err.stack) || err));
} finally {
  await browser.close();
  server.close();
}
if (bugs.length) {
  console.error(`SWEEP FAILED on ${deviceName} (${checks} checks)`);
  for (const bug of bugs) console.error(" -", bug);
  process.exit(1);
}
console.log(`SWEEP CLEAN on ${deviceName} (${checks} checks)`);
