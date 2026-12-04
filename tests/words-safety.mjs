/**
 * v15 words safety: nothing a person writes can vanish.
 *   node tests/words-safety.mjs samsung
 *   node tests/words-safety.mjs pixel
 * Real taps on Android Chrome emulation, two phones, offline, deletes,
 * phone clocks 10 minutes apart, and an upgrade from Version 14 data.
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
const port = target === "pixel" ? 8798 : 8797;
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

try {
  /* ---------- 1. Ask on Tabby's phone, with phone clocks 10 minutes apart ---------- */
  const tabby = await phone("tabby", { skewMs: -10 * 60 * 1000, route: "#/ask" });
  const brandon = await phone("brandon", { skewMs: 10 * 60 * 1000, route: "#/ask" });
  await sync(tabby.page);
  check((await text(tabby.page)).includes("This phone is Tabby"), "Tabby's phone does not say it is Tabby's");

  await typeInto(tabby.page.locator("textarea[data-save='ask-live']"), "Why did you stop talking that week");
  await press(tabby.page.locator("[data-action='finish-ask']"));
  await tabby.page.waitForSelector("[data-saved-card]");
  const savedCard = await tabby.page.locator("[data-saved-card]").innerText();
  check(savedCard.includes("Why did you stop talking that week"), "The Saved card does not show Tabby's words");
  check(/In Ask Brandon/.test(savedCard), "The Saved card does not say where the words are");
  // A late change event (Android fires one on blur) must not turn it back into a draft.
  await tabby.page.evaluate(() => {
    const box = document.querySelector("textarea[data-save='ask-live']");
    if (box) box.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle(tabby.page, brandon.page);
  await open(tabby.page, "#/ask");
  const tabbyAsk = await text(tabby.page);
  check(tabbyAsk.includes("Why did you stop talking that week"), "Tabby's finished question is not on her own phone");
  check(/Why did you stop talking that week[\s\S]*Finished/.test(tabbyAsk), "Tabby's finished question is not labeled Finished");
  await open(brandon.page, "#/ask");
  check((await text(brandon.page)).includes("Why did you stop talking that week"), "Tabby's question did not reach Brandon (clock skew)");

  /* ---------- 2. Brandon answers, deletes his answer, then answers again ---------- */
  await openThread(brandon.page, "Why did you stop talking that week");
  await typeInto(brandon.page.locator("textarea[data-save='reply-live']"), "First answer I want to take back");
  await press(brandon.page.locator("[data-action='finish-reply']"));
  await brandon.page.waitForFunction(() => document.body.innerText.includes("First answer I want to take back"));
  await settle(brandon.page, tabby.page);
  await openThread(brandon.page, "Why did you stop talking that week");
  await press(brandon.page.locator(".note", { hasText: "First answer I want to take back" }).locator("[data-action='ask-delete']"));
  await press(brandon.page.locator("[data-action='confirm-delete']"));
  await brandon.page.waitForFunction(() => !document.body.innerText.includes("First answer I want to take back"));
  await typeInto(brandon.page.locator("textarea[data-save='reply-live']"), "Second answer after the delete");
  await sync(brandon.page);
  await openThread(brandon.page, "Why did you stop talking that week");
  const draftBox = await brandon.page.locator("textarea[data-save='reply-live']").inputValue();
  check(draftBox.includes("Second answer after the delete"), "Brandon's new draft vanished after he deleted his old reply");
  await press(brandon.page.locator("[data-action='finish-reply']"));
  await brandon.page.waitForSelector("[data-saved-card]");
  await settle(brandon.page, tabby.page);
  await openThread(tabby.page, "Why did you stop talking that week");
  const tabbyThread = await text(tabby.page);
  check(tabbyThread.includes("Why did you stop talking that week"), "Brandon's delete hid Tabby's question");
  check(tabbyThread.includes("Second answer after the delete"), "Brandon's answer written after a delete did not reach Tabby");
  check(!tabbyThread.includes("First answer I want to take back"), "Brandon's deleted answer came back");

  /* ---------- 3. Tabby deletes a follow-up draft, then writes the real one ---------- */
  await typeInto(tabby.page.locator("textarea[data-save='reply-live']"), "Scratch follow-up");
  const box = tabby.page.locator(".card", { has: tabby.page.locator("textarea[data-save='reply-live']") });
  await press(box.locator("[data-action='ask-delete']"));
  await press(tabby.page.locator("[data-action='confirm-delete']"));
  await tabby.page.waitForFunction(() => !document.body.innerText.includes("Scratch follow-up"));
  await typeInto(tabby.page.locator("textarea[data-save='reply-live']"), "The note I really meant to send");
  await sync(tabby.page);
  await openThread(tabby.page, "Why did you stop talking that week");
  check(
    (await tabby.page.locator("textarea[data-save='reply-live']").inputValue()).includes("The note I really meant to send"),
    "Tabby's note vanished from her own phone after an earlier delete"
  );
  await press(tabby.page.locator("[data-action='finish-reply']"));
  await tabby.page.waitForSelector("[data-saved-card]");
  check((await tabby.page.locator("[data-saved-card]").innerText()).includes("The note I really meant to send"), "Tabby's finished note is not kept on screen");
  await settle(tabby.page, brandon.page);
  await openThread(tabby.page, "Why did you stop talking that week");
  check((await text(tabby.page)).includes("The note I really meant to send"), "Tabby's finished note is not on her own phone after sync");
  await openThread(brandon.page, "Why did you stop talking that week");
  check((await text(brandon.page)).includes("The note I really meant to send"), "Tabby's note did not reach Brandon");
  check((await storedBlob()).includes("The note I really meant to send"), "Tabby's note is not in the synced file");

  /* ---------- 4. Offline on Tabby's phone ---------- */
  await open(tabby.page, "#/ask");
  await tabby.context.setOffline(true);
  await tabby.page.waitForTimeout(300);
  await typeInto(tabby.page.locator("textarea[data-save='ask-live']"), "Written with no signal");
  await press(tabby.page.locator("[data-action='finish-ask']"));
  await tabby.page.waitForSelector("[data-saved-card]");
  const offCard = await tabby.page.locator("[data-saved-card]").innerText();
  check(offCard.includes("Written with no signal") && /when there’s signal/.test(offCard), "Offline note does not say it is saved and waiting for signal");
  await tabby.context.setOffline(false);
  await settle(tabby.page, brandon.page);
  await open(brandon.page, "#/ask");
  check((await text(brandon.page)).includes("Written with no signal"), "The offline note never reached Brandon");

  /* ---------- 5. Recover lost words on Tabby's phone ---------- */
  await open(tabby.page, "#/recover");
  const rec = await text(tabby.page);
  for (const words of ["Why did you stop talking that week", "Scratch follow-up", "The note I really meant to send", "Written with no signal"]) {
    check(rec.includes(words), `Recover lost words is missing: ${words}`);
  }
  check(!rec.includes("Second answer after the delete"), "Tabby's Recover list shows Brandon's words");
  await press(tabby.page.locator(".recover-row", { hasText: "Scratch follow-up" }).locator("[data-action='restore-words']"));
  await tabby.page.waitForFunction(() => document.body.innerText.includes("Put back."));
  const after = await text(tabby.page);
  check(/Put back\. In Ask Brandon/.test(after), "Restore did not say where it put the words");
  check(
    (await tabby.page.locator("textarea[data-save='reply-live']").inputValue().catch(() => "")).includes("Scratch follow-up"),
    "Restore did not put the words back in the reply box"
  );
  await open(brandon.page, "#/recover");
  const brec = await text(brandon.page);
  check(brec.includes("Second answer after the delete") && !brec.includes("The note I really meant to send"), "Brandon's Recover list is wrong");
  await tabby.context.close();
  await brandon.context.close();

  /* ---------- 6. Upgrade from Version 14 data on Brandon's phone ---------- */
  const t0 = Date.parse("2026-12-03T22:10:00Z");
  const v14 = {
    v: 1,
    days: {},
    journal: [
      {
        id: "j-dec3", by: "tabby", text: "Tabby's shared Dec 3 line", finished: true, finishedAt: t0 - 5000, visibility: "shared", share: true, at: t0 - 9000, updatedAt: t0,
        // The v12 bug: finished, then a late change event set finished back to false. finishedAt proves it was finished.
        ack: { text: "Brandon's Dec 3 response", finished: false, finishedAt: t0, by: "brandon", updatedAt: t0 + 1000 },
      },
      {
        id: "j-draft", by: "tabby", text: "Another shared line", finished: true, finishedAt: t0 - 3000, visibility: "shared", share: true, at: t0 - 4000, updatedAt: t0,
        ack: { text: "A real unfinished draft", finished: false, by: "brandon", updatedAt: t0 + 2000 },
      },
    ],
    questions: [
      {
        id: "q-old", author: "tabby", text: "An old question", finished: true, finishedAt: t0 - 100000, status: "answered", at: t0 - 200000, updatedAt: t0,
        thread: [
          { id: "m-gone", author: "brandon", role: "answer", removed: true, removedAt: t0, updatedAt: t0, text: "", finished: false },
        ],
      },
    ],
    updatedAt: t0 + 2000,
  };
  const up = await phone("brandon", { seed: v14, extraLocal: { "closer.oldnote": JSON.stringify({ text: "Stray words left by an old version" }) }, synced: false, route: "#/journal" });
  const j = await text(up.page);
  check(/Brandon's Dec 3 response[\s\S]*You’re done with this one/.test(j) || /You’re done with this one[\s\S]*Brandon's Dec 3 response/.test(j), "A provably finished Dec 3 response still shows as a draft after the update");
  check(j.includes("A real unfinished draft"), "A real draft was lost in the update");
  const finds = await up.page.locator(".find-entry", { hasText: "A real unfinished draft" }).innerText();
  check(finds.includes("Draft"), "A real draft was published without the person tapping I'm finished");
  check((await up.page.locator(".find-entry", { hasText: "A real unfinished draft" }).locator("[data-action='finish-ack']").count()) === 1, "A real draft has no I'm finished button in Find an entry");
  await press(up.page.locator(".find-entry", { hasText: "A real unfinished draft" }).locator("[data-action='finish-ack']"));
  await up.page.waitForFunction(() => document.querySelector("[data-saved-card]")?.innerText.includes("A real unfinished draft"));
  check(!(await up.page.locator(".find-entry", { hasText: "A real unfinished draft" }).innerText()).includes("Draft"), "Finishing from Find an entry did not stick");
  await openThread(up.page, "An old question");
  await typeInto(up.page.locator("textarea[data-save='reply-live']"), "Typed after an old delete");
  await open(up.page, "#/ask");
  await openThread(up.page, "An old question");
  check((await up.page.locator("textarea[data-save='reply-live']").inputValue()).includes("Typed after an old delete"), "Words typed in a thread with an old deleted reply vanished");
  await open(up.page, "#/recover");
  const upRec = await text(up.page);
  check(upRec.includes("Stray words left by an old version"), "The update scan did not surface stray words left on the phone");
  check(upRec.includes("Brandon's Dec 3 response"), "Recover does not list the Dec 3 response");
  check(!/github_pat|shared-secret/.test(upRec), "Recover showed a secret");
  await open(up.page, "#/settings");
  check((await text(up.page)).includes("Version 15"), "Settings does not say Version 15");
  check((await text(up.page)).includes("Recover lost words"), "Settings has no Recover lost words");
  await up.context.close();
} catch (err) {
  bugs.push(String((err && err.stack) || err));
} finally {
  await browser.close();
  server.close();
}

if (bugs.length) {
  console.error(`WORDS SAFETY FAILED on ${deviceName} (${checks} checks)`);
  for (const bug of bugs) console.error(" -", bug);
  process.exit(1);
}
console.log(`WORDS SAFETY CLEAN on ${deviceName} (${checks} checks)`);
