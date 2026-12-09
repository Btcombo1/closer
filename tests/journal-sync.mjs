/**
 * Journal visibility, offline send, and two phones writing at once.
 *   node tests/journal-sync.mjs samsung
 *   node tests/journal-sync.mjs pixel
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
const port = target === "pixel" ? 8796 : 8795;
const bugs = [];

function check(ok, message) {
  if (!ok) bugs.push(message);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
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
let conflicts = 0;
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
      if (current && body.sha && body.sha !== current.sha) {
        conflicts += 1;
        return route.fulfill({ status: 409, json: { message: "conflict" } });
      }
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
const token = "github_pat_journal123456789";
const passphrase = "shared-secret-passphrase";

function watch(page, who) {
  page.on("pageerror", (err) => bugs.push(`${who} page error: ${err}`));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (/Failed to load resource|status of 404|net::ERR/i.test(text)) return;
    bugs.push(`${who} console: ${text}`);
  });
}

async function phone(profile) {
  const key = await generateJournalKey();
  const context = await browser.newContext({ ...devices[deviceName], serviceWorkers: "block" });
  await context.route("https://api.github.com/**", handle);
  await context.addInitScript((saved) => {
    if (!localStorage.getItem("closer.settings")) localStorage.setItem("closer.settings", JSON.stringify(saved));
  }, {
    profile, token, passphrase, setupDone: true, authorKey: key, journalKey: key, seenGuide: true,
  });
  const page = await context.newPage();
  watch(page, profile);
  await page.goto(`${origin}/#/journal`, { waitUntil: "domcontentloaded" });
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

async function bodyText(page) {
  return page.locator("#app").innerText();
}

try {
  const tabby = await phone("tabby");
  const brandon = await phone("brandon");
  await sync(tabby.page);

  await tabby.page.locator("textarea[data-save='journal-live']").fill("Hidden draft line");
  await tabby.page.waitForTimeout(500);
  await sync(tabby.page);
  await sync(brandon.page);
  await brandon.page.goto(`${origin}/#/journal`, { waitUntil: "domcontentloaded" });
  await brandon.page.waitForSelector("#app h1");
  check(!(await bodyText(brandon.page)).includes("Hidden draft line"), "Brandon saw a draft");
  const draftView = await bodyText(tabby.page);
  check(draftView.includes("Draft"), "Tabby's draft is not labeled Draft");
  check(/cannot see/i.test(draftView), "Tabby is not told the other person cannot see a draft");
  check(draftView.includes("Find an entry"), "Find an entry is missing");
  check((await brandon.page.locator("textarea[data-save='journal-live']").count()) === 1, "Brandon has no writing box of his own (v16)");
  check((await brandon.page.locator("textarea[data-save='journal-live']").inputValue()) === "", "Brandon's own box shows Tabby's words");

  await press(tabby.page.locator("[data-action='finish-journal']"));
  await tabby.page.waitForFunction(() => document.body.innerText.includes("Private"));
  await sync(tabby.page);
  await sync(brandon.page);
  await brandon.page.goto(`${origin}/#/journal`, { waitUntil: "domcontentloaded" });
  check(!(await bodyText(brandon.page)).includes("Hidden draft line"), "Brandon saw a private entry");
  check((await bodyText(tabby.page)).includes("Private"), "A private finished entry is not labeled Private");

  await tabby.page.locator("textarea[data-save='journal-live']").fill("Please hear this shared line");
  await tabby.page.locator("input[data-save='journal-share']").check();
  await tabby.context.setOffline(true);
  await press(tabby.page.locator("[data-action='finish-journal']"));
  await tabby.page.waitForFunction(() => document.body.innerText.includes("Not sent yet"));
  check((await bodyText(tabby.page)).includes("Saved on this phone. Not sent yet."), "Offline finish did not say it was not sent");
  await tabby.context.setOffline(false);
  await sync(tabby.page);
  await sync(brandon.page);
  await brandon.page.goto(`${origin}/#/journal`, { waitUntil: "domcontentloaded" });
  await brandon.page.waitForSelector("textarea[data-save='journal-ack']");
  check((await bodyText(brandon.page)).includes("Please hear this shared line"), "Shared entry did not arrive");
  check((await bodyText(brandon.page)).includes("Sent."), "A sent entry did not say Sent");

  await tabby.context.setOffline(true);
  await brandon.context.setOffline(true);
  await tabby.page.locator("textarea[data-save='journal-live']").fill("Evening note from Tabby");
  await tabby.page.locator("input[data-save='journal-share']").check();
  await press(tabby.page.locator("[data-action='finish-journal']"));
  await brandon.page.locator("textarea[data-save='journal-ack']").fill("Ack from Brandon");
  await press(brandon.page.locator("[data-action='finish-ack']"));
  await brandon.page.waitForFunction(() => !document.querySelector("textarea[data-save='journal-ack']"));
  const afterFinish = await bodyText(brandon.page);
  check(/Waiting on Tabby|You’re done|You're done/.test(afterFinish), "Brandon did not get a done / waiting state");
  check((await brandon.page.locator("textarea[data-save='journal-live']").count()) === 1, "Brandon lost his own journal box after finishing a response");
  check((await brandon.page.locator("#reload-step").count()) === 0, "The step reload appeared on a normal finish");
  const more = brandon.page.locator("nav button", { hasText: "More" });
  await press(more);
  try {
    await brandon.page.waitForFunction(() => document.querySelector("#app h1")?.textContent?.trim() === "More", { timeout: 3000 });
  } catch {
    await press(more);
    await brandon.page.waitForFunction(() => document.querySelector("#app h1")?.textContent?.trim() === "More", { timeout: 3000 });
  }
  const heading = await brandon.page.locator("#app h1").innerText().catch(() => "(no heading)");
  check(heading.trim() === "More", `The journal screen did not stay tappable (heading: ${heading})`);

  await tabby.context.setOffline(false);
  await brandon.context.setOffline(false);
  await Promise.all([sync(tabby.page), sync(brandon.page)]);
  await sync(tabby.page);
  await sync(brandon.page);
  await tabby.page.goto(`${origin}/#/journal`, { waitUntil: "domcontentloaded" });
  await brandon.page.goto(`${origin}/#/journal`, { waitUntil: "domcontentloaded" });
  const tabbyText = await bodyText(tabby.page);
  const brandonText = await bodyText(brandon.page);
  check(tabbyText.includes("Evening note from Tabby"), "Tabby's later entry was dropped");
  check(tabbyText.includes("Ack from Brandon"), "Tabby cannot see Brandon's finished response");
  check(brandonText.includes("Evening note from Tabby"), "Brandon cannot see Tabby's later entry");
  check(brandonText.includes("Ack from Brandon"), "Brandon's response was dropped");
  check(brandonText.includes("Draft") && brandonText.includes("Shared"), "Find an entry is missing Draft and Shared");
  check((await brandon.page.locator("textarea[data-save='journal-live']").count()) === 1, "Brandon should have exactly his own box after sync");

  const stored = files.get("state.json");
  const opened = await decryptJson(JSON.parse(Buffer.from(stored.b64, "base64").toString("utf8")), passphrase);
  const blob = JSON.stringify(opened);
  check(blob.includes("Evening note from Tabby"), "The saved file lost Tabby's entry");
  check(blob.includes("Ack from Brandon"), "The saved file lost Brandon's response");
  check(blob.includes("Please hear this shared line"), "The saved file lost the earlier shared entry");
  check(!blob.includes("Hidden draft line"), "A private entry was stored in the clear");
  check((await brandon.page.locator("[data-kind='journal'][data-id]").count()) === 0, "Brandon saw Delete on Tabby's journal entry");

  await tabby.page.locator("textarea[data-save='journal-live']").fill("Scratch draft to delete");
  await tabby.page.waitForTimeout(300);
  const draftCard = tabby.page.locator(".card", { has: tabby.page.locator("textarea[data-save='journal-live']") });
  await press(draftCard.locator("[data-action='ask-delete']"));
  check((await bodyText(tabby.page)).includes("Delete this entry? This can't be undone."), "Draft delete did not ask");
  await press(tabby.page.locator("[data-action='close-sheet']"));
  check((await bodyText(tabby.page)).includes("Scratch draft to delete"), "Keep removed the draft");
  await press(draftCard.locator("[data-action='ask-delete']"));
  await press(tabby.page.locator("[data-action='confirm-delete']"));
  await tabby.page.waitForFunction(() => !document.body.innerText.includes("Scratch draft to delete"));
  check(!(await bodyText(tabby.page)).includes("Scratch draft to delete"), "Own draft was not deleted");

  await brandon.context.setOffline(true);
  const sharedCard = tabby.page.locator("article", { hasText: "Evening note from Tabby" }).first();
  await press(sharedCard.locator("[data-action='ask-delete']"));
  await press(tabby.page.locator("[data-action='confirm-delete']"));
  await tabby.page.waitForFunction(() => !document.body.innerText.includes("Evening note from Tabby"));
  await sync(tabby.page);
  check((await bodyText(brandon.page)).includes("Evening note from Tabby"), "Brandon's offline phone dropped the entry before it synced");
  await brandon.context.setOffline(false);
  await sync(brandon.page);
  await brandon.page.goto(`${origin}/#/journal`, { waitUntil: "domcontentloaded" });
  check(!(await bodyText(brandon.page)).includes("Evening note from Tabby"), "Deleted shared entry came back after sync");
  check(!(await bodyText(tabby.page)).includes("Evening note from Tabby"), "Deleted shared entry came back on the writer's phone");

  await tabby.page.goto(`${origin}/#/ask`, { waitUntil: "domcontentloaded" });
  await tabby.page.locator("textarea[data-save='ask-live']").fill("Just ask about the dishes");
  await press(tabby.page.locator("[data-action='finish-ask']"));
  await sync(tabby.page);
  await brandon.page.goto(`${origin}/#/ask`, { waitUntil: "domcontentloaded" });
  await sync(brandon.page);
  check((await bodyText(brandon.page)).includes("Just ask about the dishes"), "Ask entry did not arrive");
  check((await brandon.page.locator("[data-kind='ask']").count()) === 0, "Brandon saw Delete on Tabby's question");
  await brandon.context.setOffline(true);
  await tabby.page.goto(`${origin}/#/ask`, { waitUntil: "domcontentloaded" });
  await press(tabby.page.locator("article", { hasText: "Just ask about the dishes" }).locator("[data-action='ask-delete']"));
  await press(tabby.page.locator("[data-action='confirm-delete']"));
  await tabby.page.waitForFunction(() => !document.body.innerText.includes("Just ask about the dishes"));
  await sync(tabby.page);
  await brandon.context.setOffline(false);
  await sync(brandon.page);
  await brandon.page.goto(`${origin}/#/ask`, { waitUntil: "domcontentloaded" });
  check(!(await bodyText(brandon.page)).includes("Just ask about the dishes"), "Deleted Ask entry came back");

  const after = await decryptJson(JSON.parse(Buffer.from(files.get("state.json").b64, "base64").toString("utf8")), passphrase);
  const afterBlob = JSON.stringify(after);
  check(!afterBlob.includes("Evening note from Tabby"), "Deleted journal text is still in the saved file");
  check(!afterBlob.includes("Scratch draft to delete"), "Deleted draft text is still in the saved file");
  check(!afterBlob.includes("Just ask about the dishes"), "Deleted Ask text is still in the saved file");
  check(afterBlob.includes('"removed":true'), "The saved file has no delete tombstone");
} catch (err) {
  bugs.push(String(err && err.stack || err));
} finally {
  await browser.close();
  server.close();
}

if (bugs.length) {
  console.error(`JOURNAL SYNC FAILED on ${deviceName} (${conflicts} sha conflicts exercised)`);
  for (const bug of bugs) console.error(" -", bug);
  process.exit(1);
}
console.log(`JOURNAL SYNC CLEAN on ${deviceName} (${conflicts} sha conflicts exercised)`);
