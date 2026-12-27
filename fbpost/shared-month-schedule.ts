import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

export type MonthSchedule = {
  version: number;
  timezone: string;
  schedules: Record<string, { generatedAt: string; days: Record<string, string> }>;
};

type CampaignCalendar = {
  version?: number;
  timezone?: string;
  months: Record<string, string[]>;
  cycleDays?: number;
};
type CutoffRule =
  | { type: "none" }
  | { type: "fixed"; month: number; day: number; cutoffDaysBefore?: number }
  | { type: "lunar"; month: number; day: number; cutoffDaysBefore?: number };
type CutoffConfig = { timezone?: string; default?: CutoffRule; campaigns?: Record<string, CutoffRule> };

type ProjectOverride = {
  month?: string;
  days?: Record<string, string>;
  months?: Record<string, Record<string, string>>;
};

const PROJECT_ROOT = path.resolve(__dirname, "..");
dotenv.config({ path: path.join(PROJECT_ROOT, ".env"), override: false });
const SHARED_ROOT = path.resolve(PROJECT_ROOT, "..");
function resolveSharedPath(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim();
  if (!trimmed) return fallback;
  return path.isAbsolute(trimmed) ? path.normalize(trimmed) : path.resolve(SHARED_ROOT, trimmed);
}
const CALENDAR_FILE = resolveSharedPath(process.env.SHARED_CAMPAIGN_CALENDAR, path.join(SHARED_ROOT, "campaign-calendar.json"));
const DEFAULT_SCHEDULE_FILE = resolveSharedPath(process.env.SHARED_MONTH_SCHEDULE, path.join(SHARED_ROOT, "campaign-month-schedule.json"));
const CUTOFF_FILE = resolveSharedPath(process.env.SHARED_CAMPAIGN_CUTOFF, path.join(SHARED_ROOT, "campaign-cutoff.json"));
const CAMPAIGNS_DIR = resolveSharedPath(process.env.SHARED_CAMPAIGNS_DIR, path.join(SHARED_ROOT, "campaigns"));

/** Resolve campaign configuration exclusively from the shared autopost/campaigns folder. */
export function getSharedCampaignFile(campaignId: string): string {
  return path.join(CAMPAIGNS_DIR, `${campaignId}.json`);
}

export function loadSharedCampaign<T = Record<string, unknown>>(campaignId: string): T {
  const file = getSharedCampaignFile(campaignId);
  if (!fs.existsSync(file)) throw new Error(`Không tìm thấy campaign dùng chung "${campaignId}": ${file}`);
  return readJson<T>(file);
}

function projectSlug(): string {
  const base = path.basename(PROJECT_ROOT).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return base.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
}

const PROJECT_OVERRIDE_FILE = resolveSharedPath(
  process.env.PROJECT_MONTH_SCHEDULE,
  path.join(SHARED_ROOT, `${projectSlug()}_month_schedule.json`)
);

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), "utf8");
  try {
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch { /* ignore */ }
    throw error;
  }
}

function localDate(timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value || "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function jdFromDate(dd: number, mm: number, yy: number): number {
  const a = Math.floor((14 - mm) / 12), y = yy + 4800 - a, m = mm + 12 * a - 3;
  let jd = dd + Math.floor((153 * m + 2) / 5) + 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) - 32045;
  if (jd < 2299161) jd = dd + Math.floor((153 * m + 2) / 5) + 365 * y + Math.floor(y / 4) - 32083;
  return jd;
}
function newMoon(k: number): number {
  const T = k / 1236.85, T2 = T * T, T3 = T2 * T, dr = Math.PI / 180;
  let jd = 2415020.75933 + 29.53058868 * k + 0.0001178 * T2 - 0.000000155 * T3;
  jd += 0.00033 * Math.sin((166.56 + 132.87 * T - 0.009173 * T2) * dr);
  const M = 359.2242 + 29.10535608 * k - 0.0000333 * T2 - 0.00000347 * T3;
  const Mpr = 306.0253 + 385.81691806 * k + 0.0107306 * T2 + 0.00001236 * T3;
  const F = 21.2964 + 390.67050646 * k - 0.0016528 * T2 - 0.00000239 * T3;
  const C = (0.1734 - 0.000393 * T) * Math.sin(M * dr) + 0.0021 * Math.sin(2 * dr * M)
    - 0.4068 * Math.sin(Mpr * dr) + 0.0161 * Math.sin(2 * dr * Mpr) - 0.0004 * Math.sin(3 * dr * Mpr)
    + 0.0104 * Math.sin(2 * dr * F) - 0.0051 * Math.sin(dr * (M + Mpr)) - 0.0074 * Math.sin(dr * (M - Mpr))
    + 0.0004 * Math.sin(dr * (2 * F + M)) - 0.0004 * Math.sin(dr * (2 * F - M))
    - 0.0006 * Math.sin(dr * (2 * F + Mpr)) + 0.0010 * Math.sin(dr * (2 * F - Mpr))
    + 0.0005 * Math.sin(dr * (2 * Mpr + M));
  const dt = T < -11 ? 0.001 + 0.000839 * T + 0.0002261 * T2 - 0.00000845 * T3 - 0.000000081 * T * T3 : -0.000278 + 0.000265 * T + 0.000262 * T2;
  return jd + C - dt;
}
function sunLongitude(jdn: number): number {
  const T = (jdn - 2451545.0) / 36525, T2 = T * T, dr = Math.PI / 180;
  const M = 357.52910 + 35999.05030 * T - 0.0001559 * T2 - 0.00000048 * T * T2;
  const L0 = 280.46645 + 36000.76983 * T + 0.0003032 * T2;
  const DL = (1.914600 - 0.004817 * T - 0.000014 * T2) * Math.sin(dr * M)
    + (0.019993 - 0.000101 * T) * Math.sin(2 * dr * M) + 0.000290 * Math.sin(3 * dr * M);
  let L = (L0 + DL) * dr; L -= Math.PI * 2 * Math.floor(L / (Math.PI * 2));
  return Math.floor(L / Math.PI * 6);
}
function getNewMoonDay(k: number, tz: number): number { return Math.floor(newMoon(k) + 0.5 + tz / 24); }
function getSunLongitude(day: number, tz: number): number { return sunLongitude(day - 0.5 - tz / 24); }
function getLunarMonth11(year: number, tz: number): number {
  const off = jdFromDate(31, 12, year) - 2415021, k = Math.floor(off / 29.530588853), nm = getNewMoonDay(k, tz);
  return getSunLongitude(nm, tz) >= 9 ? getNewMoonDay(k - 1, tz) : nm;
}
function getLeapMonthOffset(a11: number, tz: number): number {
  const k = Math.floor(0.5 + (a11 - 2415021.076998695) / 29.530588853);
  let i = 1, last = getSunLongitude(getNewMoonDay(k + i, tz), tz), arc: number;
  do { arc = last; i++; last = getSunLongitude(getNewMoonDay(k + i, tz), tz); } while (arc !== last && i < 14);
  return i - 1;
}
function lunarToSolar(day: number, month: number, year: number, tz = 7): string {
  const a11 = month < 11 ? getLunarMonth11(year - 1, tz) : getLunarMonth11(year, tz);
  const b11 = month < 11 ? getLunarMonth11(year, tz) : getLunarMonth11(year + 1, tz);
  const k = Math.floor(0.5 + (a11 - 2415021.076998695) / 29.530588853);
  let off = month - 11; if (off < 0) off += 12;
  if (b11 - a11 > 365) { let leapMonth = getLeapMonthOffset(a11, tz) - 2; if (leapMonth < 0) leapMonth += 12; if (month >= 11 && month <= leapMonth) off++; }
  const monthStart = getNewMoonDay(k + off, tz), d = monthStart + day - 1;
  return new Date((d - 2440588) * 86400000).toISOString().slice(0, 10);
}
function campaignCutoffDate(rule: CutoffRule | undefined, year: number, targetDate: string): string | null {
  if (!rule || rule.type === "none") return null;
  let event = rule.type === "fixed"
    ? `${year}-${String(rule.month).padStart(2, "0")}-${String(rule.day).padStart(2, "0")}`
    : lunarToSolar(rule.day, rule.month, year);
  // Fixed and lunar annual events both roll forward when this year's event has passed.
  if (event < targetDate && event.slice(5, 7) !== targetDate.slice(5, 7)) event = rule.type === "fixed"
    ? `${year + 1}-${String(rule.month).padStart(2, "0")}-${String(rule.day).padStart(2, "0")}`
    : lunarToSolar(rule.day, rule.month, year + 1);
  return addDays(event, -(rule.cutoffDaysBefore || 0));
}
function loadCutoffConfig(): CutoffConfig {
  if (!fs.existsSync(CUTOFF_FILE)) throw new Error(`Thiếu campaign-cutoff.json dùng chung: ${CUTOFF_FILE}. Không tạo lịch nếu chưa áp dụng cutoff.`);
  return readJson<CutoffConfig>(CUTOFF_FILE);
}
function campaignIsEligible(id: string, date: string, cutoff: CutoffConfig): boolean {
  const rule = cutoff.campaigns?.[id] || cutoff.default || { type: "none" };
  const stop = campaignCutoffDate(rule, Number(date.slice(0, 4)), date);
  return !stop || date < stop; // cutoff day itself is already excluded
}
function makeDailySchedule(yearMonth: string, candidates: string[], timezone: string, cutoff: CutoffConfig, cycleDays = 4): Record<string, string> {
  const [year, month] = yearMonth.split("-").map(Number);
  const daysInMonth = new Date(year, month, 0).getDate();
  const result: Record<string, string> = {};
  let day = 1, previous = "";
  while (day <= daysInMonth) {
    const date = `${yearMonth}-${String(day).padStart(2, "0")}`;
    const eligible = candidates.filter((id) => campaignIsEligible(id, date, cutoff));
    if (!eligible.length) throw new Error(`Không còn campaign hợp lệ ngày ${date} sau cutoff. Kiểm tra campaign-calendar.json và campaign-cutoff.json.`);
    const choices = eligible.length > 1 ? eligible.filter((id) => id !== previous) : eligible;
    const campaign = choices[Math.floor(Math.random() * choices.length)];
    const rule = cutoff.campaigns?.[campaign] || cutoff.default || { type: "none" };
    const stop = campaignCutoffDate(rule, year, date);
    let runLength = Math.min(Math.max(1, cycleDays), daysInMonth - day + 1);
    if (stop) {
      const daysUntilCutoff = Math.floor((new Date(`${stop}T00:00:00Z`).getTime() - new Date(`${date}T00:00:00Z`).getTime()) / 86400000);
      runLength = Math.min(runLength, Math.max(1, daysUntilCutoff));
    }
    for (let offset = 0; offset < runLength; offset++) result[String(day + offset)] = campaign;
    day += runLength;
    previous = campaign;
  }
  return result;
}
function isScheduleValid(yearMonth: string, days: Record<string, string>, candidates: string[], cutoff: CutoffConfig, cycleDays = 4): boolean {
  const [year, month] = yearMonth.split("-").map(Number), total = new Date(year, month, 0).getDate();
  for (let d = 1; d <= total; d++) {
    const id = days[String(d)];
    if (!id || !candidates.includes(id) || !campaignIsEligible(id, `${yearMonth}-${String(d).padStart(2, "0")}`, cutoff)) return false;
  }
  let start = 1;
  while (start <= total) {
    const id = days[String(start)]; let end = start;
    while (end + 1 <= total && days[String(end + 1)] === id) end++;
    const length = end - start + 1;
    if (length > cycleDays) return false;
    if (length < cycleDays && end < total) {
      const nextDate = `${yearMonth}-${String(end + 1).padStart(2, "0")}`;
      const rule = cutoff.campaigns?.[id] || cutoff.default || { type: "none" };
      const stop = campaignCutoffDate(rule, year, `${yearMonth}-${String(end).padStart(2, "0")}`);
      if (!stop || nextDate < stop) return false;
    }
    start = end + 1;
  }
  return true;
}

function getOrCreateDefaultSchedule(yearMonth: string, candidates: string[], timezone: string, cutoff: CutoffConfig, cycleDays = 4): Record<string, string> {
  const readExisting = (): MonthSchedule | null => {
    if (!fs.existsSync(DEFAULT_SCHEDULE_FILE)) return null;
    const value = readJson<MonthSchedule>(DEFAULT_SCHEDULE_FILE);
    if (!value.schedules || typeof value.schedules !== "object") value.schedules = {};
    return value;
  };
  const initial = readExisting();
  if (initial?.schedules[yearMonth]?.days && isScheduleValid(yearMonth, initial.schedules[yearMonth].days, candidates, cutoff, cycleDays)) {
    console.log(`📅 Dùng lịch tháng chung đã có (đã kiểm tra block ${cycleDays} ngày + cutoff): ${DEFAULT_SCHEDULE_FILE} (${yearMonth})`);
    return initial.schedules[yearMonth].days;
  }
  if (initial?.schedules[yearMonth]?.days) {
    console.log(`♻️ Lịch ${yearMonth} cũ không đạt quy tắc block ${cycleDays} ngày/cutoff. Tự tạo lại lịch hợp lệ.`);
  }

  // Serialize first-month creation so two projects starting together cannot create different schedules.
  fs.mkdirSync(path.dirname(DEFAULT_SCHEDULE_FILE), { recursive: true });
  const lockFile = `${DEFAULT_SCHEDULE_FILE}.lock`;
  let lockFd: number | undefined;
  const waitCell = new Int32Array(new SharedArrayBuffer(4));
  const started = Date.now();
  while (lockFd === undefined) {
    try {
      lockFd = fs.openSync(lockFile, "wx");
      fs.writeSync(lockFd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    } catch (error: any) {
      if (error?.code !== "EEXIST") throw error;
      const afterWait = readExisting();
      const ready = afterWait?.schedules?.[yearMonth]?.days;
      if (ready && isScheduleValid(yearMonth, ready, candidates, cutoff, cycleDays)) {
        console.log(`📅 Project khác vừa tạo lịch tháng chung hợp lệ: ${yearMonth}`);
        return ready;
      }
      try {
        const stat = fs.statSync(lockFile);
        if (Date.now() - stat.mtimeMs > 5 * 60_000) fs.unlinkSync(lockFile);
      } catch { /* lock may have been released */ }
      if (Date.now() - started > 60_000) throw new Error(`Chờ khóa tạo lịch tháng quá 60 giây: ${lockFile}`);
      Atomics.wait(waitCell, 0, 0, 250);
    }
  }

  try {
    const store = readExisting() || { version: 1, timezone, schedules: {} };
    const nowExists = store.schedules[yearMonth]?.days;
    if (nowExists && isScheduleValid(yearMonth, nowExists, candidates, cutoff, cycleDays)) return nowExists;
    const days = makeDailySchedule(yearMonth, candidates, timezone, cutoff, cycleDays);
    store.version = 1;
    store.timezone = timezone;
    store.schedules[yearMonth] = { generatedAt: new Date().toISOString(), days };
    writeJsonAtomic(DEFAULT_SCHEDULE_FILE, store);
    console.log(`🗓️ Đã tự tạo lịch chung ${yearMonth}: ${DEFAULT_SCHEDULE_FILE}`);
    return days;
  } finally {
    try { fs.closeSync(lockFd); } catch { /* ignore */ }
    try { fs.unlinkSync(lockFile); } catch { /* ignore */ }
  }
}

function getProjectOverride(yearMonth: string, day: string): string | undefined {
  if (!fs.existsSync(PROJECT_OVERRIDE_FILE)) return undefined;
  const override = readJson<ProjectOverride>(PROJECT_OVERRIDE_FILE);
  const fromMonths = override.months?.[yearMonth]?.[day];
  const fromSingleMonth = override.month === yearMonth ? override.days?.[day] : undefined;
  const selected = fromMonths ?? fromSingleMonth;
  if (typeof selected === "string" && selected.trim()) {
    console.log(`🛠️ Dùng lịch override riêng của project: ${PROJECT_OVERRIDE_FILE}`);
    return selected.trim();
  }
  return undefined;
}

function readProjectOverrideDays(yearMonth: string): Record<string, string> {
  if (!fs.existsSync(PROJECT_OVERRIDE_FILE)) return {};
  const override = readJson<ProjectOverride>(PROJECT_OVERRIDE_FILE);
  return override.months?.[yearMonth] ?? (override.month === yearMonth ? (override.days ?? {}) : {});
}

export function selectCampaignForToday(): {
  campaign: string;
  date: string;
  source: string;
  cycleStartedOn: string;
  cycleEndsOn: string;
} {
  if (!fs.existsSync(CALENDAR_FILE)) throw new Error(`Không tìm thấy campaign calendar: ${CALENDAR_FILE}`);
  const calendar = readJson<CampaignCalendar>(CALENDAR_FILE);
  if (!calendar.months || typeof calendar.months !== "object") throw new Error("campaign-calendar.json thiếu object months.");

  const timezone = calendar.timezone || "Asia/Ho_Chi_Minh";
  const date = localDate(timezone);
  const yearMonth = date.slice(0, 7);
  const month = String(Number(date.slice(5, 7)));
  const candidates = [...new Set((calendar.months[month] || []).map((x) => String(x).trim()).filter(Boolean))];
  if (!candidates.length) throw new Error(`Tháng ${month} chưa có campaign ID trong ${CALENDAR_FILE}`);

  const cutoff = loadCutoffConfig();
  const cycleDays = Math.max(1, Math.floor(calendar.cycleDays || 4));
  const defaultDays = getOrCreateDefaultSchedule(yearMonth, candidates, timezone, cutoff, cycleDays);
  const day = String(Number(date.slice(8, 10)));
  const overrideDays = readProjectOverrideDays(yearMonth);
  const effectiveCampaign = (dayNumber: number): string | undefined => {
    const key = String(dayNumber);
    const override = overrideDays[key];
    return typeof override === "string" && override.trim() ? override.trim() : defaultDays[key];
  };
  const campaign = effectiveCampaign(Number(day));
  if (!campaign) throw new Error(`Lịch chung chưa có campaign cho ngày ${date}.`);
  if (!campaignIsEligible(campaign, date, cutoff)) {
    throw new Error(`Campaign override "${campaign}" của project đã đến cutoff hoặc không còn hợp lệ ngày ${date}. Hãy sửa ${PROJECT_OVERRIDE_FILE}; cutoff chung vẫn được áp dụng.`);
  }

  // Validate only the campaign actually selected for this project and date.
  const configFile = getSharedCampaignFile(campaign);
  if (!fs.existsSync(configFile)) {
    throw new Error(`Campaign hôm nay là "${campaign}" nhưng thiếu cấu hình dùng chung: ${configFile}`);
  }
  readJson<Record<string, unknown>>(configFile);

  const [year, monthNumber] = yearMonth.split("-").map(Number);
  const totalDays = new Date(year, monthNumber, 0).getDate();
  let blockStart = Number(day);
  let blockEnd = Number(day);
  while (blockStart > 1 && effectiveCampaign(blockStart - 1) === campaign) blockStart--;
  while (blockEnd < totalDays && effectiveCampaign(blockEnd + 1) === campaign) blockEnd++;
  const cycleStartedOn = `${yearMonth}-${String(blockStart).padStart(2, "0")}`;
  const cycleEndsOn = `${yearMonth}-${String(blockEnd).padStart(2, "0")}`;

  const isOverride = typeof overrideDays[day] === "string" && !!overrideDays[day].trim();
  console.log(`📆 Ngày: ${date} (${timezone})`);
  console.log(`🎯 Campaign hôm nay: ${campaign}`);
  console.log(`🔁 Block hiện tại: ${cycleStartedOn} → ${cycleEndsOn}`);
  console.log(`📌 Nguồn lịch: ${isOverride ? "project override" : "shared default"}`);
  console.log(`📂 Lịch mặc định: ${DEFAULT_SCHEDULE_FILE}`);
  console.log(`📂 Lịch riêng: ${PROJECT_OVERRIDE_FILE}`);
  console.log(`✂️ Cutoff dùng chung: ${CUTOFF_FILE}`);
  return {
    campaign,
    date,
    source: isOverride ? PROJECT_OVERRIDE_FILE : DEFAULT_SCHEDULE_FILE,
    cycleStartedOn,
    cycleEndsOn
  };
}
