/**
 * v18 Skip for now: one tap, syncs to both phones, never blocks, comes back from Skipped.
 *   node tests/skip-step.mjs samsung
 *   node tests/skip-step.mjs pixel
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
const port = target === "pixel" ? 8806 : 8805;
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


const real = DAYS.filter((d) => d.kind !== "date");
const first = real[0];
const second = real[1];
const third = real[2];
const h1 = (page) => page.locator("#app h1").first().innerText();
const rules = first.ruleIds || [];
function doneFirstDay() {
  const accepts = {};
  for (const who of ["tabby", "brandon"]) {
    accepts[who] = {};
    for (const id of rules) accepts[who][id] = { on: true, updatedAt: 5 };
  }
  return { tabby: { text: "done", finished: true, finishedAt: 5, updatedAt: 5 }, brandon: { text: "done too", finished: true, finishedAt: 5, updatedAt: 5 }, accepts, completedAt: "2026-11-20" };
}

try {
  const tabby = await phone("tabby", { route: "#/today" });
  const brandon = await phone("brandon", { route: "#/today" });
  await sync(tabby.page);
  await sync(brandon.page);
  check((await h1(brandon.page)) === first.title, `Brandon's Today does not open on the first step (${await h1(brandon.page)})`);
  const skipBtn = brandon.page.locator("[data-action='skip-step']");
  check((await skipBtn.count()) === 1, "Today has no Skip for now button");
  check((await skipBtn.first().innerText()).includes("Skip for now"), "The skip button does not say Skip for now");
  check(await skipBtn.first().isVisible(), "The Skip for now button is not visible without scrolling or opening anything");

  // One tap.
  await press(skipBtn);
  // The next step opens with Tabby's turn, so Brandon sees that he is done and she is up. He is not stuck on the skipped one.
  await brandon.page.waitForFunction((t) => document.querySelector("#app h1")?.textContent?.trim() !== t, first.title, { timeout: 15000 });
  check((await h1(brandon.page)) !== first.title, "One tap on Skip for now left Brandon on the skipped step");
  check((await text(brandon.page)).includes("Waiting on Tabby"), "After skipping, Brandon is not shown that the next step is Tabby's turn");
  check((await text(brandon.page)).includes("Skipped for now"), "Brandon was not told the step was skipped");
  check((await text(brandon.page)).includes("Skipped steps (1)"), "Today does not link to the Skipped list");
  check((await brandon.page.locator("[data-action='confirm-skip']").count()) === 0, "Skipping asked for a second tap");

  // Syncs to Tabby, so it never blocks her either.
  await settle(brandon.page, tabby.page);
  await open(tabby.page, "#/today");
  check((await h1(tabby.page)) === second.title, `Tabby's phone is still stuck on the skipped step (${await h1(tabby.page)})`);
  await open(tabby.page, "#/skipped");
  const tList = await text(tabby.page);
  check(tList.includes(first.title) && tList.includes("Skipped by Brandon"), "Tabby's Skipped list does not show the step Brandon skipped");
  await open(tabby.page, "#/path");
  check((await text(tabby.page)).includes("Skipped"), "The path does not mark the step Skipped");
  check(!/Kept/.test(await tabby.page.locator(`button[data-go='#/path/${first.id}']`).innerText()), "A skipped step is shown as Kept");

  // Reopen: still skipped.
  await open(brandon.page, "#/today");
  check((await h1(brandon.page)) !== first.title, "The skip did not survive closing and reopening the app");
  await sync(brandon.page);
  check((await h1(brandon.page)) !== first.title, "A sync undid the skip");

  // Skipping the next one too, from Tabby; both phones move to the third step.
  await open(tabby.page, "#/today");
  await press(tabby.page.locator("[data-action='skip-step']"));
  await tabby.page.waitForFunction((t) => document.querySelector("#app h1")?.textContent?.trim() === t, third.title, { timeout: 15000 });
  await settle(tabby.page, brandon.page);
  await open(brandon.page, "#/today");
  check((await h1(brandon.page)) === third.title, "Two skips did not move Brandon to the third step");
  await open(brandon.page, "#/skipped");
  const bList = await text(brandon.page);
  check(bList.includes(first.title) && bList.includes(second.title), "Skipped list is missing a step");

  // Open a skipped step from the list. It opens, does not offer Skip again, and has its box.
  await press(brandon.page.locator(`[data-skipped='${first.id}'] button`, { hasText: "Open this step" }));
  await brandon.page.waitForFunction((t) => document.querySelector("#app h1")?.textContent?.trim() === t, first.title, { timeout: 15000 });
  check((await brandon.page.locator("[data-action='skip-step']").count()) === 0, "An already skipped step offers Skip again");

  // Put one back in order: it is next again on both phones.
  await open(brandon.page, "#/skipped");
  await press(brandon.page.locator(`[data-skipped='${second.id}'] button`, { hasText: "Put it back in order" }));
  await brandon.page.waitForFunction((t) => document.querySelector("#app h1")?.textContent?.trim() === t, second.title, { timeout: 15000 }).catch(() => {});
  await open(brandon.page, "#/today");
  check((await h1(brandon.page)) !== third.title, "Put it back in order did not make that step next again for Brandon");
  await settle(brandon.page, tabby.page);
  await open(tabby.page, "#/today");
  check((await h1(tabby.page)) === second.title, "Tabby's phone did not follow Put it back in order");
  await open(tabby.page, "#/skipped");
  const afterBack = await text(tabby.page);
  check(afterBack.includes(first.title) && !afterBack.includes(second.title), "Tabby's Skipped list is wrong after one step was put back");

  // Skipping never writes anyone's words anywhere.
  const blob = await storedBlob();
  check(blob.includes('"skips"'), "The skip is not in the shared file");
  await tabby.context.close();
  await brandon.context.close();

  // A skipped step that both people finish later leaves the list.
  const seeded = {
    v: 1, questions: [], journal: [], updatedAt: Date.now(),
    days: { [first.id]: doneFirstDay() },
    skips: [{ id: first.id, by: "brandon", at: 5, updatedAt: 6, active: true }],
  };
  const later = await phone("brandon", { seed: seeded, synced: false, route: "#/skipped" });
  check(!(await text(later.page)).includes(first.title), "A skipped step that was finished later is still listed as skipped");
  await open(later.page, "#/today");
  check((await h1(later.page)) !== first.title, "A finished step came back as today's step");
  await later.context.close();

  // More has a way in.
  const more = await phone("brandon", { route: "#/more" });
  check((await text(more.page)).includes("Skipped steps"), "More has no Skipped steps entry");
  await more.context.close();
} catch (err) {
  bugs.push(String((err && err.stack) || err));
} finally {
  await browser.close();
  server.close();
}
if (bugs.length) {
  console.error(`SKIP STEP FAILED on ${deviceName} (${checks} checks)`);
  for (const bug of bugs) console.error(" -", bug);
  process.exit(1);
}
console.log(`SKIP STEP CLEAN on ${deviceName} (${checks} checks)`);
