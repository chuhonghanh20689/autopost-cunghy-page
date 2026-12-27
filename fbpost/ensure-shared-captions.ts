import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { SHARED_CAPTIONS_DIR } from "./shared-caption-paths";

const PROJECT_ROOT = path.resolve(__dirname, "..");
const CONFIG_FILE = path.join(__dirname, "config", "campaign-config.json");
const CURRENT_FILE = path.join(SHARED_CAPTIONS_DIR, "current.json");
const LOCK_FILE = path.join(SHARED_CAPTIONS_DIR, ".generate.lock");
const GENERATOR_FILE = path.join(__dirname, "generate-captions.ts");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type SavedCaptions = { campaign?: string; captions?: unknown[]; generatedAt?: string };

function expectedCampaign(): string {
  const config = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")) as { currentCampaign?: string };
  if (!config.currentCampaign?.trim()) throw new Error("campaign-config.json chưa có currentCampaign.");
  return config.currentCampaign.trim();
}

function readReusable(campaign: string): SavedCaptions | null {
  try {
    const saved = JSON.parse(fs.readFileSync(CURRENT_FILE, "utf8")) as SavedCaptions;
    if (String(saved.campaign || "").trim().toLowerCase() !== campaign.toLowerCase()) return null;
    if (!Array.isArray(saved.captions) || saved.captions.length < 25) return null;
    return saved;
  } catch {
    return null;
  }
}

async function main() {
  fs.mkdirSync(SHARED_CAPTIONS_DIR, { recursive: true });
  const campaign = expectedCampaign();
  const started = Date.now();

  if (readReusable(campaign)) {
    const saved = readReusable(campaign)!;
    console.log(`[SHARED CAPTIONS] Reuse 25 captions: ${campaign} (generatedAt: ${saved.generatedAt || "unknown"})`);
    return;
  }

  // Serialize generation across all projects: exactly one project owns the shared lock.
  while (true) {
    if (readReusable(campaign)) {
      console.log(`[SHARED CAPTIONS] Project khác vừa tạo xong 25 caption cho ${campaign}; reuse.`);
      return;
    }
    try {
      fs.mkdirSync(LOCK_FILE);
      fs.writeFileSync(path.join(LOCK_FILE, "owner.json"), JSON.stringify({ pid: process.pid, project: path.basename(PROJECT_ROOT), campaign, at: new Date().toISOString() }));
      break;
    } catch {
      try {
        const stat = fs.statSync(LOCK_FILE);
        if (Date.now() - stat.mtimeMs > 60 * 60_000) {
          fs.rmSync(LOCK_FILE, { recursive: true, force: true });
          continue;
        }
      } catch { /* lock changed while checking */ }
      if (Date.now() - started > 10 * 60_000) throw new Error("Đợi khóa generate caption quá 10 phút; kiểm tra project khác hoặc lock bị treo.");
      console.log("[SHARED CAPTIONS] Project khác đang tạo caption chung; chờ rồi kiểm tra lại...");
      await sleep(3000);
    }
  }

  try {
    if (readReusable(campaign)) {
      console.log(`[SHARED CAPTIONS] Shared captions đã sẵn sàng cho ${campaign}; không generate lại.`);
      return;
    }

    if (!fs.existsSync(GENERATOR_FILE)) {
      throw new Error(`Không tìm thấy generator caption của Cung Hỷ: ${GENERATOR_FILE}`);
    }

    console.log(`[SHARED CAPTIONS] Cung Hỷ tự chạy generator riêng để tạo 25 caption chung cho campaign ${campaign}...`);
    const cli = require.resolve("tsx/cli");
    const result = spawnSync(process.execPath, [cli, GENERATOR_FILE], {
      cwd: PROJECT_ROOT,
      stdio: "inherit",
      env: { ...process.env, SHARED_CAPTIONS_DIR }
    });
    if (result.status !== 0) throw new Error(`Generator caption Cung Hỷ thất bại: ${result.error?.message || result.status}`);
    if (!readReusable(campaign)) throw new Error("Generator hoàn tất nhưng current.json chưa có đúng campaign hoặc chưa đủ 25 caption.");
    console.log(`[SHARED CAPTIONS] Đã tạo bộ 25 caption dùng chung cho ${campaign}.`);
  } finally {
    fs.rmSync(LOCK_FILE, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("[SHARED CAPTIONS ERROR]", error);
  process.exit(1);
});
