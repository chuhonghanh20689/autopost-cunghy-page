import fs from "node:fs";
import path from "node:path";
import { selectCampaignForToday } from "./shared-month-schedule";

const PROJECT_ROOT = path.resolve(__dirname, "..");
const SHARED_ROOT = path.resolve(PROJECT_ROOT, "..");
const CONFIG_FILE = path.join(__dirname, "config", "campaign-config.json");
const LOCAL_CAMPAIGNS_DIR = path.join(__dirname, "campaigns");
const CAMPAIGN_STATE_FILE = path.join(SHARED_ROOT, "campaign-state.json");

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

function main(): void {
  const selected = selectCampaignForToday();
  const localCampaignFile = path.join(LOCAL_CAMPAIGNS_DIR, `${selected.campaign}.json`);
  if (!fs.existsSync(localCampaignFile)) {
    throw new Error(`Campaign chung hôm nay là "${selected.campaign}" nhưng Cung Hỷ chưa có cấu hình ảnh riêng: ${localCampaignFile}. Chỉ đưa campaign có file tương ứng trong fbpost/campaigns vào lịch dùng cho Cung Hỷ.`);
  }

  // Keep the existing posting pipeline intact: ensure-shared-captions.ts and
  // prepare-daily-batch.ts already read this local selector output.
  const config = fs.existsSync(CONFIG_FILE)
    ? readJson<Record<string, unknown>>(CONFIG_FILE)
    : {};
  writeJsonAtomic(CONFIG_FILE, { ...config, currentCampaign: selected.campaign });

  // Caption reuse is keyed by campaign + cycleStartedOn in the existing Page flow.
  // Derive it from the effective shared/override month schedule.
  const previous = fs.existsSync(CAMPAIGN_STATE_FILE)
    ? readJson<Record<string, unknown>>(CAMPAIGN_STATE_FILE)
    : {};
  writeJsonAtomic(CAMPAIGN_STATE_FILE, {
    ...previous,
    campaign: selected.campaign,
    startedOn: selected.cycleStartedOn,
    endsOn: selected.cycleEndsOn,
    selectedAt: new Date().toISOString()
  });

  console.log(`🎯 Campaign hôm nay: ${selected.campaign}`);
  console.log(`🗓️ Ngày: ${selected.date}`);
  console.log(`🔁 Chu kỳ caption: ${selected.cycleStartedOn} → ${selected.cycleEndsOn}`);
  console.log(`📌 Nguồn lịch: ${selected.source}`);
}

main();
