/** Pure state, merge, privacy, schedule, and calendar rules. No DOM. */

export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function defaultWorkNights() {
  return { 0: true, 1: false, 2: false, 3: false, 4: false, 5: true, 6: true };
}

export function emptyState() {
  return {
    v: 1,
    days: {},
    phaseSeals: {},
    timeline: [],
    projects: [],
    budget: { limit: "", note: "", updatedAt: null, updatedBy: null },
    questions: [],
    journal: [],
    skips: [],
    affirmations: [],
    closure: {
      said: "",
      released: "",
      keeping: "",
      brandonHeard: "",
      tabbyClosed: null,
      brandonClosed: null,
      closedAt: null,
    },
    schedule: {
      workNights: defaultWorkNights(),
      shiftLabel: "Weekend nights at GE Aerospace",
      startISO: null,
      overnightEvery: 28,
      shifts: [],
    },
    datePlans: {},
    customIdeas: [],
    photos: [],
    celebrations: [],
    events: [],
    goals: [],
    presence: {},
    justUs: { lists: {}, notes: {}, checkins: [], ideas: [] },
    updatedAt: null,
  };
}

export const DEFAULT_CELEBRATIONS = [
  {
    id: "anniversary",
    title: "Our anniversary",
    month: 11,
    day: 21,
    year: 2020,
    annual: true,
    kind: "anniversary",
    note: "Married November 21, 2020.",
    system: true,
  },
  {
    id: "tabby-birthday",
    title: "Tabby's birthday",
    month: 4,
    day: 3,
    annual: true,
    kind: "birthday",
    note: "April 3.",
    system: true,
  },
  {
    id: "together",
    title: "Together since",
    month: 4,
    day: 1,
    year: 2018,
    annual: true,
    kind: "milestone",
    note: "You began in April 2018. Change the day if you remember the exact one.",
    system: true,
  },
];

export function normalizeWorkNights(value) {
  const base = defaultWorkNights();
  if (!value || typeof value !== "object") return base;
  for (let i = 0; i < 7; i++) {
    if (value[i] != null) base[i] = !!value[i];
    else if (value[String(i)] != null) base[i] = !!value[String(i)];
  }
  return base;
}

export function normalizeState(input) {
  const base = emptyState();
  const state = input && typeof input === "object" ? structuredClone(input) : {};
  const out = { ...base, ...state };
  out.days = out.days && typeof out.days === "object" ? out.days : {};
  out.phaseSeals = out.phaseSeals && typeof out.phaseSeals === "object" ? out.phaseSeals : {};
  out.timeline = Array.isArray(out.timeline) ? out.timeline : [];
  out.projects = Array.isArray(out.projects) ? out.projects : [];
  out.questions = Array.isArray(out.questions) ? out.questions : [];
  out.journal = Array.isArray(out.journal) ? out.journal : [];
  out.skips = Array.isArray(out.skips) ? out.skips.filter((x) => x && typeof x.id === "string") : [];
  out.affirmations = Array.isArray(out.affirmations) ? out.affirmations : [];
  out.photos = Array.isArray(out.photos) ? out.photos : [];
  out.celebrations = Array.isArray(out.celebrations) ? out.celebrations : [];
  out.events = Array.isArray(out.events) ? out.events : [];
  out.goals = Array.isArray(out.goals) ? out.goals : [];
  out.presence = out.presence && typeof out.presence === "object" ? out.presence : {};
  out.datePlans = out.datePlans && typeof out.datePlans === "object" ? out.datePlans : {};
  out.customIdeas = Array.isArray(out.customIdeas) ? out.customIdeas : [];
  out.budget = { ...base.budget, ...(out.budget || {}) };
  out.closure = { ...base.closure, ...(out.closure || {}) };
  out.schedule = {
    ...base.schedule,
    ...(out.schedule || {}),
    workNights: normalizeWorkNights(out.schedule?.workNights || base.schedule.workNights),
    shifts: Array.isArray(out.schedule?.shifts) ? out.schedule.shifts : [],
  };
  out.justUs = {
    lists: {},
    notes: {},
    checkins: [],
    ideas: [],
    ...(out.justUs || {}),
  };
  delete out.token;
  delete out.passphrase;
  delete out.journalKey;
  for (const item of DEFAULT_CELEBRATIONS) {
    if (!out.celebrations.some((c) => c.id === item.id)) out.celebrations.push(structuredClone(item));
  }
  return out;
}

export function sanitizeState(state) {
  return normalizeState(state);
}

export function now() {
  return Date.now();
}

export function todayISO(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function addDaysISO(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

export function dowISO(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Like canonical, but ignores list order for lists of records with ids and ignores undefined fields. Used to decide if a sync really changed anything. */
export function canonicalLoose(value) {
  if (Array.isArray(value)) {
    const items = value.map((item) => item);
    const keyed = items.length > 0 && items.every((item) => item && typeof item === "object" && !Array.isArray(item) && typeof item.id === "string");
    const parts = items.map(canonicalLoose);
    if (keyed) {
      const order = items.map((item, i) => [item.id, parts[i]]).sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0));
      return `[${order.map((x) => x[1]).join(",")}]`;
    }
    return `[${parts.join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalLoose(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function newer(a, b) {
  return (b?.updatedAt || 0) >= (a?.updatedAt || 0) ? b : a;
}

export function tombstone(item = {}) {
  const when = item.removedAt || item.updatedAt || 0;
  const out = { removed: true, removedAt: when, updatedAt: when, text: "", finished: false };
  for (const key of ["id", "by", "author", "role"]) {
    if (item[key]) out[key] = item[key];
  }
  return out;
}

function removalStamp(item) {
  if (!item?.removed) return 0;
  return item.removedAt || item.updatedAt || 0;
}

/**
 * sticky: the record has its own id and is never reused after a delete, and a
 * finished one can no longer be edited, so its owner’s delete wins even when
 * the two phone clocks disagree.
 */
function preferRemoval(a, b, sticky = false) {
  if (!a || !b) return null;
  const ar = removalStamp(a);
  const br = removalStamp(b);
  if (!ar && !br) return null;
  if (ar && br) return tombstone((br >= ar ? b : a));
  const tomb = ar ? a : b;
  const live = ar ? b : a;
  if (!(sticky && live?.finished) && (live?.updatedAt || 0) > (ar || br)) return null;
  return tombstone({
    ...tomb,
    id: tomb.id || live?.id,
    by: tomb.by || live?.by,
    author: tomb.author || live?.author,
    role: tomb.role || live?.role,
  });
}

function mergeJournalAck(a, b) {
  if (!a) return b || null;
  if (!b) return a || null;
  const gone = preferRemoval(a, b, true);
  if (gone) return gone;
  const withText = [a, b].filter((item) => typeof item.text === "string" && item.text.trim());
  const textPick = withText.sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0))[0];
  const newer = (b.updatedAt || 0) >= (a.updatedAt || 0) ? b : a;
  return {
    ...newer,
    text: textPick?.text || "",
    finished: !!(a.finished || b.finished),
    finishedAt: a.finishedAt || b.finishedAt || newer.finishedAt || null,
    by: "brandon",
    updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0),
  };
}

function mergeJournalEntry(a, b) {
  if (!a) return b || null;
  if (!b) return a || null;
  const gone = preferRemoval(a, b, true);
  if (gone) return gone;
  const withText = [a, b].filter((item) => typeof item.text === "string" && item.text.trim());
  const textPick = withText.sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0))[0];
  const newerEntry = (b.updatedAt || 0) >= (a.updatedAt || 0) ? b : a;
  // Visibility follows the later change, so a later Share or Make private sticks.
  // A later Make private must not carry the old shared plaintext onto the wire.
  // Text still comes from a private copy that has the words, so a sealed stub cannot erase the owner's draft.
  // Only a finished copy can say who may read it. A stale unfinished copy (late change event, phone clock off)
  // must never quietly turn a shared entry private or the other way round.
  const finishedCopies = [a, b].filter((item) => item.finished).sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0));
  const visibility = (finishedCopies[0] || newerEntry).visibility || textPick?.visibility || "private";
  const shared = visibility === "shared";
  const privateWords = withText
    .filter((item) => item.visibility !== "shared")
    .sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0))[0];
  const text = shared ? (textPick?.text || "") : (privateWords?.text || "");
  return {
    ...newerEntry,
    text,
    finished: !!(a.finished || b.finished),
    finishedAt: a.finishedAt || b.finishedAt || newerEntry.finishedAt || null,
    visibility: shared ? "shared" : "private",
    share: shared,
    private: shared ? false : !text,
    ack: a.ack || b.ack ? mergeJournalAck(a.ack, b.ack) : undefined,
    updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0),
  };
}

function mergeAnswer(a, b, sticky = false) {
  if (!a) return b || null;
  if (!b) return a || null;
  const gone = preferRemoval(a, b, sticky);
  if (gone) return gone;
  const af = !!a.finished;
  const bf = !!b.finished;
  if (af !== bf) return af ? a : b;
  if (!af) {
    // Two drafts: never let an empty copy (stripped or stale) beat one that carries words,
    // whatever the phone clocks say.
    const aw = hasWords(a) || !!a.ct;
    const bw = hasWords(b) || !!b.ct;
    if (aw !== bw) return aw ? a : b;
  }
  return newer(a, b);
}

function mergePause(a = {}, b = {}) {
  const at = a.pausedAt || 0;
  const bt = b.pausedAt || 0;
  const src = bt >= at ? b : a;
  return {
    paused: !!src.paused,
    pausedAt: src.pausedAt || null,
    pausedBy: src.pausedBy || null,
  };
}

function unionById(listA = [], listB = [], mergeItem) {
  const map = new Map();
  for (const item of listA) if (item?.id) map.set(item.id, item);
  for (const item of listB) {
    if (!item?.id) continue;
    const prev = map.get(item.id);
    map.set(item.id, prev ? mergeItem(prev, item) : item);
  }
  return [...map.values()];
}

function normRule(value) {
  if (value == null) return null;
  if (typeof value === "boolean") {
    if (!value) return null;
    return { on: true, updatedAt: 1 };
  }
  if (typeof value === "object") return { on: !!value.on, updatedAt: value.updatedAt || 0 };
  return null;
}

export function ruleOn(value) {
  return !!normRule(value)?.on;
}

export function whatsLeft(def, record, state = {}) {
  if (!def) return [];
  const rec = record || {};
  if (rec.paused) return ["This step is paused. Come back when it feels kinder."];
  const items = [];
  const needWords = (who) => {
    const name = who === "tabby" ? "Tabby" : "Brandon";
    if (!textDone(rec[who])) items.push(`${name}: words not marked finished`);
  };
  if (def.kind === "break") {
    if (!ackOn(rec.ack?.tabby)) items.push("Tabby: rest not taken");
    if (!ackOn(rec.ack?.brandon)) items.push("Brandon: rest not taken");
    return items;
  }
  if (def.kind === "agreements") {
    (def.ruleIds || []).forEach((id, index) => {
      if (!ruleOn(rec.accepts?.tabby?.[id])) items.push(`Tabby: rule ${index + 1} not checked`);
      if (!ruleOn(rec.accepts?.brandon?.[id])) items.push(`Brandon: rule ${index + 1} not checked`);
    });
    needWords("tabby");
    needWords("brandon");
    return items;
  }
  if (def.kind === "exercise") {
    if (!rec.exercise?.tabby?.finished) items.push("Tabby: versions not marked finished");
    if (!rec.exercise?.brandon?.finished) items.push("Brandon: versions not marked finished");
    const tabbyRated = rec.exercise?.ratings?.tabby;
    const brandonRated = rec.exercise?.ratings?.brandon;
    if (!tabbyRated?.helping || !tabbyRated?.criticism) items.push("Tabby: both wordings not rated");
    if (!brandonRated?.helping || !brandonRated?.criticism) items.push("Brandon: both wordings not rated");
  } else if (def.kind === "ritual") {
    if (!String(state.closure?.said || "").trim() || !String(state.closure?.released || "").trim()) items.push("Tabby: closing words not written");
    if (!String(state.closure?.brandonHeard || "").trim()) items.push("Brandon: what you heard is not written");
  } else if (def.kind === "close") {
    if (!state.closure?.tabbyClosed) items.push("Tabby: chapter not closed");
    if (!state.closure?.brandonClosed) items.push("Brandon: chapter not closed");
  } else if (def.kind === "affirmations") {
    if (!(state.affirmations || []).some((item) => item.ready && String(item.text || "").trim() && !item.removed)) {
      items.push("Brandon: an affirmation is not marked ready");
    }
    needWords("tabby");
  } else if (def.parts?.length) {
    def.parts.forEach((part, index) => {
      if (!textDone(rec.parts?.[part.id]?.tabby)) items.push(`Tabby: part ${index + 1} not marked finished`);
    });
    needWords("brandon");
  } else {
    needWords("tabby");
    needWords("brandon");
  }
  if (def.sealsPhase && def.kind !== "close" && !state.phaseSeals?.[def.sealsPhase]?.sealedAt) {
    items.push("Tabby: “I’ve said everything” is not tapped yet");
  }
  return items;
}

function mergeRulePerson(a = {}, b = {}) {
  const out = {};
  for (const id of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    const left = normRule(a?.[id]);
    const right = normRule(b?.[id]);
    if (!left && !right) continue;
    if (!left) out[id] = right;
    else if (!right) out[id] = left;
    else out[id] = (right.updatedAt || 0) >= (left.updatedAt || 0) ? right : left;
  }
  return out;
}

function mergeAccepts(a, b) {
  if (!a && !b) return undefined;
  const out = {};
  for (const who of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    out[who] = mergeRulePerson(a?.[who], b?.[who]);
  }
  return out;
}

function ackTime(value) {
  if (!value) return 0;
  if (typeof value === "number") return value;
  return value.at || value.updatedAt || 0;
}

export function ackOn(value) {
  return ackTime(value) > 0;
}

function mergeAck(a = {}, b = {}) {
  const out = {};
  for (const who of ["tabby", "brandon"]) {
    const at = Math.max(ackTime(a?.[who]), ackTime(b?.[who]));
    if (at) out[who] = { at };
  }
  return out;
}

function mergeRating(a, b) {
  if (!a) return b || null;
  if (!b) return a || null;
  const out = { updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0) };
  for (const field of ["helping", "criticism", "note"]) {
    const leftAt = a[`${field}At`] || (a[field] ? a.updatedAt || 0 : 0);
    const rightAt = b[`${field}At`] || (b[field] ? b.updatedAt || 0 : 0);
    const pick = rightAt >= leftAt ? b : a;
    const pickedAt = rightAt >= leftAt ? rightAt : leftAt;
    if (pick[field] != null) out[field] = pick[field];
    if (pickedAt) out[`${field}At`] = pickedAt;
  }
  return out;
}

function mergeWorkNight(a = {}, b = {}) {
  const nights = {};
  const touched = {};
  for (let i = 0; i < 7; i++) {
    const at = a.workTouched?.[i] || a.workTouched?.[String(i)] || 0;
    const bt = b.workTouched?.[i] || b.workTouched?.[String(i)] || 0;
    const aOn = !!(a.workNights?.[i] ?? a.workNights?.[String(i)]);
    const bOn = !!(b.workNights?.[i] ?? b.workNights?.[String(i)]);
    if (bt > at) nights[i] = bOn;
    else if (at > bt) nights[i] = aOn;
    else nights[i] = aOn || bOn;
    touched[i] = Math.max(at, bt);
  }
  const base = (b.updatedAt || 0) >= (a.updatedAt || 0) ? { ...a, ...b } : { ...b, ...a };
  base.workNights = nights;
  base.workTouched = touched;
  base.shifts = unionById(a.shifts || [], b.shifts || [], (x, y) => newer(x, y)).filter((s) => !s.removed);
  return base;
}

function listEntry(value) {
  if (value == null || value === "") return null;
  if (typeof value === "string") return { value, updatedAt: 1 };
  if (typeof value === "object" && "value" in value) return { value: value.value, updatedAt: value.updatedAt || 0 };
  return null;
}

function mergeLists(a = {}, b = {}) {
  const out = {};
  for (const id of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    out[id] = {};
    for (const who of ["tabby", "brandon"]) {
      const left = listEntry(a?.[id]?.[who]);
      const right = listEntry(b?.[id]?.[who]);
      if (!left && !right) continue;
      if (!left) out[id][who] = right;
      else if (!right) out[id][who] = left;
      else out[id][who] = (right.updatedAt || 0) >= (left.updatedAt || 0) ? right : left;
    }
  }
  return out;
}

function mergeDay(a = {}, b = {}) {
  const pause = mergePause(a, b);
  const out = { ...a, ...b, ...pause };
  out.tabby = mergeAnswer(a.tabby, b.tabby);
  out.brandon = mergeAnswer(a.brandon, b.brandon);
  const accepts = mergeAccepts(a.accepts, b.accepts);
  if (accepts && Object.keys(accepts).length) out.accepts = accepts;
  else delete out.accepts;
  const ack = mergeAck(a.ack, b.ack);
  if (ack && Object.keys(ack).length) out.ack = ack;
  else delete out.ack;
  if (a.completedAt || b.completedAt) {
    const dates = [a.completedAt, b.completedAt].filter(Boolean).sort();
    out.completedAt = dates[0];
  }
  out.exercise = mergeExercise(a.exercise, b.exercise);
  out.parts = mergeParts(a.parts, b.parts);
  if ((b.planDateUpdatedAt || 0) >= (a.planDateUpdatedAt || 0)) {
    out.planDate = b.planDate ?? a.planDate ?? null;
  } else {
    out.planDate = a.planDate ?? null;
  }
  return out;
}

function mergeParts(a, b) {
  if (!a && !b) return null;
  const ids = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  const out = {};
  for (const id of ids) {
    out[id] = {
      tabby: mergeAnswer(a?.[id]?.tabby, b?.[id]?.tabby),
      brandon: mergeAnswer(a?.[id]?.brandon, b?.[id]?.brandon),
    };
  }
  return out;
}

function mergeExercise(a, b) {
  if (!a && !b) return null;
  const out = { tabby: null, brandon: null, ratings: { tabby: null, brandon: null } };
  for (const who of ["tabby", "brandon"]) {
    out[who] = mergeAnswer(a?.[who], b?.[who]);
    out.ratings[who] = mergeRating(a?.ratings?.[who], b?.ratings?.[who]);
  }
  return out;
}

function mergeSeal(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  const sealedAt = a.sealedAt || b.sealedAt || null;
  const additions = unionById(a.additions || [], b.additions || [], (x, y) => mergeAnswer(x, y));
  return { sealedAt, additions };
}

export function mergeState(local, remote) {
  const a = normalizeState(local);
  const b = normalizeState(remote);
  const days = {};
  for (const id of new Set([...Object.keys(a.days), ...Object.keys(b.days)])) {
    days[id] = mergeDay(a.days[id], b.days[id]);
  }
  const phaseSeals = {};
  for (const id of new Set([...Object.keys(a.phaseSeals), ...Object.keys(b.phaseSeals)])) {
    const merged = mergeSeal(a.phaseSeals[id], b.phaseSeals[id]);
    if (merged) phaseSeals[id] = merged;
  }
  const datePlans = {};
  for (const id of new Set([...Object.keys(a.datePlans), ...Object.keys(b.datePlans)])) {
    datePlans[id] = newer(a.datePlans[id], b.datePlans[id]);
  }
  const presence = {};
  for (const id of new Set([...Object.keys(a.presence), ...Object.keys(b.presence)])) {
    presence[id] = newer(a.presence[id], b.presence[id]);
  }
  const celebrations = unionById(a.celebrations, b.celebrations, (x, y) => newer(x, y) || y);
  for (const item of DEFAULT_CELEBRATIONS) {
    if (!celebrations.some((c) => c.id === item.id)) celebrations.push(structuredClone(item));
  }
  return normalizeState({
    v: 1,
    days,
    phaseSeals,
    timeline: unionById(a.timeline, b.timeline, (x, y) => preferRemoval(x, y) || newer(x, y)),
    projects: unionById(a.projects, b.projects, (x, y) => preferRemoval(x, y) || newer(x, y)),
    budget: newer(a.budget, b.budget),
    questions: unionById(a.questions, b.questions, (x, y) => {
      const gone = preferRemoval(x, y, true);
      if (gone) return { ...gone, thread: (x.thread || y.thread || []).map((m) => tombstone(m)) };
      const base = { ...mergeAnswer(x, y, true) };
      base.thread = unionById(x.thread || [], y.thread || [], (m, n) => mergeAnswer(m, n, true));
      if (x.status === "closed" || y.status === "closed") base.status = "closed";
      else if (x.status === "answered" || y.status === "answered") base.status = base.status || "answered";
      return base;
    }),
    journal: unionById(a.journal, b.journal, mergeJournalEntry),
    skips: unionById(a.skips, b.skips, (x, y) => newer(x, y)),
    affirmations: unionById(a.affirmations, b.affirmations, (x, y) => preferRemoval(x, y) || newer(x, y)),
    closure: mergeClosure(a.closure, b.closure),
    schedule: mergeWorkNight(a.schedule, b.schedule),
    datePlans,
    customIdeas: unionById(a.customIdeas, b.customIdeas, (x, y) => newer(x, y)),
    photos: unionById(a.photos, b.photos, (x, y) => {
      const base = newer(x, y);
      if (x.removed || y.removed) base.removed = true;
      return base;
    }).filter((p) => !p.removed),
    celebrations,
    events: unionById(a.events || [], b.events || [], (x, y) => preferRemoval(x, y) || newer(x, y)),
    goals: unionById(a.goals || [], b.goals || [], (x, y) => preferRemoval(x, y) || mergeGoal(x, y)),
    presence,
    justUs: {
      lists: mergeLists(a.justUs.lists, b.justUs.lists),
      notes: mergeJustNotes(a.justUs.notes, b.justUs.notes),
      checkins: unionById(a.justUs.checkins, b.justUs.checkins, (x, y) => newer(x, y)),
      ideas: unionById(a.justUs.ideas, b.justUs.ideas, (x, y) => newer(x, y)),
    },
    updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0) || null,
  });
}

function mergeJustNotes(a = {}, b = {}) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = newer(out[k], v) || v;
  return out;
}

function mergeClosure(a, b) {
  const removed = {};
  const text = (field) => {
    const A = { text: a[field] || "", updatedAt: a[`${field}At`] || 0 };
    const B = { text: b[field] || "", updatedAt: b[`${field}At`] || 0 };
    const tomb = Math.max(a.removed?.[field] || 0, b.removed?.[field] || 0);
    const latest = Math.max(A.updatedAt, B.updatedAt);
    if (tomb && tomb >= latest) {
      removed[field] = tomb;
      return "";
    }
    const picked = (B.updatedAt >= A.updatedAt ? B.text : A.text) || A.text || B.text;
    return picked;
  };
  const closedAt = [a.closedAt, b.closedAt].filter(Boolean).sort()[0] || null;
  return {
    said: text("said"),
    saidAt: Math.max(a.saidAt || 0, b.saidAt || 0) || null,
    released: text("released"),
    releasedAt: Math.max(a.releasedAt || 0, b.releasedAt || 0) || null,
    keeping: text("keeping"),
    keepingAt: Math.max(a.keepingAt || 0, b.keepingAt || 0) || null,
    brandonHeard: text("brandonHeard"),
    brandonHeardAt: Math.max(a.brandonHeardAt || 0, b.brandonHeardAt || 0) || null,
    removed,
    tabbyClosed: a.tabbyClosed || b.tabbyClosed || null,
    brandonClosed: a.brandonClosed || b.brandonClosed || null,
    closedAt,
  };
}

export function textDone(answer) {
  return !!(answer && answer.finished && String(answer.text || "").trim());
}

export function isDayComplete(record, def, state = {}) {
  if (!def) return false;
  const rec = record || {};
  if (rec.paused) return false;
  if (def.kind === "break") return ackOn(rec.ack?.tabby) && ackOn(rec.ack?.brandon);
  if (def.kind === "agreements") {
    const rules = def.ruleIds || [];
    const bothAccepted = ["tabby", "brandon"].every((who) =>
      rules.every((id) => ruleOn(rec.accepts?.[who]?.[id]))
    );
    return bothAccepted && textDone(rec.tabby) && textDone(rec.brandon);
  }
  if (def.kind === "exercise") return exerciseComplete(rec);
  if (def.kind === "affirmations") {
    const ready = (state.affirmations || []).some((a) => a.ready && String(a.text || "").trim() && !a.removed);
    return ready && textDone(rec.tabby);
  }
  if (def.kind === "close") {
    return !!(state.closure?.tabbyClosed && state.closure?.brandonClosed);
  }
  if (def.parts?.length) {
    const partsOk = def.parts.every((p) => textDone(rec.parts?.[p.id]?.tabby));
    if (!partsOk || !textDone(rec.brandon)) return false;
  } else if (def.kind === "ritual") {
    const c = state.closure || {};
    if (!String(c.said || "").trim() || !String(c.released || "").trim() || !String(c.brandonHeard || "").trim()) {
      return false;
    }
  } else if (!textDone(rec.tabby) || !textDone(rec.brandon)) {
    return false;
  }
  if (def.sealsPhase && !state.phaseSeals?.[def.sealsPhase]?.sealedAt) return false;
  return true;
}

function exerciseComplete(rec) {
  const ex = rec.exercise;
  if (!ex) return false;
  for (const who of ["tabby", "brandon"]) {
    const w = ex[who];
    if (!w?.finished || !String(w.helping || "").trim() || !String(w.criticism || "").trim()) return false;
    const r = ex.ratings?.[who];
    if (!r?.helping || !r?.criticism) return false;
  }
  return true;
}

export function exerciseRevealed(rec) {
  const ex = rec?.exercise;
  if (!ex) return false;
  return ["tabby", "brandon"].every((who) => ex[who]?.finished);
}

export function isSkipped(state, id) {
  const hit = (state?.skips || []).find((x) => x && x.id === id);
  return !!(hit && hit.active);
}

/** Steps put aside for now, in path order. A step that has since been finished is never listed. */
export function skippedDays(state, days) {
  return days.filter((d) => d.kind !== "date" && isSkipped(state, d.id) && !isDayComplete(state.days?.[d.id], d, state));
}

export function currentIndex(state, days) {
  for (let i = 0; i < days.length; i++) {
    if (days[i].kind === "date") continue;
    if (!isDayComplete(state.days?.[days[i].id], days[i], state)) {
      // A skipped step never blocks the path and never counts as finished.
      if (isSkipped(state, days[i].id)) continue;
      return i;
    }
  }
  return days.length;
}

export function textToFinish(memoryText, domText) {
  if (domText != null) return String(domText).trim();
  return String(memoryText || "").trim();
}

export function answerView(answer, viewer, author) {
  if (!answer || answer.removed) return { state: "empty" };
  const mine = viewer === author;
  if (answer.private && !mine) return { state: "private" };
  if (!answer.finished && !mine) return { state: "hidden" };
  if ((answer.private || answer.locked) && mine && answer.text == null && answer.helping == null) return { state: "locked" };
  return { state: "visible", text: answer.text || "" };
}

export function writingOwner(item, fallback = "tabby") {
  return item?.author || item?.by || fallback;
}

export function canRead(item, viewer, author) {
  if (!item) return false;
  if (viewer === author) return item.text != null || item.locked || item.private || item.finished;
  if (!item.finished || item.private || item.visibility === "private") return false;
  return item.text != null;
}

export function partnerStatus({ def, record, viewer, state = {} }) {
  const partner = viewer === "tabby" ? "brandon" : "tabby";
  const name = partner === "tabby" ? "Tabby" : "Brandon";
  const answer = record?.[partner];
  const writingStep = !!(answer && !answer.finished && (answer.private || answer.ct || answer.text));
  const writingQuestion = (state.questions || []).some((q) => {
    const owner = writingOwner(q, "tabby");
    if (owner === partner && !q.finished && (q.private || q.ct || q.text)) return true;
    return (q.thread || []).some((m) => {
      const ma = m.author || (m.role === "answer" ? "brandon" : "tabby");
      return ma === partner && !m.finished && (m.private || m.ct || m.text);
    });
  });
  if (writingStep) {
    return { code: "writing", label: `${name} is writing`, detail: "You will see it when they tap Mark finished." };
  }
  if (writingQuestion) {
    return { code: "writing", label: `${name} is writing`, detail: "Something in Ask or the journal is still only on their phone." };
  }
  if (!def) return { code: "idle", label: "No step open", detail: "" };
  const turn = turnState(def, record, viewer, state);
  if (turn.code === "your-turn") return { code: "your-turn", label: "Waiting on you", detail: "Your turn on this step." };
  if (turn.code === "waiting") return { code: "waiting", label: turn.label, detail: "Nothing to read until they mark it finished." };
  if (turn.code === "paused") return { code: "paused", label: "Paused", detail: "No penalty. Come back when it feels kinder." };
  if (turn.code === "done") return { code: "done", label: "This step is kept", detail: "" };
  return { code: "waiting", label: `Waiting on ${name}`, detail: "" };
}

export function visibleFinishedIds(state, viewer) {
  const ids = [];
  for (const [dayId, day] of Object.entries(state?.days || {})) {
    for (const who of ["tabby", "brandon"]) {
      if (who !== viewer && day?.[who]?.finished && !day[who].removed) ids.push(`day:${dayId}:${who}:${day[who].finishedAt || 0}`);
    }
  }
  for (const q of state?.questions || []) {
    const owner = writingOwner(q, "tabby");
    if (!q.removed && owner !== viewer && q.finished && !q.private) ids.push(`q:${q.id}:${q.finishedAt || 0}`);
    for (const m of q.thread || []) {
      const ma = m.author || (m.role === "answer" ? "brandon" : "tabby");
      if (!m.removed && ma !== viewer && m.finished && !m.private) ids.push(`m:${m.id}:${m.finishedAt || 0}`);
    }
  }
  for (const entry of state?.journal || []) {
    if (entry.removed) continue;
    const owner = entry.by || "tabby";
    if (owner !== viewer && entry.finished && entry.visibility === "shared" && !entry.private) {
      ids.push(`j:${entry.id}:${entry.finishedAt || 0}`);
    }
  }
  for (const skip of state?.skips || []) {
    if (skip?.active && (skip.by || "") !== viewer) ids.push(`s:${skip.id}:${skip.updatedAt || 0}`);
  }
  return ids.sort();
}

export function describeNew(prevIds, state, viewer) {
  const prev = new Set(prevIds || []);
  const name = viewer === "tabby" ? "Brandon" : "Tabby";
  return visibleFinishedIds(state, viewer)
    .filter((id) => !prev.has(id))
    .map((id) => {
      if (id.startsWith("q:")) return `${name} sent you a question.`;
      if (id.startsWith("m:")) return `${name} marked a reply finished.`;
      if (id.startsWith("j:")) return `${name} shared a journal entry.`;
      if (id.startsWith("s:")) return `${name} skipped a step for now. It is saved under Skipped.`;
      return `${name} marked something finished. Your turn.`;
    });
}

export function stripPrivateJournalPlaintext(state) {
  const copy = structuredClone(normalizeState(state));
  copy.journal = (copy.journal || []).map((entry) => {
    if (!entry || entry.removed) return entry;
    if (entry.finished && entry.visibility !== "shared") {
      const { text, ...rest } = entry;
      return { ...rest, private: true };
    }
    return entry;
  });
  return copy;
}

export function stripForeignDrafts(state, viewer) {
  const copy = structuredClone(normalizeState(state));
  for (const day of Object.values(copy.days || {})) {
    for (const who of ["tabby", "brandon"]) {
      if (who !== viewer && day[who] && !day[who].finished && day[who].text) {
        delete day[who].text;
        day[who].private = true;
      }
      const side = day.exercise?.[who];
      if (who !== viewer && side && !side.finished && (side.helping || side.criticism)) {
        delete side.helping;
        delete side.criticism;
        side.private = true;
      }
    }
    for (const part of Object.values(day.parts || {})) {
      for (const who of ["tabby", "brandon"]) {
        if (who !== viewer && part[who] && !part[who].finished && part[who].text) {
          delete part[who].text;
          part[who].private = true;
        }
      }
    }
  }
  copy.journal = (copy.journal || []).map((entry) => {
    if (entry.removed) return tombstone(entry);
    const owner = entry.by || "tabby";
    let next = entry;
    if (owner !== viewer && entry.text && (!entry.finished || entry.visibility === "private")) {
      const { text, ...rest } = entry;
      next = { ...rest, private: true };
    }
    if (viewer !== "brandon" && next.ack?.text && !next.ack.finished) {
      const { text, ...rest } = next.ack;
      next = { ...next, ack: { ...rest, private: true } };
    }
    return next;
  });
  copy.questions = (copy.questions || []).map((q) => {
    if (q.removed) return { ...tombstone(q), thread: (q.thread || []).map((m) => tombstone(m)) };
    const owner = writingOwner(q, "tabby");
    let next = q;
    if (owner !== viewer && !q.finished && q.text) {
      const { text, ...rest } = q;
      next = { ...rest, private: true };
    }
    next.thread = (q.thread || []).map((m) => {
      if (m.removed) return tombstone(m);
      const ma = m.author || (m.role === "answer" ? "brandon" : "tabby");
      if (ma !== viewer && !m.finished && m.text) {
        const { text, ...rest } = m;
        return { ...rest, private: true };
      }
      return m;
    });
    return next;
  });
  for (const seal of Object.values(copy.phaseSeals || {})) {
    seal.additions = (seal.additions || []).map((add) => {
      if (add.removed) return tombstone(add);
      if ((add.by || "tabby") !== viewer && !add.finished && add.text) {
        const { text, ...rest } = add;
        return { ...rest, private: true };
      }
      return add;
    });
  }
  return copy;
}

export function turnState(def, record, viewer, state = {}) {
  const rec = record || {};
  if (isDayComplete(rec, def, state)) return { code: "done", label: "This day is kept" };
  if (rec.paused) return { code: "paused", label: "Paused, with no penalty" };
  if (def.kind === "break") {
    const mine = ackOn(rec.ack?.[viewer]);
    const other = viewer === "tabby" ? "brandon" : "tabby";
    if (!mine) return { code: "your-turn", label: "Your turn" };
    if (!ackOn(rec.ack?.[other])) {
      const name = other === "tabby" ? "Tabby" : "Brandon";
      return { code: "waiting", label: `Waiting for ${name}` };
    }
  }
  if (def.kind === "exercise") return exerciseTurn(rec, viewer);
  if (def.kind === "agreements") return agreementTurn(def, rec, viewer);
  if (def.kind === "affirmations") {
    const ready = (state.affirmations || []).some((a) => a.ready && String(a.text || "").trim());
    if (viewer === "brandon" && !ready) return { code: "your-turn", label: "Your turn" };
    if (viewer === "tabby" && !ready) return { code: "waiting", label: "Waiting for Brandon" };
    if (viewer === "tabby" && !textDone(rec.tabby)) return { code: "your-turn", label: "Your turn" };
    if (viewer === "brandon" && !textDone(rec.tabby)) return { code: "waiting", label: "Waiting for Tabby" };
  }
  if (def.kind === "close") {
    const mine = viewer === "tabby" ? state.closure?.tabbyClosed : state.closure?.brandonClosed;
    const theirs = viewer === "tabby" ? state.closure?.brandonClosed : state.closure?.tabbyClosed;
    if (!mine) return { code: "your-turn", label: "Your turn" };
    if (!theirs) return { code: "waiting", label: `Waiting for ${viewer === "tabby" ? "Brandon" : "Tabby"}` };
  }
  const order = def.owner === "brandon" ? ["brandon", "tabby"] : ["tabby", "brandon"];
  if (def.parts?.length && order[0] === "tabby") {
    const partsDone = def.parts.every((p) => textDone(rec.parts?.[p.id]?.tabby));
    if (viewer === "tabby" && !partsDone) return { code: "your-turn", label: "Your turn" };
    if (viewer === "brandon" && !partsDone) return { code: "waiting", label: "Waiting for Tabby" };
    if (!textDone(rec.brandon)) {
      return viewer === "brandon"
        ? { code: "your-turn", label: "Your turn" }
        : { code: "waiting", label: "Waiting for Brandon" };
    }
  }
  const first = order[0];
  const second = order[1];
  const firstDone = textDone(rec[first]) || (def.kind === "ritual" && first === "tabby" && String(state.closure?.said || "").trim() && String(state.closure?.released || "").trim());
  const secondDone = textDone(rec[second]) || (def.kind === "ritual" && String(state.closure?.brandonHeard || "").trim() && textDone(rec.tabby));
  if (def.kind === "ritual") {
    const tabbyDone = String(state.closure?.said || "").trim() && String(state.closure?.released || "").trim();
    const brandonDone = String(state.closure?.brandonHeard || "").trim();
    if (viewer === "tabby" && !tabbyDone) return { code: "your-turn", label: "Your turn" };
    if (viewer === "brandon" && !tabbyDone) return { code: "waiting", label: "Waiting for Tabby" };
    if (viewer === "brandon" && !brandonDone) return { code: "your-turn", label: "Your turn" };
    if (viewer === "tabby" && !brandonDone) return { code: "waiting", label: "Waiting for Brandon" };
    return { code: "done", label: "This day is kept" };
  }
  if (!firstDone) {
    return viewer === first
      ? { code: "your-turn", label: "Your turn" }
      : { code: "waiting", label: `Waiting for ${cap(first)}` };
  }
  if (!secondDone) {
    return viewer === second
      ? { code: "your-turn", label: "Your turn" }
      : { code: "waiting", label: `Waiting for ${cap(second)}` };
  }
  if (def.sealsPhase && !state.phaseSeals?.[def.sealsPhase]?.sealedAt) {
    return viewer === "tabby"
      ? { code: "your-turn", label: "Your turn" }
      : { code: "waiting", label: "Waiting for Tabby" };
  }
  return { code: "done", label: "This day is kept" };
}

function cap(who) {
  return who === "tabby" ? "Tabby" : "Brandon";
}

function agreementTurn(def, rec, viewer) {
  const rules = def.ruleIds || [];
  const mine = rules.every((id) => ruleOn(rec.accepts?.[viewer]?.[id])) && textDone(rec[viewer]);
  const other = viewer === "tabby" ? "brandon" : "tabby";
  const theirs = rules.every((id) => ruleOn(rec.accepts?.[other]?.[id])) && textDone(rec[other]);
  if (!mine) return { code: "your-turn", label: "Your turn" };
  if (!theirs) return { code: "waiting", label: `Waiting for ${cap(other)}` };
  return { code: "done", label: "This day is kept" };
}

function exerciseTurn(rec, viewer) {
  const mine = rec.exercise?.[viewer]?.finished;
  const other = viewer === "tabby" ? "brandon" : "tabby";
  const theirs = rec.exercise?.[other]?.finished;
  if (!mine) return { code: "your-turn", label: "Your turn" };
  if (!theirs) return { code: "waiting", label: `Waiting for ${cap(other)}` };
  const rated = rec.exercise?.ratings?.[viewer]?.helping && rec.exercise?.ratings?.[viewer]?.criticism;
  const theyRated = rec.exercise?.ratings?.[other]?.helping && rec.exercise?.ratings?.[other]?.criticism;
  if (!rated) return { code: "your-turn", label: "Your turn" };
  if (!theyRated) return { code: "waiting", label: `Waiting for ${cap(other)}` };
  return { code: "done", label: "This day is kept" };
}

export function myPartDone(def, record, viewer, state = {}) {
  const turn = turnState(def, record, viewer, state);
  return turn.code === "waiting" || turn.code === "done";
}

export function shouldOfferRest(state, days, today, continueAfterId) {
  const idx = currentIndex(state, days);
  if (idx <= 0 || idx >= days.length) {
    if (idx === days.length && days.length) {
      const last = days[days.length - 1];
      const rec = state.days?.[last.id];
      if (rec?.completedAt === today && continueAfterId !== last.id) return last;
    }
    return null;
  }
  const prev = days[idx - 1];
  const rec = state.days?.[prev.id];
  if (rec?.completedAt === today && continueAfterId !== prev.id) return prev;
  return null;
}

export const DAY_SHIFT_FROM = "2026-12-04";

function asSchedule(value) {
  if (!value) return { workNights: defaultWorkNights(), shifts: [] };
  if (value.workNights || Array.isArray(value.shifts)) {
    return { workNights: normalizeWorkNights(value.workNights), shifts: value.shifts || [] };
  }
  return { workNights: normalizeWorkNights(value), shifts: [] };
}

function minutesOf(hhmm) {
  const [h, m] = String(hhmm || "").split(":").map(Number);
  if (!Number.isFinite(h)) return null;
  return h * 60 + (Number.isFinite(m) ? m : 0);
}

export function shiftOnDay(shift, iso) {
  if (!shift || shift.removed) return false;
  if (shift.from && iso < shift.from) return false;
  if (shift.until && iso > shift.until) return false;
  return (shift.weekdays || []).map(Number).includes(dowISO(iso));
}

function shiftShape(shift) {
  const start = minutesOf(shift.start);
  const end = minutesOf(shift.end);
  if (start == null || end == null) return { late: false, daytime: false };
  const crosses = end <= start;
  const late = crosses || end >= 20 * 60;
  const daytime = !crosses && end <= 19 * 60;
  return { late, daytime };
}

function shiftsFor(schedule, iso) {
  return (schedule.shifts || []).filter((shift) => shiftOnDay(shift, iso));
}

function dayIsLate(schedule, iso) {
  const sched = asSchedule(schedule);
  const mine = shiftsFor(sched, iso);
  if (mine.some((shift) => shiftShape(shift).late)) return true;
  return !mine.length && iso < DAY_SHIFT_FROM && !!sched.workNights[dowISO(iso)];
}

export function dayFlags(schedule, iso) {
  const sched = asSchedule(schedule);
  const dow = dowISO(iso);
  const mine = shiftsFor(sched, iso);
  let working = false;
  let late = false;
  let daytime = false;
  if (mine.length) {
    working = true;
    for (const shift of mine) {
      const shape = shiftShape(shift);
      if (shape.late) late = true;
      if (shape.daytime) daytime = true;
    }
  } else if (iso < DAY_SHIFT_FROM && sched.workNights[dow]) {
    working = true;
    late = true;
  }
  return {
    dow,
    working,
    late,
    daytime,
    recovering: dayIsLate(sched, addDaysISO(iso, -1)),
    nextWorking: dayIsLate(sched, addDaysISO(iso, 1)),
  };
}

export function flagsFor(iso, workNightsOrSchedule) {
  return dayFlags(workNightsOrSchedule, iso);
}

function overnightOK(iso, workNightsOrSchedule) {
  const sched = asSchedule(workNightsOrSchedule);
  const today = dayFlags(sched, iso);
  const next = dayFlags(sched, addDaysISO(iso, 1));
  return !today.working && !next.working && !today.recovering;
}

export function planOvernightDates(startISO, count, workNights, every = 28) {
  const set = new Set();
  let target = Math.max(14, every - 7);
  while (target < count) {
    let placed = false;
    for (let i = target; i < Math.min(count, target + 21); i++) {
      const iso = addDaysISO(startISO, i);
      if (overnightOK(iso, workNights)) {
        set.add(iso);
        target = i + every;
        placed = true;
        break;
      }
    }
    if (!placed) break;
  }
  return set;
}

export function buildRhythm({ startISO, count = 42, workNights, schedule, ideas = [], overnightEvery = 28 }) {
  const sched = schedule || { workNights: normalizeWorkNights(workNights), shifts: schedule?.shifts || [] };
  const overnights = planOvernightDates(startISO, count, sched, overnightEvery);
  const out = [];
  let lastBig = -999;
  let microToggle = 0;
  let bigToggle = 0;
  let leader = "tabby";
  const byLength = (length) => ideas.filter((idea) => idea.length === length && !idea.removed);
  for (let i = 0; i < count; i++) {
    const date = addDaysISO(startISO, i);
    const f = dayFlags(sched, date);
    const near =
      overnights.has(date) ||
      overnights.has(addDaysISO(startISO, i - 1)) ||
      overnights.has(addDaysISO(startISO, i + 1));
    let length;
    let when;
    if (overnights.has(date)) {
      length = "overnight";
      when = "off-stretch";
      lastBig = i;
    } else if (f.working && f.late) {
      length = microToggle % 2 === 0 ? "5" : "10";
      microToggle += 1;
      when = "before-shift";
    } else if (f.working) {
      length = microToggle % 2 === 0 ? "5" : "10";
      microToggle += 1;
      when = "evening";
    } else if (!near && i - lastBig >= 3) {
      if (f.recovering) {
        length = "night";
        when = "evening-after-sleep";
      } else if (bigToggle % 2 === 0) {
        length = "day";
        when = "daytime";
      } else {
        length = "night";
        when = "evening";
      }
      bigToggle += 1;
      lastBig = i;
    } else {
      length = microToggle % 2 === 0 ? "10" : "5";
      microToggle += 1;
      when = f.recovering ? "easy-evening" : "small";
    }
    const pool = byLength(length);
    const idea = pool.length ? pool[i % pool.length] : null;
    out.push({
      date,
      weekday: f.dow,
      length,
      when,
      ideaId: idea?.id || null,
      leader,
      source: "rhythm",
      status: "suggested",
      working: f.working,
    });
    leader = leader === "tabby" ? "brandon" : "tabby";
  }
  return out;
}

export function applyPlanOverrides(suggestions, plans = {}) {
  return suggestions.map((s) => {
    const p = plans[s.date];
    if (!p) return s;
    return {
      ...s,
      ...p,
      date: s.date,
      source: p.source || "planned",
    };
  });
}

export function nextFittingDates(workNightsOrSchedule, fromISO, length, n = 4) {
  const sched = asSchedule(workNightsOrSchedule);
  const out = [];
  for (let i = 0; i < 70 && out.length < n; i++) {
    const iso = addDaysISO(fromISO, i);
    const f = dayFlags(sched, iso);
    let ok = false;
    if (length === "5" || length === "10") ok = true;
    if (length === "day") ok = !f.working && !f.recovering;
    if (length === "night") ok = !f.late;
    if (length === "overnight") ok = overnightOK(iso, sched);
    if (ok) out.push({ iso, dow: f.dow, working: f.working, recovering: f.recovering });
  }
  return out;
}

export function lengthFits(length, iso, workNightsOrSchedule) {
  const sched = asSchedule(workNightsOrSchedule);
  const f = dayFlags(sched, iso);
  if (length === "5" || length === "10") return { ok: true };
  if (length === "night" && f.late) return { ok: false, reason: "Brandon works that evening. A short date before the shift fits better." };
  if (length === "day" && f.working) return { ok: false, reason: "Brandon works this day. An evening, or another day, fits better." };
  if (length === "day" && f.recovering) return { ok: false, reason: "He may be sleeping after a late shift. Later, or another day, is kinder." };
  if (length === "overnight" && !overnightOK(iso, sched)) {
    return { ok: false, reason: "An overnight needs the night and the next day free." };
  }
  return { ok: true };
}

export function goalOn(goal) {
  if (!goal || goal.removed || goal.done) return null;
  const iso = goal.proposal?.iso;
  if (!iso) return null;
  if (goal.agreed?.tabby?.iso === iso && goal.agreed?.brandon?.iso === iso) return iso;
  return null;
}

function mergeGoal(a, b) {
  if (!a) return b;
  if (!b) return a;
  const gone = preferRemoval(a, b);
  if (gone) return gone;
  const newerGoal = (a.updatedAt || 0) >= (b.updatedAt || 0) ? a : b;
  const proposal = (a.proposal?.at || 0) >= (b.proposal?.at || 0) ? a.proposal || null : b.proposal || null;
  const agreed = {};
  for (const who of ["tabby", "brandon"]) {
    const left = a.agreed?.[who];
    const right = b.agreed?.[who];
    agreed[who] = (right?.at || 0) >= (left?.at || 0) ? right || null : left || null;
  }
  const passed = {};
  for (const who of ["tabby", "brandon"]) {
    passed[who] = Math.max(a.passed?.[who] || 0, b.passed?.[who] || 0) || null;
  }
  const done = !!(a.done || b.done);
  return {
    ...a,
    ...newerGoal,
    proposal,
    agreed,
    passed,
    done,
    doneAt: done ? a.doneAt || b.doneAt || newerGoal.doneAt || null : null,
    doneBy: done ? a.doneBy || b.doneBy || newerGoal.doneBy || null : null,
  };
}

export function celebrationOn(item, iso) {
  if (!item || item.removed) return false;
  const [y, m, d] = iso.split("-").map(Number);
  if (item.month !== m || item.day !== d) return false;
  if (item.annual) return !item.year || y >= item.year;
  return item.year === y;
}

export function calendarItems(iso, state, days = []) {
  const items = [];
  const sched = state.schedule || {};
  const f = dayFlags(sched, iso);
  if (f.working) {
    const mine = (sched.shifts || []).filter((shift) => shiftOnDay(shift, iso));
    if (mine.length) {
      for (const shift of mine) {
        const hours = shift.start && shift.end ? `${shift.start}–${shift.end}` : "";
        items.push({ type: "shift", title: "Brandon works", detail: hours, id: shift.id });
      }
    } else {
      items.push({ type: "shift", title: "Work night", detail: sched.shiftLabel || "Shift" });
    }
  }
  for (const event of state.events || []) {
    if (event.removed || event.iso !== iso) continue;
    const when = event.time ? `${event.time}${event.note ? ` · ${event.note}` : ""}` : event.note || "";
    items.push({ type: "event", title: event.title, detail: when, id: event.id, by: event.by || "" });
  }
  for (const goal of state.goals || []) {
    if (goalOn(goal) !== iso) continue;
    items.push({ type: "goal", title: goal.title, detail: goal.note || "A goal you both agreed on", id: goal.id, by: goal.by || "" });
  }
  for (const c of state.celebrations || []) {
    if (celebrationOn(c, iso)) items.push({ type: "celebration", title: c.title, detail: c.note || "", id: c.id, kind: c.kind });
  }
  const plan = state.datePlans?.[iso];
  if (plan && !plan.removed) {
    items.push({
      type: "date",
      title: plan.title || "A date",
      detail: `${plan.length || "date"} · ${plan.leader === "brandon" ? "Brandon" : "Tabby"} leads`,
      id: iso,
      length: plan.length,
    });
  }
  if (state.presence?.[iso]) {
    items.push({
      type: "presence",
      title: "Phone down",
      detail: state.presence[iso].title || "Phone-free time",
      id: iso,
    });
  }
  for (const def of days) {
    const rec = state.days?.[def.id];
    if (rec?.completedAt === iso) {
      items.push({
        type: def.kind === "break" ? "break" : "workbook",
        title: def.title,
        detail: def.kind === "break" ? "Rest day" : def.phase || "",
        id: def.id,
      });
    }
  }
  for (const [phaseId, seal] of Object.entries(state.phaseSeals || {})) {
    if (!seal?.sealedAt) continue;
    const stamp = new Date(seal.sealedAt);
    if (todayISO(stamp) === iso) {
      items.push({ type: "phase", title: "A chapter kept", detail: phaseId, id: phaseId });
    }
  }
  for (const photo of state.photos || []) {
    if (photo.removed) continue;
    if (photo.on === iso || (photo.at && todayISO(new Date(photo.at)) === iso)) {
      items.push({ type: "photo", title: photo.caption || "A photo", detail: "", id: photo.id });
    }
  }
  return items;
}

export function ensureClosureMilestone(state) {
  const c = state.closure || {};
  if (!c.tabbyClosed || !c.brandonClosed) return state;
  if ((state.celebrations || []).some((x) => x.id === "closure-completed")) return state;
  const iso = (c.closedAt || todayISO()).slice(0, 10);
  const [year, month, day] = iso.split("-").map(Number);
  state.celebrations.push({
    id: "closure-completed",
    title: "Closure completed",
    month,
    day,
    year,
    annual: false,
    kind: "milestone",
    note: "You both marked this chapter closed.",
    system: true,
    updatedAt: now(),
  });
  return state;
}

export function hasEmbeddedImage(state) {
  return JSON.stringify(state).includes("data:image");
}

export function newId(prefix = "id") {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-4)}`;
}

/* ---------- Words safety (v15) ---------- */

function msgOwner(m) {
  return m?.author || (m?.role === "answer" ? "brandon" : "tabby");
}

function hasWords(r) {
  if (!r) return false;
  return !!(String(r.text || "").trim() || String(r.helping || "").trim() || String(r.criticism || "").trim());
}

/**
 * Everything this person has written that sits in the state, as plain rows.
 * Includes deleted records that still carry text, so nothing can hide.
 */
export function collectWords(state, who) {
  const s = state || {};
  const rows = [];
  const add = (key, place, rec, ref, text) => {
    const words = String(text ?? rec?.text ?? "").trim();
    if (!words) return;
    rows.push({
      key,
      place,
      text: words,
      finished: !!rec?.finished,
      removed: !!rec?.removed,
      updatedAt: rec?.updatedAt || rec?.finishedAt || rec?.at || 0,
      ref,
    });
  };
  for (const [dayId, day] of Object.entries(s.days || {})) {
    if (day?.[who]) add(`answer:${dayId}:${who}`, "Today’s step", day[who], { kind: "answer", day: dayId, who });
    if (who === "tabby") {
      for (const [partId, part] of Object.entries(day?.parts || {})) {
        if (part?.tabby) add(`part:${dayId}:${partId}`, "Today’s step", part.tabby, { kind: "part", day: dayId, part: partId });
      }
    }
    const side = day?.exercise?.[who];
    if (side) {
      for (const field of ["helping", "criticism"]) {
        if (String(side[field] || "").trim()) add(`ex:${dayId}:${field}`, "Today’s step", side, { kind: "exercise", day: dayId, field }, side[field]);
      }
    }
  }
  for (const entry of s.journal || []) {
    if ((entry?.by || "tabby") === who) add(`journal:${entry.id}`, "Journal", entry, { kind: "journal", id: entry.id });
    if (who === "brandon" && entry?.ack) add(`ack:${entry.id}`, "Journal, your response", entry.ack, { kind: "ack", id: entry.id });
  }
  for (const q of s.questions || []) {
    if (writingOwner(q, "tabby") === who) add(`ask:${q.id}`, "Ask Brandon", q, { kind: "ask", id: q.id });
    for (const m of q?.thread || []) {
      if (msgOwner(m) === who) add(`reply:${q.id}:${m.id}`, "Ask Brandon, a reply", m, { kind: "reply", id: q.id, mid: m.id });
    }
  }
  for (const [phase, seal] of Object.entries(s.phaseSeals || {})) {
    for (const item of seal?.additions || []) {
      if ((item?.by || "tabby") === who) add(`add:${phase}:${item.id}`, "Added later to a step", item, { kind: "addition", phase, id: item.id });
    }
  }
  if (who === "brandon") {
    for (const item of s.affirmations || []) add(`aff:${item.id}`, "Affirmations for Tabby", item, { kind: "affirmation", id: item.id });
  }
  const c = s.closure || {};
  const fields = who === "brandon" ? ["brandonHeard"] : ["said", "released", "keeping"];
  for (const field of fields) {
    if (String(c[field] || "").trim()) add(`closure:${field}`, "Closure", { text: c[field], updatedAt: c[`${field}At`] || 0 }, { kind: "closure", field });
  }
  return rows;
}

/**
 * Mark finished again anything that provably was finished: it has a finishedAt
 * stamp (only the I’m finished tap sets one), its words, and is not deleted.
 * A real draft (no finishedAt) is never published. Returns how many were fixed.
 */
export function repairFinished(state) {
  let fixed = 0;
  const fix = (r, extra) => {
    if (!r || r.removed || r.finished || !r.finishedAt || r.ct || !hasWords(r)) return;
    r.finished = true;
    r.private = false;
    if (extra) extra(r);
    fixed += 1;
  };
  for (const day of Object.values(state?.days || {})) {
    for (const who of ["tabby", "brandon"]) {
      fix(day?.[who]);
      fix(day?.exercise?.[who]);
    }
    for (const part of Object.values(day?.parts || {})) {
      fix(part?.tabby);
      fix(part?.brandon);
    }
  }
  for (const entry of state?.journal || []) {
    fix(entry, (e) => {
      if (!e.visibility || e.visibility === "draft") e.visibility = e.share ? "shared" : "private";
    });
    if (entry?.ack && !entry.removed) fix(entry.ack);
  }
  for (const q of state?.questions || []) {
    fix(q, (x) => {
      if (!x.status || x.status === "draft") x.status = "waiting";
    });
    for (const m of q?.thread || []) fix(m);
  }
  for (const seal of Object.values(state?.phaseSeals || {})) {
    for (const item of seal?.additions || []) fix(item);
  }
  return fixed;
}
