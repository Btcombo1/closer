import test from "node:test";
import assert from "node:assert/strict";
import { DAYS, PHASES, ALLOWED_QUOTES, GROUND_RULES } from "../js/program.js";
import { CHALLENGES, INTRO, challengeFor } from "../js/presence.js";
import { DATE_IDEAS } from "../js/dates.js";
import {
  mergeState,
  normalizeState,
  buildRhythm,
  dayFlags,
  lengthFits,
  defaultWorkNights,
  isDayComplete,
  currentIndex,
  answerView,
  calendarItems,
  celebrationOn,
  hasEmbeddedImage,
  sanitizeState,
  DEFAULT_CELEBRATIONS,
  todayISO,
  textToFinish,
  partnerStatus,
  stripForeignDrafts,
  stripPrivateJournalPlaintext,
  isSkipped,
  skippedDays,
  canonicalLoose,
  describeNew,
  visibleFinishedIds,
} from "../js/logic.js";
import { encryptJson, decryptJson, sealForWire, unsealForTabby, unsealForAuthor, unsealRecord, generateJournalKey, bytesToB64, b64ToBytes, utf8ToBytes, bytesToUtf8 } from "../js/crypto.js";
import { syncNow, cleanToken, explainSyncError, contentsPutBody, GITHUB_BRANCH, GITHUB_OWNER, GITHUB_REPO } from "../js/sync.js";

test("eight weeks, one date and at least one rest each week", () => {
  assert.equal(DAYS.length, 56);
  for (let week = 1; week <= 8; week++) {
    const days = DAYS.filter((d) => d.week === week);
    assert.equal(days.length, 7);
    assert.equal(days.filter((d) => d.kind === "date").length, 1);
    const breaks = days.filter((d) => d.kind === "break").length;
    assert.ok(breaks >= 1 && breaks <= 2);
  }
  for (const day of DAYS) {
    assert.ok(day.verse?.text && day.verse.ref);
    assert.ok(day.calming);
    assert.ok(day.together);
    assert.ok(day.insight?.from && day.insight.exercise);
    if (day.insight.quote) {
      assert.ok(ALLOWED_QUOTES.includes(day.insight.quote));
      assert.ok(day.insight.quoteFrom);
    }
  }
});

test("steps do not require both people in the same place", () => {
  const banned = [/same room/i, /same house/i, /same couch/i, /face each other/i, /face to face/i, /eye contact/i, /read aloud/i, /out loud/i, /sit together/i, /go be together/i, /another room/i, /hold hands/i, /both home/i, /\bhug\b/i, /in person/i, /phones down/i, /basket/i];
  for (const day of DAYS) {
    const blob = [day.prompt, day.breakNote, day.together, day.lightPrompt, day.why, day.insight?.exercise, ...(day.lesson || [])].filter(Boolean).join("\n");
    for (const re of banned) assert.equal(re.test(blob), false, `${day.id} ${re}`);
  }
  const list = [{ id: "opt", kind: "date" }, { id: "next", kind: "prompt" }];
  assert.equal(currentIndex({ days: {} }, list), 1);
});

test("copy never asks them to pray", () => {
  const blob = JSON.stringify({ DAYS, PHASES, CHALLENGES, INTRO, DATE_IDEAS });
  assert.equal(/pray/i.test(blob), false);
});

test("incident is unnamed and centered", () => {
  const incident = DAYS.filter((d) => d.phase === "incident" && d.kind === "prompt");
  assert.ok(incident.length >= 4);
  const blob = JSON.stringify(incident).toLowerCase();
  assert.equal(blob.includes("incarcerat"), false);
  assert.match(incident[0].prompt, /will not name it/i);
});

test("required topics are covered", () => {
  const have = new Set(DAYS.flatMap((d) => d.covers || []));
  for (const id of ["bothering-now", "never-said", "stirred-recently", "trust-hurt", "not-fully-loved", "trust-received", "walls-and-all-of-her", "shown-up", "incident-what-happened", "brandon-reflect", "brandon-own", "helping", "money", "self-worth", "closure", "forward"]) {
    assert.ok(have.has(id), id);
  }
});

test("be present speaks to both of them", () => {
  const blob = `${INTRO} ${CHALLENGES.map((c) => c.detail).join(" ")}`;
  assert.equal(/tabby, put|her phone habit|you are the one on your phone/i.test(blob), false);
  assert.equal(challengeFor("2026-11-27").id, challengeFor("2026-11-27").id);
});

test("merge keeps both answers and prefers finished text", () => {
  const local = normalizeState({
    days: { w1d1: { tabby: { text: "mine", finished: true, updatedAt: 5 }, brandon: { text: "old", finished: false, updatedAt: 1 } } },
    timeline: [{ id: "a", text: "local", year: 2018, updatedAt: 2 }],
  });
  const remote = normalizeState({
    days: { w1d1: { tabby: { text: "draft", finished: false, updatedAt: 9 }, brandon: { text: "heard", finished: true, updatedAt: 4 } } },
    timeline: [{ id: "b", text: "remote", year: 2019, updatedAt: 3 }],
  });
  const merged = mergeState(local, remote);
  assert.equal(merged.days.w1d1.tabby.text, "mine");
  assert.equal(merged.days.w1d1.brandon.text, "heard");
  assert.equal(merged.timeline.length, 2);
});

test("brandon cannot see an unfinished answer", () => {
  const hidden = answerView({ text: "secret", finished: false }, "brandon", "tabby");
  assert.equal(hidden.state, "hidden");
  assert.equal(hidden.text, undefined);
  const seen = answerView({ text: "secret", finished: true }, "brandon", "tabby");
  assert.equal(seen.text, "secret");
});

test("work nights only get short dates", () => {
  const ideas = [
    { id: "a", length: "5" },
    { id: "b", length: "10" },
    { id: "c", length: "day" },
    { id: "d", length: "night" },
    { id: "e", length: "overnight" },
  ];
  const rhythm = buildRhythm({ startISO: "2026-11-30", count: 56, workNights: defaultWorkNights(), ideas, overnightEvery: 28 });
  assert.equal(rhythm.length, 56);
  const leaders = rhythm.map((r) => r.leader);
  assert.equal(leaders[0], "tabby");
  assert.notEqual(leaders[0], leaders[1]);
  for (const item of rhythm) {
    const dow = item.weekday;
    const legacy = item.date < "2026-12-04" && !!defaultWorkNights()[dow];
    if (legacy) assert.ok(item.length === "5" || item.length === "10");
    if (item.date >= "2026-12-04") assert.equal(item.working, false);
    if (item.length === "overnight") {
      assert.equal(item.working, false);
      if (item.date < "2026-12-04") assert.equal(!!defaultWorkNights()[(dow + 1) % 7], false);
    }
  }
  const overnights = rhythm.filter((r) => r.length === "overnight");
  assert.ok(overnights.length >= 1 && overnights.length <= 3);
  const big = rhythm.map((r, i) => (["day", "night", "overnight"].includes(r.length) ? i : -1)).filter((i) => i >= 0);
  for (let i = 1; i < big.length; i++) assert.ok(big[i] - big[i - 1] >= 2);
});

test("from December 4 only entered work days count", () => {
  const nights = defaultWorkNights();
  assert.equal(dayFlags({ workNights: nights, shifts: [] }, "2026-11-28").late, true);
  assert.equal(dayFlags({ workNights: nights, shifts: [] }, "2026-12-05").working, false);
  const schedule = {
    workNights: nights,
    shifts: [{ id: "s", weekdays: [5, 6], start: "07:00", end: "19:00", from: "2026-12-04", until: "" }],
  };
  const friday = dayFlags(schedule, "2026-12-04");
  assert.equal(friday.working, true);
  assert.equal(friday.late, false);
  assert.equal(lengthFits("night", "2026-12-04", schedule).ok, true);
  assert.equal(lengthFits("day", "2026-12-04", schedule).ok, false);
  assert.equal(dayFlags(schedule, "2026-12-06").working, false);
});

test("calendar preloads anniversary, birthday, and together-since", () => {
  const state = normalizeState({});
  const anni = state.celebrations.find((c) => c.id === "anniversary");
  assert.equal(celebrationOn(anni, "2026-11-21"), true);
  assert.equal(celebrationOn(state.celebrations.find((c) => c.id === "tabby-birthday"), "2026-04-03"), true);
  assert.equal(celebrationOn(state.celebrations.find((c) => c.id === "together"), "2026-04-01"), true);
  const items = calendarItems("2026-11-21", state, DAYS);
  assert.ok(items.some((item) => item.title === "Our anniversary"));
  assert.equal(DEFAULT_CELEBRATIONS.length, 3);
});

test("state never carries the token or a photo file", () => {
  const state = sanitizeState({ token: "github_pat_secret", passphrase: "nope", photos: [{ id: "p", caption: "hi" }] });
  assert.equal(state.token, undefined);
  assert.equal(hasEmbeddedImage({ photos: [{ id: "p", caption: "x" }] }), false);
  assert.equal(hasEmbeddedImage({ photos: [{ id: "p", caption: "data:image/png;base64,aaaa" }] }), true);
});

test("day completes only when both have answered", () => {
  const def = { id: "w1d2", kind: "prompt", owner: "tabby" };
  assert.equal(isDayComplete({ tabby: { text: "a", finished: true } }, def, {}), false);
  assert.equal(
    isDayComplete({ tabby: { text: "a", finished: true }, brandon: { text: "b", finished: true } }, def, {}),
    true
  );
  const rules = GROUND_RULES.map((r) => r.id);
  const agree = DAYS.find((d) => d.kind === "agreements");
  const rec = { accepts: { tabby: {}, brandon: {} }, tabby: { text: "ok", finished: true }, brandon: { text: "ok", finished: true } };
  for (const id of rules) {
    rec.accepts.tabby[id] = true;
    rec.accepts.brandon[id] = true;
  }
  assert.equal(isDayComplete(rec, agree, {}), true);
});

test("encryption round trip and private draft stays sealed", async () => {
  const env = await encryptJson({ hello: "tabby" }, "a long shared sentence");
  assert.equal(JSON.stringify(env).includes("tabby"), false);
  const back = await decryptJson(env, "a long shared sentence");
  assert.equal(back.hello, "tabby");
  const key = await generateJournalKey();
  const sealed = await sealForWire(
    { days: { w3d1: { tabby: { text: "the incident in her words", finished: false, updatedAt: 1 } } }, journal: [] },
    key
  );
  assert.equal(JSON.stringify(sealed).includes("incident in her words"), false);
  assert.equal(sealed.days.w3d1.tabby.private, true);
  const opened = await unsealForTabby(sealed, key);
  assert.equal(opened.days.w3d1.tabby.text, "the incident in her words");
});

test("sync merges on conflict and writes photos separately", async () => {
  const files = new Map();
  let conflict = true;
  const transport = {
    async get(path) {
      if (!files.has(path)) {
        const err = new Error("missing");
        err.status = 404;
        throw err;
      }
      return { sha: files.get(path).sha, bytes: files.get(path).bytes };
    },
    async put(path, { sha, bytes }) {
      const existing = files.get(path);
      if (existing && sha !== existing.sha) {
        const err = new Error("conflict");
        err.status = 409;
        throw err;
      }
      if (path === "state.json" && conflict) {
        conflict = false;
        files.set(path, {
          sha: "remote-sha",
          bytes: new TextEncoder().encode(JSON.stringify({ remote: true })),
        });
        const err = new Error("conflict");
        err.status = 409;
        throw err;
      }
      const next = `sha-${files.size}-${bytes.length}`;
      files.set(path, { sha: next, bytes });
      return { sha: next };
    },
  };
  const stored = { cipher: new Uint8Array([1, 2, 3, 4]), sha: null };
  const result = await syncNow({
    localState: { days: { a: { tabby: { text: "local", finished: true, updatedAt: 2 } } }, photos: [{ id: "pic" }] },
    transport,
    encryptState: async (obj) => obj,
    decryptState: async (obj) => obj,
    photos: [{ id: "pic" }],
    photoStore: {
      async getCipher() {
        return stored.cipher;
      },
      async setSha(_id, sha) {
        stored.sha = sha;
      },
      async getShas() {
        return {};
      },
    },
  });
  assert.equal(result.status, "synced");
  assert.ok(result.state.days.a);
  assert.ok(files.has("photos/pic.bin"));
  assert.ok(stored.sha);
  const second = await syncNow({
    localState: result.state,
    transport,
    encryptState: async (obj) => obj,
    decryptState: async (obj) => obj,
    photos: [],
    photoStore: { async getShas() { return { pic: stored.sha }; }, async getCipher() { return stored.cipher; } },
  });
  assert.equal(second.status, "up-to-date");
});

test("drafts stay author-only on the wire", async () => {
  const key = await generateJournalKey();
  const other = await generateJournalKey();
  const state = {
    days: {
      w3d1: {
        tabby: { text: "her private incident draft", finished: false, updatedAt: 2 },
        brandon: { text: "his private reply draft", finished: false, updatedAt: 3 },
      },
    },
    journal: [{ id: "j1", by: "tabby", text: "journal draft words", finished: false, share: false, updatedAt: 4 }],
    questions: [{ id: "q1", author: "tabby", text: "secret question words", finished: false, status: "draft", updatedAt: 5, thread: [] }],
    phaseSeals: { incident: { additions: [{ id: "a1", by: "tabby", text: "more incident words", finished: false, updatedAt: 6 }] } },
  };
  const sealed = await sealForWire(state, key, "tabby");
  const blob = JSON.stringify(sealed);
  assert.equal(blob.includes("her private incident draft"), false);
  assert.equal(blob.includes("journal draft words"), false);
  assert.equal(blob.includes("secret question words"), false);
  assert.equal(blob.includes("more incident words"), false);
  assert.equal(blob.includes("his private reply draft"), false);
  const hers = await unsealForTabby(sealed, key);
  assert.equal(hers.days.w3d1.tabby.text, "her private incident draft");
  assert.equal(hers.days.w3d1.brandon.text, undefined);
  const status = partnerStatus({
    def: { kind: "prompt", owner: "tabby", phase: "incident" },
    record: sealed.days.w3d1,
    viewer: "brandon",
    state: sealed,
  });
  assert.equal(status.label, "Tabby is writing");
  assert.equal(JSON.stringify(status).includes("incident draft"), false);
  const stripped = stripForeignDrafts(
    { days: { w3d1: { tabby: { text: "should not travel", finished: false, updatedAt: 1 } } }, journal: [], questions: [] },
    "brandon"
  );
  assert.equal(stripped.days.w3d1.tabby.text, undefined);
  const openedOther = await decryptJson(await encryptJson(sealed, "pass"), "pass");
  assert.equal(JSON.stringify(openedOther).includes("her private"), false);
  assert.ok(other);
});

test("partner notices only finished items", () => {
  const before = [];
  const state = {
    days: { w1d1: { tabby: { text: "now visible", finished: true, finishedAt: 9 } } },
    questions: [{ id: "q1", author: "tabby", text: "a real question", finished: true, finishedAt: 8, thread: [] }],
    journal: [],
  };
  const notes = describeNew(before, state, "brandon");
  assert.ok(notes.some((n) => n.includes("Your turn") || n.includes("finished")));
  assert.ok(notes.some((n) => n.includes("question")));
  const hidden = describeNew(visibleFinishedIds(state, "brandon"), state, "brandon");
  assert.equal(hidden.length, 0);
});

test("mark finished keeps the words over a sealed draft", async () => {
  assert.equal(textToFinish(undefined, "from the box"), "from the box");
  assert.equal(textToFinish("memory", null), "memory");
  const key = await generateJournalKey();
  const sealed = await sealForWire(
    { days: { w1d1: { tabby: { text: "words she wrote", finished: false, updatedAt: 4 } } }, journal: [], questions: [] },
    key,
    "tabby"
  );
  const opened = await unsealRecord(sealed.days.w1d1.tabby, key, false);
  assert.equal(opened.text, "words she wrote");
  const remote = normalizeState({
    days: { w1d1: { tabby: { private: true, ct: "cipher", iv: "iv", finished: false, updatedAt: 4 } } },
  });
  const local = normalizeState({
    days: { w1d1: { tabby: { text: "words she wrote", finished: true, finishedAt: 9, updatedAt: 9 } } },
  });
  const merged = mergeState(remote, local);
  assert.equal(merged.days.w1d1.tabby.text, "words she wrote");
  assert.equal(merged.days.w1d1.tabby.finished, true);
});

test("a newer local rule tap is not erased by an older sync", () => {
  const local = normalizeState({
    days: {
      w1d1: {
        accepts: {
          tabby: {
            finish: { on: true, updatedAt: 50 },
            pause: { on: true, updatedAt: 40 },
          },
        },
      },
    },
  });
  const remote = normalizeState({
    days: {
      w1d1: {
        accepts: {
          tabby: {
            finish: { on: false, updatedAt: 10 },
            pause: { on: false, updatedAt: 80 },
            score: { on: true, updatedAt: 30 },
          },
          brandon: { finish: { on: true, updatedAt: 20 } },
        },
        ack: { brandon: { at: 5 } },
      },
    },
  });
  const merged = mergeState(remote, local);
  const tabby = merged.days.w1d1.accepts.tabby;
  assert.equal(tabby.finish.on, true);
  assert.equal(tabby.pause.on, false);
  assert.equal(tabby.score.on, true);
  assert.equal(merged.days.w1d1.accepts.brandon.finish.on, true);
  assert.equal(merged.days.w1d1.ack.brandon.at, 5);
  const raced = mergeState(
    { days: { w1d1: { accepts: { tabby: { finish: { on: true, updatedAt: 10 } } } } } },
    { days: { w1d1: { accepts: { tabby: { finish: { on: true, updatedAt: 10 }, pause: { on: true, updatedAt: 99 } } } } } }
  );
  assert.equal(raced.days.w1d1.accepts.tabby.pause.on, true);
  assert.equal(raced.days.w1d1.accepts.tabby.finish.on, true);
  const kept = mergeState(
    { days: { w1d1: { accepts: { tabby: { finish: { on: true, updatedAt: 5000 }, pause: { on: false, updatedAt: 5000 } } } } } },
    { days: { w1d1: { accepts: { tabby: { finish: false, pause: true } } } } }
  );
  assert.equal(kept.days.w1d1.accepts.tabby.finish.on, true);
  assert.equal(kept.days.w1d1.accepts.tabby.pause.on, false);
});

test("token cleanup and GitHub errors are specific", () => {
  assert.equal(cleanToken("  Bearer github_pat_abc\n"), "github_pat_abc");
  assert.equal(GITHUB_OWNER, "Btcombo1");
  assert.equal(GITHUB_REPO, "closer-data");
  assert.equal(GITHUB_BRANCH, "main");
  assert.match(explainSyncError({ status: 401 }), /^401/);
  assert.match(explainSyncError({ status: 403, detail: { message: "Resource not accessible by personal access token" } }), /403/);
  assert.match(explainSyncError({ status: 404 }), /404/);
  assert.match(explainSyncError({ name: "TypeError", message: "Failed to fetch" }), /could not reach GitHub/i);
  const body = contentsPutBody({ bytes: utf8ToBytes("hello"), message: "Update Closer" });
  assert.equal(body.branch, "main");
  assert.equal(body.sha, undefined);
  assert.equal(bytesToUtf8(b64ToBytes(body.content)), "hello");
  assert.equal(bytesToB64(utf8ToBytes("hi")), btoa("hi"));
});

test("todayISO uses the local calendar day", () => {
  assert.match(todayISO(new Date(2026, 10, 27, 12)), /^2026-11-27$/);
});

test("journal writes merge per entry and a sealed copy cannot erase text", () => {
  const merged = mergeState(
    {
      journal: [
        { id: "j1", by: "tabby", text: "morning from tabby", finished: true, visibility: "shared", updatedAt: 10 },
        { id: "j2", by: "tabby", text: "evening from tabby", finished: true, visibility: "shared", updatedAt: 20 },
      ],
    },
    {
      journal: [
        {
          id: "j1",
          by: "tabby",
          text: "morning from tabby",
          finished: true,
          visibility: "shared",
          updatedAt: 10,
          ack: { text: "ack from brandon", finished: true, by: "brandon", updatedAt: 15 },
        },
      ],
    }
  );
  const j1 = merged.journal.find((item) => item.id === "j1");
  const j2 = merged.journal.find((item) => item.id === "j2");
  assert.equal(j1.text, "morning from tabby");
  assert.equal(j1.ack.text, "ack from brandon");
  assert.equal(j1.ack.finished, true);
  assert.equal(j2.text, "evening from tabby");
  const wiped = mergeState(
    { journal: [{ id: "j1", by: "tabby", finished: true, visibility: "shared", private: true, updatedAt: 50 }] },
    { journal: [{ id: "j1", by: "tabby", text: "kept words", finished: true, visibility: "shared", updatedAt: 10 }] }
  );
  assert.equal(wiped.journal.find((item) => item.id === "j1").text, "kept words");
  assert.equal(wiped.journal.find((item) => item.id === "j1").finished, true);
  const draft = stripForeignDrafts(
    {
      journal: [
        {
          id: "j1",
          by: "tabby",
          text: "shared entry",
          finished: true,
          visibility: "shared",
          ack: { text: "secret ack draft", finished: false, by: "brandon", updatedAt: 3 },
        },
      ],
    },
    "tabby"
  );
  assert.equal(draft.journal[0].text, "shared entry");
  assert.equal(draft.journal[0].ack.text, undefined);
  assert.equal(draft.journal[0].ack.private, true);
});

test("a deleted entry stays deleted when the other phone still has the old copy", () => {
  const older = {
    journal: [{ id: "j1", by: "tabby", text: "bring this back", finished: true, visibility: "shared", updatedAt: 10 }],
    questions: [{ id: "q1", author: "tabby", text: "just ask this", finished: true, updatedAt: 10, thread: [{ id: "m1", author: "brandon", text: "his reply", finished: true, updatedAt: 12 }] }],
    events: [{ id: "e1", title: "School pickup", note: "a note", by: "brandon", updatedAt: 10 }],
    goals: [{ id: "g1", title: "Paint the porch", note: "soon", by: "brandon", updatedAt: 10 }],
    days: { w1d1: { brandon: { text: "his step words", finished: true, updatedAt: 10 } } },
  };
  const deleted = {
    journal: [{ id: "j1", by: "tabby", removed: true, removedAt: 30, updatedAt: 30, text: "" }],
    questions: [{ id: "q1", author: "tabby", removed: true, removedAt: 30, updatedAt: 30, text: "", thread: [] }],
    events: [{ id: "e1", by: "brandon", removed: true, removedAt: 30, updatedAt: 30, title: "", note: "" }],
    goals: [{ id: "g1", by: "brandon", removed: true, removedAt: 30, updatedAt: 30, title: "", note: "" }],
    days: { w1d1: { brandon: { removed: true, removedAt: 30, updatedAt: 30, text: "" } } },
  };
  const merged = mergeState(older, deleted);
  const again = mergeState(merged, older);
  assert.equal(again.journal.find((item) => item.id === "j1").removed, true);
  assert.equal(again.journal.find((item) => item.id === "j1").text, "");
  assert.equal(again.questions.find((item) => item.id === "q1").text, "");
  assert.equal(JSON.stringify(again.questions).includes("just ask this"), false);
  assert.equal(JSON.stringify(again.questions).includes("his reply"), false);
  assert.equal(again.events.find((item) => item.id === "e1").removed, true);
  assert.equal(again.events.find((item) => item.id === "e1").title || "", "");
  assert.equal(again.goals.find((item) => item.id === "g1").title || "", "");
  assert.equal(again.days.w1d1.brandon.text || "", "");
  assert.equal(again.days.w1d1.brandon.removed, true);
});

test("an unfinished acknowledgment is not readable on the wire", async () => {
  const key = await generateJournalKey();
  const sealed = await sealForWire(
    {
      journal: [
        {
          id: "j1",
          by: "tabby",
          text: "shared entry",
          finished: true,
          visibility: "shared",
          updatedAt: 2,
          ack: { text: "secret ack draft", finished: false, by: "brandon", updatedAt: 3 },
        },
      ],
    },
    key,
    "brandon"
  );
  assert.equal(JSON.stringify(sealed).includes("secret ack draft"), false);
  assert.equal(JSON.stringify(sealed).includes("shared entry"), true);
  const opened = await unsealForAuthor(sealed, key, "brandon");
  assert.equal(opened.journal[0].ack.text, "secret ack draft");
  assert.equal(opened.journal[0].text, "shared entry");
});


test("v17: a later share and a later make-private stick, and the words are kept", () => {
  const privateCopy = { id: "j1", by: "brandon", text: "said later", finished: true, finishedAt: 10, visibility: "private", share: false, updatedAt: 10 };
  const sharedLater = { id: "j1", by: "brandon", text: "said later", finished: true, finishedAt: 10, visibility: "shared", share: true, updatedAt: 30 };
  const shared = mergeState({ journal: [privateCopy] }, { journal: [sharedLater] }).journal[0];
  assert.equal(shared.visibility, "shared");
  assert.equal(shared.share, true);
  assert.equal(shared.text, "said later");
  assert.equal(shared.finished, true);

  const unshared = { id: "j1", by: "brandon", finished: true, finishedAt: 10, visibility: "private", share: false, private: true, updatedAt: 50 };
  const afterUnshare = mergeState({ journal: [sharedLater] }, { journal: [unshared] }).journal[0];
  assert.equal(afterUnshare.visibility, "private");
  assert.equal(afterUnshare.share, false);
  assert.equal(afterUnshare.text || "", "");
  const ownerLocal = { id: "j1", by: "brandon", text: "said later", finished: true, finishedAt: 10, visibility: "private", share: false, updatedAt: 50 };
  const keptByOwner = mergeState({ journal: [sharedLater] }, { journal: [ownerLocal] }).journal[0];
  assert.equal(keptByOwner.text, "said later");
  const hiddenFromTabby = stripForeignDrafts({ journal: [keptByOwner] }, "tabby").journal[0];
  assert.equal(hiddenFromTabby.text, undefined);
  assert.equal(hiddenFromTabby.private, true);
  const keptByBrandon = stripForeignDrafts({ journal: [keptByOwner] }, "brandon").journal[0];
  assert.equal(keptByBrandon.text, "said later");
});

test("v17: making an entry private does not leave its words in the shared file", () => {
  const shared = { id: "j1", by: "brandon", text: "said later", finished: true, visibility: "shared", share: true, updatedAt: 30 };
  const sealedPrivate = { id: "j1", by: "brandon", finished: true, visibility: "private", share: false, private: true, ct: "cipher", iv: "iv", updatedAt: 50 };
  const merged = stripPrivateJournalPlaintext(mergeState({ journal: [shared] }, { journal: [sealedPrivate] }));
  assert.equal(merged.journal[0].visibility, "private");
  assert.equal(merged.journal[0].text, undefined);
  assert.equal(JSON.stringify(merged).includes("said later"), false);
  assert.equal(merged.journal[0].ct, "cipher");
});

test("v17: a finished private journal entry stays encrypted on the wire until it is shared", async () => {
  const key = await generateJournalKey();
  const entry = { id: "j1", by: "brandon", text: "keep this private", finished: true, finishedAt: 10, visibility: "private", share: false, updatedAt: 10 };
  const sealed = await sealForWire({ journal: [entry] }, key, "brandon");
  assert.equal(JSON.stringify(sealed).includes("keep this private"), false);
  assert.equal(sealed.journal[0].visibility, "private");
  const opened = await unsealForAuthor(sealed, key, "brandon");
  assert.equal(opened.journal[0].text, "keep this private");
  const shared = await sealForWire({ journal: [{ ...entry, visibility: "shared", share: true, private: false, updatedAt: 40 }] }, key, "brandon");
  assert.equal(JSON.stringify(shared).includes("keep this private"), true);
  assert.equal(shared.journal[0].visibility, "shared");
  const tabbyCopy = stripForeignDrafts(shared, "tabby");
  assert.equal(tabbyCopy.journal[0].text, "keep this private");
});

/* ---------- v15 words safety ---------- */
import { repairFinished, collectWords } from "../js/logic.js";

const T = Date.parse("2026-12-03T22:00:00Z");
const MIN10 = 10 * 60 * 1000;

test("v15: a provably finished entry (finishedAt set) is finished again; a real draft is never published", () => {
  const state = normalizeState({
    journal: [
      { id: "j1", by: "tabby", text: "shared", finished: true, visibility: "shared", finishedAt: T, updatedAt: T,
        ack: { text: "Dec 3 response", finished: false, finishedAt: T + 5, by: "brandon", updatedAt: T + 10 } },
      { id: "j2", by: "tabby", text: "shared 2", finished: true, visibility: "shared", finishedAt: T, updatedAt: T,
        ack: { text: "real draft", finished: false, by: "brandon", updatedAt: T + 10 } },
      { id: "j3", by: "tabby", text: "tabby draft", finished: false, updatedAt: T },
      { id: "j4", by: "tabby", removed: true, removedAt: T, finishedAt: T, text: "", finished: false },
    ],
    questions: [
      { id: "q1", author: "tabby", text: "asked", finished: false, finishedAt: T, status: "draft", updatedAt: T + 1, thread: [] },
      { id: "q2", author: "tabby", private: true, iv: "x", ct: "y", finished: false, finishedAt: T, updatedAt: T, thread: [] },
    ],
  });
  assert.equal(repairFinished(state), 2);
  assert.equal(state.journal[0].ack.finished, true);
  assert.equal(state.journal[1].ack.finished, false, "a draft with no finishedAt stays a draft");
  assert.equal(state.journal[2].finished, false);
  assert.equal(state.journal[3].finished, false, "a deleted entry stays deleted");
  assert.equal(state.questions[0].finished, true);
  assert.equal(state.questions[0].status, "waiting");
  assert.equal(state.questions[1].finished, false, "sealed words that cannot be read are not guessed");
});

test("v15: a draft with words survives an empty copy, whichever phone clock is ahead by 10 minutes", () => {
  for (const skew of [MIN10, -MIN10]) {
    const mine = { questions: [{ id: "q", author: "tabby", text: "my question", finished: false, updatedAt: T, thread: [
      { id: "m", author: "tabby", role: "followup", text: "my follow-up", finished: false, updatedAt: T },
    ] }] };
    const stale = { questions: [{ id: "q", author: "tabby", private: true, finished: false, updatedAt: T + skew, thread: [
      { id: "m", author: "tabby", role: "followup", private: true, finished: false, updatedAt: T + skew },
    ] }] };
    for (const [a, b] of [[mine, stale], [stale, mine]]) {
      const merged = mergeState(a, b);
      assert.equal(merged.questions[0].text, "my question", `skew ${skew}`);
      assert.equal(merged.questions[0].thread[0].text, "my follow-up", `skew ${skew}`);
    }
  }
});

test("v15: Brandon deleting his reply never touches Tabby's question or her later note, with clocks 10 minutes apart", () => {
  for (const skew of [MIN10, -MIN10]) {
    const brandonPhone = { questions: [{ id: "q", author: "tabby", text: "her question", finished: true, finishedAt: T, status: "answered", updatedAt: T, thread: [
      { id: "a1", removed: true, removedAt: T + 100 + skew, updatedAt: T + 100 + skew, text: "", finished: false, author: "brandon", role: "answer" },
    ] }] };
    const tabbyPhone = { questions: [{ id: "q", author: "tabby", text: "her question", finished: true, finishedAt: T, status: "answered", updatedAt: T, thread: [
      { id: "a1", author: "brandon", role: "answer", text: "his reply", finished: true, finishedAt: T + 50, updatedAt: T + 50 },
      { id: "f1", author: "tabby", role: "followup", text: "her new note", finished: true, finishedAt: T + 200, updatedAt: T + 200 },
    ] }] };
    for (const [a, b] of [[brandonPhone, tabbyPhone], [tabbyPhone, brandonPhone]]) {
      const merged = mergeState(a, b);
      const q = merged.questions[0];
      assert.equal(q.removed, undefined);
      assert.equal(q.text, "her question");
      assert.equal(q.thread.find((m) => m.id === "f1").text, "her new note");
      assert.equal(q.thread.find((m) => m.id === "a1").removed, true);
      const view = stripForeignDrafts(merged, "tabby");
      assert.equal(view.questions[0].thread.find((m) => m.id === "f1").text, "her new note");
    }
  }
});

test("v15: Recover lists only this person's words, including deleted records that still hold text", () => {
  const state = normalizeState({
    days: { w1d1: { tabby: { text: "tabby step", finished: false }, brandon: { text: "brandon step", finished: true } } },
    journal: [{ id: "j", by: "tabby", text: "tabby journal", finished: true, visibility: "shared", ack: { text: "brandon ack", by: "brandon" } }],
    questions: [{ id: "q", author: "tabby", text: "tabby q", thread: [
      { id: "m1", author: "brandon", role: "answer", text: "brandon answer" },
      { id: "m2", author: "tabby", role: "followup", removed: true, text: "typed into a tombstone" },
    ] }],
  });
  const tabby = collectWords(state, "tabby").map((r) => r.text);
  const brandon = collectWords(state, "brandon").map((r) => r.text);
  assert.deepEqual(tabby.sort(), ["tabby journal", "tabby q", "tabby step", "typed into a tombstone"].sort());
  assert.deepEqual(brandon.sort(), ["brandon ack", "brandon answer", "brandon step"].sort());
});

test("v15: Version 14 data upgrades without losing or publishing anything", () => {
  const v14 = {
    v: 1,
    journal: [{ id: "j", by: "tabby", text: "line", finished: true, visibility: "shared", finishedAt: T, updatedAt: T,
      ack: { text: "Dec 3", finished: false, finishedAt: T + 1, by: "brandon", updatedAt: T + 2 } }],
    questions: [{ id: "q", author: "tabby", text: "draft q", finished: false, status: "draft", updatedAt: T, thread: [] }],
  };
  const state = normalizeState(v14);
  repairFinished(state);
  assert.equal(state.journal[0].ack.finished, true);
  assert.equal(state.journal[0].ack.text, "Dec 3");
  assert.equal(state.questions[0].finished, false);
  assert.equal(state.questions[0].text, "draft q");
});


/* ---------- v18: skip for now, quiet sync ---------- */
test("v18: skipping moves on, is not finished, and never blocks either phone", () => {
  const first = DAYS.find((d) => d.kind !== "date");
  const real = DAYS.filter((d) => d.kind !== "date");
  const second = real[1];
  const base = normalizeState({});
  assert.equal(currentIndex(base, DAYS), first.index);
  const skipped = normalizeState({ skips: [{ id: first.id, by: "brandon", at: 5, updatedAt: 5, active: true }] });
  assert.equal(currentIndex(skipped, DAYS), second.index);
  assert.equal(isDayComplete(skipped.days[first.id], first, skipped), false);
  assert.deepEqual(skippedDays(skipped, DAYS).map((d) => d.id), [first.id]);
  // The other phone has not heard yet: merging keeps the skip, either way round.
  const a = mergeState(base, skipped);
  const b = mergeState(skipped, base);
  assert.equal(isSkipped(a, first.id), true);
  assert.equal(isSkipped(b, first.id), true);
  assert.equal(currentIndex(a, DAYS), second.index);
  // Putting it back is a later change and wins over the older skip on both phones.
  const unskipped = normalizeState({ skips: [{ id: first.id, by: "tabby", at: 5, updatedAt: 9, active: false }] });
  assert.equal(isSkipped(mergeState(skipped, unskipped), first.id), false);
  assert.equal(isSkipped(mergeState(unskipped, skipped), first.id), false);
  assert.equal(currentIndex(mergeState(unskipped, skipped), DAYS), first.index);
  // The other person is told, the skipper is not.
  assert.ok(visibleFinishedIds(skipped, "tabby").some((id) => id.startsWith("s:")));
  assert.ok(!visibleFinishedIds(skipped, "brandon").some((id) => id.startsWith("s:")));
  assert.match(describeNew([], skipped, "tabby")[0], /skipped a step for now/);
});

test("v18: a skipped step that is finished later leaves the Skipped list", () => {
  const brk = DAYS.find((d) => d.kind === "break");
  const skippedOnly = normalizeState({ skips: [{ id: brk.id, by: "tabby", at: 1, updatedAt: 1, active: true }] });
  assert.deepEqual(skippedDays(skippedOnly, DAYS).map((d) => d.id), [brk.id]);
  const done = normalizeState({
    skips: [{ id: brk.id, by: "tabby", at: 1, updatedAt: 1, active: true }],
    days: { [brk.id]: { ack: { tabby: 5, brandon: 6 } } },
  });
  assert.equal(isDayComplete(done.days[brk.id], brk, done), true);
  assert.equal(skippedDays(done, DAYS).length, 0);
});

test("v18: idle sync compares by content, not by list order or empty fields", () => {
  const a = { journal: [{ id: "a", text: "x", ack: undefined }, { id: "b", text: "y" }], skips: [] };
  const b = { journal: [{ id: "b", text: "y" }, { id: "a", text: "x" }], skips: [] };
  assert.equal(canonicalLoose(a), canonicalLoose(b));
  const c = { journal: [{ id: "b", text: "y2" }, { id: "a", text: "x" }], skips: [] };
  assert.notEqual(canonicalLoose(a), canonicalLoose(c));
  assert.notEqual(canonicalLoose({ q: [1, 2] }), canonicalLoose({ q: [2, 1] }));
});

test("v18: a finished journal entry stays finished when an older or later-stamped unfinished copy arrives, for both people", () => {
  for (const who of ["tabby", "brandon"]) {
    const finished = { id: "j1", by: who, text: "done words", finished: true, finishedAt: 100, visibility: "shared", share: true, updatedAt: 100 };
    const staleDraft = { id: "j1", by: who, text: "done words", finished: false, share: true, updatedAt: 300 };
    const olderDraft = { id: "j1", by: who, text: "done", finished: false, updatedAt: 50 };
    for (const merged of [
      mergeState({ journal: [finished] }, { journal: [staleDraft] }),
      mergeState({ journal: [staleDraft] }, { journal: [finished] }),
      mergeState({ journal: [olderDraft] }, { journal: [finished] }),
    ]) {
      const e = merged.journal.find((x) => x.id === "j1");
      assert.equal(e.finished, true);
      assert.equal(e.visibility, "shared");
      assert.equal(e.text.startsWith("done"), true);
    }
  }
});
