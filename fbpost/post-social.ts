import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { loadSocialConfig, rootPath } from "./social/config";
import { uploadImageToCloudinary } from "./social/cloudinary";
import { getInstagramPostPermalink, publishInstagramCarousel } from "./social/instagram";
import { getThreadsPostPermalink, publishThreadsCarousel } from "./social/threads";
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

async function main(): Promise<void> {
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

  // Preflight every image before uploading anything. This prevents partial
  // Cloudinary arrays from being passed to either carousel publisher.
  const resolvedImages = source.images.map(image => ({ original: image, resolved: resolveBatchImage(image, batch.campaign) }));
  const missingImages = resolvedImages.filter(item => !item.resolved);

  // Keep every still-valid batch image, then replace missing entries from the
  // campaign's current image folder. Never duplicate an image in the carousel.
  const imageFiles = resolvedImages
    .filter((item): item is { original: string; resolved: string } => Boolean(item.resolved))
    .map(item => item.resolved);

  if (missingImages.length) {
    const used = new Set(imageFiles.map(file => path.resolve(file).toLocaleLowerCase()));
    const alternatives = getCampaignImageFiles(batch.campaign)
      .filter(file => !used.has(path.resolve(file).toLocaleLowerCase()));

    // Shuffle candidates so replacements retain the campaign's randomized-image behavior.
    for (let i = alternatives.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [alternatives[i], alternatives[j]] = [alternatives[j], alternatives[i]];
    }

    const replacements = alternatives.slice(0, missingImages.length);
    if (replacements.length < missingImages.length) {
      throw new Error(
        `Batch thiếu ${missingImages.length} ảnh và thư mục campaign '${batch.campaign}' chỉ còn ` +
        `${replacements.length} ảnh thay thế hợp lệ.\n` +
        missingImages.map(item => `- ${item.original}`).join("\n") +
        `\n\nKiểm tra thư mục ảnh campaign đã mount và có đủ ảnh. Chưa upload/đăng ảnh nào.`
      );
    }

    for (let i = 0; i < replacements.length; i++) {
      const missing = missingImages[i];
      const replacement = replacements[i];
      const slot = resolvedImages.findIndex(item => item.original === missing.original);
      if (slot >= 0) imageFiles.splice(slot, 0, replacement);
      console.warn(`⚠️ Ảnh batch không còn tồn tại, thay bằng ảnh cùng campaign: ${path.basename(missing.original)} → ${path.basename(replacement)}`);
    }
  }

  if (imageFiles.length !== source.images.length) {
    throw new Error(`Không thể chuẩn bị đủ ảnh social: ${imageFiles.length}/${source.images.length}. Chưa upload/đăng ảnh nào.`);
  }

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
  const save = () => writeJson(STATE_FILE, states.slice(-300));

  const instagramEnabled = config.instagram?.enabled !== false;
  const threadsEnabled = config.threads?.enabled !== false;
  if (!instagramEnabled && !threadsEnabled) {
    console.log("Instagram và Threads đều đang tắt.");
    return;
  }

  console.log(`\nSOCIAL PUBLISHER | ${batch.campaignName} | ${key}`);
  console.log(`Nguồn: bài ${source.index}; ${imageFiles.length} ảnh; social dùng caption tiếng Việt, Facebook giữ caption gốc.`);
  const remapped = resolvedImages.filter(item => item.original !== item.resolved);
  if (remapped.length) {
    console.log(`Đã tìm lại ${remapped.length} ảnh theo tên trong imageFolder của campaign.`);
  }

  // Upload once and reuse the same public URLs on both Meta platforms.
  // Assign the shared array only after every upload succeeds (never expose a partial carousel).
  let imageUrls: string[] | null = null;
  const getImageUrls = async (): Promise<string[]> => {
    if (imageUrls) return imageUrls;
    const completeUrls: string[] = [];
    for (let i = 0; i < imageFiles.length; i++) {
      console.log(`Cloudinary: xử lý ảnh ${i + 1}/${imageFiles.length} (${path.basename(imageFiles[i])})...`);
      completeUrls.push(await uploadImageToCloudinary(imageFiles[i]));
    }
    if (completeUrls.length !== imageFiles.length) {
      throw new Error(`Cloudinary chỉ trả về ${completeUrls.length}/${imageFiles.length} URL ảnh; dừng đăng carousel.`);
    }
    imageUrls = completeUrls;
    return completeUrls;
  };

  if (instagramEnabled && state.instagram.status !== "posted") {
    try {
      const urls = await getImageUrls();
      const id = await publishInstagramCarousel(urls, socialCaption + (config.instagram?.captionSuffix || ""));
      // Persist the confirmed publish response immediately. Metadata/permalink lookup
      // is best-effort and must never change this post back to failed (which could duplicate it).
      state.instagram = result("posted", undefined, id);
      save();
      console.log(`✅ Instagram API xác nhận đã đăng: ${id}`);
      try {
        const permalink = await getInstagramPostPermalink(id);
        if (permalink) {
          state.instagram = result("posted", undefined, id, permalink);
          save();
          console.log(`🔗 Instagram permalink: ${permalink}`);
        } else {
          console.warn("⚠️ Instagram đã đăng nhưng API không trả permalink; vẫn giữ trạng thái posted.");
        }
      } catch (lookupError) {
        console.warn(`⚠️ Instagram đã đăng; không lấy được permalink (không retry bài này): ${lookupError instanceof Error ? lookupError.message : String(lookupError)}`);
      }
    } catch (error) {
      state.instagram = result("failed", error);
      console.error(`❌ Instagram: ${state.instagram.error}`);
    }
    save();
  } else if (instagramEnabled) {
    console.log(`⏭️ Instagram đã đăng trong batch này; bỏ qua để tránh trùng. ID=${state.instagram.postId || "không có"}${state.instagram.permalink ? ` | ${state.instagram.permalink}` : ""}`);
  }

  if (threadsEnabled && state.threads.status !== "posted") {
    try {
      const urls = await getImageUrls();
      const threadsSourceCaption = socialCaption + (config.threads?.captionSuffix || "");
      const id = await publishThreadsCarousel(
        urls,
        threadsSourceCaption,
        config.threads?.topicTag,
      );
      // Save the successful publish response before attempting the optional GET lookup.
      state.threads = result("posted", undefined, id);
      save();
      console.log(`✅ Threads API xác nhận đã đăng: ${id}${config.threads?.topicTag ? ` | topic: ${config.threads.topicTag}` : ""}`);
      try {
        const permalink = await getThreadsPostPermalink(id);
        if (permalink) {
          state.threads = result("posted", undefined, id, permalink);
          save();
          console.log(`🔗 Threads permalink: ${permalink}`);
        } else {
          console.warn("⚠️ Threads đã đăng nhưng API không trả permalink; vẫn giữ trạng thái posted.");
        }
      } catch (lookupError) {
        console.warn(`⚠️ Threads đã đăng; không lấy được permalink (không retry bài này): ${lookupError instanceof Error ? lookupError.message : String(lookupError)}`);
      }
    } catch (error) {
      state.threads = result("failed", error);
      console.error(`❌ Threads: ${state.threads.error}`);
    }
    save();
  } else if (threadsEnabled) {
    console.log(`⏭️ Threads đã đăng trong batch này; bỏ qua để tránh trùng. ID=${state.threads.postId || "không có"}${state.threads.permalink ? ` | ${state.threads.permalink}` : ""}`);
  }

  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.appendFileSync(path.join(LOG_DIR, "social-publishing.log"),
    `${new Date().toISOString()} ${key} Instagram=${state.instagram.status} Threads=${state.threads.status}\n`, "utf8");

  console.log("\nKẾT QUẢ SOCIAL:");
  console.log(`Instagram: ${state.instagram.status}${state.instagram.error ? ` — ${state.instagram.error}` : ""}`);
  console.log(`Threads: ${state.threads.status}${state.threads.error ? ` — ${state.threads.error}` : ""}`);
  if (state.instagram.status === "failed" || state.threads.status === "failed") {
    console.log("Có nền tảng lỗi. Chạy lại post-social.ts sẽ chỉ retry nền tảng chưa thành công.");
  }
}

main().catch(error => {
  console.error("\nSOCIAL PUBLISHER FATAL ERROR:\n", error);
  process.exit(1);
});
