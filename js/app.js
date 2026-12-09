import { DAYS, PHASES, WEEKS, GROUND_RULES, CALMING, reassureFor, phaseOf, weekOf } from "./program.js";
import * as logic from "./logic.js";
import * as db from "./db.js";
import * as crypto from "./crypto.js";
import * as sync from "./sync.js";
import { allIdeas, ideaById, LENGTHS, SETTINGS, WHEN_LABEL, LEADER_NOTE } from "./dates.js";
import { allIdeas as justIdeas, INTRO as JUST_INTRO, PROMPTS as JUST_PROMPTS, LIST as JUST_LIST } from "./justus.js";
import { INTRO as BE_INTRO, challengeFor, reconnectFor } from "./presence.js";
import * as safety from "./safety.js";

const APP_VERSION = "18";

const app = {
  settings: db.loadSettings(),
  state: logic.normalizeState(null),
  route: "today",
  param: "",
  sheet: null,
  calming: false,
  justOpen: false,
  photoUrls: {},
  saveTimer: null,
  editSeq: 0,
  guideStep: 0,
  showGuide: false,
  addingPhase: "",
  painted: "",
  heldOffline: false,
};

let renderTick = 0;

const $ = (html) => html;
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nl = (s) => esc(s).replace(/\n/g, "<br>");

function go(hash) {
  location.hash = hash;
}

function routeFromHash() {
  const raw = location.hash || "#/today";
  if (!raw.startsWith("#/")) return;
  const [name, param] = raw.slice(2).split("/");
  app.route = name || "today";
  app.param = decodeURIComponent(param || "");
}

function consumePair() {
  const raw = location.hash.startsWith("#") ? location.hash.slice(1) : "";
  if (!raw || raw.startsWith("/")) return false;
  const params = new URLSearchParams(raw);
  const token = params.get("t");
  const pass = params.get("p");
  if (!token || !pass) return false;
  app.settings.token = token;
  app.settings.passphrase = pass;
  app.settings.profile = params.get("who") || "tabby";
  app.settings.setupDone = true;
  if (app.settings.profile === "tabby" && !app.settings.journalKey) {
    crypto.generateJournalKey().then((key) => {
      app.settings.journalKey = key;
      db.saveSettings(app.settings);
    });
  }
  db.saveSettings(app.settings);
  history.replaceState(null, "", location.pathname + location.search + "#/today");
  return true;
}

function dayRec(id) {
  if (!app.state.days[id]) app.state.days[id] = {};
  return app.state.days[id];
}

function scheduleSave() {
  clearTimeout(app.saveTimer);
  const editAt = Date.now();
  app.saveTimer = setTimeout(async () => {
    app.state.updatedAt = Date.now();
    keepWords("saved");
    await db.saveState(app.state);
    if (app.syncing || (app.settings.lastSyncAt || 0) >= editAt) return;
    const note = document.querySelector("[data-sync-note]");
    if (note) note.textContent = navigator.onLine ? "Saved on this phone" : "Offline · saved on this phone";
  }, 400);
  clearTimeout(app.syncTimer);
  app.syncTimer = setTimeout(() => {
    if (app.settings.token && app.settings.passphrase) doSync({ quiet: true });
  }, 3500);
}

function markEdit() {
  app.editSeq = (app.editSeq || 0) + 1;
}

function profile() {
  return app.settings.profile;
}

function otherName() {
  return profile() === "tabby" ? "Brandon" : "Tabby";
}

async function render() {
  if (app.renderStopped) return;
  if (app.rendering) {
    app.renderQueued = true;
    return;
  }
  const now = Date.now();
  app.renderTimes = (app.renderTimes || []).filter((t) => now - t < 2000);
  app.renderTimes.push(now);
  if (app.renderTimes.length > 40) {
    showStepReload();
    return;
  }
  app.rendering = true;
  const tick = ++renderTick;
  try {
    routeFromHash();
    if (new URLSearchParams(location.search).get("preview-update") === "1") app.updateReady = true;
    const root = document.getElementById("app");
    const onboard = !profile();
    const setup = !onboard && !app.settings.setupDone && !app.settings.skipSync;
    const teaching = !onboard && !setup && (!app.settings.seenGuide || app.showGuide);
    root.className = "app" + (onboard || setup || teaching ? " solo" : "");
    const html = onboard ? viewOnboard() : setup ? viewSetup() : shell(await body());
    if (tick !== renderTick) return;
    const held = holdTyping();
    root.innerHTML = html;
    app.restoreTyping = putBackTyping(held);
    const place = `${app.route}:${app.param}`;
    if (place !== app.painted) {
      app.painted = place;
      window.scrollTo(0, 0);
    }
    document.getElementById("splash")?.classList.add("hide");
    fixNativeFields();
    if (app.composer) document.querySelector(".composer-actions")?.scrollIntoView({ block: "nearest" });
    if (app.focusSyncKey) {
      const field = document.getElementById("sync-key") || document.getElementById("setup-token");
      if (field) {
        app.focusSyncKey = false;
        field.scrollIntoView({ block: "center" });
        field.focus();
      }
    }
  } catch (err) {
    console.error(err);
    showStepReload();
  } finally {
    app.rendering = false;
    const restored = app.restoreTyping;
    app.restoreTyping = null;
    if (restored) onInput({ target: restored });
    if (app.renderQueued && !app.renderStopped) {
      app.renderQueued = false;
      render();
    }
  }
}

const FIELD_ATTRS = ["save", "id", "mid", "day", "who", "part", "field", "phase"];

function fieldSelector(el) {
  return FIELD_ATTRS.filter((k) => el.dataset[k] != null && el.dataset[k] !== "")
    .map((k) => `[data-${k}="${CSS.escape(el.dataset[k])}"]`)
    .join("");
}

/** Remember what is in the box being typed in, so a redraw cannot roll it back. */
function holdTyping() {
  const el = document.activeElement;
  if (!el || !el.dataset?.save || !(el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && el.type === "text"))) return null;
  return { tag: el.tagName.toLowerCase(), selector: fieldSelector(el), save: el.dataset.save, value: el.value, start: el.selectionStart, end: el.selectionEnd };
}

function putBackTyping(held) {
  if (!held) return null;
  let el = document.querySelector(`${held.tag}${held.selector}`);
  if (!el) el = document.querySelectorAll(`${held.tag}[data-save="${CSS.escape(held.save)}"]`).length === 1 ? document.querySelector(`${held.tag}[data-save="${CSS.escape(held.save)}"]`) : null;
  if (!el || el.disabled || el.readOnly) return null;
  el.focus({ preventScroll: true });
  if (el.value === held.value) return null;
  el.value = held.value;
  try {
    el.setSelectionRange(held.start ?? held.value.length, held.end ?? held.value.length);
  } catch {
    /* ignore */
  }
  return el;
}

function openSyncKey() {
  app.focusSyncKey = true;
  const inSetup = profile() && !app.settings.setupDone && !app.settings.skipSync;
  if (inSetup || (location.hash || "") === "#/settings") render();
  else go("#/settings");
}

function updateBanner() {
  if (!app.updateReady) return "";
  return `<div class="banner"><strong>Version ${APP_VERSION} is ready.</strong><p>Tap update so both of you are on the same app.</p><button class="primary" type="button" data-action="update-now">Update now</button></div>`;
}

function teachingNow() {
  return (!app.settings.seenGuide || app.showGuide) && profile() && (app.settings.setupDone || app.settings.skipSync);
}

function shell(inner) {
  if (teachingNow()) return `${updateBanner()}${inner}`;
  const tabs = app.composer ? "" : nav();
  return `${updateBanner()}${offlineLine()}${errorBanner()}${topbar()}${inner}${tabs}${app.sheet || ""}${app.calming ? calmingOverlay() : ""}`;
}

function syncLabel() {
  if (app.syncing) return "Syncing…";
  if (!navigator.onLine) return "Offline · saved on this phone";
  if (!app.settings.token || !app.settings.passphrase) return "On this phone only";
  return app.settings.lastSyncNote || "Not synced yet";
}

function syncIsError(note = app.settings.lastSyncNote || "") {
  return /^(401|403|404|422|Could not|The phone|This does not|Paste the|GitHub)/.test(note);
}

function syncStatusBlock() {
  const note = syncLabel();
  return `<div class="sync-result"><p class="${syncIsError(note) ? "sync-error" : "quiet"}" data-sync-note>${esc(note)}</p><button class="text-btn" type="button" data-action="open-sync-key">Change key</button></div>`;
}

function offlineLine() {
  if (navigator.onLine && !app.heldOffline) return "";
  return `<p class="offline-line">Saved on phone, will send when you have signal</p>`;
}

function errorBanner() {
  const note = app.settings.lastSyncNote || "";
  if (!syncIsError(note) || app.syncing) return "";
  return `<div class="banner"><p>${esc(note)}</p><button class="primary" type="button" data-action="open-sync-key">Open settings</button></div>`;
}

function topbar() {
  return `<header class="top"><div class="brand">Closer</div></header><p class="sr" data-sync-note>${esc(syncLabel())}</p>${app.banner ? `<div class="banner"><p>${esc(app.banner)}</p></div>` : ""}${savedCard()}`;
}

function partnerCard(def, rec) {
  const status = logic.partnerStatus({ def, record: rec || {}, viewer: profile(), state: app.state });
  const when = app.settings.lastSyncAt
    ? new Date(app.settings.lastSyncAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : "not yet";
  return `<article class="card status-card"><p class="kicker">Partner</p><h2>${esc(status.label)}</h2><p>${esc(status.detail)}</p><p class="quiet small">Last synced ${esc(when)}</p>${syncStatusBlock()}<button class="ghost" type="button" data-action="sync">Sync now</button><button class="primary full" type="button" data-action="open-sync-key">Change key</button></article>`;
}

function viewSetup() {
  const who = profile();
  if (who === "brandon") {
    return `<div class="view"><p class="kicker">One-time setup</p><h1>Connect the two phones.</h1>
      <p class="lede">You do not need to be in the same room. This phone keeps the token and the passphrase. Tabby opens one link, once.</p>
      <div class="card" id="sync-key-card"><p class="kicker">1 · Sync key</p><p class="quiet">On GitHub, make a fine-grained token for the closer-data repo only, with Contents set to read and write. Paste it here. You can paste a new one later in Settings.</p>
        <label>Sync key<input id="setup-token" data-save="setup-token" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="github_pat_…" value="${esc(app.settings.token || "")}"></label></div>
      <div class="card"><p class="kicker">2 · Passphrase</p><p class="quiet">A sentence only the two of you know. It is not the GitHub token. It scrambles everything before it leaves the phone.</p>
        <input id="setup-pass" data-save="setup-pass" type="password" autocomplete="off" value="${esc(app.settings.passphrase || "")}"></div>
      <button class="primary full" type="button" data-action="test-connection">Test connection</button>
      <button class="soft full" type="button" data-action="save-setup">Save and make Tabby’s link</button>
      ${syncStatusBlock()}
      ${app.settings.token && app.settings.passphrase ? pairPanel() : ""}
      <button class="text-btn" type="button" data-action="skip-setup">Use this phone only for now</button></div>`;
  }
  return `<div class="view"><p class="kicker">One-time setup</p><h1>Open the link Brandon sent.</h1>
    <p class="lede">It can be a text. You only do this once. After it opens, the secrets are cleared from the address bar.</p>
    <div class="card"><label>Paste the link if it did not open itself<textarea id="setup-link" placeholder="https://btcombo1.github.io/closer/#t=…"></textarea></label>
      <button class="primary full" type="button" data-action="paste-link">Set up this phone</button></div>
    <div class="card"><p class="kicker">Or enter them yourself</p>
      <input id="setup-token" data-save="setup-token" type="password" autocomplete="off" placeholder="Token" value="${esc(app.settings.token || "")}">
      <input id="setup-pass" data-save="setup-pass" type="password" autocomplete="off" placeholder="Passphrase" value="${esc(app.settings.passphrase || "")}">
      <button class="primary full" type="button" data-action="test-connection">Test connection</button>
      <button class="soft full" type="button" data-action="save-setup">Save</button>
      ${syncStatusBlock()}</div>
    <button class="text-btn" type="button" data-action="skip-setup">Use this phone only for now</button></div>`;
}

function pairPanel() {
  const link = pairLink();
  const message = `Tabby, open this once to set up Closer. Then you can delete this message.\n${link}`;
  let qr = "";
  try {
    const maker = qrcode(0, "M");
    maker.addData(link);
    maker.make();
    qr = maker.createSvgTag({ cellSize: 4, margin: 2 });
  } catch {
    qr = "";
  }
  return `<div class="card"><p class="kicker">3 · Text this to Tabby</p><p>She does not need to be next to you. One tap sets up her phone.</p>${qr}
    <button class="primary full" type="button" data-action="share-setup">Text the setup link</button>
    <button class="ghost full" type="button" data-action="copy-link">Copy the message</button>
    <button class="soft full" type="button" data-action="finish-setup">We’ve done this</button></div>`;
}

function yourTurnNow() {
  const idx = logic.currentIndex(app.state, DAYS);
  const def = DAYS[idx];
  if (!def) return false;
  return logic.turnState(def, app.state.days[def.id], profile(), app.state).code === "your-turn";
}

function nav() {
  const items = [
    ["today", "Today"],
    ["path", "Path"],
    ["dates", "Dates"],
    ["words", "Words"],
    ["more", "More"],
  ];
  return `<nav class="nav">${items
    .map(([id, label]) => {
      const dot = id === "today" && (yourTurnNow() || app.banner) ? `<i class="nav-dot"></i>` : "";
      return `<button type="button" data-go="#/${id}" class="${app.route === id ? "on" : ""}">${dot}${label}</button>`;
    })
    .join("")}</nav>`;
}

function restDay() {
  const today = logic.todayISO();
  const cont = app.settings.continueAfterDay === today ? app.settings.continueAfterId : "";
  return logic.shouldOfferRest(app.state, DAYS, today, cont);
}

async function body() {
  if (teachingNow()) return guideView();
  switch (app.route) {
    case "path":
      return app.param ? viewDayRead(app.param) : viewPath();
    case "words":
      return viewWords();
    case "ask":
      return app.param ? viewThread(app.param) : viewAsk();
    case "journal":
      return viewJournal();
    case "dates":
      return viewDates();
    case "calendar":
      return app.param ? viewCalDay(app.param) : viewCalendar();
    case "goals":
      return viewGoals();
    case "album":
      return viewAlbum();
    case "presence":
      return viewPresence();
    case "settings":
      return viewSettings();
    case "about":
      return viewAbout();
    case "pair":
      return viewPair();
    case "projects":
      return viewProjects();
    case "keepsake":
      return viewKeepsake();
    case "just":
      return viewJust();
    case "more":
      return viewMore();
    case "timeline":
      return viewTimeline();
    case "recover":
      return viewRecover();
    case "skipped":
      return viewSkipped();
    default:
      return viewToday();
  }
}

function viewOnboard() {
  return `<div class="view">
    <p class="kicker">For the two of you</p>
    <h1>A quiet place to finally say it.</h1>
    <p class="lede">We made Closer so the thing that keeps coming back can be said all the way through, and kept. There is no grade and no streak. Tabby’s words stay private until she marks them finished. Brandon’s part is to listen and own his part.</p>
    <div class="card note"><p>This is a companion to a licensed marriage counselor, not a replacement. Working with one alongside it is a really good idea. If a conversation gets heated, pause and come back. The words will still be here.</p></div>
    <h2>Whose phone is this?</h2>
    <button class="choice" data-profile="tabby" type="button"><strong>Tabby</strong><span>I write first. I can keep a private journal.</span></button>
    <button class="choice" data-profile="brandon" type="button"><strong>Brandon</strong><span>I wait, I reflect, and I own my part.</span></button>
  </div>`;
}

function progress() {
  const idx = logic.currentIndex(app.state, DAYS);
  const width = Math.round((Math.min(idx, DAYS.length) / DAYS.length) * 100);
  const def = DAYS[Math.min(idx, DAYS.length - 1)];
  const phase = phaseOf(def.phase);
  return `<div class="rail" aria-hidden="true"><span style="width:${width}%"></span></div>
    <p class="quiet small">Chapter ${WEEKS.findIndex((w) => w.n === def.week) + 1} of 8 · ${esc(phase?.title || "")}. Step ${Math.min(idx + 1, DAYS.length)} of ${DAYS.length}. No streak, no catching up.</p>`;
}

function viewToday() {
  const rest = restDay();
  if (rest) return keptView(rest);
  const idx = logic.currentIndex(app.state, DAYS);
  if (idx >= DAYS.length) return allDone();
  const def = DAYS[idx];
  const rec = app.state.days[def.id] || {};
  if (rec.paused) return pausedView(def);
  return simpleStep(def, rec);
}

function nextRequired(def) {
  for (let i = def.index + 1; i < DAYS.length; i++) {
    if (DAYS[i].kind !== "date") return DAYS[i];
  }
  return null;
}

function keptView(def) {
  const next = nextRequired(def);
  return `<div class="view" data-day="${def.id}">
    ${goalsLink()}<h1>Step kept.</h1>
    <p class="lede">Next step opens tomorrow.</p>
    ${next ? `<p>${esc(next.title)}</p>` : ""}
    <button class="primary full" type="button" data-action="continue" data-day="${def.id}">Start the next step now</button>
    ${leftCard(def, app.state.days[def.id] || {})}
  </div>`;
}

function skipButton(def) {
  if (!def || def.kind === "date" || logic.isSkipped(app.state, def.id)) return "";
  return `<button class="ghost full" type="button" data-action="skip-step" data-day="${esc(def.id)}">Skip for now</button><p class="quiet small">Moves on to the next step. Nothing is lost and it does not count as missed. It waits under Skipped.</p>`;
}

function skippedLink() {
  const n = logic.skippedDays(app.state, DAYS).length;
  if (!n) return "";
  return `<button class="list-btn" type="button" data-go="#/skipped"><strong>Skipped steps (${n})</strong><br><small>Come back to them when you both want to</small></button>`;
}

function simpleStep(def, rec) {
  return `<div class="view" data-day="${def.id}">${stepInner(def, rec)}${skippedLink()}</div>`;
}

function stepInner(def, rec) {
  const record = rec || {};
  const turn = logic.turnState(def, record, profile(), app.state);
  if (record.paused || turn.code === "paused") {
    return `<h1>${esc(def.title)}</h1><p class="lede">This step is paused. Come back when you want.</p><button class="primary full" type="button" data-action="resume" data-day="${def.id}">Come back</button>${skipButton(def)}${leftCard(def, record)}`;
  }
  if (turn.code === "waiting") {
    return `${goalsLink()}<h1>You're done for today.</h1><p class="lede">Waiting on ${esc(otherName())}.</p>${skipButton(def)}${leftCard(def, record)}`;
  }
  if (turn.code === "done" || logic.isDayComplete(record, def, app.state)) {
    return `${goalsLink()}<h1>Step kept.</h1><p class="lede">Next step opens tomorrow.</p><button class="primary full" type="button" data-action="continue" data-day="${def.id}">Start the next step now</button>${leftCard(def, record)}`;
  }
  const instruction = def.kind === "break" ? def.breakNote : def.kind === "date" ? (def.lightPrompt || "Optional. Write if you want.") : (def.prompt || "A little is enough.");
  return `${goalsLink()}<h1>${esc(def.title)}</h1>
    <p class="lede">${esc(instruction)}</p>
    ${skipButton(def)}
    ${kindBody(def, record)}
    ${sealOffer(def, record)}
    ${leftCard(def, record)}
    <button class="text-btn" type="button" data-action="pause" data-day="${def.id}">Pause</button>`;
}

function guideView() {
  const step = Math.min(app.guideStep || 0, 2);
  const cards = [
    ["One step at a time", "You will see one thing to do. Write a little. Tap I’m finished. The other person cannot read it until then."],
    ["No signal is fine", "Your words stay on this phone. They send when you have signal. You do not sign in again."],
    ["You can stop", "When a step is kept, you are done for today. Tomorrow opens the next one. Or you can start it now."],
  ];
  const [title, text] = cards[step];
  return `<div class="view guide"><p class="kicker">How Closer works · ${step + 1} of 3</p><h1>${esc(title)}</h1><p class="lede">${esc(text)}</p><button class="primary full" type="button" data-action="guide-next">${step === 2 ? "Start" : "Next"}</button></div>`;
}

function pausedView(def) {
  return simpleStep(def, app.state.days[def.id] || {});
}

function calmingCard(def) {
  const c = CALMING[def.calming];
  const script = def.calming === "reassure" ? `<p>${esc(reassureFor(def.index))}</p>` : `<p class="quiet small">Brandon can read this to Tabby, slowly.</p>`;
  return `<div class="card">
    <p class="kicker">Before the words</p>
    <h2>${esc(c.title)}</h2>
    <p>${esc(c.read)}</p>
    ${script}
    <button class="soft" type="button" data-action="calm" data-kind="${def.calming}">Open the guide</button>
  </div>`;
}

function verseCard(def) {
  return `<div class="card"><p class="verse">${esc(def.verse.text)}<cite>${esc(def.verse.ref)} (ESV)</cite></p></div>`;
}

function insightCard(def) {
  const i = def.insight;
  if (!i) return "";
  const quote = i.quote
    ? `<blockquote>“${esc(i.quote)}”</blockquote><p class="small quiet">${esc(i.from)}, ${esc(i.quoteFrom)}</p>`
    : `<p class="from">Idea from ${esc(i.from)}</p><p>${esc(i.idea)}</p>`;
  return `<div class="card insight">${quote}<p><strong>Try this. </strong>${esc(i.exercise)}</p></div>`;
}

function kindBody(def, rec) {
  if (def.kind === "break") return breakBody(def, rec);
  if (def.kind === "agreements") return agreeBody(def, rec);
  if (def.kind === "exercise") return exerciseBody(def, rec);
  if (def.kind === "date") return dateBody(def, rec);
  if (def.kind === "timeline") return `${timelineMini(def)}${bothAnswers(def, rec)}`;
  if (def.kind === "projects") return `${projectsMini()}${bothAnswers(def, rec)}`;
  if (def.kind === "affirmations") return affirmBody(def, rec);
  if (def.kind === "ritual") return ritualBody();
  if (def.kind === "close") return closeBody();
  if (def.parts) return `${partsBody(def, rec)}${partnerOnly(def, rec, "brandon")}`;
  return bothAnswers(def, rec);
}

function draftBadge() {
  return `<p class="pill rose">Draft — only you can see this</p>`;
}

function finishedBadge(answer) {
  if (!answer?.finished) return draftBadge();
  const when = answer.finishedAt
    ? new Date(answer.finishedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : "";
  return `<p class="pill sage">Finished${when ? ` · ${esc(when)}` : ""} · read only</p>`;
}

function ownDelete(kind, attrs = {}) {
  const bits = Object.entries(attrs)
    .filter(([, value]) => value != null && value !== "")
    .map(([key, value]) => `data-${key}="${esc(value)}"`)
    .join(" ");
  return `<button class="text-btn" type="button" data-action="ask-delete" data-kind="${esc(kind)}" ${bits}>Delete</button>`;
}

function answerEditor(dayId, who, answer, label, starters) {
  const mine = profile() === who;
  const view = logic.answerView(answer, profile(), who);
  if (!mine && view.state !== "visible") {
    const text = answer?.private || answer?.ct ? `${cap(who)} is writing. You will see it when they tap I’m finished.` : "Nothing here yet.";
    return `<div class="note"><strong>${esc(label)}</strong><p>${text}</p></div>`;
  }
  if (!mine && view.state === "visible") {
    return `<div class="note"><strong>${esc(label)}</strong>${finishedBadge(answer)}<p>${nl(view.text)}</p></div>`;
  }
  const done = answer?.finished;
  return `<label><strong>${esc(label)}</strong>
    ${finishedBadge(answer)}
    <textarea data-save="answer" data-day="${dayId}" data-who="${who}" ${done ? "readonly" : ""}>${esc(answer?.text || "")}</textarea>
  </label>
  ${done ? `<p class="quiet small">${cap(who === "tabby" ? "brandon" : "tabby")} can read this now.</p>` : `<p class="quiet small">Only you can see this until you tap I’m finished.</p>
  <button class="primary full" type="button" data-action="finish" data-day="${dayId}" data-who="${who}">I’m finished</button>`}
  ${mine && String(answer?.text || "").trim() && !answer?.removed ? ownDelete("answer", { day: dayId, who }) : ""}`;
}

function bothAnswers(def, rec) {
  const order = def.owner === "brandon" ? ["brandon", "tabby"] : ["tabby", "brandon"];
  const either = def.owner === "both";
  return order
    .map((who) => {
      const first = order[0];
      if (!either && who !== first && !logic.textDone(rec[first]) && profile() === who) {
        return `<div class="note"><p>This opens when ${esc(cap(first))} has marked theirs finished. You can do it whenever their words arrive.</p></div>`;
      }
      return answerEditor(def.id, who, rec[who], cap(who), def.starters?.[who]);
    })
    .join("");
}

function partnerOnly(def, rec, who) {
  return answerEditor(def.id, who, rec[who], cap(who), def.starters?.[who]);
}

function partsBody(def, rec) {
  return def.parts
    .map((part) => {
      const answer = rec.parts?.[part.id]?.tabby;
      if (profile() !== "tabby") {
        const view = logic.answerView(answer, profile(), "tabby");
        return `<div class="note"><strong>${esc(part.prompt)}</strong><p>${view.state === "visible" ? nl(view.text) : "Still private until Tabby marks it finished."}</p></div>`;
      }
      const done = answer?.finished;
      return `<label><strong>${esc(part.prompt)}</strong>
        ${finishedBadge(answer)}
        <textarea data-save="part" data-day="${def.id}" data-part="${part.id}" ${done ? "readonly" : ""}>${esc(answer?.text || "")}</textarea></label>
        ${done ? "" : `<button class="primary full" type="button" data-action="finish-part" data-day="${def.id}" data-part="${part.id}">I’m finished</button>`}
        ${String(answer?.text || "").trim() && !answer?.removed ? ownDelete("part", { day: def.id, part: part.id }) : ""}`;
    })
    .join("");
}

function breakBody(def, rec) {
  const mine = logic.ackOn(rec.ack?.[profile()]);
  return `${mine ? `<p class="pill sage">You took this rest</p>` : `<button class="primary full" type="button" data-action="ack" data-day="${def.id}">I took this rest</button>`}
    <p class="quiet">${logic.ackOn(rec.ack?.tabby) && logic.ackOn(rec.ack?.brandon) ? "You both rested." : "The other person can do this whenever."}</p>`;
}

function agreeBody(def, rec) {
  const rules = GROUND_RULES.map((rule) => {
    const on = logic.ruleOn(rec.accepts?.[profile()]?.[rule.id]);
    return `<button type="button" class="rule" data-action="rule" data-day="${def.id}" data-rule="${rule.id}" aria-pressed="${on ? "true" : "false"}"><span class="mark" aria-hidden="true">${on ? "✓" : ""}</span><span>${esc(rule.text)}</span></button>`;
  }).join("");
  return `<div class="stack">${rules}</div><p class="quiet">Tap each rule you can keep.</p>${bothAnswers(def, rec)}`;
}

function leftCard(def, rec) {
  const items = logic.whatsLeft(def, rec || {}, app.state);
  if (!items.length) return `<div class="card note"><p class="kicker">What’s left</p><p>Nothing else. You can move on.</p></div>`;
  return `<div class="card"><p class="kicker">What’s left</p><ul class="left">${items.map((item) => `<li>${esc(item)}</li>`).join("")}</ul></div>`;
}

function sealOffer(def, rec) {
  if (!def.sealsPhase || profile() !== "tabby" || app.state.phaseSeals?.[def.sealsPhase]?.sealedAt) return "";
  if (!tabbyReadyToSeal(def, rec)) return "";
  return `<button class="primary full" type="button" data-action="seal" data-phase="${def.sealsPhase}" data-day="${def.id}">I’ve said everything on this for now</button>`;
}

function tabbyReadyToSeal(def, rec) {
  if (def.kind === "exercise") {
    const rated = rec.exercise?.ratings?.tabby;
    return !!rec.exercise?.tabby?.finished && !!rated?.helping && !!rated?.criticism;
  }
  if (def.kind === "close") return !!app.state.closure?.tabbyClosed;
  if (def.kind === "ritual") return !!(String(app.state.closure?.said || "").trim() && String(app.state.closure?.released || "").trim());
  if (def.parts?.length) return def.parts.every((part) => logic.textDone(rec.parts?.[part.id]?.tabby));
  if (def.kind === "agreements") {
    return (def.ruleIds || []).every((id) => logic.ruleOn(rec.accepts?.tabby?.[id])) && logic.textDone(rec.tabby);
  }
  return logic.textDone(rec.tabby);
}

function exerciseBody(def, rec) {
  const revealed = logic.exerciseRevealed(rec);
  const mine = rec.exercise?.[profile()] || {};
  const lesson = (def.lesson || []).map((p) => `<p>${esc(p)}</p>`).join("");
  const examples = (def.examples || []).map((e) => `<p><strong>${esc(e.kind)}. </strong>${esc(e.text)}</p>`).join("");
  const editor = mine.finished
    ? `<div class="note">${finishedBadge(mine)}<p><strong>Helping.</strong> ${nl(mine.helping)}</p><p><strong>Criticism.</strong> ${nl(mine.criticism)}</p>${ownDelete("exercise", { day: def.id })}</div>`
    : `${draftBadge()}<label>Your helping version<textarea data-save="ex" data-day="${def.id}" data-field="helping">${esc(mine.helping || "")}</textarea></label>
       <label>Your criticism version<textarea data-save="ex" data-day="${def.id}" data-field="criticism">${esc(mine.criticism || "")}</textarea></label>
       <button class="primary full" type="button" data-action="finish-ex" data-day="${def.id}">I’m finished</button>
       ${String(mine.helping || mine.criticism || "").trim() ? ownDelete("exercise", { day: def.id }) : ""}`;
  let rate = "";
  if (revealed) {
    const other = profile() === "tabby" ? "brandon" : "tabby";
    const theirs = rec.exercise?.[other] || {};
    const rating = rec.exercise?.ratings?.[profile()] || {};
    rate = `<h3>How do their words land?</h3>
      <p><strong>Helping.</strong> ${nl(theirs.helping)}</p>
      ${rateBtns(def.id, "helping", rating.helping)}
      <p><strong>Criticism.</strong> ${nl(theirs.criticism)}</p>
      ${rateBtns(def.id, "criticism", rating.criticism)}
      <p class="quiet">This is about the wording, not a grade of the person.</p>`;
  } else editor && (rate = `<p class="quiet">You’ll see each other’s versions after you have both shared. Nothing to win.</p>`);
  return `<p class="lede">${esc(def.scenario || "")}</p>${lesson}${examples}${editor}${rate}`;
}

function rateBtns(day, field, current) {
  return `<div class="chips">${["supported", "mixed", "judged"]
    .map(
      (v) =>
        `<button type="button" class="chip" data-action="rate" data-day="${day}" data-field="${field}" data-value="${v}">${current === v ? "✓ " : ""}${esc(v)}</button>`
    )
    .join("")}</div>`;
}

function dateBody(def, rec) {
  return `<p class="quiet">Optional. A date can wait until you both have time. It does not hold up the next step.</p>${bothAnswers(def, rec)}`;
}

function timelineMini(def) {
  const years = def.years || [];
  const events = (app.state.timeline || []).filter((e) => years.includes(Number(e.year)));
  return `<div class="stack">${years
    .map((year) => `<button class="ghost" type="button" data-go="#/timeline">${year}</button>`)
    .join("")}<p class="quiet">${events.length ? `${events.length} memories saved on the timeline.` : "Add memories on the timeline. They stay, even after this day."}</p></div>`;
}

function projectsMini() {
  return `<button class="soft" type="button" data-go="#/projects">Open the project list</button>`;
}

function affirmBody(def, rec) {
  const list = (app.state.affirmations || []).filter((a) => !a.removed);
  const items = list
    .map(
      (a) => `<div class="note"><p>${nl(a.text)}</p>${
        profile() === "tabby"
          ? `<button class="text-btn" type="button" data-action="save-aff" data-id="${a.id}">${a.saved ? "Saved" : "Save this"}</button>`
          : ownDelete("affirmation", { id: a.id })
      }</div>`
    )
    .join("");
  const add =
    profile() === "brandon"
      ? `<textarea id="aff-draft" placeholder="A true sentence about who she is"></textarea><button class="primary" type="button" data-action="add-aff">Add this</button><button class="soft" type="button" data-action="ready-aff">These are ready for her</button>`
      : "";
  return `${items}${add}${answerEditor(def.id, "tabby", rec.tabby, "Tabby", def.starters?.tabby)}`;
}

function ritualBody() {
  const c = app.state.closure || {};
  const field = (key, label, who) => {
    if (profile() !== who) return `<div class="note"><strong>${esc(label)}</strong><p>${nl(c[key] || "Waiting.")}</p></div>`;
    return `<label>${esc(label)}<textarea data-save="closure" data-field="${key}">${esc(c[key] || "")}</textarea></label>${String(c[key] || "").trim() ? ownDelete("closure", { field: key }) : ""}`;
  };
  return `${field("said", "What has been said", "tabby")}${field("released", "What I release, and what I do not", "tabby")}${field("brandonHeard", "What I heard, and what I am putting down", "brandon")}`;
}

function closeBody() {
  const c = app.state.closure || {};
  const mine = profile() === "tabby" ? c.tabbyClosed : c.brandonClosed;
  return `<p class="lede">The record stays. You can add more later without starting over.</p>
    ${mine ? `<p class="pill sage">You marked this chapter closed</p>` : `<button class="primary full" type="button" data-action="close-chapter">I’m closing this chapter with you</button>`}
    <button class="ghost full" type="button" data-go="#/keepsake">See the keepsake</button>`;
}

function cap(who) {
  return who === "tabby" ? "Tabby" : "Brandon";
}

function viewPath() {
  const idx = logic.currentIndex(app.state, DAYS);
  const groups = PHASES.map((phase) => {
    const days = DAYS.filter((d) => d.phase === phase.id);
    const rows = days
      .map((d) => {
        const optional = d.kind === "date";
        const done = !optional && logic.isDayComplete(app.state.days[d.id], d, app.state);
        const now = !optional && DAYS[idx]?.id === d.id;
        const label = optional ? "When you want" : done ? "Kept" : logic.isSkipped(app.state, d.id) ? "Skipped" : now ? "Today" : "Ahead";
        return `<button class="day-row" type="button" data-go="#/path/${d.id}"><span><strong>${esc(d.title)}</strong><br><small>${label}</small></span>${d.core ? `<span class="heart">Heart</span>` : ""}</button>`;
      })
      .join("");
    return `<section class="phase" id="phase-${phase.id}"><p class="kicker">${esc(phase.title)}</p><p class="quiet">${esc(phase.blurb)}</p>${rows}</section>`;
  }).join("");
  return `<div class="view"><h1>The path</h1><p class="quiet">One step at a time. The incident is the center. Everything else is here to support it.</p>${progress()}${groups}<button class="ghost" type="button" data-go="#/timeline">Our ten-year timeline</button></div>`;
}

function viewDayRead(id) {
  const def = DAYS.find((d) => d.id === id);
  const back = `<button class="text-btn" type="button" data-go="#/path">Back</button>`;
  if (!def) return `<div class="view">${back}<p>That step is not here.</p></div>`;
  const idx = logic.currentIndex(app.state, DAYS);
  const rec = app.state.days[def.id] || {};
  if (def.kind !== "date" && def.index > idx) {
    return `<div class="view" data-day="${def.id}">${back}<h1>${esc(def.title)}</h1><p class="lede">This step is not open yet.</p></div>`;
  }
  if (!logic.isDayComplete(rec, def, app.state)) {
    return `<div class="view" data-day="${def.id}">${back}${stepInner(def, rec)}</div>`;
  }
  const additions = (app.state.phaseSeals?.[def.phase]?.additions || [])
    .map((add) => {
      const owner = add.by || "tabby";
      if (add.removed) return "";
      if (!add.finished && owner !== profile()) return `<div class="note"><p>${cap(owner)} is still writing.</p></div>`;
      if (!add.finished && owner === profile()) {
        return `<div class="card">${draftBadge()}<p>${nl(add.text || "")}</p><button class="primary full" type="button" data-action="finish-add" data-phase="${def.phase}" data-id="${add.id}">I’m finished</button>${ownDelete("addition", { phase: def.phase, id: add.id })}</div>`;
      }
      if (!add.text) return "";
      return `<div class="note">${finishedBadge(add)}<p>${nl(add.text)}</p>${owner === profile() ? ownDelete("addition", { phase: def.phase, id: add.id }) : ""}</div>`;
    })
    .join("");
  return `<div class="view" data-day="${def.id}">${back}<h1>${esc(def.title)}</h1><div class="card">${readAnswers(def, rec)}</div>${additions}${addMoreBox(def.phase)}${leftCard(def, rec)}</div>`;
}

function addMoreBox(phase) {
  if (app.addingPhase !== phase) {
    return `<button class="ghost full" type="button" data-action="add-more" data-phase="${phase}">Add a little more</button>`;
  }
  return `<label>Add a little more<textarea id="add-more-text" placeholder="Write it here"></textarea></label>
    <button class="primary full" type="button" data-action="save-more" data-phase="${phase}">Save this</button>
    <button class="text-btn" type="button" data-action="cancel-more">Not now</button>`;
}

function readAnswers(def, rec) {
  if (def.kind === "break") return `<p>${esc(def.breakNote)}</p>`;
  const blocks = ["tabby", "brandon"]
    .map((who) => {
      const view = logic.answerView(rec[who], profile(), who);
      if (view.state !== "visible") return "";
      return `<p><strong>${cap(who)}</strong><br>${nl(view.text)}</p>${who === profile() && String(view.text || "").trim() ? ownDelete("answer", { day: def.id, who }) : ""}`;
    })
    .join("");
  return blocks || "<p>Kept, quietly.</p>";
}

function viewWords() {
  const openQ = (app.state.questions || []).filter((q) => q.status !== "closed").length;
  return `<div class="view"><h1>Words</h1>
    <button class="choice" type="button" data-go="#/journal"><strong>Open journal</strong><span>Get it all out. Private, unless you share it.</span></button>
    <button class="choice" type="button" data-go="#/ask"><strong>Ask Brandon</strong><span>${openQ ? `${openQ} still open` : "A question, any time, kept forever."}</span></button>
    <button class="choice" type="button" data-go="#/presence"><strong>Phone down</strong><span>Optional. On your own. It does not hold up a step.</span></button>
  </div>`;
}

function viewAsk() {
  const mine = profile() === "tabby";
  const draft = (app.state.questions || []).find((q) => (q.author || "tabby") === "tabby" && !q.finished && !q.removed && (mine || q.text));
  const list = [...(app.state.questions || [])].reverse().filter((q) => {
    if (q.removed) return false;
    if (!q.finished && (q.author || "tabby") !== profile()) return false;
    if (q.private && !q.text && (q.author || "tabby") !== profile()) return false;
    if (!q.finished && q === draft) return false;
    return true;
  });
  const form = mine
    ? `<div class="card">${draftBadge()}
      <label>Ask anything<textarea data-save="ask-live" data-id="${esc(draft?.id || "")}" placeholder="What I still need to know is…">${esc(draft?.text || "")}</textarea></label>
      <label class="check"><input data-save="ask-incident" data-id="${esc(draft?.id || "")}" type="checkbox" ${draft?.aboutIncident ? "checked" : ""}> <span>This is about the incident</span></label>
      <p class="quiet small">Autosaved. Brandon cannot see this until you mark it finished.</p>
      <button class="primary" type="button" data-action="finish-ask" data-id="${esc(draft?.id || "")}">I’m finished</button>
      ${ownDelete("ask", { id: draft?.id || "" })}</div>`
    : `<p class="quiet">Questions appear here after Tabby marks them finished. Your reply stays a draft until you do the same.</p>`;
  const rows = list
    .map((q) => {
      const label = q.text || (q.locked ? "This draft needs your backup code." : "Draft");
      const state = q.finished ? "Finished" : "Draft";
      const mineRow = (q.author || "tabby") === profile();
      return `<article class="card"><button class="list-btn" type="button" data-go="#/ask/${q.id}"><strong>${esc(label)}</strong><br><small>${state}${q.aboutIncident && q.finished ? " · incident" : ""}</small></button>${mineRow ? ownDelete("ask", { id: q.id }) : ""}</article>`;
    })
    .join("");
  const phoneName = profile() === "brandon" ? "Brandon" : "Tabby";
  return `<div class="view"><h1>Ask Brandon</h1><p class="quiet small">This phone is ${esc(phoneName)}.</p><p class="quiet">This stays outside the daily step. A question stays yours alone until you mark it finished.</p>${form}${rows || `<div class="card"><p>No finished questions yet.</p></div>`}</div>`;
}

function viewThread(id) {
  const q = (app.state.questions || []).find((item) => item.id === id && !item.removed);
  if (!q) return `<div class="view"><p>That question is not here.</p></div>`;
  const qOwner = q.author || "tabby";
  if (qOwner !== profile() && !q.finished) {
    return `<div class="view"><button class="text-btn" type="button" data-go="#/ask">All questions</button><h1>Still a draft</h1><p>You will see this when it is marked finished.</p></div>`;
  }
  const thread = (q.thread || [])
    .filter((m) => !m.removed && (m.finished || (m.author || (m.role === "answer" ? "brandon" : "tabby")) === profile()))
    .map((m) => {
      const who = m.author || (m.role === "answer" ? "brandon" : "tabby");
      if (!m.finished && who !== profile()) return "";
      const mineMsg = who === profile();
      return `<div class="note"><strong>${cap(who)}</strong>${m.finished ? finishedBadge(m) : draftBadge()}<p>${nl(m.text || "")}</p>${mineMsg && String(m.text || "").trim() ? ownDelete("reply", { id: q.id, mid: m.id }) : ""}</div>`;
    })
    .join("");
  const mineDraft = (q.thread || []).find((m) => msgAuthor(m) === profile() && !m.finished && !m.removed);
  const canReply = q.finished && q.status !== "closed";
  const box = canReply
    ? `<div class="card">${draftBadge()}<textarea data-save="reply-live" data-id="${q.id}" data-mid="${esc(mineDraft?.id || "")}" placeholder="${profile() === "brandon" ? "The honest answer is…" : "A follow-up, if you want one"}">${esc(mineDraft?.text || "")}</textarea>
      <button class="primary" type="button" data-action="finish-reply" data-id="${q.id}" data-mid="${esc(mineDraft?.id || "")}">I’m finished</button>
      ${ownDelete("reply", { id: q.id, mid: mineDraft?.id || "" })}
      ${profile() === "tabby" ? `<button class="ghost" type="button" data-action="close-q" data-id="${q.id}">This feels answered</button>` : ""}</div>`
    : "";
  const title = q.finished || qOwner === profile() ? q.text || "Question" : "Question";
  const finishQ = qOwner === profile() && !q.finished && String(q.text || "").trim() ? `<button class="primary full" type="button" data-action="finish-ask" data-source="list" data-id="${esc(q.id)}">I’m finished</button>` : "";
  const ownQuestion = `${finishQ}${qOwner === profile() ? ownDelete("ask", { id: q.id }) : ""}`;
  return `<div class="view"><button class="text-btn" type="button" data-go="#/ask">All questions</button><h1>${esc(title)}</h1>${q.finished ? finishedBadge(q) : draftBadge()}${ownQuestion}${thread}${box}</div>`;
}

function entrySyncLine(updatedAt) {
  const at = updatedAt || 0;
  if (!navigator.onLine || app.heldOffline || !app.settings.token || !app.settings.passphrase) return "Saved on this phone. Not sent yet.";
  if (app.syncing || !at || (app.settings.lastSyncAt || 0) < at) return "Saved on this phone. Not sent yet.";
  return "Sent.";
}

function entryStateName(entry) {
  if (!entry?.finished) return "Draft";
  if (entry.visibility === "shared" && entry.text) return "Shared";
  return "Private";
}

function journalShareControls(entry) {
  if (!entry || entry.removed || !owns(entry, "tabby") || !entry.finished) return "";
  const other = otherName();
  if (entryStateName(entry) === "Shared") {
    return `<button class="text-btn" type="button" data-action="ask-unshare" data-id="${esc(entry.id)}">Make private</button>`;
  }
  if (!String(entry.text || "").trim() && !entry.ct) return "";
  return `<button class="primary full" type="button" data-action="ask-share" data-id="${esc(entry.id)}">Share with ${esc(other)}</button>`;
}

function whenLabel(stamp) {
  if (!stamp) return "No date yet";
  return new Date(stamp).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function journalAckBlock(entry, who) {
  // A response lives only under Tabby's entries. Brandon's own entries have none.
  if ((entry.by || "tabby") !== "tabby") return "";
  const ack = entry.ack;
  if (who === "brandon" && entry.finished && entry.visibility === "shared" && entry.text) {
    if (ack?.finished && !ack.removed) {
      return `<div class="note"><strong>You</strong>${finishedBadge(ack)}<p>${nl(ack.text || "")}</p><p class="quiet">You’re done with this one. ${ack.text ? "Tabby can read it." : "Waiting on this phone to send it."}</p><p class="sync-line">${esc(entrySyncLine(ack.updatedAt || entry.updatedAt))}</p>${ownDelete("journal-ack", { id: entry.id })}</div>`;
    }
    if (ack?.removed) return "";
    return `${draftBadge()}<p class="quiet">Your response. Tabby cannot see it until you tap I’m finished.</p><textarea data-save="journal-ack" data-id="${entry.id}">${esc(ack?.text || "")}</textarea><p class="sync-line">${esc(entrySyncLine(ack?.updatedAt))}</p><button class="primary full" type="button" data-action="finish-ack" data-id="${entry.id}">I’m finished</button>${String(ack?.text || "").trim() ? ownDelete("journal-ack", { id: entry.id }) : ""}`;
  }
    if (ack?.removed) return "";
    if (ack?.finished && ack.text) {
    return `<div class="note"><strong>Brandon</strong>${finishedBadge(ack)}<p>${nl(ack.text)}</p><p class="sync-line">${esc(entrySyncLine(ack.updatedAt || entry.updatedAt))}</p></div>`;
  }
  if (ack && !ack.finished && who !== "brandon") {
    return `<p class="quiet">Brandon is writing a response. You will see it when he taps I’m finished.</p>`;
  }
  return "";
}

function findEntries() {
  const who = profile();
  const items = [];
  for (const entry of app.state.journal || []) {
    if (!entry || entry.removed) continue;
    const owner = entry.by || "tabby";
    const mine = owner === who;
    const state = entryStateName(entry);
    if (!mine && state === "Draft" && !entry.private && !entry.ct && !entry.text) continue;
    const person = owner === "brandon" ? "Brandon" : "Tabby";
    const hint =
      state === "Draft"
        ? mine
          ? "Still a draft. The other person cannot see it."
          : "Still a draft. You cannot see it yet."
        : state === "Private"
          ? mine
            ? "Private. Only you can read it. You can share it any time."
            : "Private. Only the writer can read it."
          : "Shared.";
    const preview = (mine || state === "Shared") && entry.text ? `<p>${nl(String(entry.text).slice(0, 180))}</p>` : "";
    const finishOwn = mine && state === "Draft" ? `<button class="primary full" type="button" data-action="finish-journal" data-source="list" data-id="${esc(entry.id)}">I’m finished</button>` : "";
    items.push(
      `<article class="card find-entry"><p><strong>${person}</strong> · ${esc(whenLabel(entry.finishedAt || entry.updatedAt || entry.at))} · ${state}</p><p class="quiet small">${hint}</p>${preview}<p class="sync-line">${esc(entrySyncLine(entry.updatedAt))}</p>${finishOwn}${journalShareControls(entry)}${mine ? ownDelete("journal", { id: entry.id }) : ""}</article>`
    );
    if (!entry.ack || entry.ack.removed) continue;
    const ackState = entry.ack.finished ? (entry.ack.text ? "Shared" : "Private") : "Draft";
    if (who !== "brandon" && ackState === "Draft") {
      items.push(`<article class="card find-entry"><p><strong>Brandon</strong> · ${esc(whenLabel(entry.ack.updatedAt || entry.updatedAt))} · Draft</p><p class="quiet small">Still a draft. You cannot see it yet.</p></article>`);
      continue;
    }
    if (who !== "brandon" && !entry.ack.text) continue;
    const ackText = entry.ack.text && (entry.ack.finished || who === "brandon") ? `<p>${nl(String(entry.ack.text).slice(0, 180))}</p>` : entry.ack.locked && who === "brandon" ? `<p class="quiet small">This draft is locked on this phone. Open Recover lost words in More.</p>` : "";
    const ackFinish = who === "brandon" && ackState === "Draft" && entry.finished && !entry.removed ? `<button class="primary full" type="button" data-action="finish-ack" data-id="${esc(entry.id)}">I’m finished</button>` : "";
    items.push(
      `<article class="card find-entry"><p><strong>Brandon</strong> · ${esc(whenLabel(entry.ack.finishedAt || entry.ack.updatedAt || entry.updatedAt))} · ${ackState}</p><p class="quiet small">${ackState === "Draft" ? "Still a draft. Tabby cannot see it." : ackState === "Private" ? "Private. Only Brandon can read it." : "Shared."}</p>${ackText}<p class="sync-line">${esc(entrySyncLine(entry.ack.updatedAt))}</p>${ackFinish}</article>`
    );
  }
  return `<section class="find-entries"><h2>Find an entry</h2>${items.join("") || `<p class="quiet">No entries on this phone yet.</p>`}<button class="list-btn" type="button" data-go="#/recover"><strong>Can’t find something you wrote?</strong><br><small>Recover lost words</small></button></section>`;
}

function viewJournal() {
  const who = profile();
  const name = who === "brandon" ? "Brandon" : "Tabby";
  const other = who === "brandon" ? "Tabby" : "Brandon";
  const draft = (app.state.journal || []).find((e) => (e.by || "tabby") === who && !e.finished && !e.removed) || null;
  // Everyone always gets a box to write in. It is never hidden by what the other person wrote or finished.
  const form = `<div class="card">${draftBadge()}
      <p class="quiet">This is still a draft. ${other} cannot see it. Tap I’m finished when you want it kept. Check Share if ${other === "Tabby" ? "she" : "he"} should be able to read it after that. You can also share a finished entry later.</p>
      <label>Get it all out<textarea data-save="journal-live" data-id="${esc(draft?.id || "")}">${esc(draft?.text || "")}</textarea></label>
      <label class="check"><input data-save="journal-share" data-id="${esc(draft?.id || "")}" type="checkbox" ${draft?.share ? "checked" : ""}> <span>Share with ${other} after I mark this finished</span></label>
      ${draft?.updatedAt ? `<p class="sync-line">${esc(entrySyncLine(draft.updatedAt))}</p>` : ""}
      <button class="primary full" type="button" data-action="finish-journal" data-id="${esc(draft?.id || "")}">I’m finished</button>
      ${ownDelete("journal", { id: draft?.id || "" })}</div>`;
  const rows = (app.state.journal || [])
    .filter((e) => !e.removed && e !== draft)
    .map((e) => {
      const owner = e.by || "tabby";
      const mine = owner === who;
      if (!e.finished && !mine) return "";
      if (e.finished && e.visibility !== "shared" && !mine) return "";
      if (!mine && e.private && !e.text) return "";
      const text = e.text || (e.locked ? "This draft needs the backup code in Settings." : "");
      if (!text && !mine) return "";
      const state = entryStateName(e);
      const finishOwn = mine && !e.finished ? `<button class="primary full" type="button" data-action="finish-journal" data-source="list" data-id="${esc(e.id)}">I’m finished</button>` : "";
      const shareNote = mine && e.finished ? (state === "Shared" ? `<p class="quiet small">Shared with ${other}. You can make it private again, but ${other === "Tabby" ? "she" : "he"} may already have read it.</p>` : `<p class="quiet small">Only you can see this. You can share it any time.</p>`) : "";
      return `<article class="card">${mine && !e.finished ? draftBadge() : e.finished ? finishedBadge(e) : ""}<p class="small quiet">${state === "Shared" ? "Shared" : "Private"}</p><p>${nl(text)}</p>${shareNote}<p class="sync-line">${esc(entrySyncLine(e.updatedAt))}</p>${finishOwn}${journalShareControls(e)}${mine ? ownDelete("journal", { id: e.id }) : ""}${journalAckBlock(e, who)}</article>`;
    })
    .join("");
  const shared = (app.state.journal || []).filter((e) => !e.removed && (e.by || "tabby") === "tabby" && e.finished && e.visibility === "shared" && e.text);
  const waiting =
    who === "brandon" && shared.length > 0 && shared.every((e) => e.ack?.finished)
      ? `<p class="quiet">You’re done with what Tabby has shared. Waiting on Tabby for anything new.</p>`
      : "";
  return `<div class="view"><h1>Open journal</h1><p class="quiet small">This phone is ${esc(name)}.</p>${form}${waiting}${rows || `<p class="quiet">Nothing finished here yet. A few honest sentences are enough.</p>`}${findEntries()}</div>`;
}

function viewDates() {
  const start = app.state.schedule.startISO || logic.todayISO();
  const ideas = allIdeas(app.state.customIdeas);
  let rhythm = logic.buildRhythm({
    startISO: start,
    count: 21,
    schedule: app.state.schedule,
    ideas,
    overnightEvery: app.state.schedule.overnightEvery || 28,
  });
  rhythm = logic.applyPlanOverrides(rhythm, app.state.datePlans);
  const today = logic.todayISO();
  const upcoming = rhythm.filter((r) => r.date >= today).slice(0, 10);
  const cards = upcoming
    .map((r) => {
      const idea = ideaById(r.ideaId, app.state.customIdeas);
      return `<article class="card date-card">
        <p class="small quiet">${esc(r.date)} · ${esc(logic.WEEKDAYS[r.weekday])} · ${esc(LENGTHS.find((l) => l.id === r.length)?.label || r.length)}</p>
        <h2>${esc(idea?.title || "A date to choose")}</h2>
        <p class="leader">${r.leader === "brandon" ? "Brandon" : "Tabby"} leads</p>
        <p>${esc(WHEN_LABEL[r.when] || "")}. ${esc(idea?.summary || "")}</p>
        <p class="quiet small">${esc(LEADER_NOTE)} Phones go in a basket.</p>
        <button class="soft" type="button" data-action="plan-date" data-date="${r.date}" data-idea="${r.ideaId || ""}" data-leader="${r.leader}" data-length="${r.length}">We’ll do this</button>
      </article>`;
    })
    .join("");
  const shown = ideas.filter((idea) => !app.settingFilter || idea.setting === app.settingFilter);
  const library = shown
    .slice(0, 12)
    .map(
      (idea) =>
        `<button class="list-btn" type="button" data-action="plan-next" data-idea="${idea.id}" data-length="${idea.length}"><strong>${esc(idea.title)}</strong><br><small>${esc(LENGTHS.find((l) => l.id === idea.length)?.label || "")} · ${esc(idea.setting)}</small></button>`
    )
    .join("");
  return `<div class="view"><h1>Date nights</h1>
    <p class="lede">Ideas for when you both have time. They never hold up a step. Brandon’s weekend nights and Tabby’s days with a child come first.</p>
    <p class="quiet">Work days come from the Calendar. From December 4, only the days you add count.</p>
    ${cards}
    <h2>Library</h2>
    <div class="filters">${SETTINGS.map((s) => `<button type="button" class="${app.settingFilter === s.id ? "on" : ""}" data-action="filter-set" data-id="${s.id}">${esc(s.label)}</button>`).join("")}</div>
    ${library}
    <button class="ghost full" type="button" data-go="#/just">Just Us, optional</button>
  </div>`;
}

function monthMatrix(iso) {
  const [y, m] = iso.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const startPad = first.getUTCDay();
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = Array(startPad).fill(null);
  for (let d = 1; d <= days; d++) cells.push(`${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  return { y, m, cells };
}

function viewCalendar() {
  const cursor = app.calMonth || logic.todayISO().slice(0, 7) + "-01";
  const { y, m, cells } = monthMatrix(cursor);
  const head = `${["January","February","March","April","May","June","July","August","September","October","November","December"][m - 1]} ${y}`;
  const today = logic.todayISO();
  const grid = cells
    .map((iso) => {
      if (!iso) return `<span></span>`;
      const items = logic.calendarItems(iso, app.state, DAYS);
      const dots = items
        .filter((item) => item.type !== "shift")
        .slice(0, 3)
        .map((item) => `<i class="dot ${esc(item.type)}"></i>`)
        .join("");
      const shift = items.some((item) => item.type === "shift");
      return `<button type="button" class="cell${iso === today ? " today" : ""}${shift ? " shift" : ""}" data-go="#/calendar/${iso}">${Number(iso.slice(-2))}<span class="dots">${dots}</span></button>`;
    })
    .join("");
  return `<div class="view"><div class="row" style="justify-content:space-between"><button class="text-btn" type="button" data-action="month" data-dir="-1">Back</button><h1>${head}</h1><button class="text-btn" type="button" data-action="month" data-dir="1">Next</button></div>
    <div class="cal">${["S","M","T","W","T","F","S"].map((d) => `<span class="dow">${d}</span>`).join("")}${grid}</div>
    <p class="quiet small">Rose is a date idea, green is a phone-down minute, gold is a celebration or a goal. Shaded days are days Brandon works. A quiet day is not a missed streak.</p>
    <button class="primary full" type="button" data-action="open-add">+ Add</button>
    ${eventForm()}
    <button class="ghost full" type="button" data-action="open-shift">Brandon works</button>
    ${shiftForm()}
    ${shiftList()}
  </div>`;
}

function editingEvent() {
  return (app.state.events || []).find((item) => item.id === app.editingEvent && !item.removed);
}

function eventForm() {
  if (app.composer !== "event") return "";
  const existing = editingEvent();
  const iso = existing?.iso || app.composerDate || logic.todayISO();
  return `<div class="card"><p class="kicker">${existing ? "Edit" : "Add to the calendar"}</p>
    <label>Title<input id="event-title" type="text" autocomplete="off" value="${esc(existing?.title || "")}"></label>
    <label>Date<input id="event-date" type="date" value="${esc(iso)}"></label>
    <label>Time, if you want<input id="event-time" type="time" value="${esc(existing?.time || "")}"></label>
    <label>Note, if you want<textarea id="event-note">${esc(existing?.note || "")}</textarea></label>
    <p id="form-error" class="form-error" role="alert"></p>
    <div class="composer-actions">
      <button class="primary full" type="button" data-action="save-event">Save</button>
      <button class="text-btn" type="button" data-action="cancel-composer">Not now</button>
    </div>
  </div>`;
}

function shiftForm() {
  if (app.composer !== "shift") return "";
  const draft = app.shiftDraft || { weekdays: [], start: "", end: "", from: logic.DAY_SHIFT_FROM, until: "" };
  const days = logic.WEEKDAYS.map((name, i) => {
    const on = (draft.weekdays || []).map(Number).includes(i);
    return `<button type="button" class="chip" data-action="shift-day" data-dow="${i}" aria-pressed="${on ? "true" : "false"}">${on ? "✓ " : ""}${name}</button>`;
  }).join("");
  return `<div class="card"><p class="kicker">Brandon works</p>
    <p class="quiet">From December 4, the old weekend nights are not assumed. Pick the days and the hours. You can change or end this anytime.</p>
    <div class="chips">${days}</div>
    <label>Starts<input id="shift-start" type="time" value="${esc(draft.start || "")}"></label>
    <label>Ends<input id="shift-end" type="time" value="${esc(draft.end || "")}"></label>
    <label>From<input id="shift-from" type="date" value="${esc(draft.from || logic.DAY_SHIFT_FROM)}"></label>
    <label>Until, if it ends<input id="shift-until" type="date" value="${esc(draft.until || "")}"></label>
    <p id="form-error" class="form-error" role="alert"></p>
    <div class="composer-actions">
      <button class="primary full" type="button" data-action="save-shift">Save work days</button>
      <button class="text-btn" type="button" data-action="cancel-composer">Not now</button>
    </div>
  </div>`;
}

function shiftList() {
  const rows = (app.state.schedule.shifts || []).filter((s) => !s.removed).map((shift) => {
    const names = (shift.weekdays || []).map((d) => logic.WEEKDAYS[d]).join(", ");
    const ended = shift.until ? ` until ${shift.until}` : "";
    return `<article class="card"><h2>Brandon works</h2><p>${esc(names)} · ${esc(shift.start || "")}–${esc(shift.end || "")}</p><p class="quiet">From ${esc(shift.from || "")}${esc(ended)}</p>
      <button class="ghost" type="button" data-action="edit-shift" data-id="${shift.id}">Edit</button>
      <button class="text-btn" type="button" data-action="end-shift" data-id="${shift.id}">End</button></article>`;
  }).join("");
  return rows;
}

function viewCalDay(iso) {
  const items = logic.calendarItems(iso, app.state, DAYS);
  const photos = (app.state.photos || []).filter((p) => p.on === iso || items.some((i) => i.type === "photo" && i.id === p.id));
  const list = items
    .map((item) => {
      const own = !item.by || item.by === profile();
      const del = own && (item.type === "event" || item.type === "goal") ? ownDelete(item.type === "goal" ? "goal" : "event", { id: item.id }) : "";
      return `<article class="card"><p class="kicker">${esc(item.type)}</p><h2>${esc(item.title)}</h2>${item.type === "event" ? `<button class="ghost" type="button" data-action="edit-event" data-id="${item.id}">Edit</button>` : ""}${del}<p>${esc(item.detail || "")}</p></article>`;
    })
    .join("");
  const shots = photos
    .map((p) => `<figure class="shot">${app.photoUrls[p.id] ? `<img alt="" src="${app.photoUrls[p.id]}">` : ""}<p>${esc(p.caption || "Photo")}</p></figure>`)
    .join("");
  return `<div class="view"><button class="text-btn" type="button" data-go="#/calendar">Calendar</button><h1>${esc(iso)}</h1>${list || `<p class="quiet">A quiet day. Nothing was owed.</p>`}<div class="album">${shots}</div>
    <button class="primary full" type="button" data-action="open-add" data-date="${iso}">+ Add</button>
    ${app.composer === "event" ? eventForm() : ""}
    <button class="soft" type="button" data-action="add-photo" data-on="${iso}">Add a photo to this day</button></div>`;
}

function viewAlbum() {
  const photos = [...(app.state.photos || [])].reverse();
  const shots = photos
    .map(
      (p) =>
        `<button class="shot" type="button" data-go="#/calendar/${p.on || logic.todayISO()}"><img alt="" src="${app.photoUrls[p.id] || ""}"><p>${esc(p.caption || "Untitled")}</p></button>`
    )
    .join("");
  return `<div class="view"><h1>Album</h1><p class="quiet">Pictures from dates, milestones, and ordinary days. They are shrunk on this phone, then encrypted before they ever leave it.</p>
    <button class="primary" type="button" data-action="add-photo">Add a picture</button>
    <div class="album">${shots || `<p class="quiet">No pictures yet.</p>`}</div></div>`;
}

function viewPresence() {
  const today = logic.todayISO();
  const challenge = challengeFor(today);
  const ideas = reconnectFor(today, 3);
  const done = app.state.presence?.[today];
  return `<div class="view"><h1>Be present</h1><p class="lede">${esc(BE_INTRO)}</p>
    ${presenceCard(false)}
    <h2>If you have one minute</h2>
    ${ideas.map((idea) => `<article class="card"><h3>${esc(idea.title)}</h3><p>${esc(idea.detail)}</p></article>`).join("")}
    <p class="quiet">One is enough. ${done ? "You already marked today." : "You can mark it here. It does not hold up a step."}</p></div>`;
}

function presenceCard() {
  const today = logic.todayISO();
  const challenge = challengeFor(today);
  const done = app.state.presence?.[today];
  return `<div class="card"><p class="kicker">On your own</p><h2>${esc(challenge.title)}</h2><p>${esc(challenge.detail)}</p>
    ${done ? `<p class="pill sage">Marked</p>` : `<button class="primary" type="button" data-action="present" data-id="${challenge.id}" data-title="${esc(challenge.title)}">I did this</button>`}
  </div>`;
}

function goalsLink() {
  return `<button class="text-btn" type="button" data-go="#/goals">Goals</button>`;
}

function prettyDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

function viewGoals() {
  const open = (app.state.goals || []).filter((g) => !g.removed && !g.done);
  const done = (app.state.goals || []).filter((g) => !g.removed && g.done);
  const cards = open.map((goal) => goalCard(goal)).join("");
  const finished = done.map((goal) => `<article class="card"><h2>${esc(goal.title)}</h2><p class="quiet">Done${goal.doneBy ? ` · ${esc(cap(goal.doneBy))}` : ""}</p>${goal.by === profile() ? ownDelete("goal", { id: goal.id }) : ""}</article>`).join("");
  return `<div class="view"><h1>Goals</h1>
    <p class="quiet">Either of you can add one. A date goes on the calendar only after you both agree.</p>
    <button class="primary full" type="button" data-action="open-goal">+ Add</button>
    ${goalForm()}
    ${cards || `<p class="quiet">No goals yet.</p>`}
    ${finished ? `<h2>Done</h2>${finished}` : ""}
  </div>`;
}

function goalForm() {
  if (app.composer !== "goal") return "";
  return `<div class="card">
    <label>Title<input id="goal-title" type="text" autocomplete="off"></label>
    <label>Note, if you want<textarea id="goal-note"></textarea></label>
    <p id="form-error" class="form-error" role="alert"></p>
    <div class="composer-actions">
      <button class="primary full" type="button" data-action="save-goal">Save</button>
      <button class="text-btn" type="button" data-action="cancel-composer">Not now</button>
    </div>
  </div>`;
}

function goalCard(goal) {
  const who = cap(goal.by || "brandon");
  const agreed = logic.goalOn(goal);
  const proposal = goal.proposal;
  const mine = proposal?.by === profile();
  const passed = proposal && (goal.passed?.[profile()] || 0) >= (proposal.at || 0);
  let ask = "";
  if (agreed) {
    ask = `<p>On the calendar, ${esc(prettyDate(agreed))}.</p><button class="text-btn" type="button" data-action="open-counter" data-id="${goal.id}">Pick another date</button>`;
  } else if (proposal?.iso && !passed) {
    ask = `<p>${esc(cap(proposal.by))} suggested ${esc(prettyDate(proposal.iso))}.</p>
      ${mine ? `<p class="quiet">Waiting on ${esc(otherName())}.</p>` : `<button class="primary" type="button" data-action="agree-goal" data-id="${goal.id}">Agree</button>
      <button class="ghost" type="button" data-action="open-counter" data-id="${goal.id}">Pick another date</button>
      <button class="text-btn" type="button" data-action="not-yet" data-id="${goal.id}">Not yet</button>`}`;
  } else if (proposal?.iso && passed) {
    ask = `<p class="quiet">${esc(cap(proposal.by))} suggested ${esc(prettyDate(proposal.iso))}. Not yet.</p>`;
  }
  const showSuggest = !agreed && (passed || !proposal?.iso || mine);
  const counter = app.composer === "counter" && app.composerFor === goal.id
    ? `<label>Date<input id="goal-date" type="date" value="${esc(proposal?.iso || logic.todayISO())}"></label><p id="form-error" class="form-error" role="alert"></p><div class="composer-actions"><button class="primary" type="button" data-action="save-proposal" data-id="${goal.id}">Suggest this date</button></div>`
    : showSuggest ? `<button class="text-btn" type="button" data-action="open-counter" data-id="${goal.id}">Suggest a date</button>` : "";
  return `<article class="card"><h2>${esc(goal.title)}</h2>${goal.note ? `<p>${esc(goal.note)}</p>` : ""}<p class="quiet">Added by ${esc(who)}</p>${ask}${counter}
    <button class="ghost" type="button" data-action="done-goal" data-id="${goal.id}">Mark done</button>${goal.by === profile() ? ownDelete("goal", { id: goal.id }) : ""}</article>`;
}

function viewSkipped() {
  const list = logic.skippedDays(app.state, DAYS);
  const rows = list
    .map((d) => {
      const rec = (app.state.skips || []).find((x) => x.id === d.id) || {};
      const who = rec.by === "brandon" ? "Brandon" : rec.by === "tabby" ? "Tabby" : "One of you";
      return `<article class="card" data-skipped="${esc(d.id)}"><p><strong>${esc(d.title)}</strong></p><p class="quiet small">Skipped by ${who} · ${esc(whenLabel(rec.updatedAt || rec.at))}</p><button class="primary full" type="button" data-go="#/path/${esc(d.id)}">Open this step</button><button class="ghost full" type="button" data-action="unskip-step" data-day="${esc(d.id)}">Put it back in order</button></article>`;
    })
    .join("");
  return `<div class="view"><h1>Skipped steps</h1><p class="lede">Skipping is fine. A skipped step never counts as missed, and it never holds up the next step for either of you.</p>${rows || `<p class="quiet">Nothing is skipped right now.</p>`}<button class="text-btn" type="button" data-go="#/today">Back to today</button></div>`;
}

async function setSkip(day, active) {
  const def = DAYS.find((d) => d.id === day);
  if (!def || def.kind === "date") return;
  const now = Date.now();
  const prev = (app.state.skips || []).find((x) => x.id === day);
  const entry = { id: day, by: profile(), at: prev?.at || now, updatedAt: Math.max(now, (prev?.updatedAt || 0) + 1), active };
  app.state.skips = [...(app.state.skips || []).filter((x) => x.id !== day), entry];
  app.banner = active
    ? `Skipped for now. “${def.title}” is saved under Skipped, so you can come back to it any time.`
    : `Put back in order. “${def.title}” is next again.`;
  if (active) app.lastSaved = null;
  markEdit();
  if (active) go("#/today");
  await saveAndSync();
}

function viewMore() {
  const items = [
    ["skipped", "Skipped steps"],
    ["goals", "Goals"],
    ["calendar", "Calendar"],
    ["album", "Photos"],
    ["presence", "Be present"],
    ["timeline", "Our story"],
    ["projects", "Money and projects"],
    ["keepsake", "Keepsake"],
    ["just", "Just Us"],
    ["about", "About"],
    ["settings", "Settings"],
  ];
  return `<div class="view"><h1>More</h1>
    <button class="list-btn" type="button" data-go="#/recover"><strong>Recover lost words</strong><br><small>Everything you have written on this phone</small></button>
    <button class="list-btn" type="button" data-action="open-guide"><strong>How Closer works</strong><br><small>Three short cards</small></button>
    ${items.map(([id, label]) => `<button class="list-btn" type="button" data-go="#/${id}"><strong>${esc(label)}</strong></button>`).join("")}
  </div>`;
}

function labelFor(id) {
  return {
    calendar: "Calendar",
    album: "Photo album",
    presence: "Be present",
    timeline: "Ten-year timeline",
    projects: "Money and projects",
    keepsake: "Keepsake",
    just: "Just Us",
    settings: "Settings",
    about: "About",
    pair: "Pair Tabby’s phone",
  }[id];
}

function viewTimeline() {
  const years = [];
  for (let y = 2018; y <= 2026; y++) years.push(y);
  const body = years
    .map((year) => {
      const events = (app.state.timeline || []).filter((e) => Number(e.year) === year && !e.removed);
      const cards = events.map((e) => `<article class="card"><p class="small">${esc(e.kind)} · ${esc(e.by)}</p><p>${nl(e.text)}</p>${e.by === profile() ? ownDelete("timeline", { id: e.id }) : ""}</article>`).join("");
      return `<section><h2>${year}</h2>${year === 2018 ? `<p class="quiet">Together since April 2018.</p>` : ""}${year === 2020 ? `<p class="quiet">Married November 21, 2020.</p>` : ""}${cards}
        <button class="ghost" type="button" data-action="add-memory" data-year="${year}">Add a memory</button></section>`;
    })
    .join("");
  return `<div class="view"><button class="text-btn" type="button" data-go="#/path">Path</button><h1>Our story</h1>
    <p class="lede">A blended family, ten kids and grandkids between you, and a decade that holds love, strain, and rebuilding. Write only what you want remembered. This is not a record of charges.</p>${body}</div>`;
}

function viewProjects() {
  const lanes = ["now", "next", "someday"];
  const list = (lane) =>
    (app.state.projects || [])
      .filter((p) => p.lane === lane && !p.removed)
      .map((p) => `<article class="card"><strong>${esc(p.title)}</strong><p>${esc(p.note || "")}</p>${!p.by || p.by === profile() ? ownDelete("project", { id: p.id }) : ""}</article>`)
      .join("") || `<p class="quiet">Empty, on purpose.</p>`;
  return `<div class="view"><h1>One project at a time</h1>
    <p class="lede">The limit is how you protect the family and still leave room for what matters. It is not “you can’t do anything.” Next and Someday stay alive.</p>
    <div class="card"><label>Pause and talk before we pass<textarea data-save="budget">${esc(app.state.budget?.limit || "")}</textarea></label></div>
    ${lanes.map((lane) => `<h2>${lane}</h2>${list(lane)}`).join("")}
    <button class="primary" type="button" data-action="add-project">Add a project</button></div>`;
}

function viewKeepsake() {
  const c = app.state.closure || {};
  const lines = (app.state.affirmations || []).filter((a) => a.saved && a.text);
  return `<div class="view"><h1>Keepsake</h1>
    <article class="card"><h2>What was said</h2><p>${nl(c.said || "This fills in as you close the chapter.")}</p>${profile() === "tabby" && String(c.said || "").trim() ? ownDelete("closure", { field: "said" }) : ""}</article>
    <article class="card"><h2>Released, and not yet</h2><p>${nl(c.released || "")}</p>${profile() === "tabby" && String(c.released || "").trim() ? ownDelete("closure", { field: "released" }) : ""}</article>
    <article class="card"><h2>What Brandon is putting down</h2><p>${nl(c.brandonHeard || "")}</p>${profile() === "brandon" && String(c.brandonHeard || "").trim() ? ownDelete("closure", { field: "brandonHeard" }) : ""}</article>
    <article class="card"><h2>Saved words</h2>${lines.map((a) => `<p>${nl(a.text)}</p>`).join("") || `<p class="quiet">None saved yet.</p>`}</article>
    ${c.tabbyClosed && c.brandonClosed ? `<p class="pill sage">You both marked this chapter closed</p>` : `<p class="quiet">Each of you marks this on your own phone, whenever you are ready.</p>`}
  </div>`;
}

function viewJust() {
  if (!app.justOpen) {
    return `<div class="view rest"><p class="kicker">Optional</p><h1>Just Us</h1><p class="lede">${esc(JUST_INTRO)}</p><button class="primary" type="button" data-action="open-just">Enter, only if you want to</button><button class="text-btn" type="button" data-go="#/dates">Not now</button></div>`;
  }
  const ideas = justIdeas(app.state.justUs?.ideas).map((idea) => `<article class="card"><h2>${esc(idea.title)}</h2><p>${esc(idea.summary)}</p></article>`).join("");
  const list = JUST_LIST.map((item) => {
    const raw = app.state.justUs?.lists?.[item.id]?.[profile()];
    const mine = typeof raw === "string" ? raw : raw?.value || "";
    return `<div class="card"><p>${esc(item.label)}</p><div class="chips">${["yes", "no", "maybe"]
      .map((v) => `<button type="button" class="chip" data-action="ynm" data-id="${item.id}" data-value="${v}">${mine === v ? "✓ " : ""}${v}</button>`)
      .join("")}</div></div>`;
  }).join("");
  return `<div class="view"><button class="text-btn" type="button" data-action="close-just">Leave this room</button><h1>Just Us</h1><p class="quiet">Nothing here is on the calendar unless you add it yourself. No is a complete answer.</p>${ideas}<h2>Yes, no, maybe</h2>${list}
    ${JUST_PROMPTS.map((p) => `<article class="card"><h3>${esc(p.title)}</h3></article>`).join("")}</div>`;
}

function viewSettings() {
  const nights = app.state.schedule.workNights || {};
  const toggles = logic.WEEKDAYS.map(
    (name, i) =>
      `<label class="check"><input type="checkbox" data-action="work-night" data-dow="${i}" ${nights[i] ? "checked" : ""}> <span>${name} night</span></label>`
  ).join("");
  return `<div class="view"><h1>Settings</h1><p class="quiet">Version ${APP_VERSION}. Your words send on their own when you have signal.</p><button class="ghost full" type="button" data-action="check-update">Check for update</button>
    <div class="card" id="sync-key-card"><p class="kicker">Sync key</p>
      <p>Paste a new GitHub token here. Your answers and passphrase stay on this phone.</p>
      <label>Sync key<input id="sync-key" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="github_pat_…"></label>
      <button class="primary full" type="button" data-action="save-sync-key">Save sync key</button>
      ${syncStatusBlock()}
    </div>
    <button class="list-btn" type="button" data-go="#/recover"><strong>Recover lost words</strong><br><small>Everything this phone has saved, with a one-tap restore</small></button>
    <div class="card"><p class="kicker">This phone</p>
      <p data-phone-is>This phone is ${profile() === "brandon" ? "Brandon’s" : "Tabby’s"}.</p>
      <button class="ghost" type="button" data-profile="tabby">I’m Tabby</button>
      <button class="ghost" type="button" data-profile="brandon">I’m Brandon</button>
    </div>
    <div class="card"><p class="kicker">Work nights before December 4</p><p class="quiet">These old weekend nights apply only before December 4. After that, add the real days and hours on the Calendar. Nothing is assumed.</p>${toggles}
      <label>What to call the shift<input id="shift-label" type="text" value="${esc(app.state.schedule.shiftLabel || "")}"></label>
      <button class="soft" type="button" data-action="save-shift-label">Save schedule</button></div>
    <div class="card"><p class="kicker">Passphrase</p>
      <label>Shared passphrase<input id="pass" type="password" autocomplete="off" value="${esc(app.settings.passphrase || "")}"></label>
      <p class="quiet small">Leave this unless you are changing the sentence you share. It does not change when you paste a new sync key.</p>
      <button class="ghost" type="button" data-action="save-passphrase">Save passphrase</button>
      <button class="text-btn" type="button" data-action="clear-secrets">Clear token and passphrase</button>
    </div>
    ${app.settings.authorKey || app.settings.journalKey ? `<div class="card"><p class="kicker">Draft backup code</p><p class="small">Only you should keep this. It opens your unfinished writing on a new phone. It does not let the other person read drafts.</p><p style="word-break:break-all">${esc(app.settings.authorKey || app.settings.journalKey)}</p></div>` : ""}
    <button class="ghost" type="button" data-action="enable-notify">Notify me when it’s my turn</button>
    <button class="list-btn" type="button" data-go="#/pair"><strong>Pair Tabby’s phone</strong></button>
    <button class="list-btn" type="button" data-go="#/about"><strong>About</strong></button>
  </div>`;
}

function viewAbout() {
  return `<div class="view"><h1>About Closer</h1><p class="quiet">Version ${APP_VERSION}</p>
    <p class="lede">A private workbook for Tabby and Brandon Turner. The center is one incident from about ten years ago, told in her words, heard without a defense, and closed only if she is ready.</p>
    <div class="card"><p>This is a companion to a licensed marriage counselor, not a replacement. If things get heated, pause and come back.</p></div>
    <p>You have been together since April 2018 and married since November 21, 2020. The app keeps a permanent record so you never start from zero.</p>
    <p class="quiet small">Scripture quotations are from the ESV® Bible (The Holy Bible, English Standard Version®), © 2001 by Crossway, a publishing ministry of Good News Publishers. Used by permission. All rights reserved.</p>
  </div>`;
}

function viewPair() {
  if (!app.settings.token || !app.settings.passphrase) {
    return `<div class="view"><h1>Pair Tabby’s phone</h1><p>Add the token and passphrase in Settings first. The link keeps those secrets in the hidden part of the address, which a text can carry and a server does not store.</p></div>`;
  }
  return `<div class="view"><h1>Pair Tabby’s phone</h1><p>Text her the link. She can be anywhere. She opens it once.</p>${pairPanel()}</div>`;
}

function pairLink() {
  const url = new URL("./", location.href);
  url.hash = `t=${encodeURIComponent(app.settings.token)}&p=${encodeURIComponent(app.settings.passphrase)}&who=tabby`;
  return url.toString();
}

function allDone() {
  const left = logic.skippedDays(app.state, DAYS).length;
  if (left) {
    return `<div class="view"><h1>Everything else is kept.</h1><p class="lede">${left === 1 ? "One step is" : `${left} steps are`} waiting under Skipped. Open one when you both want to.</p>${skippedLink()}</div>`;
  }
  return `<div class="view"><h1>You kept the whole path.</h1><p class="lede">The record stays. If the feeling comes back, add to the chapter. You do not start over.</p><button class="primary" type="button" data-go="#/keepsake">Open the keepsake</button></div>`;
}

function calmingOverlay() {
  const kind = app.calmKind || "box";
  const c = CALMING[kind];
  return `<div class="sheet"><div class="panel"><p class="kicker">${esc(c.title)}</p><div class="breath-wrap"><div class="breath ${kind === "478" ? "b478" : ""}"></div></div><p>${esc(c.read)}</p><button class="primary full" type="button" data-action="close-calm">I’m ready</button></div></div>`;
}

const SAVE_ACTIONS = new Set(["save-event", "save-shift", "save-goal", "save-proposal"]);

function runAction(action, btn) {
  Promise.resolve()
    .then(() => handle(action, btn))
    .catch((err) => {
      console.error(err);
      showStepReload();
    });
}

function onClick(event) {
  if (app.swallowClick) {
    app.swallowClick = false;
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  const btn = event.target.closest("[data-go],[data-profile],[data-action]");
  if (!btn) return;
  if (btn.dataset.go) {
    go(btn.dataset.go);
    return;
  }
  if (btn.dataset.profile) {
    chooseProfile(btn.dataset.profile);
    return;
  }
  const action = btn.dataset.action;
  if (action) runAction(action, btn);
}

function onInput(event) {
  const el = event.target;
  const words = !!(el?.dataset?.save && WORD_FIELDS.has(el.dataset.save));
  if (app.rendering) {
    if (words) noteTyping(el);
    return;
  }
  try {
    applyInput(el);
  } finally {
    if (words) noteTyping(el);
  }
}

function applyInput(el) {
  if (el.dataset.save === "answer") {
    const rec = dayRec(el.dataset.day);
    if (rec[el.dataset.who]?.finished) return;
    if (rec[el.dataset.who]?.removed) {
      if (!String(el.value || "").trim()) return;
      rec[el.dataset.who] = { text: el.value, updatedAt: Date.now(), finished: false };
      scheduleSave();
      return;
    }
    rec[el.dataset.who] = { ...(rec[el.dataset.who] || {}), text: el.value, updatedAt: Date.now(), finished: false };
    scheduleSave();
  }
  if (el.dataset.save === "part") {
    const rec = dayRec(el.dataset.day);
    rec.parts = rec.parts || {};
    rec.parts[el.dataset.part] = rec.parts[el.dataset.part] || {};
    if (rec.parts[el.dataset.part].tabby?.finished) return;
    const prevPart = rec.parts[el.dataset.part].tabby?.removed ? {} : rec.parts[el.dataset.part].tabby || {};
    rec.parts[el.dataset.part].tabby = {
      ...prevPart,
      text: el.value,
      updatedAt: Date.now(),
      finished: false,
    };
    scheduleSave();
  }
  if (el.dataset.save === "ex") {
    const rec = dayRec(el.dataset.day);
    rec.exercise = rec.exercise || {};
    if (rec.exercise[profile()]?.finished) return;
    const prevSide = rec.exercise[profile()]?.removed ? {} : rec.exercise[profile()] || {};
    rec.exercise[profile()] = { ...prevSide, [el.dataset.field]: el.value, updatedAt: Date.now(), finished: false };
    scheduleSave();
  }
  if (el.dataset.save === "closure") {
    const before = logic.currentIndex(app.state, DAYS);
    app.state.closure[el.dataset.field] = el.value;
    app.state.closure[`${el.dataset.field}At`] = Date.now();
    markEdit();
    scheduleSave();
    if (logic.currentIndex(app.state, DAYS) !== before) render();
  }
  if (el.dataset.save === "setup-token") app.settings.token = el.value.trim();
  if (el.dataset.save === "setup-pass") app.settings.passphrase = el.value;
  if (el.dataset.save === "journal-live") {
    if (!el.value && !el.dataset.id) return;
    const entry = ensureJournalDraft(el.dataset.id);
    if (entry.finished) return;
    el.dataset.id = entry.id;
    entry.text = el.value;
    entry.updatedAt = Date.now();
    entry.finished = false;
    scheduleSave();
  }
  if (el.dataset.save === "journal-share") {
    const id = el.dataset.id || document.querySelector("textarea[data-save='journal-live']")?.dataset.id;
    const entry = ensureJournalDraft(id);
    entry.share = el.checked;
    entry.updatedAt = Date.now();
    scheduleSave();
  }
  if (el.dataset.save === "journal-ack") {
    const entry = app.state.journal.find((item) => item.id === el.dataset.id);
    if (entry && !entry.removed && !entry.ack?.finished) {
      const prevAck = entry.ack?.removed ? {} : entry.ack || {};
      entry.ack = { ...prevAck, text: el.value, finished: false, by: "brandon", updatedAt: Date.now() };
      entry.updatedAt = Date.now();
      scheduleSave();
    }
  }
  if (el.dataset.save === "ask-live") {
    const held = (app.state.questions || []).find((item) => item.id === el.dataset.id);
    // A question already finished (or deleted) is never turned back into a draft by a late change event.
    if (held && (held.finished || held.removed) && String(el.value || "").trim() === String(held.text || "").trim()) return;
    if (!el.value && !el.dataset.id) return;
    const q = ensureAskDraft(held && (held.finished || held.removed) ? "" : el.dataset.id);
    el.dataset.id = q.id;
    q.text = el.value;
    q.updatedAt = Date.now();
    q.finished = false;
    q.status = "draft";
    scheduleSave();
  }
  if (el.dataset.save === "ask-incident") {
    const held = (app.state.questions || []).find((item) => item.id === el.dataset.id);
    if (held && (held.finished || held.removed)) return;
    const q = ensureAskDraft(el.dataset.id);
    q.aboutIncident = el.checked;
    q.updatedAt = Date.now();
    scheduleSave();
  }
  if (el.dataset.save === "reply-live") {
    const q = (app.state.questions || []).find((item) => item.id === el.dataset.id);
    const held = q?.thread?.find((item) => item.id === el.dataset.mid);
    if (held && held.finished && String(el.value || "").trim() === String(held.text || "").trim()) return;
    if (!el.value && !el.dataset.mid) return;
    const msg = ensureReplyDraft(el.dataset.id, el.dataset.mid);
    el.dataset.mid = msg.id;
    msg.text = el.value;
    msg.updatedAt = Date.now();
    msg.finished = false;
    scheduleSave();
  }
  if (el.dataset.save === "budget") {
    app.state.budget.limit = el.value;
    app.state.budget.updatedAt = Date.now();
    app.state.budget.updatedBy = profile();
    scheduleSave();
  }
}

async function chooseProfile(name) {
  app.settings.profile = name;
  if (!app.settings.authorKey && !app.settings.journalKey) {
    const key = await crypto.generateJournalKey();
    app.settings.authorKey = key;
    app.settings.journalKey = key;
  } else if (!app.settings.authorKey) {
    app.settings.authorKey = app.settings.journalKey;
  }
  db.saveSettings(app.settings);
  if (!app.state.schedule.startISO) {
    app.state.schedule.startISO = logic.todayISO();
    app.state.schedule.updatedAt = Date.now();
    await db.saveState(app.state);
  }
  go("#/today");
  render();
}

function handle(action, btn) {
  const day = btn.dataset.day;
  if (action === "skip-step") runFinish(setSkip(btn.dataset.day, true));
  if (action === "unskip-step") runFinish(setSkip(btn.dataset.day, false));
  if (action === "pause") {
    const rec = dayRec(day);
    rec.paused = true;
    rec.pausedAt = Date.now();
    rec.pausedBy = profile();
    scheduleSave();
    render();
  }
  if (action === "resume") {
    const rec = dayRec(day);
    rec.paused = false;
    rec.pausedAt = Date.now();
    scheduleSave();
    render();
  }
  if (action === "finish") runFinish(finishAnswer(day, btn.dataset.who));
  if (action === "finish-part") runFinish(finishPart(day, btn.dataset.part));
  if (action === "starter") {
    const rec = dayRec(day);
    const who = btn.dataset.who;
    const prev = rec[who]?.text || "";
    rec[who] = { ...(rec[who] || {}), text: `${prev}${prev ? " " : ""}${btn.textContent}`, updatedAt: Date.now(), finished: false };
    scheduleSave();
    render();
  }
  if (action === "ack") {
    const rec = dayRec(day);
    rec.ack = rec.ack || {};
    rec.ack[profile()] = { at: Date.now() };
    markEdit();
    maybeComplete(day);
    scheduleSave();
    render();
  }
  if (action === "rule") {
    const key = `${day}:${btn.dataset.rule}`;
    const now = Date.now();
    if (app.ruleTap?.key === key && now - app.ruleTap.at < 500) return;
    app.ruleTap = { key, at: now };
    const rec = dayRec(day);
    rec.accepts = rec.accepts || {};
    rec.accepts[profile()] = rec.accepts[profile()] || {};
    const on = !logic.ruleOn(rec.accepts[profile()][btn.dataset.rule]);
    rec.accepts[profile()][btn.dataset.rule] = { on, updatedAt: now };
    markEdit();
    maybeComplete(day);
    scheduleSave();
    render();
  }
  if (action === "finish-ex") runFinish(finishExercise(day));
  if (action === "rate") {
    const rec = dayRec(day);
    rec.exercise.ratings = rec.exercise.ratings || {};
    const now = Date.now();
    rec.exercise.ratings[profile()] = {
      ...(rec.exercise.ratings[profile()] || {}),
      [btn.dataset.field]: btn.dataset.value,
      [`${btn.dataset.field}At`]: now,
      updatedAt: now,
    };
    markEdit();
    maybeComplete(day);
    scheduleSave();
    render();
  }
  if (action === "leave") go("#/presence");
  if (action === "continue") {
    const rest = restDay();
    app.settings.continueAfterId = btn.dataset.day || rest?.id || "";
    app.settings.continueAfterDay = logic.todayISO();
    db.saveSettings(app.settings);
    render();
  }
  if (action === "calm") {
    app.calmKind = btn.dataset.kind;
    app.calming = true;
    render();
  }
  if (action === "close-calm") {
    app.calming = false;
    render();
  }
  if (action === "present") markPresent(btn.dataset.id, btn.dataset.title);
  if (action === "close-q") {
    const q = app.state.questions.find((item) => item.id === btn.dataset.id);
    if (q) q.status = "closed";
    scheduleSave();
    render();
  }
  if (action === "ask-delete") askDelete(btn);
  if (action === "confirm-delete") runFinish(confirmDelete());
  if (action === "finish-journal") runFinish(finishJournal(btn.dataset.id, btn.dataset.source === "list"));
  if (action === "ask-share") askShareJournal(btn.dataset.id);
  if (action === "confirm-share") runFinish(shareJournal(btn.dataset.id));
  if (action === "ask-unshare") askUnshareJournal(btn.dataset.id);
  if (action === "confirm-unshare") runFinish(unshareJournal(btn.dataset.id));
  if (action === "finish-ack") runFinish(finishAck(btn.dataset.id));
  if (action === "finish-ask") runFinish(finishAsk(btn.dataset.id, btn.dataset.source === "list"));
  if (action === "restore-words") restoreWords(btn.dataset.seq);
  if (action === "copy-words") copyWords(btn.dataset.seq);
  if (action === "finish-reply") runFinish(finishReply(btn.dataset.id, btn.dataset.mid));
  if (action === "save-setup") {
    rememberSetupFields();
    db.saveSettings(app.settings);
    if (app.settings.token && app.settings.passphrase) testAndSync();
    else render();
  }
  if (action === "test-connection") {
    rememberSetupFields();
    db.saveSettings(app.settings);
    testAndSync();
  }
  if (action === "finish-setup") {
    rememberSetupFields();
    app.settings.setupDone = true;
    db.saveSettings(app.settings);
    go("#/today");
    if (app.settings.token && app.settings.passphrase) testAndSync();
    else render();
  }
  if (action === "skip-setup") {
    app.settings.skipSync = true;
    app.settings.setupDone = true;
    db.saveSettings(app.settings);
    go("#/today");
    render();
  }
  if (action === "paste-link") {
    const raw = document.getElementById("setup-link")?.value || "";
    if (!applySetupLink(raw)) app.banner = "That link did not include a token and passphrase.";
    render();
  }
  if (action === "share-setup") shareSetup();
  if (action === "enable-notify") enableNotify();
  if (action === "plan-date" || action === "plan-next") planDate(btn);
  if (action === "add-photo") addPhoto(btn.dataset.on || logic.todayISO());
  if (action === "month") shiftMonth(Number(btn.dataset.dir));
  if (action === "open-add") {
    app.editingEvent = "";
    app.composer = "event";
    app.composerDate = btn.dataset.date || logic.todayISO();
    render();
  }
  if (action === "cancel-composer") {
    app.composer = "";
    app.composerFor = "";
    render();
  }
  if (action === "save-event") saveEvent();
  if (action === "edit-event") editEvent(btn.dataset.id);
  if (action === "delete-event") askDelete(btn);
  if (action === "open-shift") {
    app.composer = "shift";
    app.shiftDraft = { weekdays: [], start: "", end: "", from: logic.DAY_SHIFT_FROM, until: "", id: "" };
    render();
  }
  if (action === "shift-day") toggleShiftDay(Number(btn.dataset.dow));
  if (action === "save-shift") saveShift();
  if (action === "edit-shift") editShift(btn.dataset.id);
  if (action === "end-shift") endShift(btn.dataset.id);
  if (action === "open-goal") {
    app.composer = "goal";
    render();
  }
  if (action === "save-goal") saveGoal();
  if (action === "open-counter") {
    app.composer = "counter";
    app.composerFor = btn.dataset.id;
    render();
  }
  if (action === "save-proposal") proposeGoal(btn.dataset.id);
  if (action === "agree-goal") agreeGoal(btn.dataset.id);
  if (action === "not-yet") notYetGoal(btn.dataset.id);
  if (action === "done-goal") doneGoal(btn.dataset.id);
  if (action === "add-celebration") addCelebration();
  if (action === "add-memory") addMemory(btn.dataset.year);
  if (action === "add-project") addProject();
  if (action === "add-aff") addAffirmation();
  if (action === "ready-aff") {
    // Stamp the change, or an older copy from the other phone wins the merge and "ready" never arrives.
    const readyAt = Date.now();
    for (const a of app.state.affirmations || []) {
      if (a.text?.trim() && !a.removed && !a.ready) {
        a.ready = true;
        a.updatedAt = Math.max(readyAt, (a.updatedAt || 0) + 1);
      }
    }
    markEdit();
    const idx = logic.currentIndex(app.state, DAYS);
    if (DAYS[idx]) maybeComplete(DAYS[idx].id);
    scheduleSave();
    render();
  }
  if (action === "save-aff") {
    const a = app.state.affirmations.find((item) => item.id === btn.dataset.id);
    if (a) {
      a.saved = !a.saved;
      a.savedAt = Date.now();
      a.updatedAt = a.savedAt;
    }
    scheduleSave();
    render();
  }
  if (action === "close-chapter") {
    const key = profile() === "tabby" ? "tabbyClosed" : "brandonClosed";
    app.state.closure[key] = Date.now();
    if (app.state.closure.tabbyClosed && app.state.closure.brandonClosed) {
      app.state.closure.closedAt = logic.todayISO();
      logic.ensureClosureMilestone(app.state);
    }
    const idx = logic.currentIndex(app.state, DAYS);
    if (DAYS[idx]) maybeComplete(DAYS[idx].id);
    scheduleSave();
    render();
  }
  if (action === "open-just") {
    app.justOpen = true;
    render();
  }
  if (action === "close-just") {
    app.justOpen = false;
    go("#/dates");
  }
  if (action === "ynm") {
    app.state.justUs.lists[btn.dataset.id] = app.state.justUs.lists[btn.dataset.id] || {};
    app.state.justUs.lists[btn.dataset.id][profile()] = { value: btn.dataset.value, updatedAt: Date.now() };
    markEdit();
    scheduleSave();
    render();
  }
  if (action === "work-night") {
    const now = Date.now();
    app.state.schedule.workNights[btn.dataset.dow] = btn.checked;
    app.state.schedule.workTouched = app.state.schedule.workTouched || {};
    app.state.schedule.workTouched[btn.dataset.dow] = now;
    app.state.schedule.updatedAt = now;
    markEdit();
    scheduleSave();
  }
  if (action === "save-shift-label") {
    app.state.schedule.shiftLabel = document.getElementById("shift-label")?.value || app.state.schedule.shiftLabel;
    app.state.schedule.updatedAt = Date.now();
    scheduleSave();
    render();
  }
  if (action === "save-secrets") saveSecrets();
  if (action === "save-sync-key") saveSyncKey();
  if (action === "save-passphrase") savePassphrase();
  if (action === "open-sync-key") openSyncKey();
  if (action === "update-now") applyUpdate();
  if (action === "check-update") checkForUpdate({ manual: true, force: true });
  if (action === "clear-secrets") {
    app.settings.token = "";
    app.settings.passphrase = "";
    db.saveSettings(app.settings);
    render();
  }
  if (action === "sync") doSync();
  if (action === "copy-link") navigator.clipboard?.writeText(btn.dataset.link || pairLink());
  if (action === "add-more") {
    app.addingPhase = btn.dataset.phase || "";
    render();
  }
  if (action === "cancel-more") {
    app.addingPhase = "";
    render();
  }
  if (action === "save-more") saveMore(btn.dataset.phase);
  if (action === "guide-next") advanceGuide();
  if (action === "open-guide") {
    app.showGuide = true;
    app.guideStep = 0;
    if ((location.hash || "") !== "#/today") go("#/today");
    else render();
  }
  if (action === "finish-add") runFinish(finishAddition(btn.dataset.phase, btn.dataset.id));
  if (action === "filter-set") {
    app.settingFilter = app.settingFilter === btn.dataset.id ? "" : btn.dataset.id;
    render();
  }
  if (action === "seal") {
    app.sheet = null;
    app.state.phaseSeals[btn.dataset.phase] = { sealedAt: Date.now(), additions: app.state.phaseSeals[btn.dataset.phase]?.additions || [] };
    maybeComplete(day);
    scheduleSave();
    render();
  }
}

function maybeComplete(dayId) {
  const def = DAYS.find((d) => d.id === dayId);
  if (!def) return;
  const rec = dayRec(dayId);
  if (def.sealsPhase && profile() === "tabby" && !app.state.phaseSeals[def.sealsPhase]?.sealedAt && tabbyReadyToSeal(def, rec)) {
    app.sheet = `<div class="sheet"><div class="panel"><h2>I’ve said everything on this for now</h2><p>You can add more later. It will not restart the chapter.</p><button class="primary full" type="button" data-action="seal" data-phase="${def.sealsPhase}" data-day="${dayId}">Yes, that’s everything for now</button><button class="ghost full" type="button" data-action="close-sheet">Not yet</button></div></div>`;
  }
  if (logic.isDayComplete(rec, def, app.state) && !rec.completedAt) rec.completedAt = logic.todayISO();
}

function runFinish(promise) {
  Promise.resolve(promise).catch((err) => {
    app.banner = err?.message || "Mark finished did not complete. Your words are still here. Try again.";
    render();
  });
}

function boxValue(selector) {
  const el = document.querySelector(selector);
  return el ? el.value : null;
}

async function revealOwn(record, parseJson = false) {
  if (!record?.ct || record.text || record.helping || !app.settings.authorKey) return record;
  try {
    return await crypto.unsealRecord(record, app.settings.authorKey, parseJson);
  } catch (err) {
    app.banner = "This draft is locked on this phone. The words in the box will be used if they are still there.";
    return record;
  }
}

function finishedCopy(who) {
  const other = who === "tabby" ? "Brandon" : "Tabby";
  return `Finished. ${other} can read this now.`;
}

async function saveAndSync() {
  const active = document.activeElement;
  if (active && active !== document.body && active.blur) active.blur();
  app.state.updatedAt = Date.now();
  app.sheet = null;
  keepWords("finished");
  try {
    await db.saveState(app.state);
  } catch (err) {
    app.banner = "Could not store this on the phone. Your words are still in the box. Try I’m finished again.";
    render();
    return;
  }
  clearTimeout(app.syncTimer);
  if (app.settings.token && app.settings.passphrase) await doSync();
  else render();
}

async function finishAnswer(day, who) {
  let answer = await revealOwn(dayRec(day)[who], false);
  const rec = dayRec(day);
  const text = logic.textToFinish(answer?.text, boxValue(`textarea[data-save="answer"][data-day="${day}"][data-who="${who}"]`));
  if (!text) {
    app.banner = "There's nothing to finish yet. Write a few words in the box, then tap I’m finished.";
    render();
    return;
  }
  rec[who] = { text, finished: true, finishedAt: Date.now(), updatedAt: Date.now() };
  showSaved(text, "step", location.hash || "#/today");
  maybeComplete(day);
  const def = DAYS.find((d) => d.id === day);
  app.banner = def && logic.isDayComplete(rec, def, app.state) ? "" : finishedCopy(who);
  await saveAndSync();
}

async function finishPart(day, partId) {
  let answer = await revealOwn(dayRec(day).parts?.[partId]?.tabby, false);
  const rec = dayRec(day);
  rec.parts = rec.parts || {};
  rec.parts[partId] = rec.parts[partId] || {};
  const text = logic.textToFinish(answer?.text, boxValue(`textarea[data-save="part"][data-day="${day}"][data-part="${partId}"]`));
  if (!text) {
    app.banner = "There's nothing to finish yet. Write a few words in the box, then tap I’m finished.";
    render();
    return;
  }
  rec.parts[partId].tabby = { text, finished: true, finishedAt: Date.now(), updatedAt: Date.now() };
  showSaved(text, "step", location.hash || "#/today");
  maybeComplete(day);
  app.banner = finishedCopy("tabby");
  await saveAndSync();
}

async function finishExercise(day) {
  const who = profile();
  let side = await revealOwn(dayRec(day).exercise?.[who], true);
  const rec = dayRec(day);
  rec.exercise = rec.exercise || {};
  const helping = logic.textToFinish(side?.helping, boxValue(`textarea[data-save="ex"][data-day="${day}"][data-field="helping"]`));
  const criticism = logic.textToFinish(side?.criticism, boxValue(`textarea[data-save="ex"][data-day="${day}"][data-field="criticism"]`));
  if (!helping || !criticism) {
    app.banner = "Write both versions, the helping one and the criticism one, then tap I’m finished.";
    render();
    return;
  }
  rec.exercise[who] = { helping, criticism, finished: true, finishedAt: Date.now(), updatedAt: Date.now() };
  showSaved(`${helping}\n\n${criticism}`, "step", location.hash || "#/today");
  maybeComplete(day);
  app.banner = "Finished. You can both see these versions now.";
  await saveAndSync();
}

async function finishAddition(phase, id) {
  const findAdd = () => app.state.phaseSeals[phase]?.additions?.find((item) => item.id === id && !item.removed);
  let add = findAdd();
  if (!add) {
    app.banner = "That addition is not on this phone. Try again.";
    render();
    return;
  }
  const opened = await revealOwn(add, true);
  const text = logic.textToFinish(opened?.text, null);
  if (!text) {
    app.banner = "There's nothing to finish yet. Write a few words, then tap I’m finished.";
    render();
    return;
  }
  add = findAdd() || add;
  showSaved(text, "step", location.hash || "#/today");
  Object.assign(add, { text, finished: true, finishedAt: Date.now(), updatedAt: Date.now(), private: false, ct: undefined, iv: undefined });
  app.banner = finishedCopy(add.by || profile());
  await saveAndSync();
}

function markPresent(id, title) {
  const today = logic.todayISO();
  const stamped = Date.now();
  app.state.presence[today] = { id, title, at: stamped, by: profile(), updatedAt: stamped };
  markEdit();
  scheduleSave();
  render();
}

function bindJournalDraft(entry) {
  for (const el of document.querySelectorAll("[data-save='journal-live'], [data-save='journal-share'], [data-action='finish-journal']")) {
    el.dataset.id = entry.id;
  }
}

function ensureJournalDraft(id) {
  let entry = id ? (app.state.journal || []).find((item) => item.id === id && !item.removed) : null;
  if (!entry) {
    entry = (app.state.journal || []).find((item) => (item.by || "tabby") === profile() && !item.finished && !item.removed);
  }
  if (!entry) {
    entry = { id: logic.newId("j"), by: profile(), text: "", share: false, visibility: "private", finished: false, at: Date.now(), updatedAt: Date.now() };
    app.state.journal.push(entry);
  }
  bindJournalDraft(entry);
  return entry;
}

function ensureAskDraft(id) {
  let q = id ? (app.state.questions || []).find((item) => item.id === id && !item.removed && !item.finished) : null;
  if (!q) {
    q = { id: logic.newId("q"), author: "tabby", text: "", aboutIncident: false, status: "draft", finished: false, at: Date.now(), updatedAt: Date.now(), thread: [] };
    app.state.questions.push(q);
  }
  return q;
}

function msgAuthor(m) {
  return m?.author || (m?.role === "answer" ? "brandon" : "tabby");
}

function ensureReplyDraft(qid, mid) {
  const q = app.state.questions.find((item) => item.id === qid);
  if (!q) return { id: mid || logic.newId("m"), text: "" };
  q.thread = q.thread || [];
  // Only an open draft of mine. A deleted message (tombstone) is never reused:
  // words typed into one were hidden and then wiped by the next sync (v14 bug).
  let msg = mid ? q.thread.find((item) => item.id === mid && !item.finished && !item.removed && msgAuthor(item) === profile()) : null;
  if (!msg) {
    msg = {
      id: logic.newId("m"),
      author: profile(),
      role: profile() === "brandon" ? "answer" : "followup",
      text: "",
      finished: false,
      at: Date.now(),
      updatedAt: Date.now(),
    };
    q.thread.push(msg);
  }
  return msg;
}

async function finishJournal(id, fromList = false) {
  const findEntry = () =>
    (id ? (app.state.journal || []).find((item) => item.id === id && !item.removed) : null) ||
    (!id ? (app.state.journal || []).find((item) => (item.by || "tabby") === profile() && !item.finished && !item.removed) : null);
  let entry = findEntry();
  if (!entry) {
    app.banner = "There's nothing to finish yet. Write a few words, then tap I’m finished.";
    render();
    return;
  }
  const opened = await revealOwn(entry, true);
  entry = findEntry() || entry;
  const box = document.querySelector('textarea[data-save="journal-live"]');
  const domText = !fromList && box && (box.dataset.id === entry.id || !box.dataset.id) ? box.value : null;
  const text = logic.textToFinish(opened?.text, domText);
  if (!text) {
    app.banner = "There's nothing to finish yet. Write a few words, then tap I’m finished.";
    render();
    return;
  }
  const shareBox = document.querySelector('input[data-save="journal-share"]');
  const share = !fromList && shareBox && (shareBox.dataset.id === entry.id || !shareBox.dataset.id) ? shareBox.checked : !!entry.share;
  Object.assign(entry, {
    text,
    share,
    finished: true,
    finishedAt: Date.now(),
    updatedAt: Date.now(),
    visibility: share ? "shared" : "private",
    private: false,
    ct: undefined,
    iv: undefined,
  });
  app.banner = share
    ? navigator.onLine
      ? `Finished. ${profile() === "brandon" ? "Tabby" : "Brandon"} can read this after it sends.`
      : "Finished. Saved on this phone. Not sent yet."
    : `Finished. This one stays private. ${profile() === "brandon" ? "She" : "He"} cannot see it.`;
  showSaved(text, share ? "journal-shared" : "journal-private", "#/journal");
  markEdit();
  await saveAndSync();
}

function askShareJournal(id) {
  const other = otherName();
  app.sheet = `<div class="sheet"><div class="panel"><h2>Share with ${esc(other)}</h2><p>${esc(other)} will be able to read this after it sends.</p><button class="primary full" type="button" data-action="confirm-share" data-id="${esc(id)}">Share with ${esc(other)}</button><button class="ghost full" type="button" data-action="close-sheet">Keep it private</button></div></div>`;
  render();
}

function askUnshareJournal(id) {
  const other = otherName();
  const they = profile() === "brandon" ? "she" : "he";
  app.sheet = `<div class="sheet"><div class="panel"><h2>Make this private</h2><p>${esc(other)} may already have read it. Making it private now cannot take that back. It will be hidden from ${they} after the next sync.</p><button class="primary full" type="button" data-action="confirm-unshare" data-id="${esc(id)}">Make private</button><button class="ghost full" type="button" data-action="close-sheet">Keep it shared</button></div></div>`;
  render();
}

async function setJournalVisibility(id, share) {
  const findEntry = () => (app.state.journal || []).find((item) => item.id === id && !item.removed);
  let entry = findEntry();
  if (!entry || !owns(entry, "tabby")) {
    app.banner = share ? "You can share only your own entry." : "You can make only your own entry private.";
    render();
    return;
  }
  if (!entry.finished) {
    app.banner = "Finish this one first, then you can share it.";
    render();
    return;
  }
  const opened = await revealOwn(entry, true);
  entry = findEntry() || entry;
  const text = String(opened?.text || entry.text || "").trim();
  if (!text) {
    app.banner = "This entry is locked on this phone, so it cannot be shared from here.";
    render();
    return;
  }
  const other = otherName();
  Object.assign(entry, {
    text,
    share,
    finished: true,
    visibility: share ? "shared" : "private",
    private: false,
    ct: undefined,
    iv: undefined,
    updatedAt: Date.now(),
  });
  if (share) {
    app.banner = navigator.onLine
      ? `Shared. ${other} can read this after it sends.`
      : `Shared. Saved on this phone. ${other} will see it when it sends.`;
    showSaved(text, "journal-shared", "#/journal");
  } else {
    app.banner = `This is private again. ${other} will not see it after the next sync. If ${profile() === "brandon" ? "she" : "he"} already read it, that cannot be taken back.`;
  }
  markEdit();
  await saveAndSync();
}

async function shareJournal(id) {
  return setJournalVisibility(id, true);
}

async function unshareJournal(id) {
  return setJournalVisibility(id, false);
}

async function finishAck(id) {
  const findEntry = () => app.state.journal.find((item) => item.id === id && !item.removed);
  let entry = findEntry();
  if (!entry) {
    app.banner = "That journal entry is not on this phone.";
    render();
    return;
  }
  const openedAck = await revealOwn(entry.ack, true);
  entry = findEntry() || entry;
  const text = logic.textToFinish(openedAck?.text, boxValue(`textarea[data-save="journal-ack"][data-id="${id}"]`));
  if (!text) {
    app.banner = "Write the acknowledgment, then tap I’m finished.";
    render();
    return;
  }
  entry.ack = { text, finished: true, finishedAt: Date.now(), updatedAt: Date.now(), by: "brandon" };
  entry.updatedAt = Date.now();
  showSaved(text, "ack", "#/journal");
  app.banner = navigator.onLine ? "Finished. Tabby can read this after it sends." : "Finished. Saved on this phone. Not sent yet.";
  markEdit();
  await saveAndSync();
}

async function finishAsk(id, fromList = false) {
  const findQ = () =>
    (id ? (app.state.questions || []).find((item) => item.id === id && !item.removed) : null) ||
    (!id ? (app.state.questions || []).find((item) => !item.finished && !item.removed && (item.author || "tabby") === profile()) : null);
  let q = findQ();
  if (!q) {
    app.banner = "There's nothing to finish yet. Write the question, then tap I’m finished.";
    render();
    return;
  }
  const opened = await revealOwn(q, true);
  q = findQ() || q;
  const askBox = document.querySelector('textarea[data-save="ask-live"]');
  const domText = !fromList && askBox && (askBox.dataset.id === q.id || !askBox.dataset.id) ? askBox.value : null;
  const text = logic.textToFinish(opened?.text, domText);
  if (!text) {
    app.banner = "There's nothing to finish yet. Write the question, then tap I’m finished.";
    render();
    return;
  }
  const aboutBox = document.querySelector('input[data-save="ask-incident"]');
  const about = !fromList && aboutBox && (aboutBox.dataset.id === q.id || !aboutBox.dataset.id) ? aboutBox.checked : !!q.aboutIncident;
  Object.assign(q, { text, aboutIncident: about, finished: true, finishedAt: Date.now(), updatedAt: Date.now(), status: "waiting", private: false, ct: undefined, iv: undefined });
  app.banner = "Finished. Brandon can read this question now.";
  showSaved(text, "ask", "#/ask");
  await saveAndSync();
}

async function finishReply(qid, mid) {
  const q = app.state.questions.find((item) => item.id === qid);
  if (!q) {
    app.banner = "That question is not on this phone.";
    render();
    return;
  }
  q.thread = q.thread || [];
  const mineOpen = (item) => !item.removed && !item.finished && msgAuthor(item) === profile();
  let msg = q.thread.find((item) => item.id === mid && mineOpen(item)) || q.thread.find(mineOpen);
  if (!msg) msg = ensureReplyDraft(qid, "");
  msg = await revealOwn(msg, true);
  const text = logic.textToFinish(msg?.text, boxValue(`textarea[data-save="reply-live"][data-id="${qid}"]`));
  if (!text) {
    app.banner = "There's nothing to finish yet. Write the reply, then tap I’m finished.";
    render();
    return;
  }
  const liveQ = app.state.questions.find((item) => item.id === qid) || q;
  liveQ.thread = liveQ.thread || [];
  const idx = liveQ.thread.findIndex((item) => item.id === msg.id);
  const published = { ...msg, author: msgAuthor(msg), text, finished: true, finishedAt: Date.now(), updatedAt: Date.now(), private: false, removed: false, removedAt: undefined, ct: undefined, iv: undefined };
  if (idx >= 0) liveQ.thread[idx] = published;
  else liveQ.thread.push(published);
  if (published.role === "answer") liveQ.status = "answered";
  liveQ.updatedAt = Date.now();
  showSaved(text, "reply", `#/ask/${qid}`);
  app.banner = finishedCopy(profile());
  await saveAndSync();
}

function planDate(btn) {
  const ideas = allIdeas(app.state.customIdeas);
  const length = btn.dataset.length;
  const from = btn.dataset.date || logic.todayISO();
  const slots = logic.nextFittingDates(app.state.schedule, from, length, 1);
  const date = btn.dataset.date || slots[0]?.iso || from;
  const idea = btn.dataset.idea;
  const leader = btn.dataset.leader || (Object.keys(app.state.datePlans).length % 2 === 0 ? "tabby" : "brandon");
  const found = ideaById(idea, app.state.customIdeas) || ideas.find((item) => item.length === length);
  app.state.datePlans[date] = {
    ideaId: found?.id || idea,
    leader,
    length: found?.length || length,
    title: found?.title || "A date",
    status: "planned",
    source: "planned",
    updatedAt: Date.now(),
    workbookDayId: DAYS.find((d) => d.kind === "date" && !Object.values(app.state.datePlans).some((p) => p.workbookDayId === d.id))?.id || null,
  };
  scheduleSave();
  render();
}

function addPhoto(on) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    const blob = await compressImage(file);
    const id = logic.newId("photo");
    const caption = window.prompt("A short caption", "") || "";
    await db.savePhoto(id, { plain: blob });
    app.photoUrls[id] = URL.createObjectURL(blob);
    app.state.photos.push({ id, caption, by: profile(), at: Date.now(), updatedAt: Date.now(), on: on || logic.todayISO() });
    scheduleSave();
    render();
  };
  input.click();
}

async function compressImage(file) {
  const bitmap = await createImageBitmap(file);
  const max = 1280;
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  let quality = 0.72;
  let blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  while (blob && blob.size > 180000 && quality > 0.5) {
    quality -= 0.08;
    blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  }
  return blob;
}

function shiftMonth(dir) {
  const base = app.calMonth || logic.todayISO().slice(0, 7) + "-01";
  const [y, m] = base.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1 + dir, 1));
  app.calMonth = next.toISOString().slice(0, 10);
  render();
}

function fieldValue(id) {
  const el = document.getElementById(id);
  return el ? String(el.value || "") : "";
}

function readIso(id, fallback) {
  const el = document.getElementById(id);
  const candidates = [el?.value, el?.getAttribute("value"), fallback];
  for (const raw of candidates) {
    const text = String(raw || "").trim().replace(/\./g, "-");
    const iso = text.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
    const us = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (us) return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  }
  return "";
}

function readClock(id) {
  const text = fieldValue(id).trim();
  if (!text || text.includes("-")) return "";
  const match = text.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return "";
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return "";
  return `${String(hour).padStart(2, "0")}:${match[2]}`;
}

function showFormError(message) {
  let box = document.getElementById("form-error");
  if (!box) {
    box = document.createElement("p");
    box.id = "form-error";
    box.className = "form-error";
    box.setAttribute("role", "alert");
    const anchor = document.querySelector(".composer-actions");
    anchor?.parentElement?.insertBefore(box, anchor);
  }
  box.textContent = message;
}

function showStepReload() {
  app.renderStopped = true;
  const root = document.getElementById("app");
  if (!root || document.getElementById("reload-step")) return;
  root.innerHTML = `<div class="view"><h1>This step needs a reload.</h1><p>Your words stay on this phone.</p><button class="primary" type="button" id="reload-step">Tap to reload this step</button></div>`;
  document.getElementById("reload-step").addEventListener("click", async () => {
    try {
      await db.saveState(app.state);
    } catch {
      /* the words already in memory are what we can keep */
    }
    location.reload();
  });
}

function showTrouble() {
  if (document.getElementById("trouble")) return;
  const bar = document.createElement("button");
  bar.id = "trouble";
  bar.type = "button";
  bar.className = "trouble";
  bar.textContent = "Something went wrong. Tap to try again.";
  bar.addEventListener("click", async () => {
    try {
      await db.saveState(app.state);
    } catch {
      /* keep going to the reload */
    }
    location.reload();
  });
  document.body.append(bar);
}

function fixNativeFields() {
  for (const el of document.querySelectorAll("input[type=date], input[type=time]")) {
    const attr = el.getAttribute("value");
    if (attr && !el.value) el.value = attr;
  }
}

function saveEvent() {
  const title = fieldValue("event-title").trim();
  const iso = readIso("event-date", app.composerDate || logic.todayISO());
  if (!title) return showFormError("Add a title.");
  if (!iso) return showFormError("Add a date.");
  const time = readClock("event-time");
  const note = fieldValue("event-note").trim();
  const now = Date.now();
  app.state.events = app.state.events || [];
  if (app.editingEvent) {
    const found = app.state.events.find((item) => item.id === app.editingEvent);
    if (found) Object.assign(found, { title, iso, time, note, updatedAt: now });
  } else {
    app.state.events.push({ id: logic.newId("e"), title, iso, time, note, by: profile(), updatedAt: now });
  }
  app.editingEvent = "";
  app.composer = "";
  scheduleSave();
  render();
}

function editEvent(id) {
  const found = (app.state.events || []).find((item) => item.id === id && !item.removed);
  if (!found) return;
  app.editingEvent = id;
  app.composer = "event";
  app.composerDate = found.iso;
  render();
}

function askDelete(btn) {
  app.pendingDelete = {
    kind: btn.dataset.kind || (btn.dataset.action === "delete-event" ? "event" : ""),
    id: btn.dataset.id || "",
    day: btn.dataset.day || "",
    who: btn.dataset.who || "",
    part: btn.dataset.part || "",
    phase: btn.dataset.phase || "",
    field: btn.dataset.field || "",
    mid: btn.dataset.mid || "",
  };
  app.sheet = `<div class="sheet"><div class="panel"><p>Delete this entry? This can't be undone.</p><button class="primary full" type="button" data-action="confirm-delete">Delete</button><button class="ghost full" type="button" data-action="close-sheet">Keep</button></div></div>`;
  render();
}

function markRemoved(record) {
  const when = Date.now();
  record.removed = true;
  record.removedAt = when;
  record.updatedAt = when;
  record.text = "";
  record.title = "";
  record.note = "";
  record.helping = "";
  record.criticism = "";
  record.finished = false;
  delete record.ct;
  delete record.iv;
  record.private = false;
  return record;
}

function owns(record, fallback) {
  const owner = record?.by || record?.author || fallback;
  return owner === profile();
}

async function confirmDelete() {
  const pending = app.pendingDelete;
  app.pendingDelete = null;
  app.sheet = null;
  app.lastSaved = null;
  if (!pending?.kind) return;
  const who = profile();
  let changed = false;
  if (pending.kind === "journal") {
    let entry = (app.state.journal || []).find((item) => item.id === pending.id && !item.removed);
    if (!entry) entry = (app.state.journal || []).find((item) => (item.by || "tabby") === who && !item.finished && !item.removed);
    const typed = boxValue('textarea[data-save="journal-live"]');
    if (!entry && typed) entry = ensureJournalDraft(pending.id);
    if (entry && typed && !entry.finished) entry.text = typed;
    if (!entry || !owns(entry, "tabby")) {
      app.banner = "You can delete only your own entry.";
      render();
      return;
    }
    markRemoved(entry);
    if (entry.ack) markRemoved(entry.ack);
    changed = true;
  } else if (pending.kind === "journal-ack") {
    const entry = (app.state.journal || []).find((item) => item.id === pending.id && !item.removed);
    if (!entry || who !== "brandon") {
      app.banner = "You can delete only your own entry.";
      render();
      return;
    }
    entry.ack = entry.ack || { by: "brandon" };
    const typed = boxValue(`textarea[data-save="journal-ack"][data-id="${pending.id}"]`);
    if (typed && !entry.ack.finished) entry.ack.text = typed;
    markRemoved(entry.ack);
    entry.ack.by = "brandon";
    entry.updatedAt = entry.ack.updatedAt;
    changed = true;
  } else if (pending.kind === "ask") {
    let q = (app.state.questions || []).find((item) => item.id === pending.id && !item.removed);
    if (!q) q = (app.state.questions || []).find((item) => (item.author || "tabby") === who && !item.finished && !item.removed);
    const typed = boxValue('textarea[data-save="ask-live"]');
    if (!q && typed) q = ensureAskDraft(pending.id);
    if (q && typed && !q.finished) q.text = typed;
    if (!q || !owns(q, "tabby")) {
      app.banner = "You can delete only your own entry.";
      render();
      return;
    }
    markRemoved(q);
    for (const msg of q.thread || []) markRemoved(msg);
    changed = true;
  } else if (pending.kind === "reply") {
    const q = (app.state.questions || []).find((item) => item.id === pending.id && !item.removed);
    const mid = pending.mid || document.querySelector(`textarea[data-save="reply-live"][data-id="${pending.id}"]`)?.dataset.mid;
    const msg = q?.thread?.find((item) => item.id === mid && !item.removed) || q?.thread?.find((item) => (item.author || (item.role === "answer" ? "brandon" : "tabby")) === who && !item.finished && !item.removed);
    if (!q || !msg || !owns(msg, who)) {
      app.banner = "You can delete only your own entry.";
      render();
      return;
    }
    const typed = boxValue(`textarea[data-save="reply-live"][data-id="${pending.id}"]`);
    if (typed && !msg.finished) msg.text = typed;
    markRemoved(msg);
    changed = true;
  } else if (pending.kind === "answer") {
    if (pending.who !== who) {
      app.banner = "You can delete only your own entry.";
      render();
      return;
    }
    const rec = dayRec(pending.day);
    if (!rec[who]) {
      render();
      return;
    }
    markRemoved(rec[who]);
    changed = true;
  } else if (pending.kind === "part") {
    if (who !== "tabby") {
      app.banner = "You can delete only your own entry.";
      render();
      return;
    }
    const rec = dayRec(pending.day);
    const part = rec.parts?.[pending.part]?.tabby;
    if (!part) {
      render();
      return;
    }
    markRemoved(part);
    changed = true;
  } else if (pending.kind === "exercise") {
    const side = dayRec(pending.day).exercise?.[who];
    if (!side) {
      render();
      return;
    }
    markRemoved(side);
    changed = true;
  } else if (pending.kind === "closure") {
    const field = pending.field;
    const owner = field === "brandonHeard" ? "brandon" : "tabby";
    if (who !== owner) {
      app.banner = "You can delete only your own entry.";
      render();
      return;
    }
    const when = Date.now();
    app.state.closure = app.state.closure || {};
    app.state.closure.removed = app.state.closure.removed || {};
    app.state.closure.removed[field] = when;
    app.state.closure[field] = "";
    app.state.closure[`${field}At`] = when;
    changed = true;
  } else if (pending.kind === "addition") {
    const add = app.state.phaseSeals?.[pending.phase]?.additions?.find((item) => item.id === pending.id && !item.removed);
    if (!add || !owns(add, "tabby")) {
      app.banner = "You can delete only your own entry.";
      render();
      return;
    }
    markRemoved(add);
    changed = true;
  } else if (pending.kind === "goal") {
    const goal = (app.state.goals || []).find((item) => item.id === pending.id && !item.removed);
    if (!goal || !owns(goal, who)) {
      app.banner = "You can delete only your own entry.";
      render();
      return;
    }
    markRemoved(goal);
    changed = true;
  } else if (pending.kind === "event") {
    const event = (app.state.events || []).find((item) => item.id === pending.id && !item.removed);
    if (!event || (event.by && event.by !== who)) {
      app.banner = "You can delete only your own entry.";
      render();
      return;
    }
    markRemoved(event);
    changed = true;
  } else if (pending.kind === "timeline") {
    const memory = (app.state.timeline || []).find((item) => item.id === pending.id && !item.removed);
    if (!memory || !owns(memory, who)) {
      app.banner = "You can delete only your own entry.";
      render();
      return;
    }
    markRemoved(memory);
    changed = true;
  } else if (pending.kind === "project") {
    const project = (app.state.projects || []).find((item) => item.id === pending.id && !item.removed);
    if (!project || (project.by && project.by !== who)) {
      app.banner = "You can delete only your own entry.";
      render();
      return;
    }
    markRemoved(project);
    changed = true;
  } else if (pending.kind === "affirmation") {
    if (who !== "brandon") {
      app.banner = "You can delete only your own entry.";
      render();
      return;
    }
    const line = (app.state.affirmations || []).find((item) => item.id === pending.id && !item.removed);
    if (!line) {
      render();
      return;
    }
    markRemoved(line);
    changed = true;
  }
  if (!changed) return;
  markEdit();
  app.banner = navigator.onLine ? "Deleted." : "Deleted. Saved on this phone. Not sent yet.";
  await saveAndSync();
}

function readShiftDraft() {
  const draft = app.shiftDraft || { weekdays: [], from: logic.DAY_SHIFT_FROM };
  const start = document.getElementById("shift-start");
  const end = document.getElementById("shift-end");
  const from = document.getElementById("shift-from");
  const until = document.getElementById("shift-until");
  if (start) draft.start = readClock("shift-start");
  if (end) draft.end = readClock("shift-end");
  if (from) draft.from = readIso("shift-from", draft.from || logic.DAY_SHIFT_FROM);
  if (until) draft.until = readIso("shift-until", "");
  app.shiftDraft = draft;
  return draft;
}

function toggleShiftDay(dow) {
  const draft = readShiftDraft();
  const days = new Set((draft.weekdays || []).map(Number));
  if (days.has(dow)) days.delete(dow);
  else days.add(dow);
  draft.weekdays = [...days];
  render();
}

function saveShift() {
  const draft = readShiftDraft();
  if (!(draft.weekdays || []).length) return showFormError("Pick the days he works.");
  if (!draft.start || !draft.end) return showFormError("Add the start and end times.");
  if (!draft.from) return showFormError("Add the date this schedule starts.");
  const shifts = app.state.schedule.shifts || [];
  const now = Date.now();
  if (draft.id) {
    const found = shifts.find((s) => s.id === draft.id);
    if (found) Object.assign(found, { weekdays: draft.weekdays.map(Number), start: draft.start, end: draft.end, from: draft.from, until: draft.until || "", updatedAt: now });
  } else {
    shifts.push({
      id: logic.newId("shift"),
      weekdays: draft.weekdays.map(Number),
      start: draft.start,
      end: draft.end,
      from: draft.from,
      until: draft.until || "",
      by: profile(),
      updatedAt: now,
    });
  }
  app.state.schedule.shifts = shifts;
  app.composer = "";
  scheduleSave();
  render();
}

function editShift(id) {
  const shift = (app.state.schedule.shifts || []).find((s) => s.id === id);
  if (!shift) return;
  app.shiftDraft = { id: shift.id, weekdays: [...(shift.weekdays || [])], start: shift.start, end: shift.end, from: shift.from, until: shift.until || "" };
  app.composer = "shift";
  render();
}

function endShift(id) {
  const shift = (app.state.schedule.shifts || []).find((s) => s.id === id);
  if (!shift) return;
  shift.until = logic.todayISO();
  shift.updatedAt = Date.now();
  scheduleSave();
  render();
}

function saveGoal() {
  const title = fieldValue("goal-title").trim();
  if (!title) return showFormError("Add a title.");
  app.state.goals = app.state.goals || [];
  app.state.goals.push({
    id: logic.newId("goal"),
    title,
    note: fieldValue("goal-note").trim(),
    by: profile(),
    at: Date.now(),
    updatedAt: Date.now(),
    proposal: null,
    agreed: {},
    passed: {},
    done: false,
  });
  app.composer = "";
  scheduleSave();
  render();
}

function proposeGoal(id) {
  const goal = (app.state.goals || []).find((g) => g.id === id);
  const iso = readIso("goal-date", "");
  if (!goal || !iso) return showFormError("Add a date.");
  const now = Date.now();
  goal.proposal = { iso, by: profile(), at: now };
  goal.agreed = goal.agreed || {};
  goal.agreed[profile()] = { iso, at: now };
  const other = profile() === "tabby" ? "brandon" : "tabby";
  if (goal.agreed[other]?.iso !== iso) delete goal.agreed[other];
  goal.passed = {};
  goal.updatedAt = now;
  app.composer = "";
  app.composerFor = "";
  scheduleSave();
  render();
}

function agreeGoal(id) {
  const goal = (app.state.goals || []).find((g) => g.id === id);
  if (!goal?.proposal?.iso) return;
  const now = Date.now();
  goal.agreed = goal.agreed || {};
  goal.agreed[profile()] = { iso: goal.proposal.iso, at: now };
  goal.updatedAt = now;
  scheduleSave();
  render();
}

function notYetGoal(id) {
  const goal = (app.state.goals || []).find((g) => g.id === id);
  if (!goal?.proposal) return;
  goal.passed = goal.passed || {};
  goal.passed[profile()] = goal.proposal.at || Date.now();
  goal.updatedAt = Date.now();
  scheduleSave();
  render();
}

function doneGoal(id) {
  const goal = (app.state.goals || []).find((g) => g.id === id);
  if (!goal) return;
  goal.done = true;
  goal.doneAt = Date.now();
  goal.doneBy = profile();
  goal.updatedAt = goal.doneAt;
  scheduleSave();
  render();
}

function addCelebration() {
  const title = window.prompt("What are you marking?");
  if (!title) return;
  const date = window.prompt("Date (YYYY-MM-DD)", logic.todayISO());
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
  const [year, month, day] = date.split("-").map(Number);
  app.state.celebrations.push({
    id: logic.newId("c"),
    title,
    month,
    day,
    year,
    annual: false,
    kind: "milestone",
    note: "",
    updatedAt: Date.now(),
  });
  scheduleSave();
  render();
}

function addMemory(year) {
  const text = window.prompt(`A memory from ${year}`);
  if (!text) return;
  app.state.timeline.push({ id: logic.newId("t"), year: Number(year), kind: "memory", text, by: profile(), at: Date.now(), updatedAt: Date.now() });
  scheduleSave();
  render();
}

function addProject() {
  const title = window.prompt("Project name");
  if (!title) return;
  const lane = window.prompt("Lane: now, next, or someday", "next");
  app.state.projects.push({ id: logic.newId("p"), title, lane: ["now", "next", "someday"].includes(lane) ? lane : "next", note: "", by: profile(), at: Date.now(), updatedAt: Date.now() });
  scheduleSave();
  render();
}

function addAffirmation() {
  const text = document.getElementById("aff-draft")?.value?.trim();
  if (!text) return;
  app.state.affirmations.push({ id: logic.newId("a"), text, at: Date.now(), updatedAt: Date.now(), ready: false, saved: false });
  scheduleSave();
  render();
}

function advanceGuide() {
  const step = app.guideStep || 0;
  if (step >= 2) {
    app.settings.seenGuide = true;
    app.showGuide = false;
    app.guideStep = 0;
    db.saveSettings(app.settings);
    render();
    return;
  }
  app.guideStep = step + 1;
  render();
}

function saveMore(phase) {
  const text = document.getElementById("add-more-text")?.value?.trim();
  if (!text || !phase) return;
  const seal = app.state.phaseSeals[phase] || { sealedAt: null, additions: [] };
  seal.additions = seal.additions || [];
  seal.additions.push({ id: logic.newId("add"), by: profile(), text, finished: false, at: Date.now(), updatedAt: Date.now() });
  app.state.phaseSeals[phase] = seal;
  app.addingPhase = "";
  scheduleSave();
  render();
}

function rememberSetupFields() {
  const tokenInput = document.getElementById("setup-token") || document.getElementById("token");
  const passInput = document.getElementById("setup-pass") || document.getElementById("pass");
  if (tokenInput) app.settings.token = sync.cleanToken(tokenInput.value);
  if (passInput) app.settings.passphrase = passInput.value;
  if (app.settings.token && app.settings.passphrase && profile() === "tabby") app.settings.setupDone = true;
}

async function saveSyncKey() {
  const token = sync.cleanToken(document.getElementById("sync-key")?.value || "");
  if (!token) {
    app.settings.lastSyncNote = "Paste the new sync key first.";
    db.saveSettings(app.settings);
    render();
    return;
  }
  app.settings.token = token;
  db.saveSettings(app.settings);
  await testAndSync();
}

function savePassphrase() {
  const value = document.getElementById("pass")?.value;
  if (value != null) app.settings.passphrase = value;
  db.saveSettings(app.settings);
  app.settings.lastSyncNote = "Passphrase saved on this phone.";
  render();
}

async function saveSecrets() {
  app.settings.token = sync.cleanToken(document.getElementById("token")?.value || "");
  app.settings.passphrase = document.getElementById("pass")?.value || "";
  db.saveSettings(app.settings);
  if (app.settings.token && app.settings.passphrase) await testAndSync();
  else {
    app.settings.lastSyncNote = "On this phone only";
    render();
  }
}

async function testAndSync() {
  app.settings.token = sync.cleanToken(app.settings.token);
  app.settings.lastSyncNote = "Testing GitHub…";
  db.saveSettings(app.settings);
  render();
  const result = await sync.testConnection(app.settings.token);
  app.settings.lastSyncNote = result.message;
  db.saveSettings(app.settings);
  if (!result.ok) {
    render();
    return;
  }
  if (!app.settings.passphrase) {
    app.settings.lastSyncNote = "Connected. Add the passphrase, then Test connection again to write the shared file.";
    db.saveSettings(app.settings);
    render();
    return;
  }
  await doSync();
}

let syncTail = Promise.resolve();

function doSync(opts = {}) {
  const job = syncTail.then(() => performSync(opts), () => performSync(opts));
  syncTail = job.then(() => undefined, () => undefined);
  return job;
}

async function performSync(opts = {}) {
  app.settings.token = sync.cleanToken(app.settings.token);
  if (!app.settings.token || !app.settings.passphrase) {
    app.settings.lastSyncNote = "On this phone only";
    db.saveSettings(app.settings);
    if (!opts.quiet) render();
    return;
  }
  if (!navigator.onLine) {
    app.heldOffline = true;
    app.syncing = false;
    render();
    return;
  }
  app.syncing = true;
  const seqAtStart = app.editSeq || 0;
  const dayBefore = DAYS[logic.currentIndex(app.state, DAYS)]?.id || "";
  app.settings.lastSyncNote = "Syncing…";
  const note = document.querySelector("[data-sync-note]");
  if (note) note.textContent = "Syncing…";
  if (!opts.quiet) render();
  try {
    let key = null;
    if (!app.settings.authorKey) {
      app.settings.authorKey = app.settings.journalKey || (await crypto.generateJournalKey());
      app.settings.journalKey = app.settings.authorKey;
    }
    const before = app.seenFinished || logic.visibleFinishedIds(app.state, profile());
    const local = logic.stripForeignDrafts(await crypto.sealForWire(app.state, app.settings.authorKey, profile()), profile());
    const transport = sync.githubTransport(sync.cleanToken(app.settings.token));
    const result = await sync.syncNow({
      localState: local,
      transport,
      encryptState: async (obj) => {
        const env = await crypto.encryptJson(obj, app.settings.passphrase, app.settings.salt || null);
        if (!app.settings.salt) app.settings.salt = env.salt;
        return env;
      },
      decryptState: async (env) => {
        if (!app.settings.salt) app.settings.salt = env.salt;
        return crypto.decryptJson(env, app.settings.passphrase);
      },
      photos: app.state.photos || [],
      photoStore: {
        getShas: db.loadPhotoShas,
        setSha: async (id, sha) => {
          const map = await db.loadPhotoShas();
          map[id] = sha;
          await db.savePhotoShas(map);
        },
        getCipher: async (id) => {
          const rec = (await db.loadPhoto(id)) || {};
          if (rec.cipher) return rec.cipher;
          if (!rec.plain || !app.settings.passphrase || !app.settings.salt) return null;
          const key = await crypto.deriveKey(app.settings.passphrase, crypto.b64ToBytes(app.settings.salt));
          const cipher = await crypto.encryptBytes(new Uint8Array(await rec.plain.arrayBuffer()), key);
          await db.savePhoto(id, { ...rec, cipher });
          return cipher;
        },
        setCipher: async (id, bytes) => {
          const prev = (await db.loadPhoto(id)) || {};
          await db.savePhoto(id, { ...prev, cipher: bytes });
        },
        setPlain: async (id, bytes) => {
          const prev = (await db.loadPhoto(id)) || {};
          await db.savePhoto(id, { ...prev, plain: new Blob([bytes], { type: "image/jpeg" }) });
        },
        decrypt: async (bytes) => {
          if (!key) {
            const salt = crypto.b64ToBytes(app.settings.salt);
            key = await crypto.deriveKey(app.settings.passphrase, salt);
          }
          return crypto.decryptBytes(bytes, key);
        },
      },
    });
    let incoming = await crypto.unsealForAuthor(logic.normalizeState(result.state), app.settings.authorKey, profile());
    incoming = logic.stripForeignDrafts(incoming, profile());
    if (!app.seenReady) {
      app.seenFinished = logic.visibleFinishedIds(incoming, profile());
      app.seenReady = true;
    } else {
      const notes = logic.describeNew(before, incoming, profile());
      app.seenFinished = logic.visibleFinishedIds(app.state, profile()).concat(logic.visibleFinishedIds(incoming, profile()));
      if (notes[0] && !String(app.banner || "").startsWith("Finished")) {
        app.banner = notes[0];
        maybeNotify("Your turn", notes[0]);
      }
    }
    const liveFinished = logic.visibleFinishedIds(app.state, "archive");
    const remoteFinished = logic.visibleFinishedIds(incoming, "archive");
    keepWords("before-sync");
    const merged = logic.stripForeignDrafts(logic.mergeState(incoming, app.state), profile());
    if (logic.repairFinished(merged)) opts.repaired = true;
    const ahead = !opts.resynced && (opts.repaired || liveFinished.some((id) => !remoteFinished.includes(id)) || (app.editSeq || 0) !== seqAtStart);
    app.state = merged;
    keepWords("after-sync");
    opts.followUp = ahead;
    await db.saveState(app.state);
    app.settings.lastSyncAt = Date.now();
    const clock = new Date(app.settings.lastSyncAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const wrote = result.status === "created" ? "state.json created" : result.status === "synced" ? "state.json updated" : "already up to date";
    app.settings.lastSyncNote = `Synced · ${wrote} · ${clock}`;
    app.heldOffline = false;
  } catch (err) {
    if (!navigator.onLine || err?.name === "TypeError") {
      app.heldOffline = true;
      if (syncIsError(app.settings.lastSyncNote)) app.settings.lastSyncNote = "";
    } else {
      app.heldOffline = false;
      app.settings.lastSyncNote = sync.explainSyncError(err);
    }
  }
  app.syncing = false;
  db.saveSettings(app.settings);
  const active = document.activeElement;
  const typing = active && (active.tagName === "TEXTAREA" || (active.tagName === "INPUT" && active.type !== "checkbox"));
  const checking = active && active.tagName === "INPUT" && active.type === "checkbox";
  const dayAfter = DAYS[logic.currentIndex(app.state, DAYS)]?.id || "";
  if (opts.quiet && (typing || checking) && dayBefore === dayAfter) {
    const live = document.querySelector("[data-sync-note]");
    if (live) live.textContent = syncLabel();
  } else {
    render();
  }
  if (opts.followUp) return performSync({ quiet: true, resynced: true });
}

function applySetupLink(raw) {
  const hash = raw.includes("#") ? raw.slice(raw.indexOf("#") + 1) : raw.trim();
  const params = new URLSearchParams(hash);
  if (!params.get("t") || !params.get("p")) return false;
  app.settings.token = params.get("t");
  app.settings.passphrase = params.get("p");
  app.settings.profile = params.get("who") || profile() || "tabby";
  app.settings.setupDone = true;
  db.saveSettings(app.settings);
  history.replaceState(null, "", location.pathname + location.search + "#/today");
  return true;
}

async function shareSetup() {
  const link = pairLink();
  const text = `Tabby, open this once to set up Closer. Then you can delete this message.\n${link}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: "Closer", text });
      return;
    } catch {
      /* fall through to copy */
    }
  }
  await navigator.clipboard?.writeText(text);
  app.banner = "The setup message is copied. Paste it into a text.";
  render();
}

async function enableNotify() {
  if (!("Notification" in window)) return;
  const permission = await Notification.requestPermission();
  app.settings.notify = permission;
  db.saveSettings(app.settings);
}

function maybeNotify(title, body) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const installed = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone;
  if (!installed && app.settings.notify !== "granted") return;
  navigator.serviceWorker?.ready
    .then((reg) => reg.showNotification(title, { body, icon: "icons/icon-192.png", tag: "closer-turn", renotify: true }))
    .catch(() => {
      try {
        new Notification(title, { body, tag: "closer-turn" });
      } catch {
        /* ignore */
      }
    });
}

function schedulePoll() {
  clearInterval(app.pollTimer);
  const hidden = document.visibilityState === "hidden";
  app.pollTimer = setInterval(() => {
    if (app.settings.token && app.settings.passphrase) doSync({ quiet: true });
  }, hidden ? 60000 : 30000);
}

document.body.addEventListener("pointerdown", (event) => {
  const btn = event.target.closest("button[data-action]");
  if (!btn || !SAVE_ACTIONS.has(btn.dataset.action)) return;
  event.preventDefault();
  app.swallowClick = true;
  runAction(btn.dataset.action, btn);
}, true);

document.body.addEventListener("click", (event) => {
  if (event.target.closest("[data-action='close-sheet']")) {
    app.sheet = null;
    app.pendingDelete = null;
    render();
    return;
  }
  onClick(event);
});
document.body.addEventListener("input", onInput);
document.body.addEventListener("change", onInput);
window.addEventListener("hashchange", () => {
  const saved = app.lastSaved;
  if (saved) {
    const [route, param = ""] = (location.hash || "#/today").replace(/^#\//, "").split("/");
    if (route !== saved.route || decodeURIComponent(param) !== (saved.param || "")) app.lastSaved = null;
  }
  render();
});
document.addEventListener("visibilitychange", () => {
  schedulePoll();
  if (document.visibilityState === "visible" && app.settings.token) doSync({ quiet: true });
});
window.addEventListener("focus", () => {
  if (app.settings.token) doSync({ quiet: true });
});
window.addEventListener("pageshow", () => {
  if (app.settings.token) doSync({ quiet: true });
});
window.addEventListener("online", () => {
  app.heldOffline = false;
  if (app.settings.token && app.settings.passphrase) doSync({ quiet: true });
  else render();
});
window.addEventListener("offline", () => {
  app.heldOffline = true;
  render();
});
window.addEventListener("error", () => showTrouble());
window.addEventListener("unhandledrejection", () => showTrouble());
document.body.addEventListener("focusin", (event) => {
  const el = event.target;
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
  setTimeout(() => el.scrollIntoView({ block: "center" }), 280);
});

function applyUpdate() {
  const reg = app.swReg;
  const waiting = reg?.waiting;
  if (waiting) waiting.postMessage({ type: "SKIP_WAITING" });
  else reloadSafely();
}

/** Reload to pick up a new version without losing a word: wait for a pause in typing, flush to the phone, then reload once. */
async function reloadSafely(tries = 0) {
  if (app.reloading) return;
  const active = document.activeElement;
  const typing = active && (active.tagName === "TEXTAREA" || (active.tagName === "INPUT" && active.type !== "checkbox"));
  if (typing && Date.now() - (app.lastKeyAt || 0) < 4000 && tries < 10) {
    setTimeout(() => reloadSafely(tries + 1), 2000);
    return;
  }
  app.reloading = true;
  try {
    if (active && active !== document.body && active.blur) active.blur();
    clearTimeout(app.saveTimer);
    app.state.updatedAt = Date.now();
    keepWords("before-update");
    await db.saveState(app.state);
    db.saveSettings(app.settings);
  } catch {
    /* the words are still in the phone's own copy; reload anyway */
  }
  location.reload();
}

const APP_FILES = ["./", "./index.html", "./css/app.css", "./js/app.js", "./js/logic.js", "./js/crypto.js", "./js/db.js", "./js/sync.js", "./js/program.js", "./js/dates.js", "./js/justus.js", "./js/presence.js", "./js/safety.js", "./js/vendor/qrcode.js", "./manifest.json"];

function latestVersionFrom(text) {
  const m = /closer-v(\d+)/.exec(String(text || ""));
  return m ? Number(m[1]) : 0;
}

/** Ask the server which version is newest. If this phone is behind, make it update, and if the normal way stalls, clear the app files and reload. */
async function checkForUpdate({ force = false, manual = false } = {}) {
  if (!("serviceWorker" in navigator) || app.reloading) return "skip";
  let newest = 0;
  try {
    const res = await fetch(`./sw.js?v=${Date.now()}`, { cache: "no-store" });
    if (res.ok) newest = latestVersionFrom(await res.text());
  } catch {
    if (manual) {
      app.banner = "Could not check for an update. Check your signal.";
      render();
    }
    return "offline";
  }
  try {
    await app.swReg?.update();
  } catch {
    /* the server file check below still decides */
  }
  const mine = Number(APP_VERSION);
  if (!newest || newest <= mine) {
    if (manual) {
      app.banner = `You have the newest version (${APP_VERSION}).`;
      render();
    }
    return "current";
  }
  if (manual) {
    app.banner = `Updating to version ${newest}…`;
    render();
  }
  // The new worker installs and takes over by itself (controllerchange reloads, after a pause in typing).
  // If the browser's own check is stuck on the old worker, register the new one under its own address. That is a
  // different script, so the browser must fetch it fresh and install it.
  clearTimeout(app.forceTimer);
  clearTimeout(app.lastResortTimer);
  app.forceTimer = setTimeout(async () => {
    if (app.reloading) return;
    try {
      await navigator.serviceWorker.register(`./sw.js?v=${newest}`, { updateViaCache: "none" });
    } catch {
      /* the last resort below still runs */
    }
  }, 8000);
  app.lastResortTimer = setTimeout(async () => {
    if (app.reloading) return;
    let forcedFor = "";
    try {
      forcedFor = sessionStorage.getItem("closer.forcedFor") || "";
    } catch {
      forcedFor = "";
    }
    if (forcedFor === String(newest) && !force) return;
    try {
      sessionStorage.setItem("closer.forcedFor", String(newest));
    } catch {
      /* ignore */
    }
    await Promise.all(APP_FILES.map((url) => fetch(url, { cache: "reload" }).catch(() => null)));
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    } catch {
      /* ignore */
    }
    reloadSafely();
  }, 45000);
  return "updating";
}

document.body.addEventListener("input", () => {
  app.lastKeyAt = Date.now();
});

if ("serviceWorker" in navigator) {
  if (navigator.serviceWorker.controller) {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (app.reloading) return;
      reloadSafely();
    });
  }
  navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).then((reg) => {
    app.swReg = reg;
    const flag = () => {
      if (reg.waiting && navigator.serviceWorker.controller) {
        app.updateReady = true;
        render();
      }
    };
    flag();
    reg.addEventListener("updatefound", () => {
      const worker = reg.installing;
      worker?.addEventListener("statechange", flag);
    });
    checkForUpdate();
  }).catch(() => {});
  const recheck = () => {
    if (document.visibilityState === "visible") checkForUpdate();
  };
  document.addEventListener("visibilitychange", recheck);
  window.addEventListener("focus", recheck);
  window.addEventListener("online", recheck);
  window.addEventListener("pageshow", recheck);
  setInterval(recheck, 5 * 60 * 1000);
}

/* ---------- Words safety, Saved card, and Recover lost words (v15) ---------- */

const WORD_FIELDS = new Set(["answer", "part", "ex", "closure", "journal-live", "journal-ack", "ask-live", "reply-live", "addition"]);
const PLACE_FOR = {
  answer: "Today’s step",
  part: "Today’s step",
  ex: "Today’s step",
  closure: "Closure",
  "journal-live": "Journal",
  "journal-ack": "Journal, your response",
  "ask-live": "Ask Brandon",
  "reply-live": "Ask Brandon, a reply",
  addition: "Added later to a step",
};

function keepWords(source) {
  const who = profile();
  if (!who) return;
  const rows = logic.collectWords(app.state, who).map((row) => ({ ...row, who }));
  safety.logWords(rows, source).catch(() => {});
}

/** Copy what is in a box to the safety log as it is typed, no matter which record it is bound to. */
function noteTyping(el) {
  const who = profile();
  if (!who) return;
  const key = `typed:${who}:${fieldSelector(el)}`;
  app.typingQueue = app.typingQueue || new Map();
  app.typingQueue.set(key, {
    key,
    who,
    place: PLACE_FOR[el.dataset.save] || "Somewhere in Closer",
    text: el.value,
    ref: { kind: "typed", save: el.dataset.save, id: el.dataset.id || "", mid: el.dataset.mid || "", day: el.dataset.day || "", whoField: el.dataset.who || "", part: el.dataset.part || "", field: el.dataset.field || "" },
  });
  clearTimeout(app.typingTimer);
  app.typingTimer = setTimeout(() => {
    const rows = [...app.typingQueue.values()];
    app.typingQueue.clear();
    safety.logWords(rows, "typed").catch(() => {});
  }, 600);
}

async function scanOnUpdate() {
  const who = profile();
  if (!who) return;
  try {
    keepWords(app.settings.scannedVersion === APP_VERSION ? "opened" : `update-to-v${APP_VERSION}`);
    if (app.settings.scannedVersion === APP_VERSION) return;
    const stray = await safety.scanPhone();
    await safety.logWords(
      stray.map((hit) => ({ key: `stray:${hit.where}`, who, place: "Found on this phone", text: hit.text, ref: { kind: "stray" } })),
      "found"
    );
    app.settings.scannedVersion = APP_VERSION;
    db.saveSettings(app.settings);
  } catch {
    /* the scan is a bonus; the app keeps working */
  }
}

const SAVED_LABEL = {
  "journal-private": () => ["In Journal. Only you can see this.", ""],
  "journal-shared": () => ["In Journal, shared.", otherName()],
  ack: () => ["In Journal, under Tabby’s entry.", "Tabby"],
  ask: () => ["In Ask Brandon.", "Brandon"],
  reply: () => ["In Ask Brandon, under this question.", otherName()],
  step: () => ["In today’s step.", otherName()],
};

function showSaved(text, kind, hash) {
  const [route, param = ""] = hash.replace(/^#\//, "").split("/");
  app.lastSaved = { text, kind, route, param, at: Date.now() };
}

function savedCard() {
  const saved = app.lastSaved;
  if (!saved) return "";
  if (Date.now() - saved.at > 30 * 60 * 1000) {
    app.lastSaved = null;
    return "";
  }
  if (saved.route !== (app.route || "today") || (saved.param || "") !== (app.param || "")) return "";
  const [where, to] = (SAVED_LABEL[saved.kind] || SAVED_LABEL.step)();
  const sent = entrySyncLine(saved.at) === "Sent.";
  const status = !to ? "Saved on this phone. Private." : sent ? `Sent to ${to}.` : `Saved on this phone. It goes to ${to} when there’s signal.`;
  return `<div class="card saved-card" data-saved-card><p class="pill sage">Saved</p><p class="small"><strong>${esc(where)}</strong> ${esc(status)}</p><p>${nl(saved.text)}</p></div>`;
}

function recoverRows(rows) {
  const byKey = new Map();
  for (const row of rows) {
    if (row.who && row.who !== profile()) continue;
    const list = byKey.get(row.key) || [];
    list.push(row);
    byKey.set(row.key, list);
  }
  const groups = [...byKey.values()].map((list) => list.sort((a, b) => (b.at || 0) - (a.at || 0)));
  groups.sort((a, b) => (b[0].at || 0) - (a[0].at || 0));
  return groups;
}

async function viewRecover() {
  const who = profile();
  const live = logic.collectWords(app.state, who);
  const liveText = new Set(live.filter((r) => !r.removed).map((r) => r.text));
  const rows = await safety.allWords();
  app.recoverRows = new Map(rows.map((r) => [String(r.seq), r]));
  const groups = recoverRows(rows);
  const card = (row, older) => {
    const shown = liveText.has(row.text);
    return `<article class="card recover-row" data-recover-key="${esc(row.key)}"><p class="small"><strong>${esc(row.place || "Somewhere in Closer")}</strong> · ${esc(whenLabel(row.at))}${row.finished ? " · finished" : ""}</p>
      <p class="quiet small">${shown ? "This is still in the app." : "Not showing in the app right now."}</p>
      <p>${nl(row.text)}</p>
      <button class="primary" type="button" data-action="restore-words" data-seq="${esc(String(row.seq))}">Put it back</button>
      <button class="ghost" type="button" data-action="copy-words" data-seq="${esc(String(row.seq))}">Copy</button>
      ${older.length ? `<details><summary>${older.length} earlier version${older.length === 1 ? "" : "s"}</summary>${older
        .map((o) => `<div class="note"><p class="small quiet">${esc(whenLabel(o.at))}</p><p>${nl(o.text)}</p><button class="ghost" type="button" data-action="restore-words" data-seq="${esc(String(o.seq))}">Put this one back</button></div>`)
        .join("")}</details>` : ""}
    </article>`;
  };
  const seen = new Set();
  const list = groups
    .filter(([latest]) => {
      if (seen.has(latest.text)) return false;
      seen.add(latest.text);
      return true;
    })
    .map(([latest, ...older]) => card(latest, older))
    .join("");
  return `<div class="view"><h1>Recover lost words</h1><p class="quiet small">This phone is ${who === "brandon" ? "Brandon’s" : "Tabby’s"}.</p>
    <p class="quiet">Everything you have written on this phone since Version 15, plus anything found on it when it updated. This list stays only on this phone. Nothing here is sent. “Put it back” returns the words as a draft where they were, or as a new draft in your Journal, and shows you where.</p>
    ${list || `<div class="card"><p>Nothing saved on this phone yet. From now on every word you type is kept here too.</p></div>`}</div>`;
}

function restoreWords(seq) {
  const row = app.recoverRows?.get(String(seq));
  if (!row) return;
  const who = profile();
  const text = row.text;
  const ref = row.ref || {};
  const now = Date.now();
  let where = null;
  const blank = (r) => !String(r?.text || "").trim() || String(r.text).trim() === text;
  if ((ref.kind === "ask" || (ref.kind === "typed" && ref.save === "ask-live")) && who === "tabby") {
    let q = (app.state.questions || []).find((item) => item.id === ref.id && !item.removed && !item.finished && blank(item));
    if (!q) q = (app.state.questions || []).find((item) => (item.author || "tabby") === who && !item.removed && !item.finished && !String(item.text || "").trim());
    if (!q) {
      q = { id: logic.newId("q"), author: who, text: "", aboutIncident: false, status: "draft", finished: false, at: now, updatedAt: now, thread: [] };
      app.state.questions.push(q);
    }
    Object.assign(q, { text, finished: false, status: "draft", updatedAt: now });
    where = ["In Ask Brandon, as a draft. Only you can see it until you tap I’m finished.", `#/ask/${q.id}`];
  } else if (ref.kind === "reply" || (ref.kind === "typed" && ref.save === "reply-live")) {
    const q = (app.state.questions || []).find((item) => item.id === ref.id && !item.removed && item.finished && item.status !== "closed");
    if (q) {
      q.thread = q.thread || [];
      let msg = q.thread.find((m) => !m.removed && !m.finished && msgAuthor(m) === who && blank(m));
      if (!msg) {
        msg = { id: logic.newId("m"), author: who, role: who === "brandon" ? "answer" : "followup", text: "", finished: false, at: now };
        q.thread.push(msg);
      }
      Object.assign(msg, { text, finished: false, updatedAt: now });
      where = ["In Ask Brandon, under the question, as a draft. Tap I’m finished to send it.", `#/ask/${q.id}`];
    }
  } else if ((ref.kind === "ack" || (ref.kind === "typed" && ref.save === "journal-ack")) && who === "brandon") {
    const entry = (app.state.journal || []).find((e) => e.id === ref.id && !e.removed);
    if (entry && entry.finished && entry.visibility === "shared" && (!entry.ack || (!entry.ack.removed && !entry.ack.finished && blank(entry.ack)))) {
      entry.ack = { text, finished: false, by: "brandon", updatedAt: now };
      entry.updatedAt = now;
      where = ["In Journal, under Tabby’s entry, as a draft. Tap I’m finished to send it.", "#/journal"];
    }
  } else if (ref.kind === "journal" || (ref.kind === "typed" && ref.save === "journal-live")) {
    const entry = (app.state.journal || []).find((e) => e.id === ref.id && !e.removed && !e.finished && blank(e));
    if (entry) {
      Object.assign(entry, { text, updatedAt: now });
      where = ["In Journal, as a draft. Only you can see it until you tap I’m finished.", "#/journal"];
    }
  }
  if (!where) {
    const entry = { id: logic.newId("j"), by: who, text, share: false, visibility: "private", finished: false, at: now, updatedAt: now, restored: true };
    app.state.journal.push(entry);
    where = ["In Journal, as a new draft. Only you can see it until you tap I’m finished.", "#/journal"];
  }
  app.banner = `Put back. ${where[0]}`;
  app.lastSaved = null;
  markEdit();
  scheduleSave();
  go(where[1]);
  render();
}

async function copyWords(seq) {
  const row = app.recoverRows?.get(String(seq));
  if (!row) return;
  try {
    await navigator.clipboard.writeText(row.text);
    app.banner = "Copied. You can paste it anywhere.";
  } catch {
    app.banner = "This phone would not copy. Use Put it back instead.";
  }
  render();
}

async function boot() {
  consumePair();
  const saved = await db.loadState();
  app.state = logic.normalizeState(saved);
  if (!app.state.schedule.startISO) app.state.schedule.startISO = logic.todayISO();
  const repaired = logic.repairFinished(app.state);
  if (repaired) markEdit();
  await db.saveState(app.state);
  scanOnUpdate();
  for (const photo of app.state.photos || []) {
    const rec = await db.loadPhoto(photo.id);
    if (rec?.plain) app.photoUrls[photo.id] = URL.createObjectURL(rec.plain);
  }
  if ((app.settings.token && app.settings.passphrase) || app.settings.skipSync) app.settings.setupDone = app.settings.setupDone || true;
  if (!app.settings.authorKey && app.settings.journalKey) app.settings.authorKey = app.settings.journalKey;
  if (profile() && !app.settings.authorKey) {
    app.settings.authorKey = await crypto.generateJournalKey();
    app.settings.journalKey = app.settings.authorKey;
    db.saveSettings(app.settings);
  }
  routeFromHash();
  await render();
  schedulePoll();
  if (app.settings.token && app.settings.passphrase) doSync({ quiet: true });
}

boot();
