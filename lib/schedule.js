// customshub D134 / GRILL_PLAN_V42: when the app may be used — open `openDays` days in every `cycleDays`, counted from `start`
// (a Thai calendar day). Set from Hub › Setting › แอปพลิเคชัน, kept in this app's own database (settings/schedule) so the app decides
// by itself even when Hub is down. SAME FILE in weight-report (lib/schedule.js, CommonJS), Kadee (app/lib/schedule.js) and customshub
// (src/lib/schedule.js) — change all three together; the tests are copies too.
//
// settings/schedule = { mode: 'auto' | 'open' | 'closed', start: 'YYYY-MM-DD', openDays, cycleDays,
//                       manual, teamPull }   ← the last two are weight-report's buttons (V42 Q5), true = usable

const DAY = 86400e3;
const TH_OFFSET = 7 * 3600e3; // Asia/Bangkok has no daylight saving

const DEFAULTS = {
  weight: { mode: 'auto', start: '2026-12-09', openDays: 7, cycleDays: 28, manual: true, teamPull: true },
  kadee: { mode: 'auto', start: '2026-12-02', openDays: 7, cycleDays: 28 },
};

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** The Thai calendar day of a moment, as YYYY-MM-DD. */
function thaiDay(now = Date.now()) {
  return new Date(now + TH_OFFSET).toISOString().slice(0, 10);
}

/** Days since 1970-01-01 for a YYYY-MM-DD (NaN when not a real date). */
function dayNum(iso) {
  if (!ISO.test(String(iso))) return NaN;
  const t = Date.parse(`${iso}T00:00:00Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== iso ? NaN : Math.round(t / DAY);
}

function isoOf(n) {
  return new Date(n * DAY).toISOString().slice(0, 10);
}

function addDays(iso, k) {
  return isoOf(dayNum(iso) + k);
}

const int = (v, lo, hi, dflt) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= lo && n <= hi ? n : dflt;
};

/** Saved doc (or nothing) → a complete, safe schedule for `app` ('weight' | 'kadee'). */
function normalize(app, saved) {
  const d = DEFAULTS[app] || DEFAULTS.kadee;
  const s = saved && typeof saved === 'object' ? saved : {};
  const cycleDays = int(s.cycleDays, 1, 366, d.cycleDays);
  const out = {
    mode: ['auto', 'open', 'closed'].includes(s.mode) ? s.mode : d.mode,
    start: Number.isNaN(dayNum(s.start)) ? d.start : s.start,
    openDays: Math.min(int(s.openDays, 1, 366, d.openDays), cycleDays),
    cycleDays,
  };
  if (app === 'weight') {
    out.manual = typeof s.manual === 'boolean' ? s.manual : d.manual;
    out.teamPull = typeof s.teamPull === 'boolean' ? s.teamPull : d.teamPull;
  }
  return out;
}

/** Is `iso` inside an open window by the cycle alone (ignores mode)? Windows repeat both ways from `start`. */
function cycleOpen(s, iso) {
  const k = dayNum(iso) - dayNum(s.start);
  const r = ((k % s.cycleDays) + s.cycleDays) % s.cycleDays;
  return r < s.openDays;
}

/** Usable on day `iso`? */
function openOn(s, iso) {
  if (s.mode === 'open') return true;
  if (s.mode === 'closed') return false;
  return cycleOpen(s, iso);
}

/**
 * Now: { open, mode, until, next } — `until` = last open day of the running window (auto + open),
 * `next` = first day of the next window (auto + closed). Both null outside auto.
 */
function statusAt(s, now = Date.now()) {
  const today = thaiDay(now);
  const open = openOn(s, today);
  if (s.mode !== 'auto') return { open, mode: s.mode, today, until: null, next: null };
  const k = dayNum(today) - dayNum(s.start);
  const r = ((k % s.cycleDays) + s.cycleDays) % s.cycleDays;
  return open
    ? { open, mode: s.mode, today, until: addDays(today, s.openDays - 1 - r), next: null }
    : { open, mode: s.mode, today, until: null, next: addDays(today, s.cycleDays - r) };
}

const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
/** 2026-12-15 → "15 ธ.ค. 69" */
function thaiShort(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return `${d} ${TH_MONTHS[m - 1]} ${String(y + 543).slice(-2)}`;
}

/** One line for Hub's row: "🟢 เปิดอยู่ ถึง 15 ธ.ค. 69" / "⚪ ปิด เปิดอีกครั้ง 30 ธ.ค. 69" / "🟢 เปิดตลอด" / "⚪ ปิดตลอด" */
function statusText(st) {
  if (st.mode === 'open') return '🟢 เปิดตลอด';
  if (st.mode === 'closed') return '⚪ ปิดตลอด';
  return st.open ? `🟢 เปิดอยู่ ถึง ${thaiShort(st.until)}` : `⚪ ปิด เปิดอีกครั้ง ${thaiShort(st.next)}`;
}

/** Telegram while closed: at most this many per device per Thai day (V42 Q3). */
const ALERTS_PER_DEVICE_DAY = 5;

module.exports = { DEFAULTS, ALERTS_PER_DEVICE_DAY, thaiDay, dayNum, addDays, normalize, cycleOpen, openOn, statusAt, thaiShort, statusText };
