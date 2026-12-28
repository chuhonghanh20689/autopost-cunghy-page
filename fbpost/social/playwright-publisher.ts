import { chromium, BrowserContext, Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { loadSharedCampaign } from "../shared-month-schedule";

const ROOT = path.resolve(__dirname, "..");
const PROFILE_ROOT = ROOT;
const LOG_DIR = path.join(ROOT, "logs");
const TIMEOUT = 20_000;

type Platform = "instagram" | "threads";

function screenshotPath(platform: Platform): string {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  return path.join(LOG_DIR, `${platform}-playwright-error-${Date.now()}.png`);
}

async function visibleFirst(page: Page, selectors: string[]): Promise<import("@playwright/test").Locator | null> {
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if (await locator.isVisible().catch(() => false)) return locator;
  }
  return null;
}

async function clickFirst(page: Page, selectors: string[], label: string): Promise<void> {
  const locator = await visibleFirst(page, selectors);
  if (!locator) throw new Error(`Không tìm thấy ${label}. Có thể giao diện nền tảng đã thay đổi.`);
  await locator.click({ timeout: TIMEOUT });
}

async function setComposerImages(page: Page, imagePaths: string[]): Promise<void> {
  const input = page.locator('input[type="file"]').last();
  await input.waitFor({ state: "attached", timeout: TIMEOUT });
  await input.setInputFiles(imagePaths, { timeout: TIMEOUT });
  await page.waitForTimeout(2500);
}

async function fillCaption(page: Page, caption: string, selectors: string[]): Promise<void> {
  const editor = await visibleFirst(page, selectors);
  if (!editor) throw new Error("Không tìm thấy ô nhập caption trong composer.");
  await editor.click();
  await editor.fill(caption);
}

function isLoginOrVerificationUrl(page: Page): boolean {
  const url = page.url().toLowerCase();
  return url.includes("/accounts/login") || url.includes("/login") ||
    url.includes("challenge/") || url.includes("checkpoint") ||
    url.includes("recaptcha") || url.includes("auth_platform") ||
    url.includes("accounts.google.com");
}

async function hasHumanVerification(page: Page): Promise<boolean> {
  const url = page.url().toLowerCase();
  if (/recaptcha|auth_platform|checkpoint|challenge|accounts\.google\.com/.test(url)) return true;
  return await page.locator('iframe[src*="recaptcha"], iframe[title*="reCAPTCHA"], [class*="captcha"], [id*="captcha"]')
    .first().isVisible().catch(() => false);
}

function profileDir(platform: Platform): string {
  // Keep Instagram and Threads sessions completely separate. Do not reuse the
  // Facebook profile or the legacy shared social profile.
  return path.join(PROFILE_ROOT, `.browser-profile-${platform}`);
}


function assertSavedLogin(platform: Platform): void {
  const dir = profileDir(platform);
  const statusFile = path.join(dir, "profile-status.json");
  const storageFile = path.join(dir, "storage-state.json");
  if (!fs.existsSync(statusFile) || !fs.existsSync(storageFile)) {
    const bat = platform === "instagram" ? "login-instagram.bat" : "login-threads.bat";
    throw new Error(`${platform}: chưa có profile đăng nhập được xác nhận. Hãy chạy fbpost\\${bat} riêng trước, đăng nhập và nhấn ENTER để lưu profile; sau đó mới chạy đăng bài.`);
  }
  try {
    const status = JSON.parse(fs.readFileSync(statusFile, "utf8")) as { platform?: string; loggedIn?: boolean };
    if (status.platform !== platform || status.loggedIn !== true || fs.statSync(storageFile).size < 100) {
      throw new Error("profile status/storage-state không hợp lệ");
    }
  } catch (error) {
    throw new Error(`${platform}: profile chưa được xác nhận hợp lệ (${error instanceof Error ? error.message : String(error)}). Hãy chạy login riêng trước khi đăng.`);
  }
}

async function gotoThreadsHome(page: Page): Promise<void> {
  const urls = ["https://www.threads.com/", "https://threads.com/"];
  let lastError = "unknown navigation error";
  for (let attempt = 1; attempt <= 3; attempt++) {
    for (const url of urls) {
      try {
        console.log(`Threads: tải ${url} (lần ${attempt}/3)...`);
        const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
        if (response && response.status() >= 400) {
          lastError = `HTTP ${response.status()} khi mở ${url}`;
          continue;
        }
        await page.waitForTimeout(2500);
        return;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
    await page.waitForTimeout(2500 * attempt);
  }
  throw new Error(`Không tải được Threads sau 3 lần thử. Lỗi cuối: ${lastError}. Kiểm tra mạng/VPN, DNS hoặc thử mở https://www.threads.com/ bằng Chrome thường.`);
}

const EXPECTED_INSTAGRAM_USERNAME = "cunghyphattaistore";

async function verifyInstagramAccount(page: Page): Promise<void> {
  // Verify the authenticated session on the brand's public profile page.
  // Do not open /accounts/edit/: it is a settings screen, not part of posting.
  const expected = "cunghyphattaistore";
  await page.goto(`https://www.instagram.com/${expected}/`, {
    waitUntil: "domcontentloaded",
    timeout: 45_000,
  });
  await page.waitForTimeout(1800);

  const currentUrl = page.url().toLowerCase();
  if (currentUrl.includes("/accounts/login") || currentUrl.includes("/challenge") ||
      currentUrl.includes("/checkpoint") || currentUrl.includes("recaptcha")) {
    throw new Error("Instagram profile chưa đăng nhập hoặc đang yêu cầu xác minh. Hãy chạy login-instagram.bat riêng.");
  }

  const bodyText = (await page.locator("body").innerText().catch(() => "")).toLowerCase();
  const profileHandleVisible = bodyText.includes(expected);
  const profileUrlMatches = currentUrl.includes(`/ ${expected}/`.replace(" ", "")) ||
    currentUrl.includes(`/${expected}/`) || currentUrl.endsWith(`/${expected}`);
  if (!profileHandleVisible && !profileUrlMatches) {
    throw new Error(`Không xác nhận được profile @${expected}. URL hiện tại: ${page.url()}. Đã dừng để tránh đăng nhầm tài khoản.`);
  }
  console.log(`✅ Đã xác nhận đúng tài khoản Instagram @${expected}.`);
}

async function clickInstagramCreate(page: Page): Promise<void> {
  // The current Instagram desktop UI exposes the posting entry as
  // "Create new" > "Post" in the left sidebar. Do not click generic
  // Create controls or navigate directly to /create/select/.
  await page.goto(`https://www.instagram.com/${EXPECTED_INSTAGRAM_USERNAME}/`, {
    waitUntil: "domcontentloaded",
    timeout: 45_000,
  });
  await page.waitForTimeout(1800);

  const postCandidates = [
    page.getByRole("link", { name: /^Post$/i }).first(),
    page.getByRole("button", { name: /^Post$/i }).first(),
    page.locator('a[href="/create/select/"]').first(),
    page.locator('a[href^="/create/select"]').first(),
    page.locator('div[role="button"]').filter({ hasText: /^Post$/ }).first(),
    page.locator('button').filter({ hasText: /^Post$/ }).first(),
  ];

  let clicked = false;
  for (const candidate of postCandidates) {
    if (await candidate.isVisible().catch(() => false)) {
      await candidate.click({ timeout: 10_000 });
      clicked = true;
      break;
    }
  }
  if (!clicked) {
    throw new Error("Không tìm thấy mục Post trong phần Create new ở thanh bên Instagram. Đã dừng, chưa upload ảnh.");
  }

  // Wait for the exact modal shown in the user's screenshots.
  const selectButton = page.getByRole("button", {
    name: /Select from computer|Chọn từ máy tính/i,
  }).first();
  await selectButton.waitFor({ state: "visible", timeout: 15_000 });
  console.log("✅ Instagram: đã mở đúng hộp thoại Create new post.");
}

async function clickInstagramNextAt(stage: "Crop" | "Edit", page: Page): Promise<void> {
  const stageHeading = page.getByRole("heading", { name: new RegExp(`^${stage}$`, "i") }).first();
  await stageHeading.waitFor({ state: "visible", timeout: 15_000 });
  const next = page.getByRole("button", { name: /^Next$/i }).last();
  await next.waitFor({ state: "visible", timeout: 10_000 });
  if (!(await next.isEnabled().catch(() => false))) {
    throw new Error(`Instagram: nút Next ở bước ${stage} chưa được bật.`);
  }
  await next.click({ timeout: 10_000 });
  await page.waitForTimeout(1200);
}

async function postInstagram(page: Page, context: BrowserContext, images: string[], caption: string): Promise<string | undefined> {
  await verifyInstagramAccount(page);
  await clickInstagramCreate(page);

  // Step 1: Create new post > Select from computer.
  const selectButton = page.getByRole("button", {
    name: /Select from computer|Chọn từ máy tính/i,
  }).first();
  await selectButton.waitFor({ state: "visible", timeout: 10_000 });

  // Handle the native Windows file picker through Playwright's FileChooser.
  // This supplies local files programmatically, so the Windows Open dialog
  // never remains on screen and the user does not need to browse folders.
  const [fileChooser] = await Promise.all([
    page.waitForEvent("filechooser", { timeout: 10_000 }),
    selectButton.click({ timeout: 10_000 }),
  ]);
  await fileChooser.setFiles(images);
  await page.waitForTimeout(1800);

  // Step 2: Crop screen > Next.
  await clickInstagramNextAt("Crop", page);

  // Step 3: Edit screen > Next.
  await clickInstagramNextAt("Edit", page);

  // Step 4: Create new post screen > caption > Share.
  const captionLabel = page.getByText(/Add a caption|Write a caption/i).first();
  await captionLabel.waitFor({ state: "visible", timeout: 15_000 });
  const editorCandidates = [
    page.locator('textarea[aria-label*="caption" i]').first(),
    page.locator('div[contenteditable="true"][aria-label*="caption" i]').first(),
    page.locator('div[contenteditable="true"][role="textbox"]').first(),
    page.locator('textarea').first(),
    page.locator('div[contenteditable="true"]').last(),
  ];
  let editor: import("@playwright/test").Locator | null = null;
  for (const candidate of editorCandidates) {
    if (await candidate.isVisible().catch(() => false)) { editor = candidate; break; }
  }
  if (!editor) throw new Error("Instagram: đã tới bước Create new post nhưng không tìm thấy ô Add a caption. Chưa bấm Share.");
  await editor.fill(caption);

  const share = page.getByRole("button", { name: /^Share$/i }).last();
  await share.waitFor({ state: "visible", timeout: 10_000 });
  if (!(await share.isEnabled().catch(() => false))) {
    throw new Error("Instagram: nút Share chưa được bật sau khi nhập caption.");
  }
  await share.click({ timeout: 12_000 });

  // Confirm completion; do not mark as posted merely because Share was clicked.
  const successTexts = [
    page.getByText(/Your post has been shared|Your post was shared|Đã chia sẻ bài viết|Bài viết đã được chia sẻ/i).first(),
    page.getByText(/Post shared|Đã đăng/i).first(),
  ];
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    for (const success of successTexts) {
      if (await success.isVisible().catch(() => false)) {
        console.log("✅ Instagram xác nhận bài viết đã được chia sẻ.");
        // The Share confirmation is the success signal. Permalink discovery is
        // best-effort metadata only: Instagram may delay the profile grid update,
        // especially in a combined multi-platform run. Never turn a confirmed
        // successful Share into a failed post just because the link is not visible.
        let permalink: string | undefined;
        try {
          await page.goto(`https://www.instagram.com/${EXPECTED_INSTAGRAM_USERNAME}/`, {
            waitUntil: "domcontentloaded",
            timeout: 15_000,
          });
          await page.waitForTimeout(1800);
          const postLinks = page.locator('a[href*="/p/"], a[href*="/reel/"]');
          const count = await postLinks.count().catch(() => 0);
          for (let i = 0; i < Math.min(count, 12); i++) {
            const href = await postLinks.nth(i).getAttribute("href").catch(() => null);
            if (href && /\/(p|reel)\//.test(href)) {
              permalink = new URL(href, "https://www.instagram.com").toString();
              break;
            }
          }
        } catch (lookupError) {
          console.warn(`⚠️ Instagram: bài đã đăng thành công; không lấy được permalink (không ảnh hưởng trạng thái): ${lookupError instanceof Error ? lookupError.message : String(lookupError)}`);
        }
        if (!permalink) {
          console.warn("⚠️ Instagram: đã xác nhận Share thành công nhưng chưa lấy được permalink. Vẫn ghi nhận posted; không tự đăng lại.");
        } else {
          console.log(`🔗 Instagram permalink: ${permalink}`);
        }
        return permalink;
      }
    }
    const error = await page.getByText(/Try again|Something went wrong|Không thể chia sẻ|Đã xảy ra lỗi/i).first().textContent().catch(() => null);
    if (error) throw new Error(`Instagram báo lỗi sau khi bấm Share: ${error}`);
    await page.waitForTimeout(1000);
  }
  throw new Error("Đã bấm Share nhưng không nhận được xác nhận thành công sau 45 giây. Không đánh dấu posted để tránh báo thành công giả.");
}


type SharedCampaignCommunityConfig = {
  name?: string;
  mainKeyword?: string;
  communityKeywords?: string[];
  occasionKeywords?: string[];
  productKeywords?: string[];
  primaryKeywords?: string[];
  themeKeywords?: string[];
};

type ThreadsCommunitySearch = {
  tier: "occasion" | "product" | "theme";
  keyword: string;
  matchTerms: string[];
};

function normalizeCommunityText(value: string): string {
  return value.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("vi")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const GENERIC_COMMUNITY_WORDS = new Set([
  "qua", "cho", "ngay", "le", "va", "the", "and", "gift", "gifts",
  "handmade", "product", "products", "ideas", "day", "occasion", "special", "tinh", "nhan"
]);

function meaningfulCommunityTerms(value: string): string[] {
  return normalizeCommunityText(value)
    .split(" ")
    .filter(word => word.length >= 4 && !GENERIC_COMMUNITY_WORDS.has(word));
}

/**
 * Build a prioritized search plan from the shared campaign JSON.
 * Occasion/campaign terms always come before product terms; visual themes
 * are only a final fallback. Nothing is hardcoded for individual campaigns.
 */
function getThreadsCommunitySearchPlan(campaignId: string): ThreadsCommunitySearch[] {
  let campaign: SharedCampaignCommunityConfig;
  try {
    campaign = loadSharedCampaign<SharedCampaignCommunityConfig>(campaignId);
  } catch (error) {
    console.warn(`⚠️ Threads: không đọc được campaign chung "${campaignId}" để chọn Community: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }

  const plan: ThreadsCommunitySearch[] = [];
  const seen = new Set<string>();

  const add = (tier: ThreadsCommunitySearch["tier"], value: unknown) => {
    if (typeof value !== "string" || !value.trim()) return;
    const keyword = value.trim();
    const normalized = normalizeCommunityText(keyword);
    if (!normalized || seen.has(normalized)) return;
    const matchTerms = meaningfulCommunityTerms(keyword);
    if (!matchTerms.length) return;
    seen.add(normalized);
    plan.push({ tier, keyword, matchTerms });
  };

  // Tier 1: the active campaign / occasion.
  add("occasion", campaignId.replace(/[-_]+/g, " "));
  add("occasion", campaign.name);
  for (const value of campaign.occasionKeywords || []) add("occasion", value);
  for (const value of campaign.communityKeywords || []) add("occasion", value);

  // Tier 2: actual products. Prefer productKeywords, then primary/main keyword.
  for (const value of campaign.productKeywords || []) add("product", value);
  for (const value of campaign.primaryKeywords || []) add("product", value);
  add("product", campaign.mainKeyword || "");

  // Tier 3: visual/theme concepts, only if no occasion or product community exists.
  for (const value of campaign.themeKeywords || []) add("theme", value);

  return plan.slice(0, 18);
}

async function chooseThreadsCommunity(page: Page, campaignId: string): Promise<void> {
  const searchPlan = getThreadsCommunitySearchPlan(campaignId);
  if (!searchPlan.length) {
    console.log("ℹ️ Threads: không có từ khóa campaign dùng chung hợp lệ; đăng không gắn Community.");
    return;
  }

  const search = page.locator('input[placeholder="Community or topic"], input[placeholder="Cộng đồng hoặc chủ đề"]').last();
  await search.waitFor({ state: "visible", timeout: TIMEOUT });

  for (const [keywordIndex, item] of searchPlan.entries()) {
    await search.fill("");
    await search.fill(item.keyword);
    await page.waitForTimeout(900);

    const searchTermsPattern = item.matchTerms
      .map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|");
    const matches = page.getByText(new RegExp(searchTermsPattern, "i"));
    const count = await matches.count().catch(() => 0);
    const candidates: Array<{ locator: import("@playwright/test").Locator; label: string }> = [];
    const seen = new Set<string>();

    for (let i = 0; i < Math.min(count, 80); i++) {
      const node = matches.nth(i);
      if (!(await node.isVisible().catch(() => false))) continue;
      const label = (await node.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
      if (!label || label.length > 80 || /tag new topic|tạo chủ đề mới|what's new|new thread|cancel|post options|threads friends/i.test(label)) continue;

      const normalizedLabel = normalizeCommunityText(label);

      // Avoid year-specific / expired event communities (e.g. "Valentine Day 2024").
      // Recurring occasions should use evergreen communities instead.
      if (/\\b(?:19|20)\\d{2}\\b/.test(normalizedLabel)) {
        console.log(`⏭️ Threads: bỏ Community theo năm đã gắn mốc thời gian: "${label}"`);
        continue;
      }

      // Only accept results that explicitly match a meaningful term from the
      // active campaign/product keyword. This blocks unrelated communities.
      if (!item.matchTerms.some(term => normalizedLabel.includes(term))) continue;

      const key = normalizedLabel;
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({ locator: node, label });
    }

    if (candidates.length) {
      // Prefer evergreen, concise community names over dated or overly specific variants.
      // Year-specific names have already been excluded above.
      const shortestLength = Math.min(...candidates.map(candidate => normalizeCommunityText(candidate.label).length));
      const evergreenCandidates = candidates.filter(
        candidate => normalizeCommunityText(candidate.label).length <= shortestLength + 12
      );
      const selectedIndex = Math.floor(Math.random() * evergreenCandidates.length);
      const selected = evergreenCandidates[selectedIndex];
      await selected.locator.click({ timeout: TIMEOUT });
      await page.waitForTimeout(500);
      const tierLabel = item.tier === "occasion" ? "dịp lễ/campaign" : item.tier === "product" ? "sản phẩm" : "chủ đề phụ";
      console.log(`🎯 Threads: ưu tiên ${tierLabel} "${item.keyword}", chọn Community evergreen ${selectedIndex + 1}/${evergreenCandidates.length}: ${selected.label}`);
      return;
    }

    if (keywordIndex < searchPlan.length - 1) {
      const next = searchPlan[keywordIndex + 1];
      if (item.tier !== next.tier) {
        console.log(`🔎 Threads: không có Community phù hợp với ${item.tier}; chuyển sang ${next.tier}...`);
      } else {
        console.log(`🔎 Threads: chưa có Community phù hợp với "${item.keyword}", thử "${next.keyword}"...`);
      }
    }
  }

  await search.fill("").catch(() => {});
  await search.press("Escape").catch(() => {});
  await page.waitForTimeout(300);
  console.log(`ℹ️ Threads: không tìm thấy Community liên quan campaign "${campaignId}" hoặc sản phẩm; đăng không gắn Community.`);
}

async function postThreads(page: Page, context: BrowserContext, images: string[], caption: string, campaignId: string): Promise<string | undefined> {
  await gotoThreadsHome(page);

  await clickFirst(page, [
    'a[href="/compose"]', 'a[href*="/compose"]',
    'div[role="button"]:has-text("New thread")',
    'div[role="button"]:has-text("Đăng chủ đề")',
    'div[role="button"]:has-text("Post")',
  ], "nút tạo bài Threads");
  await page.waitForTimeout(900);

  // Community/topic is a visible step in the Threads composer, before caption/media.
  await chooseThreadsCommunity(page, campaignId);

  const editor = await visibleFirst(page, [
    'div[contenteditable="true"][data-lexical-editor="true"]',
    'div[contenteditable="true"][role="textbox"]',
    'div[contenteditable="true"]',
  ]);
  if (!editor) throw new Error("Không tìm thấy ô soạn bài Threads.");
  await editor.fill(caption);

  if (images.length) {
    const fileInputs = page.locator('input[type="file"]');
    if (await fileInputs.count()) {
      await fileInputs.last().setInputFiles(images, { timeout: TIMEOUT });
    } else {
      await clickFirst(page, [
        'button[aria-label*="Attach"]', 'div[role="button"][aria-label*="Attach"]',
        'button[aria-label*="Đính kèm"]', 'div[role="button"][aria-label*="Đính kèm"]',
      ], "nút đính kèm ảnh Threads");
      await setComposerImages(page, images);
    }
    await page.waitForTimeout(2500);
  }

  // Submit only the final black Post button inside the open composer.
  // Avoid broad :has-text selectors that can match other controls or containers.
  const submitCandidates = [
    page.getByRole("button", { name: /^Post$/i }).last(),
    page.getByRole("button", { name: /^Đăng$/i }).last(),
    page.locator('[role="button"]').filter({ hasText: /^Post$/ }).last(),
    page.locator('[role="button"]').filter({ hasText: /^Đăng$/ }).last(),
  ];
  let submit: import("@playwright/test").Locator | null = null;
  for (const candidate of submitCandidates) {
    if (await candidate.isVisible().catch(() => false)) {
      submit = candidate;
      break;
    }
  }
  if (!submit) throw new Error("Đã điền nội dung và ảnh nhưng không tìm thấy nút Post cuối composer. Giữ nguyên màn hình để kiểm tra; chưa đánh dấu posted.");

  await submit.scrollIntoViewIfNeeded();
  await submit.waitFor({ state: "visible", timeout: 10_000 });
  if (!(await submit.isEnabled().catch(() => false))) {
    throw new Error("Nút Post Threads đang bị disable. Kiểm tra ảnh/nội dung hoặc cảnh báo trong composer.");
  }
  console.log("🟦 Threads: composer đã có caption và ảnh; đang click nút Post cuối composer.");
  await submit.click({ timeout: TIMEOUT });

  // Require the composer to close or a visible success indication before
  // searching for a post permalink. A click alone is never success.
  const composer = page.locator('[role="dialog"]').filter({
    has: page.locator('div[contenteditable="true"]'),
  }).last();
  await page.waitForTimeout(1200);
  const composerStillOpen = await composer.isVisible().catch(() => false);
  if (composerStillOpen) {
    const postStillThere = await submit.isVisible().catch(() => false);
    if (postStillThere) {
      throw new Error("Đã click Post nhưng composer vẫn mở. Threads chưa xác nhận đăng; không ghi posted.");
    }
  }

  await page.waitForTimeout(2500);
  const errorText = await page.locator('text=/Try again|Thử lại|Something went wrong|Đã xảy ra lỗi/i').first().textContent().catch(() => null);
  if (errorText) throw new Error(`Threads hiển thị lỗi sau khi đăng: ${errorText}`);

  // Resolve a real Threads post URL, not the home/profile URL.
  const postLinks = page.locator('a[href*="/post/"]');
  const linkCount = await postLinks.count().catch(() => 0);
  for (let i = 0; i < Math.min(linkCount, 12); i++) {
    const href = await postLinks.nth(i).getAttribute("href").catch(() => null);
    if (href && /\/post\//.test(href)) {
      const absolute = new URL(href, "https://www.threads.com").toString();
      return absolute;
    }
  }
  throw new Error("Composer sập sau khi click Post nhưng chưa tìm được permalink /post/ xác nhận bài. Không đánh dấu posted; kiểm tra profile Threads trước khi chạy lại để tránh đăng trùng.");
}

export async function publishWithPlaywright(platform: Platform, imagePaths: string[], caption: string, campaignId = ""): Promise<string | undefined> {
  if (!imagePaths.length) throw new Error(`${platform}: không có ảnh để đăng.`);
  for (const image of imagePaths) if (!fs.existsSync(image)) throw new Error(`Không tìm thấy ảnh: ${image}`);

  assertSavedLogin(platform);
  const userDataDir = profileDir(platform);
  fs.mkdirSync(userDataDir, { recursive: true });
  console.log(`🔐 ${platform}: sử dụng profile riêng: ${userDataDir}`);
  const context: BrowserContext = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    viewport: null,
    args: ["--disable-notifications"],
  });
  let keepBrowserOpen = false;
  try {
    const page = context.pages()[0] || await context.newPage();
    page.setDefaultTimeout(TIMEOUT);
    try {
      const permalink = platform === "instagram"
        ? await postInstagram(page, context, imagePaths, caption)
        : await postThreads(page, context, imagePaths, caption, campaignId);
      return permalink;
    } catch (error) {
      keepBrowserOpen = true;
      const file = screenshotPath(platform);
      await page.screenshot({ path: file, fullPage: true }).catch(() => undefined);
      throw new Error(`${error instanceof Error ? error.message : String(error)} | Screenshot: ${file}`);
    }
  } finally {
    // Posting uses only pre-authenticated profiles. If a new checkpoint appears,
    // keep the browser visible briefly for manual inspection rather than pretending success.
    const activePage = context.pages()[0];
    const needsHuman = activePage
      ? (isLoginOrVerificationUrl(activePage) || await hasHumanVerification(activePage).catch(() => false))
      : false;
    if (needsHuman || keepBrowserOpen) {
      console.log(`\n⚠️ ${platform}: giữ cửa sổ browser mở để kiểm tra thủ công. Không tự đóng GUI khi có lỗi.`);
    } else {
      await context.close();
    }
  }
}
