// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-gray; icon-glyph: square.grid.3x3;

// Life OS — unified Large Widget (LISTEN / READ / BODY / BUILD / SCALE)
// Range: 2026-12-24 .. 2027-09-29 (280 days, inclusive).
// Data folder: <iCloud Scriptable>/life-os-data/
// Credentials live ONLY in the Scriptable Keychain:
//   weread_api_key (existing, from "WeRead Setup.js"),
//   lifeos_github_token (required for BUILD GraphQL), lifeos_oura_token (optional),
//   lifeos_scale_token (required for SCALE API), lifeos_scale_url (optional override),
//   lifeos_body_token (required for BODY Oura OAuth2 endpoint), lifeos_body_url (optional override).

// ======================= Constants =======================

const START = "2026-12-24";
const END = "2027-09-29";
const DAY = 86400000;
const TIMEZONE = "America/Los_Angeles";
const WEREAD_SOURCE_TIMEZONE = "Asia/Shanghai";

function parseYmd(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ""));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y, mo, d, utcMs: dt.getTime() };
}

function addDaysYmd(ymd, offsetDays) {
  const p = parseYmd(ymd);
  if (!p) return null;
  const dt = new Date(Date.UTC(p.y, p.mo - 1, p.d + offsetDays));
  return [
    String(dt.getUTCFullYear()).padStart(4, "0"),
    String(dt.getUTCMonth() + 1).padStart(2, "0"),
    String(dt.getUTCDate()).padStart(2, "0")
  ].join("-");
}

const start = parseYmd(START).utcMs;
const end = parseYmd(END).utcMs;
const total = Math.round((end - start) / DAY) + 1; // 280

const DATA_DIR_NAME = "life-os-data";
const LISTEN_FILE = "daily-life-strategy.txt";

// Existing WeRead configuration (copied from "WeRead Setup.js")
const WEREAD_API = "https://i.weread.qq.com/api/agent/gateway";
const WEREAD_KEY = "weread_api_key";
const WEREAD_VERSION = "1.0.7";
const WEREAD_LEGACY_CACHE = "weread-project26-cache.json";

const GITHUB_KEY = "lifeos_github_token";
const OURA_KEY = "lifeos_oura_token";
const OURA_API = "https://api.ouraring.com/v2/usercollection";
const SCALE_TOKEN_KEY = "lifeos_scale_token";
const SCALE_URL_KEY = "lifeos_scale_url";
const SCALE_CACHE_FILE = "scale-cache.json";
const BODY_TOKEN_KEY = "lifeos_body_token";
const BODY_URL_KEY = "lifeos_body_url";
const BODY_CACHE_FILE = "body-cache.json";
const BODY_CACHE_TTL_MS = 15 * 60000;
const BODY_BOOTSTRAP_FILE = ".body-token-bootstrap";

const COLORS = {
  bg: "#000000",
  text: "#FFFFFF",
  na: "#8E8E93",
  done: "#FFFFFF",
  todo: "#2C2C2E",
  naCell: "#1C1C1E"
};

const MODULES = ["LISTEN", "READ", "BODY", "BUILD", "SCALE"];

const DEFAULT_CONFIG = {
  schemaVersion: 1,
  read: { dailyGoalMinutes: 60, calendarTimezone: "America/Los_Angeles" },
  body: {
    ruleMode: "and",
    minSleepScore: 80,
    minSleepMinutes: 0,
    minExerciseMinutes: 20,
    exerciseStrictGt: true,
    minWorkouts: 0,
    endpointUrl: ""
  },
  build: {
    username: "wy2426",
    minDeliveriesPerDay: 1,
    countedEventTypes: [
      "PushEvent",
      "PullRequestEvent",
      "ReleaseEvent",
      "CreateEvent"
    ]
  },
  scale: { endpointUrl: "", minEntriesPerDay: 1 }
};

// Layout (points). 56x5 = 280 cells per module, full-width + 1-line rule below.
const LAYOUT = {
  padTop: 12,
  padBottom: 12,
  padSide: 14,
  labelHeight: 13,
  labelGap: 3,
  ruleGap: 2,
  ruleHeight: 11,
  moduleGap: 7,
  cols: 56,
  rows: 5,
  cell: 4.6,
  gap: 1.3,
  radius: 0.9
};
LAYOUT.step = LAYOUT.cell + LAYOUT.gap;
LAYOUT.heatWidth = LAYOUT.cols * LAYOUT.step - LAYOUT.gap;   // 329.1
LAYOUT.heatHeight = LAYOUT.rows * LAYOUT.step - LAYOUT.gap;  // 28.2
LAYOUT.moduleHeight =
  LAYOUT.labelHeight +
  LAYOUT.labelGap +
  LAYOUT.heatHeight +
  LAYOUT.ruleGap +
  LAYOUT.ruleHeight;
LAYOUT.contentHeight =
  MODULES.length * LAYOUT.moduleHeight +
  (MODULES.length - 1) * LAYOUT.moduleGap;

// ======================= File helpers =======================

const fm = FileManager.iCloud();
const docs = fm.documentsDirectory();
const dataDir = fm.joinPath(docs, DATA_DIR_NAME);

function dataPath(name) {
  return fm.joinPath(dataDir, name);
}

async function ensureDownloaded(path) {
  try {
    if (fm.fileExists(path) && !fm.isFileDownloaded(path)) {
      await fm.downloadFileFromiCloud(path);
    }
  } catch (_) {}
}

async function readJSON(path) {
  try {
    if (!fm.fileExists(path)) return null;
    await ensureDownloaded(path);
    return JSON.parse(fm.readString(path));
  } catch (_) {
    return null;
  }
}

function writeJSON(path, obj) {
  try {
    if (!fm.fileExists(dataDir)) fm.createDirectory(dataDir, true);
    fm.writeString(path, JSON.stringify(obj, null, 2));
    return true;
  } catch (e) {
    console.log("Life OS write failed: " + e);
    return false;
  }
}

function ensureDataDir() {
  try {
    if (!fm.fileExists(dataDir)) fm.createDirectory(dataDir, true);
  } catch (_) {}
}

// ======================= Date helpers =======================
// All Life OS modules (LISTEN, READ, BODY, BUILD, SCALE) share a single
// canonical calendar timezone: America/Los_Angeles (automatic PST/PDT DST).

const _laDateFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});

const _laDateTimeFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
  timeZoneName: "short"
});

const _bjDateFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: WEREAD_SOURCE_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});

const _bjTimeFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: WEREAD_SOURCE_TIMEZONE,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false
});

function formatPartsMap(fmt, date) {
  const out = {};
  for (const p of fmt.formatToParts(date)) out[p.type] = p.value;
  return out;
}

// Canonical America/Los_Angeles calendar date "YYYY-MM-DD" (DST-aware).
function dateKey(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return null;
  const p = formatPartsMap(_laDateFmt, d);
  return p.year + "-" + p.month + "-" + p.day;
}

// Canonical America/Los_Angeles timestamp "YYYY-MM-DD HH:MM:SS PST/PDT".
function formatDateTimeLA(ms) {
  const n = num(ms, 0);
  if (!(n > 0)) return "never";
  const d = new Date(n);
  if (isNaN(d.getTime())) return "never";
  const p = formatPartsMap(_laDateTimeFmt, d);
  const hr = p.hour === "24" ? "00" : p.hour;
  return p.year + "-" + p.month + "-" + p.day + " " + hr + ":" + p.minute + ":" + p.second +
    (p.timeZoneName ? " " + p.timeZoneName : " PT");
}

function keyAt(i) {
  return addDaysYmd(START, i);
}

function allDates() {
  const out = [];
  for (let i = 0; i < total; i++) out.push(keyAt(i));
  return out;
}

// America/Los_Angeles calendar date of an ISO timestamp or epoch value.
function localDateOfISO(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  return dateKey(d);
}

// Asia/Shanghai calendar date of a timestamp (used ONLY to interpret
// WeRead's pre-aggregated Beijing-time daily summary buckets without shifting -1 day).
function beijingDateKey(timestamp) {
  const d = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (isNaN(d.getTime())) return null;
  const p = formatPartsMap(_bjDateFmt, d);
  return p.year + "-" + p.month + "-" + p.day;
}

// Kept as alias for backward compatibility with older tests.

// READ calendar "today" in Asia/Shanghai (independent of the Pacific day).
function beijingTodayKey(date = new Date()) {
  return beijingDateKey(date);
}

function laterYmd(a, b) {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

function chinaDate(timestamp) {
  return beijingDateKey(timestamp);
}

function isBeijingMidnight(ms) {
  const d = new Date(ms);
  if (isNaN(d.getTime())) return false;
  const p = formatPartsMap(_bjTimeFmt, d);
  const hr = p.hour === "24" ? "00" : p.hour;
  return hr === "00" && p.minute === "00" && p.second === "00";
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function inRange(d, maxDate = null) {
  if (typeof d !== "string" || !parseYmd(d)) return false;
  if (d < START || d > END) return false;
  if (maxDate && d > maxDate) return false;
  return true;
}

// ======================= Config =======================

function mergeConfig(saved) {
  const cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  if (saved && typeof saved === "object") {
    for (const k of ["read", "body", "build", "scale"]) {
      if (saved[k] && typeof saved[k] === "object") {
        Object.assign(cfg[k], saved[k]);
      }
    }
  }
  if (!["and", "or", "sleep_only", "exercise_only"].includes(cfg.body.ruleMode)) {
    cfg.body.ruleMode = DEFAULT_CONFIG.body.ruleMode;
  }
  if (!Array.isArray(cfg.build.countedEventTypes)) {
    cfg.build.countedEventTypes = DEFAULT_CONFIG.build.countedEventTypes.slice();
  }
  return cfg;
}

async function loadConfig() {
  return mergeConfig(await readJSON(dataPath("config.json")));
}

// ======================= Module result shape =======================
// { name, connected, done: Set<date>, detail }

function result(name, connected, done, detail) {
  return { name, connected, done: done || new Set(), detail: detail || "" };
}

function completedCount(mod) {
  if (!mod.connected) return null;
  let n = 0;
  for (const d of allDates()) if (mod.done.has(d)) n++;
  return n;
}

// ======================= LISTEN =======================

// Same parsing as "The Art of Living.js":
// lines "YYYY-MM-DD HH:MM:SS" (Pacific local time) or ISO-8601 timestamps
// with explicit offset/Z (converted to America/Los_Angeles); >= minPlays is done.
function parseListenLog(text, minPlays = 1) {
  const rawLines = String(text || "")
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean);
  const logs = [];
  const counts = {};
  for (const s of rawLines) {
    let d = null;
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
      d = s.slice(0, 10);
      logs.push(s);
    } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
      d = localDateOfISO(s);
      if (d) logs.push(s);
    }
    if (d && inRange(d)) counts[d] = (counts[d] || 0) + 1;
  }
  const done = new Set(
    Object.keys(counts).filter(d => counts[d] >= Math.max(1, minPlays))
  );
  return { logs, counts, done };
}

async function loadListen(cfg) {
  const path = fm.joinPath(docs, LISTEN_FILE);
  try {
    if (!fm.fileExists(path)) {
      return result("LISTEN", false, null, LISTEN_FILE + " not found");
    }
    await ensureDownloaded(path);
    const parsed = parseListenLog(
      fm.readString(path),
      num(cfg.listen && cfg.listen.minPlaysPerDay, 1)
    );
    return result("LISTEN", true, parsed.done, parsed.logs.length + " plays");
  } catch (e) {
    return result("LISTEN", false, null, "read error: " + e);
  }
}

// ======================= READ (WeRead) =======================
// Keep source buckets unchanged; project historical buckets to the previous
// Pacific date as an approximation, then attribute observed deltas locally.
const READ_CACHE_BACKUP = "read-cache.pre-tz-fix.bak.json";
const READ_GRANULARITY_NOTE =
  "Pacific calendar: historical Beijing buckets shifted one day (approximate); subsequent observed increments assigned to the Pacific sync date. Delayed syncs may cross midnight.";

function updatePacificRead(cache, today, now, fresh) {
  let state = cache.pacificTracking;
  if (!state || state.version !== 1) {
    if (!fresh) return null;
    state = { version: 1, days: {}, baseline: {}, lastSyncAt: now };
    for (const [d, value] of Object.entries(cache.days)) {
      if (!parseYmd(d)) continue;
      const sec = Math.max(0, num(value));
      state.baseline[d] = sec;
      const local = addDaysYmd(d, -1);
      if (inRange(local, today)) state.days[local] = (state.days[local] || 0) + sec;
    }
    cache.pacificTracking = state;
    return state;
  }
  if (fresh) {
    for (const [d, value] of Object.entries(cache.days)) {
      if (!parseYmd(d)) continue;
      const sec = Math.max(0, num(value));
      const prev = num(state.baseline[d], 0);
      // High-water mark prevents duplicate credit after source corrections.
      const delta = Math.max(0, sec - prev);
      if (delta && inRange(today)) state.days[today] = (state.days[today] || 0) + delta;
      state.baseline[d] = Math.max(prev, sec);
    }
    state.lastSyncAt = now;
  }
  return state;
}

function findStats(obj, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 6) return null;
  if (
    obj.readTimes !== undefined ||
    obj.dailyReadTimes !== undefined ||
    obj.totalReadTime !== undefined ||
    Array.isArray(obj.readingEvents) ||
    Array.isArray(obj.readEvents)
  ) {
    return obj;
  }
  for (const value of Object.values(obj)) {
    const found = findStats(value, depth + 1);
    if (found) return found;
  }
  return null;
}

function normalizeEpochMs(ts) {
  if (typeof ts === "string" && /\D/.test(ts.trim())) {
    const parsed = Date.parse(ts);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  const n = Number(ts);
  if (!Number.isFinite(n)) return NaN;
  return n > 1e12 ? n : n * 1000;
}

// Re-aggregate event-level reading timestamps into America/Los_Angeles calendar days
// without double counting duplicate event IDs / timestamps.
function aggregateReadEventsByLA(events, today = null) {
  const days = {};
  const seen = new Set();
  for (const ev of events || []) {
    if (!ev || typeof ev !== "object") continue;
    const rawTs = ev.timestamp !== undefined ? ev.timestamp
      : ev.startTime !== undefined ? ev.startTime
      : ev.readTimestamp;
    const ms = normalizeEpochMs(rawTs);
    const duration = Number(ev.duration !== undefined ? ev.duration : ev.seconds);
    if (!Number.isFinite(ms) || !Number.isFinite(duration) || duration <= 0) continue;
    const dedupKey = ev.id !== undefined ? String(ev.id) : (String(ms) + ":" + String(duration));
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    const d = dateKey(ms);
    if (!d || !inRange(d, today)) continue;
    days[d] = (days[d] || 0) + duration;
  }
  return days;
}

function parseWeReadPayload(json, month, today = null) {
  const stats = findStats(json);
  if (!stats) throw new Error("Unexpected API response");

  // Path 1: Event-level timestamps (if WeRead API ever returns them).
  const eventList = Array.isArray(stats.readingEvents) ? stats.readingEvents
    : Array.isArray(stats.readEvents) ? stats.readEvents
    : null;
  if (eventList && eventList.length > 0) {
    const allEventDays = aggregateReadEventsByLA(eventList, today);
    const out = {};
    for (const [d, s] of Object.entries(allEventDays)) {
      if (!month || d.slice(0, 7) === month) out[d] = s;
    }
    return {
      days: out,
      granularity: "event_timestamps",
      sourceTimezone: TIMEZONE,
      ignoredFutureDates: []
    };
  }

  // Path 2: Daily summary buckets (standard WeRead /readdata/detail response).
  const buckets = stats.dailyReadTimes || stats.readTimes;
  if (!buckets || typeof buckets !== "object") {
    if (stats.totalReadTime === 0) {
      return {
        days: {},
        granularity: "beijing_daily_summary",
        sourceTimezone: WEREAD_SOURCE_TIMEZONE,
        ignoredFutureDates: []
      };
    }
    throw new Error("Daily data unavailable");
  }

  const out = {};
  const ignoredFutureDates = [];
  let nonMidnightCount = 0;
  let validBucketCount = 0;
  for (const [timestamp, seconds] of Object.entries(buckets)) {
    const ms = normalizeEpochMs(timestamp);
    const duration = Number(seconds);
    if (!Number.isFinite(ms) || !Number.isFinite(duration) || duration < 0) continue;
    validBucketCount++;
    if (!isBeijingMidnight(ms)) nonMidnightCount++;
  }

  // If all keys are non-midnight timestamps, treat them as event-level timestamps in LA time.
  if (validBucketCount > 0 && nonMidnightCount === validBucketCount) {
    for (const [timestamp, seconds] of Object.entries(buckets)) {
      const ms = normalizeEpochMs(timestamp);
      const duration = Number(seconds);
      if (!Number.isFinite(ms) || !Number.isFinite(duration) || duration < 0) continue;
      const date = dateKey(ms);
      if (!date || (month && date.slice(0, 7) !== month)) continue;
      if (today && date > today) {
        ignoredFutureDates.push({ date, seconds: duration });
        continue;
      }
      out[date] = (out[date] || 0) + duration;
    }
    return {
      days: out,
      granularity: "event_timestamps",
      sourceTimezone: TIMEZONE,
      ignoredFutureDates
    };
  }

  // Standard Beijing-time (Asia/Shanghai) daily summary buckets:
  // DO NOT shift dates by -1 day; exclude dates > today (America/Los_Angeles).
  for (const [timestamp, seconds] of Object.entries(buckets)) {
    const ms = normalizeEpochMs(timestamp);
    const duration = Number(seconds);
    if (!Number.isFinite(ms) || !Number.isFinite(duration) || duration < 0) continue;
    const date = beijingDateKey(ms);
    if (!date || (month && date.slice(0, 7) !== month)) continue;
    const readToday = beijingTodayKey();
    if (readToday && date > readToday) {
      ignoredFutureDates.push({ date, seconds: duration });
      continue;
    }
    out[date] = duration;
  }
  if (Object.keys(out).length === 0 && ignoredFutureDates.length === 0 && Number(stats.totalReadTime) > 0) {
    throw new Error("Daily bucket format changed");
  }
  return {
    days: out,
    granularity: "beijing_daily_summary",
    sourceTimezone: WEREAD_SOURCE_TIMEZONE,
    ignoredFutureDates
  };
}

async function fetchWeReadMonth(apiKey, month, today = null) {
  const req = new Request(WEREAD_API);
  req.method = "POST";
  req.timeoutInterval = 15;
  req.headers = {
    "Authorization": `Bearer ${apiKey}`,
    "Content-Type": "application/json"
  };
  const baseTime = Math.floor(
    Date.parse(`${month}-15T12:00:00+08:00`) / 1000
  );
  req.body = JSON.stringify({
    api_name: "/readdata/detail",
    mode: "monthly",
    baseTime: baseTime,
    skill_version: WEREAD_VERSION
  });
  let json;
  try {
    json = await req.loadJSON();
  } catch (e) {
    const err = new Error("WeRead network error: " + String(e && e.message ? e.message : e));
    err.httpStatus = req.response ? req.response.statusCode : 0;
    throw err;
  }
  const status = req.response ? req.response.statusCode : 0;
  if (status < 200 || status >= 300) {
    const err = new Error(`WeRead HTTP ${status}`);
    err.httpStatus = status;
    throw err;
  }
  if (json && (json.errcode || json.errCode)) {
    const err = new Error("WeRead error " + (json.errcode || json.errCode));
    err.httpStatus = status;
    throw err;
  }
  const parsed = parseWeReadPayload(json, month, today);
  parsed.httpStatus = status;
  return parsed;
}

function requiredMonths(today) {
  const months = new Set();
  for (let i = 0; i < total; i++) {
    const date = keyAt(i);
    if (date > today) break;
    months.add(date.slice(0, 7));
  }
  return Array.from(months).sort();
}

// Drop only invalid keys and dates after READ today in Asia/Shanghai.
// Do NOT drop a Beijing date merely because it is ahead of America/Los_Angeles.
function repairReadCache(cache, today, cacheFile = null) {
  const removedFutureDates = [];
  const removedInvalidDates = [];
  if (!cache || typeof cache !== "object") return { changed: false, removedFutureDates, removedInvalidDates };
  if (!cache.days || typeof cache.days !== "object") cache.days = {};
  if (!cache.months || typeof cache.months !== "object") cache.months = {};

  for (const d of Object.keys(cache.days)) {
    if (!parseYmd(d)) {
      removedInvalidDates.push(d);
      continue;
    }
    if (today && d > today) {
      removedFutureDates.push(d);
    }
  }
  removedFutureDates.sort();
  removedInvalidDates.sort();

  const needsRepair = removedFutureDates.length > 0 || removedInvalidDates.length > 0;
  if (!needsRepair) return { changed: false, removedFutureDates, removedInvalidDates };

  // One-time backup of the pre-repair cache if present on disk.
  if (cacheFile && (removedFutureDates.length > 0 || removedInvalidDates.length > 0)) {
    try {
      const backupFile = dataPath(READ_CACHE_BACKUP);
      if (fm.fileExists(cacheFile) && !fm.fileExists(backupFile)) {
        writeJSON(backupFile, JSON.parse(JSON.stringify(cache)));
      }
    } catch (_) {}
  }

  for (const d of removedFutureDates) delete cache.days[d];
  for (const d of removedInvalidDates) delete cache.days[d];
  if (removedFutureDates.length > 0 || removedInvalidDates.length > 0) {
    cache.tzMigration = {
      timezone: TIMEZONE,
      repairedAt: Date.now(),
      removedFutureDates,
      removedInvalidDates
    };
  }
  return { changed: true, removedFutureDates, removedInvalidDates };
}

// Evaluate cached seconds-per-day against the goal (clamped to today in America/Los_Angeles when provided).
function evaluateRead(days, goalMinutes, today = null) {
  const goalSeconds = Math.max(0, num(goalMinutes, 60)) * 60;
  const done = new Set();
  for (const [d, s] of Object.entries(days || {})) {
    if (inRange(d, today) && num(s) >= goalSeconds && goalSeconds > 0) done.add(d);
  }
  return done;
}

function readGoalStatus(opts) {
  if (opts.syncFailed && !opts.hasData) return "sync failed";
  if (!opts.hasData) return "missing data";
  if (opts.syncFailed) {
    // Cached data is still classifiable, but sync itself failed.
    const base = readGoalStatus({ ...opts, syncFailed: false });
    return base + " (cached; sync failed)";
  }
  const seconds = opts.todaySeconds;
  if (seconds === null || seconds === undefined) return "missing data";
  const goalSeconds = Math.max(0, num(opts.goalMinutes, 60)) * 60;
  if (num(seconds) <= 0) return "zero activity";
  if (num(seconds) >= goalSeconds && goalSeconds > 0) return "completed";
  return "incomplete";
}

async function restoreReadDatesFromBackup(cache, readToday) {
  const backupFile = dataPath(READ_CACHE_BACKUP);
  const backup = await readJSON(backupFile);
  if (!backup || !backup.days || typeof backup.days !== "object") return false;
  let restored = false;
  for (const [d, seconds] of Object.entries(backup.days)) {
    if (!parseYmd(d)) continue;
    if (readToday && d > readToday) continue;
    if (cache.days[d] === undefined) {
      cache.days[d] = num(seconds);
      restored = true;
    }
  }
  return restored;
}

async function loadRead(cfg, today, opts = {}) {
  const pacificToday = today || dateKey(new Date());
  const shanghaiToday = beijingTodayKey();
  // Daily Beijing buckets use Asia/Shanghai. Event timestamps, if present, use Pacific.
  let granularity = "beijing_daily_summary";
  let sourceTimezone = WEREAD_SOURCE_TIMEZONE;
  const cacheFile = dataPath("read-cache.json");
  let cache = await readJSON(cacheFile);
  const hadFile = !!(cache && typeof cache === "object");
  if (!hadFile) cache = { schemaVersion: 1, timezone: WEREAD_SOURCE_TIMEZONE, days: {}, months: {} };
  if (!cache.days) cache.days = {};
  if (!cache.months) cache.months = {};
  if (cache.granularity) granularity = cache.granularity;
  if (cache.sourceTimezone) sourceTimezone = cache.sourceTimezone;

  const calendarFor = g => TIMEZONE;
  let displayDays = cache.days;
  let readToday = calendarFor(granularity) === TIMEZONE ? pacificToday : shanghaiToday;

  // Only drop dates after READ's own calendar today. Never drop a valid Beijing day
  // just because Pacific time is still on the previous date.
  const repair = repairReadCache(cache, laterYmd(shanghaiToday, pacificToday), hadFile ? cacheFile : null);
  let dirty = hadFile && repair.changed;
  if (await restoreReadDatesFromBackup(cache, laterYmd(shanghaiToday, pacificToday))) dirty = true;

  // Seed from the existing WeRead widget cache (local), read-only.
  try {
    const lfm = FileManager.local();
    const legacy = lfm.joinPath(lfm.documentsDirectory(), WEREAD_LEGACY_CACHE);
    if (lfm.fileExists(legacy)) {
      const old = JSON.parse(lfm.readString(legacy));
      if (old && old.months) {
        for (const m of Object.values(old.months)) {
          if (m && m.days) {
            for (const [d, sec] of Object.entries(m.days)) {
              if (inRange(d, laterYmd(shanghaiToday, pacificToday)) && cache.days[d] === undefined) {
                cache.days[d] = num(sec);
              }
            }
          }
        }
      }
    }
  } catch (_) {}

  const goalMinutes = num(cfg.read && cfg.read.dailyGoalMinutes, 60);
  const hasKey = Keychain.contains(WEREAD_KEY);
  const finishMeta = (extra) => {
    const cal = calendarFor(granularity);
    readToday = cal === TIMEZONE ? pacificToday : shanghaiToday;
    const hasDay = Object.prototype.hasOwnProperty.call(displayDays, readToday);
    const todaySeconds = hasDay ? num(displayDays[readToday]) : (extra.synced ? 0 : null);
    const todayMinutes = todaySeconds === null ? null : Math.round((todaySeconds / 60) * 10) / 10;
    const lastSyncMs = (() => {
      let latest = 0;
      for (const m of Object.values(cache.months || {})) latest = Math.max(latest, num(m && m.updated, 0));
      return latest || null;
    })();
    return Object.assign({
      timezone: cal,
      calendarTimezone: cal,
      pacificToday,
      shanghaiToday,
      todayDate: readToday,
      todaySeconds,
      todayMinutes,
      goalMinutes,
      granularity,
      sourceTimezone,
      limitation: granularity === "beijing_daily_summary" ? READ_GRANULARITY_NOTE : null,
      ignoredFutureDates: extra.ignoredFutureDates || [],
      repairedFutureDates: repair.removedFutureDates,
      httpStatus: extra.httpStatus || null,
      syncStatus: extra.syncStatus,
      goalStatus: readGoalStatus({
        syncFailed: !!extra.syncFailed,
        hasData: !!extra.hasData,
        todaySeconds,
        goalMinutes
      }),
      lastSyncAt: lastSyncMs,
      lastSync: formatDateTimeLA(lastSyncMs),
      error: extra.error || null
    }, {});
  };

  if (!hasKey) {
    if (dirty) writeJSON(cacheFile, cache);
    const res = result("READ", false, null, "WeRead key not in Keychain (" + WEREAD_KEY + ")");
    res.meta = finishMeta({
      synced: false,
      hasData: false,
      syncFailed: false,
      syncStatus: "not configured",
      httpStatus: "not requested",
      error: "WeRead key not in Keychain"
    });
    res.meta.goalStatus = "missing data";
    return res;
  }

  let fetchedAny = false;
  let error = null;
  let httpStatus = null;
  const ignoredFutureDates = [];

  if (!opts.offline) {
    try {
      const apiKey = Keychain.get(WEREAD_KEY);
      const monthHorizon = laterYmd(shanghaiToday, pacificToday);
      const months = requiredMonths(monthHorizon);
      const currentMonth = monthHorizon.slice(0, 7);
      for (const month of months) {
        const meta = cache.months[month];
        const age = meta ? Date.now() - num(meta.updated) : Infinity;
        const ttl = month === currentMonth ? 15 * 60000 : 24 * 3600000;
        if (age < ttl && !opts.force && (cache.pacificTracking || granularity === "event_timestamps")) continue;
        const parsed = await fetchWeReadMonth(apiKey, month, readToday);
        granularity = parsed.granularity;
        sourceTimezone = parsed.sourceTimezone;
        httpStatus = parsed.httpStatus;
        if (parsed.ignoredFutureDates.length) {
          ignoredFutureDates.push(...parsed.ignoredFutureDates);
        }
        // Merge returned days and retain previously saved days omitted by the API.
        Object.assign(cache.days, parsed.days);
        cache.months[month] = { updated: Date.now() };
        fetchedAny = true;
      }
      if (fetchedAny) {
        cache.timezone = calendarFor(granularity);
        cache.granularity = granularity;
        cache.sourceTimezone = sourceTimezone;
        cache.ignoredFutureDates = ignoredFutureDates;
        cache.lastHttpStatus = httpStatus;
        dirty = true;
      }
    } catch (e) {
      error = String(e.message || e);
      httpStatus = e && e.httpStatus ? e.httpStatus : null;
    }
  }

  if (granularity === "beijing_daily_summary") {
    const state = updatePacificRead(cache, pacificToday, Date.now(), fetchedAny && !error);
    if (state) { displayDays = state.days; if (fetchedAny && !error) dirty = true; }
    else {
      displayDays = {};
      for (const [d, sec] of Object.entries(cache.days)) {
        const local = addDaysYmd(d, -1);
        if (local && inRange(local, pacificToday)) displayDays[local] = num(sec);
      }
    }
  }
  if (dirty) writeJSON(cacheFile, cache);

  const cachedDays = Object.keys(cache.days).length;
  const everFetched = Object.keys(cache.months).length > 0 || cachedDays > 0;
  readToday = calendarFor(granularity) === TIMEZONE ? pacificToday : shanghaiToday;

  if (!everFetched) {
    const res = result("READ", false, null, "WeRead data unavailable" + (error ? ": " + error : ""));
    res.meta = finishMeta({
      synced: false,
      hasData: false,
      syncFailed: !!error || !!opts.offline,
      syncStatus: error ? "sync failed" : (opts.offline ? "offline (no request)" : "missing data"),
      httpStatus: httpStatus ? ("HTTP " + httpStatus) : (error ? "sync failed" : "not requested"),
      error: error || (opts.offline ? "offline" : "no WeRead data"),
      ignoredFutureDates
    });
    return res;
  }

  const done = evaluateRead(displayDays, goalMinutes, readToday);
  const syncFailed = !!error;
  const syncStatus = syncFailed
    ? "sync failed"
    : (opts.offline ? "offline (cached)" : (fetchedAny ? ("HTTP " + (httpStatus || 200) + " OK — synced") : "cached (no request)"));
  const res = result(
    "READ",
    true,
    done,
    (syncFailed ? "cached (fetch failed: " + error + ")" : "ok") +
      ", goal " + goalMinutes + " min"
  );
  res.meta = finishMeta({
    synced: !syncFailed,
    hasData: true,
    syncFailed,
    syncStatus,
    httpStatus: httpStatus ? ("HTTP " + httpStatus + (syncFailed ? "" : " OK")) : (syncFailed ? "sync failed" : "cached (no request)"),
    error,
    ignoredFutureDates
  });
  return res;
}

// ======================= BODY =======================

function bodyDayPasses(rec, rule) {
  if (!rec) return false;
  const minScore = num(rule.minSleepScore, 0);
  const minSleep = num(rule.minSleepMinutes, 0);
  const minExercise = num(rule.minExerciseMinutes, 0);
  const minWorkouts = num(rule.minWorkouts, 0);
  const sleepOK = minScore > 0
    ? (rec.sleepScore !== null && rec.sleepScore !== undefined && num(rec.sleepScore) >= minScore)
    : num(rec.sleepMinutes) >= minSleep;
  const exercise = num(rec.exerciseMinutes);
  const workouts = num(rec.workoutsCount);
  const exTimeOK = rule.exerciseStrictGt ? exercise > minExercise : exercise >= minExercise;
  const exerciseOK = exTimeOK && workouts >= minWorkouts;
  switch (rule.ruleMode) {
    case "sleep_only": return sleepOK;
    case "exercise_only": return exerciseOK;
    case "or": return sleepOK || exerciseOK;
    case "and":
    default: return sleepOK && exerciseOK;
  }
}

function evaluateBody(days, rule) {
  const done = new Set();
  for (const [d, rec] of Object.entries(days || {})) {
    if (inRange(d) && bodyDayPasses(rec, rule)) done.add(d);
  }
  return done;
}

async function ouraGet(token, collection, params) {
  const out = [];
  let next = null;
  for (let page = 0; page < 10; page++) {
    const q = new URLSearchParams(params);
    if (next) q.set("next_token", next);
    const req = new Request(`${OURA_API}/${collection}?${q.toString()}`);
    req.timeoutInterval = 15;
    req.headers = { "Authorization": `Bearer ${token}` };
    const json = await req.loadJSON();
    const status = req.response ? req.response.statusCode : 0;
    if (status < 200 || status >= 300) throw new Error(`Oura HTTP ${status}`);
    if (json && Array.isArray(json.data)) out.push(...json.data);
    next = json && json.next_token;
    if (!next) break;
  }
  return out;
}

// Build per-day records from Oura v2 collections.
function ouraToDays(sleepDocs, dailyActivity, workouts, dailySleep) {
  const days = {};
  const get = d => (days[d] = days[d] || {
    sleepScore: null, sleepMinutes: 0, exerciseMinutes: 0, activeEnergyKcal: 0,
    workoutsCount: 0, source: "Oura API"
  });
  for (const ds of dailySleep || []) {
    if (!ds || !ds.day || ds.score === null || ds.score === undefined) continue;
    get(ds.day).sleepScore = Math.round(num(ds.score));
  }
  for (const s of sleepDocs || []) {
    if (!s || !s.day) continue;
    if (s.type && !["long_sleep", "sleep"].includes(s.type)) continue;
    get(s.day).sleepMinutes += Math.round(num(s.total_sleep_duration) / 60);
  }
  for (const a of dailyActivity || []) {
    if (!a || !a.day) continue;
    const r = get(a.day);
    r.exerciseMinutes = Math.round(
      (num(a.high_activity_time) + num(a.medium_activity_time)) / 60
    );
    r.activeEnergyKcal = Math.round(num(a.active_calories));
  }
  for (const w of workouts || []) {
    if (!w || !w.day) continue;
    get(w.day).workoutsCount += 1;
  }
  return days;
}

function getBodyEndpointUrl(cfg) {
  const kcUrl = Keychain.contains(BODY_URL_KEY) ? String(Keychain.get(BODY_URL_KEY) || "").trim() : "";
  if (kcUrl) return kcUrl;
  return String((cfg && cfg.body && cfg.body.endpointUrl) || "").trim();
}

function getBodyToken() {
  if (!Keychain.contains(BODY_TOKEN_KEY)) return "";
  return String(Keychain.get(BODY_TOKEN_KEY) || "").trim();
}

// One-time import, same pattern as SCALE: life-os-data/.body-token-bootstrap
// -> Keychain lifeos_body_token -> delete the bootstrap file.
async function bootstrapBodyTokenIfPresent() {
  const bootFile = dataPath(BODY_BOOTSTRAP_FILE);
  if (!fm.fileExists(bootFile)) return;
  try {
    if (!fm.isFileDownloaded(bootFile)) {
      await fm.downloadFileFromiCloud(bootFile);
    }
    const raw = String(fm.readString(bootFile) || "").trim();
    if (raw.length >= 32) {
      Keychain.set(BODY_TOKEN_KEY, raw);
    }
    fm.remove(bootFile);
  } catch (_) {}
}

function parseBodyDates(list) {
  const done = new Set();
  if (!Array.isArray(list)) return done;
  for (const d of list) {
    if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && inRange(d)) done.add(d);
  }
  return done;
}

function normalizeBodyToday(t) {
  if (!t || typeof t !== "object") return { date: null, sleepScore: null, exerciseMinutes: null, completed: null };
  const score = t.sleepScore === null || t.sleepScore === undefined ? null : num(t.sleepScore, null);
  const ex = t.exerciseMinutes === null || t.exerciseMinutes === undefined ? null : num(t.exerciseMinutes, null);
  return {
    date: typeof t.date === "string" ? t.date : null,
    sleepScore: score,
    exerciseMinutes: ex,
    completed: typeof t.completed === "boolean" ? t.completed : null
  };
}

function isValidBodyCache(cache) {
  return !!(
    cache &&
    typeof cache === "object" &&
    cache.source === "oura-oauth2" &&
    Array.isArray(cache.completedDates) &&
    num(cache.updatedAt, 0) > 0
  );
}

function formatBodySync(ms) {
  return formatDateTimeLA(ms);
}

function bodyGoalStatus(meta, connected) {
  const api = String((meta && meta.apiStatus) || "");
  const failed = !!(meta && meta.error) || /fail|error|401|403|network|offline/i.test(api) && !/cached/i.test(api);
  const syncFailed = !!(meta && meta.error) || api === "network error" || /^HTTP [45]/.test(api);
  if (!connected && (syncFailed || !meta || meta.source === "none")) {
    if (api === "not configured") return "missing data";
    return syncFailed || (meta && meta.error) ? "sync failed" : "missing data";
  }
  if (meta && meta.todayCompleted === true) return syncFailed ? "completed (cached; sync failed)" : "completed";
  const score = meta ? meta.todaySleepScore : null;
  const ex = meta ? meta.todayExerciseMinutes : null;
  const scoreMissing = score === null || score === undefined;
  const exMissing = ex === null || ex === undefined;
  const exZero = !exMissing && num(ex) === 0;
  let status;
  if (scoreMissing && (exMissing || exZero)) status = scoreMissing && exMissing ? "missing data" : "zero activity";
  else if (!scoreMissing && num(score) === 0 && (exMissing || exZero)) status = "zero activity";
  else status = "incomplete";
  if (syncFailed) return status + " (cached; sync failed)";
  return status;
}

function bodySyncStatus(meta, connected) {
  const api = String((meta && meta.apiStatus) || "");
  if (meta && meta.error) return "sync failed";
  if (/HTTP 2\d\d OK/.test(api)) return api + " — synced";
  if (/cached/.test(api)) return api;
  if (api === "not configured") return "not configured";
  if (!connected) return api || "sync failed";
  return api || "unknown";
}

function bodyResult(connected, done, detail, meta) {
  const r = result("BODY", connected, done, detail);
  meta = meta || {};
  meta.syncStatus = bodySyncStatus(meta, connected);
  meta.goalStatus = bodyGoalStatus(meta, connected);
  meta.timezone = TIMEZONE;
  meta.rule = "sleepScore>=80 AND exerciseMinutes>20";
  r.meta = meta;
  return r;
}

async function fetchBodyCompletedDates(endpointUrl, token) {
  if (!/^https:\/\//i.test(endpointUrl)) {
    const err = new Error("BODY endpoint must use HTTPS");
    err.apiStatus = "rejected (non-HTTPS)";
    throw err;
  }
  const req = new Request(endpointUrl);
  req.method = "POST";
  req.timeoutInterval = 20;
  req.headers = {
    "Content-Type": "application/json",
    "Accept": "application/json"
  };
  req.body = JSON.stringify({ token });
  let json;
  try {
    json = await req.loadJSON();
  } catch (e) {
    const err = new Error("network error: " + (e && e.message ? e.message : e));
    err.apiStatus = "network error";
    throw err;
  }
  const status = (req.response && req.response.statusCode) || 200;
  if (status < 200 || status >= 300) {
    const err = new Error("HTTP " + status);
    err.apiStatus = "HTTP " + status;
    throw err;
  }
  if (!json || typeof json !== "object") {
    const err = new Error("Invalid JSON response");
    err.apiStatus = "HTTP " + status + " invalid JSON";
    throw err;
  }
  if (json.ok !== true) {
    const err = new Error(String(json.error || "API error"));
    err.apiStatus = "HTTP " + status + " API error";
    throw err;
  }
  if (!Array.isArray(json.completedDates)) {
    const err = new Error("Missing completedDates array");
    err.apiStatus = "HTTP " + status + " invalid payload";
    throw err;
  }
  return {
    done: parseBodyDates(json.completedDates),
    today: normalizeBodyToday(json.today),
    apiStatus: "HTTP " + status + " OK"
  };
}

async function loadBodyFromEndpoint(endpointUrl, token, opts) {
  const cacheFile = dataPath(BODY_CACHE_FILE);
  const rawCache = await readJSON(cacheFile);
  const cache = isValidBodyCache(rawCache) ? rawCache : null;
  const cachedDone = cache ? parseBodyDates(cache.completedDates) : null;
  const cachedToday = cache ? normalizeBodyToday(cache.today) : normalizeBodyToday(null);
  const lastSuccessAt = cache ? num(cache.lastSuccessAt, num(cache.updatedAt, 0)) : 0;

  const baseMeta = {
    source: "oura-oauth2",
    apiStatus: "",
    todayDate: cachedToday.date,
    todaySleepScore: cachedToday.sleepScore,
    todayExerciseMinutes: cachedToday.exerciseMinutes,
    todayCompleted: cachedToday.completed,
    lastSuccessAt: lastSuccessAt || null,
    lastSuccess: formatBodySync(lastSuccessAt),
    error: null
  };

  if (opts.offline) {
    if (cache) {
      return bodyResult(true, cachedDone, "BODY Oura OAuth2 (cached; offline)",
        Object.assign({}, baseMeta, { apiStatus: "offline (no request)", source: "cache" }));
    }
    return bodyResult(false, null, "BODY unavailable: offline",
      Object.assign({}, baseMeta, { apiStatus: "offline (no request)", error: "offline", source: "none" }));
  }

  const fresh = cache && Date.now() - num(cache.updatedAt, 0) < BODY_CACHE_TTL_MS;
  if (fresh && !opts.force) {
    return bodyResult(true, cachedDone, "BODY Oura OAuth2 (cached)",
      Object.assign({}, baseMeta, { apiStatus: "cached (no request)", source: "cache" }));
  }

  try {
    const live = await fetchBodyCompletedDates(endpointUrl, token);
    const now = Date.now();
    writeJSON(cacheFile, {
      schemaVersion: 1,
      source: "oura-oauth2",
      updatedAt: now,
      lastSuccessAt: now,
      completedDates: Array.from(live.done).sort(),
      today: live.today
    });
    const meta = Object.assign({}, baseMeta, {
      apiStatus: live.apiStatus,
      todayDate: live.today.date,
      todaySleepScore: live.today.sleepScore,
      todayExerciseMinutes: live.today.exerciseMinutes,
      todayCompleted: live.today.completed,
      lastSuccessAt: now,
      lastSuccess: formatBodySync(now),
      error: null,
      source: "oura-oauth2"
    });
    return bodyResult(true, live.done, "BODY Oura OAuth2 (" + live.done.size + " days)", meta);
  } catch (e) {
    const safeErr = redactSecret(e && e.message ? e.message : e, token);
    const apiStatus = (e && e.apiStatus) || "network error";
    if (cache) {
      return bodyResult(true, cachedDone, "BODY Oura OAuth2 (cached; fetch failed: " + safeErr + ")",
        Object.assign({}, baseMeta, { apiStatus, error: safeErr, source: "cache" }));
    }
    return bodyResult(false, null, "BODY fetch failed: " + safeErr,
      Object.assign({}, baseMeta, { apiStatus, error: safeErr, source: "none" }));
  }
}

async function loadBody(cfg, today, opts = {}) {
  await bootstrapBodyTokenIfPresent();
  const endpointUrl = getBodyEndpointUrl(cfg);
  const bodyToken = getBodyToken();
  if (endpointUrl && bodyToken) {
    return loadBodyFromEndpoint(endpointUrl, bodyToken, opts);
  }

  const legacyConfigured = Keychain.contains(OURA_KEY) && String(Keychain.get(OURA_KEY) || "").trim().length > 0;
  if (!legacyConfigured) {
    let why = "Oura OAuth2 endpoint/token not configured";
    if (endpointUrl && !bodyToken) why += " (BODY token lifeos_body_token missing)";
    else if (!endpointUrl && bodyToken) why += " (BODY endpoint URL missing)";
    return bodyResult(false, null, why, {
      source: "none",
      apiStatus: "not configured",
      todayDate: today,
      todaySleepScore: null,
      todayExerciseMinutes: null,
      todayCompleted: null,
      lastSuccessAt: null,
      lastSuccess: "never",
      error: why
    });
  }

  return loadBodyLegacy(cfg, today, opts);
}

// Legacy path: direct Oura personal access token (deprecated by Oura) and body.json.
async function loadBodyLegacy(cfg, today, opts = {}) {
  const file = dataPath("body.json");
  const exists = fm.fileExists(file);
  let body = await readJSON(file);
  let fileOK = !!(body && typeof body === "object" && body.days && typeof body.days === "object");
  if (!body || typeof body !== "object") body = { schemaVersion: 1, days: {} };
  if (!body.days) body.days = {};

  const hasToken = Keychain.contains(OURA_KEY);
  let ouraOK = false;
  let ouraError = null;
  if (hasToken && !opts.offline) {
    try {
      const token = Keychain.get(OURA_KEY);
      const from = START < today ? START : today;
      const params = { start_date: from, end_date: today };
      // daily_sleep carries scores (0-100); /sleep carries durations.
      const [dailySleep, sleepDocs, activity, workouts] = await Promise.all([
        ouraGet(token, "daily_sleep", params),
        ouraGet(token, "sleep", params),
        ouraGet(token, "daily_activity", params),
        ouraGet(token, "workout", params)
      ]);
      const fetched = ouraToDays(sleepDocs, activity, workouts, dailySleep);
      for (const [d, rec] of Object.entries(fetched)) {
        const prev = body.days[d];
        // Keep Apple Health duration/exercise if present, but always merge Oura sleepScore.
        if (prev && prev.source && /Apple Health/.test(prev.source)) {
          if (rec.sleepScore !== null && rec.sleepScore !== undefined) {
            prev.sleepScore = rec.sleepScore;
          }
          continue;
        }
        body.days[d] = rec;
      }
      body.ouraUpdatedAt = new Date().toISOString();
      writeJSON(file, body);
      ouraOK = true;
    } catch (e) {
      ouraError = String(e.message || e);
    }
  }

  const needsScore = num(cfg.body.minSleepScore, 0) > 0 && cfg.body.ruleMode !== "exercise_only";
  const hasAnyScore = Object.values(body.days).some(
    r => r && r.sleepScore !== null && r.sleepScore !== undefined
  );
  const connected = (fileOK || ouraOK || (exists && Object.keys(body.days).length > 0)) &&
    (!needsScore || ouraOK || hasAnyScore);
  if (!connected) {
    const reason = needsScore && !ouraOK && !hasAnyScore
      ? (hasToken ? "Oura sleep score fetch failed: " + ouraError : "sleep score needs Oura API token in Keychain")
      : (hasToken ? "Oura fetch failed: " + ouraError : "no body.json and no Oura token");
    return result("BODY", false, null, reason);
  }
  const done = evaluateBody(body.days, cfg.body);
  const sleepDesc = num(cfg.body.minSleepScore, 0) > 0
    ? `sleepScore>=${cfg.body.minSleepScore}`
    : `sleep>=${cfg.body.minSleepMinutes}m`;
  const exOp = cfg.body.exerciseStrictGt ? ">" : ">=";
  return result("BODY", true, done,
    `rule ${cfg.body.ruleMode}, ${sleepDesc}, exercise${exOp}${cfg.body.minExerciseMinutes}m, workouts>=${cfg.body.minWorkouts}` +
    (ouraError ? " (Oura failed: " + ouraError + ")" : ""));
}

// ======================= BUILD (GitHub contribution calendar, GraphQL) =======================
// BUILD mirrors GitHub's official contribution calendar:
//   contributionsCollection.contributionCalendar.weeks.contributionDays { date contributionCount }
// GitHub returns each contribution day as a calendar date (YYYY-MM-DD) in the
// account's contribution time zone, so the date string is used as-is (never
// re-converted through the device time zone).
// Cache: life-os-data/build-cache.json, schemaVersion 2, source "github-graphql".
// Legacy REST-events caches (schemaVersion 1 / "events") or caches for another
// username are never reused.

const BUILD_CACHE_FILE = "build-cache.json";
const BUILD_CACHE_SCHEMA = 2;
const BUILD_CACHE_SOURCE = "github-graphql";
const BUILD_CACHE_TTL_MS = 15 * 60000;
const BUILD_DEFAULT_USERNAME = "wy2426";
// Previous default pointed at the wrong GitHub account; a persisted config.json
// that still carries it is migrated to wy2426. Any other username is respected.
const BUILD_LEGACY_WRONG_USERNAMES = ["vickyyang929"];
const GITHUB_GRAPHQL_API = "https://api.github.com/graphql";
// Padded by one day on each side so both boundary dates are included whatever
// GitHub's contribution time zone is (282 days, under GitHub's 1-year limit).
const BUILD_QUERY_FROM = "2026-12-23T00:00:00Z";
const BUILD_QUERY_TO = "2027-09-30T23:59:59Z";
const BUILD_GRAPHQL_QUERY = [
  "query($login: String!, $from: DateTime!, $to: DateTime!) {",
  "  viewer { login }",
  "  user(login: $login) {",
  "    login",
  "    contributionsCollection(from: $from, to: $to) {",
  "      hasAnyRestrictedContributions",
  "      restrictedContributionsCount",
  "      contributionCalendar {",
  "        totalContributions",
  "        weeks {",
  "          contributionDays {",
  "            date",
  "            contributionCount",
  "          }",
  "        }",
  "      }",
  "    }",
  "  }",
  "}"
].join("\n");
const BUILD_TOKEN_SETUP =
  "Add a GitHub personal access token in Life OS > Configure API Keys (Keychain) > Set / Clear GitHub Token " +
  "(saved as lifeos_github_token; classic PAT scope read:user, plus repo if private contributions should count).";

function buildUsername(cfg) {
  const b = (cfg && cfg.build) || {};
  const raw = String(b.githubUsername || b.username || BUILD_DEFAULT_USERNAME).trim();
  if (!raw || BUILD_LEGACY_WRONG_USERNAMES.includes(raw.toLowerCase())) return BUILD_DEFAULT_USERNAME;
  return raw;
}

function buildMinDaily(cfg) {
  const b = (cfg && cfg.build) || {};
  const v = b.minDailyEvents !== undefined && b.minDailyEvents !== null ? b.minDailyEvents : b.minDeliveriesPerDay;
  return Math.max(1, num(v, 1));
}

function isValidBuildCache(cache, username) {
  return !!(
    cache &&
    typeof cache === "object" &&
    cache.schemaVersion === BUILD_CACHE_SCHEMA &&
    cache.source === BUILD_CACHE_SOURCE &&
    String(cache.username || "").toLowerCase() === String(username || "").toLowerCase() &&
    cache.days && typeof cache.days === "object" && !Array.isArray(cache.days) &&
    num(cache.lastSuccessAt, 0) > 0
  );
}

function removeBuildCacheFile(file) {
  try {
    if (fm.fileExists(file)) fm.remove(file);
  } catch (_) {}
}

// Evaluate a { date: contributionCount } map against the daily threshold.
function evaluateBuildDays(days, minDaily) {
  const min = Math.max(1, num(minDaily, 1));
  const done = new Set();
  for (const [d, c] of Object.entries(days || {})) {
    if (inRange(d) && num(c, 0) >= min) done.add(d);
  }
  return done;
}

// Kept for compatibility with earlier tests; operates on a counts map.
function evaluateBuild(counts, minPerDay) {
  return evaluateBuildDays(counts, minPerDay);
}

function parseBuildCalendar(json, username) {
  const user = json && json.data && json.data.user;
  const cal = user && user.contributionsCollection && user.contributionsCollection.contributionCalendar;
  if (!cal || !Array.isArray(cal.weeks)) {
    throw new Error("Unexpected GitHub GraphQL response (no contribution calendar)");
  }
  if (user.login && String(user.login).toLowerCase() !== String(username).toLowerCase()) {
    throw new Error("GitHub returned calendar for a different login");
  }
  const days = {};
  for (const week of cal.weeks) {
    const list = week && Array.isArray(week.contributionDays) ? week.contributionDays : [];
    for (const day of list) {
      if (!day || typeof day.date !== "string") continue;
      const d = day.date.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !inRange(d)) continue;
      days[d] = Math.max(0, Math.floor(num(day.contributionCount, 0)));
    }
  }
  return days;
}

function graphqlErrorText(json) {
  if (json && Array.isArray(json.errors) && json.errors.length) {
    return json.errors.map(x => (x && (x.message || x.type)) || "").filter(Boolean).join("; ");
  }
  if (json && typeof json.message === "string") return json.message;
  return "";
}

// Returns { days, status } or throws an error carrying httpStatus / apiStatus.
async function fetchBuildCalendar(username, token) {
  const req = new Request(GITHUB_GRAPHQL_API);
  req.method = "POST";
  req.timeoutInterval = 15;
  req.headers = {
    "Authorization": "Bearer " + token,
    "Content-Type": "application/json",
    "Accept": "application/json",
    "User-Agent": "LifeOS-Scriptable"
  };
  req.body = JSON.stringify({
    query: BUILD_GRAPHQL_QUERY,
    variables: { login: username, from: BUILD_QUERY_FROM, to: BUILD_QUERY_TO }
  });
  let json = null;
  let loadError = null;
  try {
    json = await req.loadJSON();
  } catch (e) {
    loadError = e;
  }
  const status = req.response && req.response.statusCode ? Number(req.response.statusCode) : 0;
  const fail = (msg, apiStatus) => {
    const err = new Error(msg);
    err.httpStatus = status;
    err.apiStatus = apiStatus;
    return err;
  };
  if (loadError && (status < 400 || !status)) {
    // Scriptable throws from loadJSON on transport failures (and may leave a stale 200 status).
    throw fail("network error: " + String(loadError.message || loadError), "network error");
  }
  if (status < 200 || status >= 300) {
    const label = status === 401 ? "HTTP 401 Unauthorized" : status === 403 ? "HTTP 403 Forbidden" : "HTTP " + status;
    const extra = graphqlErrorText(json) || (loadError ? String(loadError.message || loadError) : "");
    throw fail(label + (extra ? ": " + extra : ""), label);
  }
  if (loadError) {
    throw fail("Invalid GitHub response: " + String(loadError.message || loadError), "HTTP " + status + " (invalid JSON)");
  }
  const gErr = json && Array.isArray(json.errors) && json.errors.length ? graphqlErrorText(json) : "";
  if (gErr) {
    const authLike = /bad credentials|requires authentication|not accessible|unauthorized/i.test(gErr);
    throw fail("GraphQL error: " + gErr, "HTTP " + status + (authLike ? " (GraphQL auth error)" : " (GraphQL error)"));
  }
  try {
    const days = parseBuildCalendar(json, username);
    const viewerLogin = json && json.data && json.data.viewer && json.data.viewer.login
      ? String(json.data.viewer.login) : null;
    const coll = json && json.data && json.data.user && json.data.user.contributionsCollection;
    const headers = (req.response && req.response.headers) || {};
    const scopeHeader = headers["X-OAuth-Scopes"] || headers["x-oauth-scopes"] || headers["X-Oauth-Scopes"] || "";
    return {
      days,
      status,
      viewerLogin,
      scopes: String(scopeHeader || ""),
      hasAnyRestrictedContributions: coll && typeof coll.hasAnyRestrictedContributions === "boolean"
        ? coll.hasAnyRestrictedContributions : null,
      restrictedContributionsCount: coll && coll.restrictedContributionsCount !== undefined
        ? num(coll.restrictedContributionsCount, 0) : null
    };
  } catch (e) {
    throw fail(String(e.message || e), "HTTP " + status + " (unexpected response)");
  }
}

function buildAuthHint(apiStatus, message) {
  const s = String(apiStatus || "") + " " + String(message || "");
  if (/401|403|auth/i.test(s) && !/rate limit/i.test(s)) {
    return " GitHub rejected the token. " + BUILD_TOKEN_SETUP;
  }
  return "";
}

function formatBuildSync(ms) {
  return formatDateTimeLA(ms);
}

function utcDateKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function buildGoalStatus(meta, connected) {
  const failed = !!(meta && meta.error);
  if (meta && meta.apiStatus === "missing token") return "missing data";
  if (!connected) return failed ? "sync failed" : "missing data";
  const count = meta ? meta.todayCount : null;
  let status;
  if (count === null || count === undefined) status = "missing data";
  else if (num(count) <= 0) status = "zero activity";
  else if (num(count) >= Math.max(1, num(meta.minDaily, 1))) status = "completed";
  else status = "incomplete";
  if (failed) return status + " (cached; sync failed)";
  return status;
}

function buildSyncStatus(meta, connected) {
  const api = String((meta && meta.apiStatus) || "");
  if (meta && meta.error) return "sync failed";
  if (/HTTP 2\d\d OK/.test(api)) return api + " — synced";
  if (api === "missing token") return "not configured";
  return api || (connected ? "unknown" : "sync failed");
}

function buildResult(connected, done, detail, meta) {
  const r = result("BUILD", connected, done, detail);
  meta = meta || {};
  meta.timezone = TIMEZONE;
  meta.utcToday = utcDateKey();
  meta.syncStatus = buildSyncStatus(meta, connected);
  meta.goalStatus = buildGoalStatus(meta, connected);
  r.meta = meta;
  return r;
}

async function loadBuild(cfg, opts = {}) {
  const file = dataPath(BUILD_CACHE_FILE);
  const username = buildUsername(cfg);
  const minDaily = buildMinDaily(cfg);
  const today = dateKey(new Date());

  const rawCache = await readJSON(file);
  const validCache = isValidBuildCache(rawCache, username) ? rawCache : null;
  if (rawCache && !validCache) {
    // Legacy REST cache, wrong-account cache, or corrupt cache: discard it.
    removeBuildCacheFile(file);
  }
  const cachedDays = validCache ? validCache.days : null;
  const lastSuccessAt = validCache ? num(validCache.lastSuccessAt, 0) : 0;
  const todayCountOf = days => (days && inRange(today) ? num(days[today], 0) : (days ? num(days[today], 0) : null));

  const hasToken = Keychain.contains(GITHUB_KEY);
  const token = hasToken ? String(Keychain.get(GITHUB_KEY) || "").trim() : "";

  const baseMeta = {
    username,
    todayDate: today,
    todayCount: null,
    apiStatus: "",
    lastSuccessAt: lastSuccessAt || null,
    lastSuccess: formatBuildSync(lastSuccessAt),
    error: null,
    source: "none",
    minDaily
  };

  if (!token) {
    const meta = Object.assign({}, baseMeta, {
      apiStatus: "missing token",
      error: "GitHub token (lifeos_github_token) is not set. " + BUILD_TOKEN_SETUP
    });
    return buildResult(false, null, "GitHub token missing — BUILD N/A. " + BUILD_TOKEN_SETUP, meta);
  }

  if (!opts.offline && !opts.force && validCache &&
      Date.now() - num(validCache.updatedAt, lastSuccessAt) < BUILD_CACHE_TTL_MS) {
    const done = evaluateBuildDays(cachedDays, minDaily);
    const meta = Object.assign({}, baseMeta, {
      todayCount: todayCountOf(cachedDays),
      apiStatus: "cached (no request)",
      source: "cache",
      viewerLogin: validCache.viewerLogin || null,
      scopes: validCache.scopes || "",
      hasAnyRestrictedContributions: validCache.hasAnyRestrictedContributions,
      restrictedContributionsCount: validCache.restrictedContributionsCount,
      utcTodayCount: cachedDays ? num(cachedDays[utcDateKey()], 0) : null,
      queryFrom: BUILD_QUERY_FROM,
      queryTo: BUILD_QUERY_TO
    });
    return buildResult(true, done, "GitHub calendar " + username + " (cached), min " + minDaily + "/day", meta);
  }

  let failure = null;
  if (opts.offline) {
    failure = { message: "offline", apiStatus: "offline (no request)" };
  } else {
    try {
      const fetched = await fetchBuildCalendar(username, token);
      const days = Object.assign({}, cachedDays || {}, fetched.days);
      const status = fetched.status;
      const now = Date.now();
      writeJSON(file, {
        schemaVersion: BUILD_CACHE_SCHEMA,
        source: BUILD_CACHE_SOURCE,
        username,
        updatedAt: now,
        lastSuccessAt: now,
        lastSuccessIso: new Date(now).toISOString(),
        days,
        viewerLogin: fetched.viewerLogin || null,
        scopes: fetched.scopes || "",
        hasAnyRestrictedContributions: fetched.hasAnyRestrictedContributions,
        restrictedContributionsCount: fetched.restrictedContributionsCount
      });
      const done = evaluateBuildDays(days, minDaily);
      const meta = Object.assign({}, baseMeta, {
        todayCount: todayCountOf(days),
        apiStatus: "HTTP " + status + " OK",
        lastSuccessAt: now,
        lastSuccess: formatBuildSync(now),
        source: "graphql",
        viewerLogin: fetched.viewerLogin || null,
        scopes: fetched.scopes || "",
        hasAnyRestrictedContributions: fetched.hasAnyRestrictedContributions,
        restrictedContributionsCount: fetched.restrictedContributionsCount,
        utcTodayCount: days ? num(days[utcDateKey()], 0) : null,
        queryFrom: BUILD_QUERY_FROM,
        queryTo: BUILD_QUERY_TO
      });
      return buildResult(true, done,
        "GitHub calendar " + username + ": " + done.size + " days, today " + today + ": " +
        (meta.todayCount === null ? "n/a" : meta.todayCount) + ", min " + minDaily + "/day", meta);
    } catch (e) {
      const msg = redactSecret(e && e.message ? e.message : e, token);
      failure = {
        message: msg,
        apiStatus: (e && e.apiStatus) || (e && e.httpStatus ? "HTTP " + e.httpStatus : "network error")
      };
    }
  }

  const safeMsg = redactSecret(failure.message, token) + buildAuthHint(failure.apiStatus, failure.message);
  if (validCache) {
    const done = evaluateBuildDays(cachedDays, minDaily);
    const meta = Object.assign({}, baseMeta, {
      todayCount: todayCountOf(cachedDays),
      apiStatus: failure.apiStatus,
      error: safeMsg,
      source: "cache",
      viewerLogin: validCache.viewerLogin || null,
      scopes: validCache.scopes || "",
      hasAnyRestrictedContributions: validCache.hasAnyRestrictedContributions,
      restrictedContributionsCount: validCache.restrictedContributionsCount,
      utcTodayCount: cachedDays ? num(cachedDays[utcDateKey()], 0) : null,
      queryFrom: BUILD_QUERY_FROM,
      queryTo: BUILD_QUERY_TO
    });
    return buildResult(true, done,
      "GitHub calendar " + username + " (cached from " + formatBuildSync(lastSuccessAt) +
      "; refresh failed: " + safeMsg + ")", meta);
  }
  const meta = Object.assign({}, baseMeta, {
    apiStatus: failure.apiStatus,
    error: safeMsg,
    source: "none"
  });
  return buildResult(false, null, "GitHub unavailable: " + safeMsg, meta);
}

// ======================= SCALE =======================

function evaluateScale(log, minEntries) {
  const min = Math.max(1, num(minEntries, 1));
  const done = new Set();
  for (const [d, day] of Object.entries((log && log.days) || {})) {
    const entries = day && Array.isArray(day.entries) ? day.entries : [];
    const valid = entries.filter(e => e && String(e.text || "").trim().length > 0);
    if (inRange(d) && valid.length >= min) done.add(d);
  }
  return done;
}

function parseScaleDates(list) {
  const done = new Set();
  if (!Array.isArray(list)) return done;
  for (const d of list) {
    if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && inRange(d)) {
      done.add(d);
    }
  }
  return done;
}

function redactSecret(msg, secret) {
  let out = String(msg || "unknown error");
  if (secret && typeof secret === "string" && secret.length > 0) {
    out = out.split(secret).join("[redacted]");
  }
  return out;
}

function getScaleEndpointUrl(cfg) {
  const kcUrl = Keychain.contains(SCALE_URL_KEY) ? String(Keychain.get(SCALE_URL_KEY) || "").trim() : "";
  if (kcUrl) return kcUrl;
  return String((cfg && cfg.scale && cfg.scale.endpointUrl) || "").trim();
}

async function fetchScaleCompletedDates(endpointUrl, token) {
  if (!/^https:\/\//i.test(endpointUrl)) {
    const err = new Error("SCALE endpoint must use HTTPS");
    err.apiStatus = "rejected (non-HTTPS)";
    throw err;
  }
  const req = new Request(endpointUrl);
  req.method = "POST";
  req.timeoutInterval = 15;
  req.headers = {
    "Content-Type": "application/json",
    "Accept": "application/json"
  };
  req.body = JSON.stringify({ token });
  let json;
  try {
    json = await req.loadJSON();
  } catch (e) {
    const err = new Error("network error: " + (e && e.message ? e.message : e));
    err.apiStatus = "network error";
    throw err;
  }
  const status = (req.response && req.response.statusCode) || 200;
  if (status < 200 || status >= 300) {
    const err = new Error("HTTP " + status);
    err.apiStatus = "HTTP " + status;
    throw err;
  }
  if (!json || typeof json !== "object") {
    const err = new Error("Invalid JSON response");
    err.apiStatus = "HTTP " + status + " invalid JSON";
    throw err;
  }
  if (json.ok !== true) {
    const err = new Error(String(json.error || "API error"));
    err.apiStatus = "HTTP " + status + " API error";
    throw err;
  }
  if (!Array.isArray(json.completedDates)) {
    const err = new Error("Missing completedDates array");
    err.apiStatus = "HTTP " + status + " invalid payload";
    throw err;
  }
  return {
    done: parseScaleDates(json.completedDates),
    status,
    timezone: typeof json.timezone === "string" ? json.timezone : TIMEZONE,
    start: json.start || START,
    end: json.end || END,
    count: json.count
  };
}

async function bootstrapScaleTokenIfPresent() {
  const bootFile = dataPath(".scale-token-bootstrap");
  if (!fm.fileExists(bootFile)) return;
  try {
    if (!fm.isFileDownloaded(bootFile)) {
      await fm.downloadFileFromiCloud(bootFile);
    }
    const raw = String(fm.readString(bootFile) || "").trim();
    if (raw.length >= 32) {
      Keychain.set(SCALE_TOKEN_KEY, raw);
    }
    fm.remove(bootFile);
  } catch (_) {}
}

function scaleResult(connected, done, detail, meta) {
  const r = result("SCALE", connected, done, detail);
  r.meta = meta;
  return r;
}

function scaleStatuses(connected, done, today, meta, minEntries) {
  const failed = !!(meta && meta.error);
  const api = String((meta && meta.apiStatus) || "");
  let syncStatus;
  if (failed) syncStatus = "sync failed";
  else if (/HTTP 2\d\d OK/.test(api)) syncStatus = api + " — synced";
  else if (api === "not configured") syncStatus = "not configured";
  else syncStatus = api || "unknown";

  let goalStatus;
  if (!connected && (api === "not configured" || (!failed && !done))) goalStatus = failed ? "sync failed" : "missing data";
  else if (!connected) goalStatus = "sync failed";
  else if (!today || !inRange(today)) goalStatus = "missing data";
  else if (done && done.has(today)) goalStatus = "completed";
  else goalStatus = "zero activity";
  if (connected && failed && goalStatus !== "sync failed") goalStatus += " (cached; sync failed)";
  return { syncStatus, goalStatus };
}

async function loadScale(cfg, opts = {}) {
  await bootstrapScaleTokenIfPresent();
  const endpointUrl = getScaleEndpointUrl(cfg);
  const hasToken = Keychain.contains(SCALE_TOKEN_KEY);
  const token = hasToken ? String(Keychain.get(SCALE_TOKEN_KEY) || "").trim() : "";
  const today = dateKey(new Date());
  const minEntries = Math.max(1, num(cfg.scale && cfg.scale.minEntriesPerDay, 1));

  const baseMeta = {
    endpointConfigured: !!endpointUrl,
    tokenConfigured: !!token,
    timezone: TIMEZONE,
    todayDate: today,
    todayCompleted: null,
    completedDays: null,
    minEntries,
    apiStatus: "",
    lastSuccessAt: null,
    lastSuccess: "never",
    error: null,
    source: "none"
  };

  const decorate = (connected, done, detail, meta) => {
    const completedDays = done ? Array.from(done).filter(d => inRange(d)).length : null;
    meta.completedDays = completedDays;
    meta.todayCompleted = done && today ? done.has(today) : null;
    const st = scaleStatuses(connected, done, today, meta, minEntries);
    meta.syncStatus = st.syncStatus;
    meta.goalStatus = st.goalStatus;
    return scaleResult(connected, done, detail, meta);
  };

  if (!endpointUrl || !token) {
    return decorate(false, null, !endpointUrl ? "SCALE endpoint not configured" : "SCALE token not configured",
      Object.assign({}, baseMeta, { apiStatus: "not configured", error: null }));
  }

  const cacheFile = dataPath(SCALE_CACHE_FILE);
  const cache = await readJSON(cacheFile);
  const hadCache = !!(
    cache &&
    typeof cache === "object" &&
    Array.isArray(cache.completedDates) &&
    num(cache.updatedAt, 0) > 0
  );
  const cachedDone = hadCache ? parseScaleDates(cache.completedDates) : null;
  const lastSuccessAt = hadCache ? num(cache.lastSuccessAt, num(cache.updatedAt, 0)) : 0;
  baseMeta.lastSuccessAt = lastSuccessAt || null;
  baseMeta.lastSuccess = formatDateTimeLA(lastSuccessAt);

  if (!opts.offline) {
    const fresh = hadCache && Date.now() - num(cache.updatedAt, 0) < 15 * 60000;
    if (fresh && !opts.force) {
      return decorate(true, cachedDone, "SCALE API (cached)",
        Object.assign({}, baseMeta, { apiStatus: "cached (no request)", source: "cache" }));
    }
    try {
      const live = await fetchScaleCompletedDates(endpointUrl, token);
      const now = Date.now();
      writeJSON(cacheFile, {
        schemaVersion: 1,
        updatedAt: now,
        lastSuccessAt: now,
        completedDates: Array.from(live.done).sort(),
        timezone: live.timezone,
        apiStatus: "HTTP " + live.status + " OK"
      });
      return decorate(true, live.done, "SCALE API (" + live.done.size + " days)",
        Object.assign({}, baseMeta, {
          apiStatus: "HTTP " + live.status + " OK",
          timezone: live.timezone || TIMEZONE,
          lastSuccessAt: now,
          lastSuccess: formatDateTimeLA(now),
          source: "scale-api",
          error: null
        }));
    } catch (e) {
      const safeErr = redactSecret(e && e.message ? e.message : e, token);
      const apiStatus = (e && e.apiStatus) || "network error";
      if (hadCache) {
        return decorate(true, cachedDone, "SCALE API (cached; fetch failed: " + safeErr + ")",
          Object.assign({}, baseMeta, { apiStatus, error: safeErr, source: "cache" }));
      }
      return decorate(false, null, "SCALE fetch failed: " + safeErr,
        Object.assign({}, baseMeta, { apiStatus, error: safeErr, source: "none" }));
    }
  }

  if (hadCache) {
    return decorate(true, cachedDone, "SCALE API (cached; offline)",
      Object.assign({}, baseMeta, { apiStatus: "offline (no request)", source: "cache" }));
  }
  return decorate(false, null, "SCALE unavailable: offline",
    Object.assign({}, baseMeta, { apiStatus: "offline (no request)", error: "offline", source: "none" }));
}

async function appendScaleEntry(text, source = "manual", date = dateKey(new Date())) {
  const file = dataPath("scale-log.json");
  let log = await readJSON(file);
  if (!log || typeof log !== "object") log = { schemaVersion: 1, active: true, days: {} };
  if (!log.days || typeof log.days !== "object") log.days = {};
  if (log.active !== true) log.active = true;
  if (!log.days[date] || !Array.isArray(log.days[date].entries)) {
    log.days[date] = { entries: [] };
  }
  log.days[date].entries.push({
    text: String(text).trim(),
    source,
    createdAt: new Date().toISOString()
  });
  return writeJSON(file, log);
}

// ======================= Collect =======================

async function collectAll(opts = {}) {
  ensureDataDir();
  const cfg = await loadConfig();
  const today = dateKey(new Date());
  const safe = async (name, fn) => {
    try { return await fn(); } catch (e) {
      return result(name, false, null, "error: " + (e.message || e));
    }
  };
  const [listen, read, body, build, scale] = await Promise.all([
    safe("LISTEN", () => loadListen(cfg)),
    safe("READ", () => loadRead(cfg, today, opts)),
    safe("BODY", () => loadBody(cfg, today, opts)),
    safe("BUILD", () => loadBuild(cfg, opts)),
    safe("SCALE", () => loadScale(cfg, opts))
  ]);
  return { cfg, today, modules: [listen, read, body, build, scale] };
}

// ======================= Rendering =======================

function heatmapImage(mod) {
  const L = LAYOUT;
  const ctx = new DrawContext();
  ctx.size = new Size(L.heatWidth, L.heatHeight);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  const dates = allDates();
  for (let i = 0; i < total; i++) {
    const col = i % L.cols;
    const row = Math.floor(i / L.cols);
    const p = new Path();
    p.addRoundedRect(
      new Rect(col * L.step, row * L.step, L.cell, L.cell),
      L.radius, L.radius
    );
    let color = COLORS.naCell;
    if (mod.connected) {
      color = mod.done.has(dates[i]) ? COLORS.done : COLORS.todo;
    }
    ctx.setFillColor(new Color(color));
    ctx.addPath(p);
    ctx.fillPath();
  }
  return ctx.getImage();
}

function fmtSleep(mins) {
  if (mins % 60 === 0) return `${mins / 60}h`;
  if (mins % 30 === 0) return `${(mins / 60).toFixed(1)}h`;
  return `${mins}m`;
}

function ruleText(name, cfg) {
  const c = cfg || DEFAULT_CONFIG;
  if (name === "LISTEN") return "每日播放 ≥ 1 次";
  if (name === "READ") return `每日微信读书 ≥ ${c.read.dailyGoalMinutes} 分钟`;
  if (name === "BODY") {
    const b = c.body;
    const sleepPart = num(b.minSleepScore, 0) > 0
      ? `睡眠分数 ≥ ${b.minSleepScore}`
      : `睡眠 ≥ ${fmtSleep(b.minSleepMinutes)}`;
    const exOp = b.exerciseStrictGt ? ">" : "≥";
    const exPart = `运动 ${exOp} ${b.minExerciseMinutes}m`;
    const wkPart = b.minWorkouts > 0 ? `，训练 ≥ ${b.minWorkouts} 次` : "";
    if (b.ruleMode === "sleep_only") return sleepPart;
    if (b.ruleMode === "exercise_only") return exPart + wkPart;
    if (b.ruleMode === "or") return `${sleepPart} 或 ${exPart}${wkPart}`;
    return `${sleepPart} 且 ${exPart}${wkPart}`;
  }
  if (name === "BUILD") return `GitHub 每日交付 ≥ ${c.build.minDeliveriesPerDay} 次`;
  if (name === "SCALE") return `每日商业推进 ≥ ${c.scale.minEntriesPerDay} 条`;
  return "";
}

function buildWidget(modules, cfg) {
  const L = LAYOUT;
  const w = new ListWidget();
  w.backgroundColor = new Color(COLORS.bg);
  w.setPadding(L.padTop, L.padSide, L.padBottom, L.padSide);
  w.spacing = 0;

  modules.forEach((mod, idx) => {
    const label = w.addStack();
    label.centerAlignContent();
    label.size = new Size(0, L.labelHeight);

    const name = label.addText(mod.name);
    name.font = Font.semiboldSystemFont(11);
    name.textColor = new Color(COLORS.text);
    name.lineLimit = 1;

    label.addSpacer();

    const n = completedCount(mod);
    const prog = label.addText(n === null ? "N/A" : `${n}/${total}`);
    prog.font = Font.mediumSystemFont(11);
    prog.textColor = new Color(n === null ? COLORS.na : COLORS.text);
    prog.lineLimit = 1;

    w.addSpacer(L.labelGap);

    const row = w.addStack();
    const img = row.addImage(heatmapImage(mod));
    img.resizable = true;

    w.addSpacer(L.ruleGap);

    const ruleRow = w.addStack();
    ruleRow.size = new Size(0, L.ruleHeight);
    const rule = ruleRow.addText(ruleText(mod.name, cfg));
    rule.font = Font.systemFont(9);
    rule.textColor = new Color(COLORS.na);
    rule.lineLimit = 1;
    rule.minimumScaleFactor = 0.85;
    ruleRow.addSpacer();

    if (idx < modules.length - 1) w.addSpacer(L.moduleGap);
  });

  w.refreshAfterDate = new Date(Date.now() + 15 * 60000);
  return w;
}

// ======================= In-app menu =======================

async function menu(title, message, actions) {
  const a = new Alert();
  a.title = title;
  if (message) a.message = message;
  for (const x of actions) a.addAction(x);
  a.addCancelAction("Close");
  return await a.presentSheet();
}

async function info(title, message) {
  const a = new Alert();
  a.title = title;
  a.message = message;
  a.addAction("OK");
  await a.presentAlert();
}

async function preview() {
  const { cfg, modules } = await collectAll();
  await buildWidget(modules, cfg).presentLarge();
}

async function logScale() {
  const a = new Alert();
  a.title = "Log SCALE Progress";
  a.message = dateKey(new Date());
  a.addTextField("What did you move forward today?");
  a.addAction("Save");
  a.addCancelAction("Cancel");
  const r = await a.presentAlert();
  if (r === -1) return;
  const text = a.textFieldValue(0).trim();
  if (!text) return;
  await appendScaleEntry(text, "manual");
  await preview();
}

function keyStatus(k) {
  return Keychain.contains(k) ? "saved" : "not set";
}

async function setOrClearKey(key, title, hint) {
  const a = new Alert();
  a.title = title;
  a.message = "Status: " + keyStatus(key) + ". Leave empty to keep unchanged.";
  a.addSecureTextField(hint);
  a.addAction("Save");
  a.addDestructiveAction("Clear");
  a.addCancelAction("Cancel");
  const r = await a.presentAlert();
  if (r === -1) return;
  if (r === 1) {
    if (Keychain.contains(key)) Keychain.remove(key);
    return;
  }
  const v = a.textFieldValue(0).trim();
  if (v) Keychain.set(key, v);
}

async function configureKeys() {
  while (true) {
    const r = await menu(
      "API Keys (Keychain)",
      `WeRead (${WEREAD_KEY}): ${keyStatus(WEREAD_KEY)}\nGitHub (${GITHUB_KEY}): ${keyStatus(GITHUB_KEY)}\nOura (${OURA_KEY}): ${keyStatus(OURA_KEY)}\nSCALE Token (${SCALE_TOKEN_KEY}): ${keyStatus(SCALE_TOKEN_KEY)}\nSCALE URL (${SCALE_URL_KEY}): ${keyStatus(SCALE_URL_KEY)}\nBODY Token (${BODY_TOKEN_KEY}): ${keyStatus(BODY_TOKEN_KEY)}\nBODY URL (${BODY_URL_KEY}): ${keyStatus(BODY_URL_KEY)}`,
      [
        "Set / Clear GitHub Token",
        "Set / Clear Oura Token",
        "Set / Clear SCALE Token",
        "Set / Clear SCALE Endpoint URL",
        "Set / Clear BODY Token",
        "Set / Clear BODY Endpoint URL"
      ]
    );
    if (r === -1) return;
    if (r === 0) await setOrClearKey(GITHUB_KEY, "GitHub Token", "ghp_... (optional)");
    if (r === 1) await setOrClearKey(OURA_KEY, "Oura Token", "Oura personal access token (optional)");
    if (r === 2) await setOrClearKey(SCALE_TOKEN_KEY, "SCALE API Token", "Random hex token from Apps Script");
    if (r === 3) await setOrClearKey(SCALE_URL_KEY, "SCALE Endpoint URL", "https://script.google.com/macros/s/.../exec");
    if (r === 4) await setOrClearKey(BODY_TOKEN_KEY, "BODY Token (lifeos_body_token)", "Random hex token from BODY Apps Script");
    if (r === 5) await setOrClearKey(BODY_URL_KEY, "BODY Endpoint URL", "https://script.google.com/macros/s/.../exec");
  }
}

async function editThresholds() {
  const cfg = await loadConfig();
  while (true) {
    const b = cfg.body;
    const r = await menu(
      "Thresholds",
      `READ: ${cfg.read.dailyGoalMinutes} min/day\n` +
      `BODY: ${b.ruleMode}, sleep >= ${b.minSleepMinutes}m, exercise >= ${b.minExerciseMinutes}m, workouts >= ${b.minWorkouts}\n` +
      `BUILD: >= ${cfg.build.minDeliveriesPerDay} deliveries/day (${cfg.build.countedEventTypes.join(", ")})\n` +
      `SCALE: >= ${cfg.scale.minEntriesPerDay} entries/day`,
      ["READ Goal (minutes)", "BODY Rule", "BUILD Min Deliveries", "SCALE Min Entries"]
    );
    if (r === -1) break;
    if (r === 0) {
      const v = await askNumber("READ daily goal (minutes)", cfg.read.dailyGoalMinutes);
      if (v !== null) cfg.read.dailyGoalMinutes = v;
    } else if (r === 1) {
      await editBodyRule(cfg);
    } else if (r === 2) {
      const v = await askNumber("BUILD min deliveries per day", cfg.build.minDeliveriesPerDay);
      if (v !== null) cfg.build.minDeliveriesPerDay = Math.max(1, v);
    } else if (r === 3) {
      const v = await askNumber("SCALE min entries per day", cfg.scale.minEntriesPerDay);
      if (v !== null) cfg.scale.minEntriesPerDay = Math.max(1, v);
    }
    const saved = await readJSON(dataPath("config.json"));
    const out = saved && typeof saved === "object" ? saved : {};
    out.schemaVersion = out.schemaVersion || 1;
    out.read = cfg.read; out.body = cfg.body; out.build = cfg.build; out.scale = cfg.scale;
    writeJSON(dataPath("config.json"), out);
  }
}

async function askNumber(title, current) {
  const a = new Alert();
  a.title = title;
  a.addTextField(String(current), String(current));
  a.addAction("Save");
  a.addCancelAction("Cancel");
  const r = await a.presentAlert();
  if (r === -1) return null;
  const v = Number(a.textFieldValue(0).trim());
  return Number.isFinite(v) && v >= 0 ? v : null;
}

async function editBodyRule(cfg) {
  const modes = ["and", "or", "sleep_only", "exercise_only"];
  const a = new Alert();
  a.title = "BODY Rule";
  a.message = "Current: " + cfg.body.ruleMode;
  for (const m of modes) a.addAction(m);
  a.addCancelAction("Keep");
  const r = await a.presentAlert();
  if (r >= 0) cfg.body.ruleMode = modes[r];
  for (const [k, label] of [
    ["minSleepScore", "BODY min Oura sleep score (0 to use minutes)"],
    ["minSleepMinutes", "BODY min sleep (minutes, if score=0)"],
    ["minExerciseMinutes", "BODY min exercise (minutes)"],
    ["minWorkouts", "BODY min workouts"]
  ]) {
    const v = await askNumber(label, cfg.body[k]);
    if (v !== null) cfg.body[k] = v;
  }
}

async function diagnostics() {
  const { modules, today, cfg } = await collectAll({ force: true });
  const lines = ["Today (" + TIMEZONE + "): " + today, "Range: " + START + " .. " + END + " (" + total + " days)"];
  for (const m of modules) {
    const n = completedCount(m);
    lines.push(`${m.name}: ${n === null ? "N/A" : n + "/" + total} — ${m.detail}`);
  }
  const readMod = modules.find(m => m.name === "READ");
  if (readMod && readMod.meta) {
    const rm = readMod.meta;
    const show = v => (v === null || v === undefined ? "N/A" : v);
    lines.push("READ details:");
    lines.push("  Sync status: " + (rm.syncStatus || "unknown"));
    lines.push("  API HTTP status: " + (rm.httpStatus || "unknown"));
    lines.push("  Calendar timezone: " + (rm.calendarTimezone || rm.timezone));
    lines.push("  Today (" + (rm.calendarTimezone || rm.timezone) + "): " + (rm.todayDate || "N/A"));
    lines.push("  Today reading minutes: " + show(rm.todayMinutes));
    lines.push("  Goal: " + show(rm.goalMinutes) + " min");
    lines.push("  Daily goal status: " + (rm.goalStatus || "unknown"));
    lines.push("  WeRead granularity: " + rm.granularity + " (source: " + rm.sourceTimezone + ")");
    lines.push("  Last sync: " + (rm.lastSync || "never"));
    lines.push("  Error: " + (rm.error || "none"));
    if (rm.ignoredFutureDates && rm.ignoredFutureDates.length) {
      lines.push("  Future Beijing buckets after READ today: " + rm.ignoredFutureDates.map(x => x.date + " (" + Math.round(x.seconds / 60) + "m)").join(", "));
    }
    if (rm.limitation) lines.push("  Note: " + rm.limitation);
  }
  const build = modules.find(m => m.name === "BUILD");
  if (build && build.meta) {
    const bm = build.meta;
    lines.push("BUILD details:");
    lines.push("  GitHub username: " + bm.username);
    lines.push("  Authenticated viewer: " + (bm.viewerLogin || "unknown"));
    lines.push("  Token scopes: " + (bm.scopes ? bm.scopes : "not reported"));
    lines.push("  Private contributions restricted: " + (bm.hasAnyRestrictedContributions === null || bm.hasAnyRestrictedContributions === undefined ? "unknown" : String(bm.hasAnyRestrictedContributions)));
    lines.push("  Today " + bm.todayDate + " (" + TIMEZONE + ") contributions: " + (bm.todayCount === null || bm.todayCount === undefined ? "N/A" : bm.todayCount));
    lines.push("  UTC date " + (bm.utcToday || "N/A") + " contributions: " + (bm.utcTodayCount === null || bm.utcTodayCount === undefined ? "N/A" : bm.utcTodayCount));
    lines.push("  Query window: " + (bm.queryFrom || BUILD_QUERY_FROM) + " .. " + (bm.queryTo || BUILD_QUERY_TO));
    lines.push("  Sync status: " + (bm.syncStatus || bm.apiStatus || "unknown"));
    lines.push("  API response status: " + (bm.apiStatus || "unknown"));
    lines.push("  Daily goal status: " + (bm.goalStatus || "unknown"));
    lines.push("  Last successful sync: " + (bm.lastSuccess || "never"));
    lines.push("  Error: " + (bm.error || "none"));
  }
  const bodyMod = modules.find(m => m.name === "BODY");
  if (bodyMod && bodyMod.meta) {
    const om = bodyMod.meta;
    const show = v => (v === null || v === undefined ? "N/A" : v);
    lines.push("BODY details:");
    lines.push("  Source: " + (om.source || "unknown"));
    lines.push("  Sync status: " + (om.syncStatus || om.apiStatus || "unknown"));
    lines.push("  API response status: " + (om.apiStatus || "unknown"));
    lines.push("  Timezone: " + (om.timezone || TIMEZONE));
    lines.push("  Today " + (om.todayDate || today) + " sleep score: " + show(om.todaySleepScore));
    lines.push("  Today " + (om.todayDate || today) + " exercise minutes: " + show(om.todayExerciseMinutes));
    lines.push("  Rule: sleep score >= 80 AND exercise > 20 min");
    lines.push("  Daily goal status: " + (om.goalStatus || "unknown"));
    lines.push("  Last successful sync: " + (om.lastSuccess || "never"));
    lines.push("  Error: " + (om.error || "none"));
  }
  const scaleMod = modules.find(m => m.name === "SCALE");
  if (scaleMod && scaleMod.meta) {
    const sm = scaleMod.meta;
    lines.push("SCALE details:");
    lines.push("  Endpoint configured: " + (sm.endpointConfigured ? "yes" : "no"));
    lines.push("  SCALE token: " + (sm.tokenConfigured ? "saved" : "not set"));
    lines.push("  Sync status: " + (sm.syncStatus || "unknown"));
    lines.push("  API response status: " + (sm.apiStatus || "unknown"));
    lines.push("  Timezone: " + (sm.timezone || TIMEZONE));
    lines.push("  Today " + (sm.todayDate || today) + " completed: " + (sm.todayCompleted === null || sm.todayCompleted === undefined ? "N/A" : (sm.todayCompleted ? "yes" : "no")));
    lines.push("  Daily goal status: " + (sm.goalStatus || "unknown"));
    lines.push("  Completed days in window: " + (sm.completedDays === null || sm.completedDays === undefined ? "N/A" : sm.completedDays));
    lines.push("  Last successful sync: " + (sm.lastSuccess || "never"));
    lines.push("  Error: " + (sm.error || "none"));
  }
  const bodyEndpoint = getBodyEndpointUrl(cfg || {});
  const bodyTokenSaved = Keychain.contains(BODY_TOKEN_KEY) && String(Keychain.get(BODY_TOKEN_KEY) || "").trim().length > 0;
  const bodyOauth = !!(bodyEndpoint && bodyTokenSaved);
  const ouraLabel = bodyOauth
    ? "BODY OAuth2: " + (bodyTokenSaved ? "saved" : "not set")
    : "Oura: " + keyStatus(OURA_KEY);
  lines.push(`Keys — WeRead: ${keyStatus(WEREAD_KEY)}, GitHub: ${keyStatus(GITHUB_KEY)}, ${ouraLabel}, SCALE: ${keyStatus(SCALE_TOKEN_KEY)}, BODY: ${keyStatus(BODY_TOKEN_KEY)}`);
  const text = lines.join("\n");
  console.log(text);
  await info("Life OS Diagnostics", text);
}

async function runApp() {
  while (true) {
    const r = await menu("Life OS", null, [
      "Preview Large Widget",
      "Log SCALE Progress (Today)",
      "Configure API Keys (Keychain)",
      "Edit Thresholds (BODY / BUILD / SCALE)",
      "Run Diagnostics"
    ]);
    if (r === -1) return;
    if (r === 0) await preview();
    else if (r === 1) await logScale();
    else if (r === 2) await configureKeys();
    else if (r === 3) await editThresholds();
    else if (r === 4) await diagnostics();
  }
}

// ======================= Entry =======================

async function main() {
  if (config.runsInWidget) {
    const { cfg, modules } = await collectAll();
    Script.setWidget(buildWidget(modules, cfg));
  } else {
    await runApp();
  }
  Script.complete();
}

await main();
