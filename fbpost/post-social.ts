import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { loadSocialConfig, rootPath } from "./social/config";
import { publishWithPlaywright } from "./social/playwright-publisher";
import { PlatformResult, SocialBatch, SocialRunState } from "./social/types";

// Prefer the handoff created by post-personal-profile.ts after its Facebook
// post succeeds. Keep daily-batch as a compatibility fallback for standalone
// social runs that do not originate from the combined launcher.
const SOCIAL_HANDOFF_FILE = rootPath("data", "social-current-post.json");
const LEGACY_BATCH_FILE = rootPath("data", "daily-batch.json");
const STATE_FILE = rootPath("data", "social-posting-state.json");
const LOG_DIR = rootPath("logs");

function readJson<T>(file: string): T {
  if (!fs.existsSync(file)) throw new Error(`Không tìm thấy file: ${file}`);
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}
function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(temp, file);
}
function batchKey(batch: SocialBatch): string {
  return `${batch.campaign}__${batch.createdAt}`;
}

// Build a Vietnamese-only caption for Instagram/Threads. Facebook keeps the
// original bilingual fullCaption untouched. Preserve the Vietnamese hashtags
// and the complete business contact footer (phone, Zalo and addresses).
const VIETNAMESE_HASHTAGS = new Set([
  "#QuaTet", "#BanhQuyTet", "#TetNguyenDan", "#VanHoaTet",
  "#ChuyenNgayTet", "#ChucTet", "#LiXi", "#BanhKeoTet",
]);

export function buildVietnameseSocialCaption(fullCaption: string, content?: string): string {
  const full = (fullCaption || content || "").trim();
  if (!full) return "";

  const separator = /\n\s*-{5,}\s*\n/;
  const footerMatch = full.match(separator);
  const main = footerMatch ? full.slice(0, footerMatch.index).trim() : full;
  const contactFooter = footerMatch ? full.slice(footerMatch.index! + footerMatch[0].length).trim() : "";

  // The caption generator marks the English translation with 🇺🇸. Everything
  // before that marker is the original Vietnamese copy.
  const vietnameseText = main.split(/\n\s*🇺🇸/u)[0].trim();
  const hashtagMatches = [...main.matchAll(/#[\p{L}\p{N}_]+/gu)].map(match => match[0]);
  const vietnameseHashtags = [...new Set(hashtagMatches.filter(tag => VIETNAMESE_HASHTAGS.has(tag)))];

  return [
    vietnameseText,
    vietnameseHashtags.join(" "),
    contactFooter,
  ].filter(Boolean).join("\n\n").trim();
}

/**
 * Resolve stale batch paths without changing the Facebook batch itself.
 * If an image was moved but kept its filename, try the campaign's current
 * imageFolder. This is deliberately limited to the configured folder.
 */
function resolveBatchImage(filePath: string, campaign: string): string | null {
  if (fs.existsSync(filePath)) return path.resolve(filePath);

  const campaignFile = rootPath("campaigns", `${campaign}.json`);
  if (!fs.existsSync(campaignFile)) return null;

  try {
    const campaignConfig = JSON.parse(fs.readFileSync(campaignFile, "utf8")) as { imageFolder?: string };
    const imageFolder = campaignConfig.imageFolder?.trim();
    if (!imageFolder || !fs.existsSync(imageFolder)) return null;

    const basename = path.basename(filePath) || path.win32.basename(filePath);
    const candidate = path.join(imageFolder, basename);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return path.resolve(candidate);

    // Filename matching is case-insensitive for Windows/Drive folder changes.
    const match = fs.readdirSync(imageFolder, { withFileTypes: true })
      .find(entry => entry.isFile() && entry.name.toLocaleLowerCase() === basename.toLocaleLowerCase());
    if (match) {
      const matchedPath = path.join(imageFolder, match.name);
      if (fs.existsSync(matchedPath)) return path.resolve(matchedPath);
    }
  } catch {
    // The caller reports the original path in the preflight error.
  }
  return null;
}
/**
 * Social publishing is independent from the Facebook batch file. If an image
 * selected for the batch has since been moved/deleted, fill that slot with a
 * different valid image from the same campaign folder. This keeps the social
 * carousel complete without modifying daily-batch.json or Facebook behavior.
 */
function getCampaignImageFiles(campaign: string): string[] {
  const campaignFile = rootPath("campaigns", `${campaign}.json`);
  if (!fs.existsSync(campaignFile)) return [];

  try {
    const campaignConfig = JSON.parse(fs.readFileSync(campaignFile, "utf8")) as { imageFolder?: string };
    const imageFolder = campaignConfig.imageFolder?.trim();
    if (!imageFolder || !fs.existsSync(imageFolder)) return [];

    const allowedExtensions = new Set([".jpg", ".jpeg", ".png", ".webp", ".bmp"]);
    return fs.readdirSync(imageFolder, { withFileTypes: true })
      .filter(entry => entry.isFile() && allowedExtensions.has(path.extname(entry.name).toLowerCase()))
      .map(entry => path.resolve(imageFolder, entry.name));
  } catch {
    return [];
  }
}

function result(status: PlatformResult["status"], error?: unknown, postId?: string, permalink?: string): PlatformResult {
  return {
    status,
    ...(postId ? { postId } : {}),
    ...(permalink ? { permalink } : {}),
    ...(error ? { error: error instanceof Error ? error.message : String(error) } : {}),
    ...(status === "posted" ? { completedAt: new Date().toISOString() } : {}),
  };
}

type TargetPlatform = "instagram" | "threads";

async function main(): Promise<void> {
  const requestedPlatform = (process.argv[2] || "both").toLowerCase();
  if (!["both", "instagram", "threads"].includes(requestedPlatform)) {
    throw new Error(`Tham số nền tảng không hợp lệ: ${requestedPlatform}. Dùng instagram, threads hoặc both.`);
  }
  const runInstagram = requestedPlatform === "both" || requestedPlatform === "instagram";
  const runThreads = requestedPlatform === "both" || requestedPlatform === "threads";
  const batchFile = fs.existsSync(SOCIAL_HANDOFF_FILE)
    ? SOCIAL_HANDOFF_FILE
    : LEGACY_BATCH_FILE;
  if (!fs.existsSync(batchFile)) {
    throw new Error("Chưa có social-current-post.json. Hãy chạy run-personal-profile-3-posts.bat để tạo nội dung social mới.");
  }
  if (batchFile === LEGACY_BATCH_FILE) {
    console.warn("⚠️ Không có social handoff mới; đang dùng daily-batch.json tương thích cũ.");
  }
  const batch = readJson<SocialBatch>(batchFile);
  if (!batch.posts?.length) throw new Error("daily-batch.json không có bài đăng.");

  // One cross-platform post per daily batch, not one copy for each of the 25 Facebook Groups.
  const source = batch.posts[0];
  const caption = source.caption?.fullCaption || source.caption?.content || "";
  const socialCaption = buildVietnameseSocialCaption(caption, source.caption?.content);
  if (!caption.trim() || !socialCaption.trim()) throw new Error("Bài đầu tiên trong daily-batch không có caption tiếng Việt.");
  if (!source.images?.length) throw new Error("Bài đầu tiên trong daily-batch không có ảnh.");

  // Social Playwright uses local campaign-folder images directly.
  // Pick a fresh random set from the campaign imageFolder (same source folder
  // configured for the Facebook workflow); no Cloudinary URL/cache is involved.
  const campaignImages = getCampaignImageFiles(batch.campaign);
  if (!campaignImages.length) {
    throw new Error(
      `Không tìm thấy ảnh local trong imageFolder của campaign '${batch.campaign}'. ` +
      `Kiểm tra đường dẫn trong fbpost/campaigns/${batch.campaign}.json. Chưa mở composer và chưa đăng bài.`
    );
  }

  const campaignConfigPath = rootPath("campaigns", `${batch.campaign}.json`);
  let configuredImageCount = 0;
  if (fs.existsSync(campaignConfigPath)) {
    try {
      const campaignSettings = readJson<{ imageCount?: number }>(campaignConfigPath);
      configuredImageCount = Number(campaignSettings.imageCount) || 0;
    } catch { /* fall back to the batch image count */ }
  }
  const desiredCount = Math.max(
    1,
    Math.min(
      configuredImageCount ||
        Number((batch as SocialBatch & { imagesPerPost?: number }).imagesPerPost) ||
        source.images.length ||
        1,
      campaignImages.length
    )
  );

  // Fisher-Yates shuffle, then choose distinct local image files.
  const shuffledImages = [...campaignImages];
  for (let i = shuffledImages.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffledImages[i], shuffledImages[j]] = [shuffledImages[j], shuffledImages[i]];
  }
  const imageFiles = shuffledImages.slice(0, desiredCount);

  console.log(`📁 Social chọn ngẫu nhiên ${imageFiles.length}/${campaignImages.length} ảnh từ imageFolder local của campaign '${batch.campaign}'.`);
  console.log("☁️ Không sử dụng Cloudinary cho Instagram/Threads; Playwright upload trực tiếp file local.");

  const config = loadSocialConfig(batch.campaign);
  if (config.enabled === false) {
    console.log("Social publishing đang tắt trong social-config.json.");
    return;
  }

  const key = batchKey(batch);
  let states: SocialRunState[] = [];
  if (fs.existsSync(STATE_FILE)) {
    const saved = readJson<unknown>(STATE_FILE);
    if (Array.isArray(saved)) states = saved as SocialRunState[];
  }
  let state = states.find(item => item.batchKey === key);
  if (!state) {
    state = {
      batchKey: key,
      campaign: batch.campaign,
      createdAt: batch.createdAt,
      instagram: result("skipped"),
      threads: result("skipped"),
    };
    states.push(state);
  }

  // Standalone platform launchers are manual retry/test tools: always open the
  // selected platform and ignore previous state. Only the combined `both`
  // launcher uses the shared state to prevent duplicate cross-platform posts.
  const useStateGuard = requestedPlatform === "both";

  // In combined mode, a Playwright timestamp alone is not proof of publishing.
  // Require a real content permalink; profile/home URLs must be retried.
  if (useStateGuard) {
    for (const platform of ["instagram", "threads"] as const) {
      const saved = state[platform];
      const permalink = saved?.permalink || "";
      const hasContentPermalink = platform === "instagram"
        ? /instagram\.com\/(p|reel)\//i.test(permalink)
        : /threads\.com\/@[^/]+\/post\//i.test(permalink);
      if (saved?.status === "posted" && !hasContentPermalink) {
        console.warn(`⚠️ ${platform}: trạng thái posted không có permalink bài viết hợp lệ (ID=${saved.postId || "không có"}, URL=${permalink || "không có"}); chuyển về chờ đăng lại.`);
        state[platform] = result("skipped");
      }
    }
  } else {
    console.log("🧪 Chạy riêng một nền tảng: bỏ qua kiểm tra trạng thái cũ, thực hiện đăng mới.");
  }

  const save = () => writeJson(STATE_FILE, states.slice(-300));

  const instagramEnabled = config.instagram?.enabled !== false;
  const threadsEnabled = config.threads?.enabled !== false;
  if (!instagramEnabled && !threadsEnabled) {
    console.log("Instagram và Threads đều đang tắt.");
    return;
  }

  console.log(`\nSOCIAL PUBLISHER | ${batch.campaignName} | ${key}`);
  console.log(`Nguồn: bài ${source.index}; ${imageFiles.length} ảnh; social dùng caption tiếng Việt, Facebook giữ caption gốc.`);
  console.log("Publisher: Playwright web UI; không dùng Meta API/Cloudinary cho Instagram và Threads.");
  if (runInstagram && instagramEnabled && (!useStateGuard || state.instagram.status !== "posted")) {
    try {
      console.log("Instagram: mở giao diện web bằng Playwright...");
      const permalink = await publishWithPlaywright("instagram", imageFiles, socialCaption + (config.instagram?.captionSuffix || ""));
      state.instagram = result("posted", undefined, `playwright-${Date.now()}`, permalink);
      save();
      console.log("✅ Instagram: thao tác Share hoàn tất trên giao diện web.");
    } catch (error) {
      state.instagram = result("failed", error);
      console.error(`❌ Instagram: ${state.instagram.error}`);
    }
    save();
  } else if (runInstagram && instagramEnabled && useStateGuard) {
    console.log(`⏭️ Instagram đã đăng trong batch này; bỏ qua để tránh trùng. ID=${state.instagram.postId || "không có"}${state.instagram.permalink ? ` | ${state.instagram.permalink}` : ""}`);
  }

  if (runThreads && threadsEnabled && (!useStateGuard || state.threads.status !== "posted")) {
    try {
      console.log("Threads: mở giao diện web bằng Playwright...");
      const permalink = await publishWithPlaywright("threads", imageFiles, socialCaption + (config.threads?.captionSuffix || ""));
      state.threads = result("posted", undefined, `playwright-${Date.now()}`, permalink);
      save();
      console.log("✅ Threads: thao tác Post hoàn tất trên giao diện web.");
    } catch (error) {
      state.threads = result("failed", error);
      console.error(`❌ Threads: ${state.threads.error}`);
    }
    save();
  } else if (runThreads && threadsEnabled && useStateGuard) {
    console.log(`⏭️ Threads đã đăng trong batch này; bỏ qua để tránh trùng. ID=${state.threads.postId || "không có"}${state.threads.permalink ? ` | ${state.threads.permalink}` : ""}`);
  }

  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.appendFileSync(path.join(LOG_DIR, "social-publishing.log"),
    `${new Date().toISOString()} ${key} Instagram=${state.instagram.status} Threads=${state.threads.status}\n`, "utf8");

  console.log("\nKẾT QUẢ SOCIAL:");
  if (runInstagram) console.log(`Instagram: ${state.instagram.status}${state.instagram.error ? ` — ${state.instagram.error}` : ""}`);
  if (runThreads) console.log(`Threads: ${state.threads.status}${state.threads.error ? ` — ${state.threads.error}` : ""}`);
  const selectedFailed = (runInstagram && state.instagram.status === "failed") || (runThreads && state.threads.status === "failed");
  if (selectedFailed) {
    console.log(`Nền tảng đang chạy bị lỗi. Có thể chạy riêng ${runInstagram && !runThreads ? "Instagram" : runThreads && !runInstagram ? "Threads" : "nền tảng lỗi"} để retry.`);
  }
}

main().catch(error => {
  console.error("\nSOCIAL PUBLISHER FATAL ERROR:\n", error);
  process.exit(1);
});
