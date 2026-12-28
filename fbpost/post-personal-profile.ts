import { chromium, BrowserContext, Locator, Page } from "@playwright/test";
import fs from "fs";
import path from "path";
import { loadSharedCampaign } from "./shared-month-schedule";
import { SHARED_CURRENT_CAPTIONS_FILE } from "./shared-caption-paths";
import { IMAGE_FOLDER } from "./config";
import { resolveCampaignImageFolder } from "./campaign-image-paths";

const FILE_VERSION = "PAGE_POST_V13_COMPOSER_READINESS_GUARD_2026-12-25";

type Caption = {
  keyword: string;
  content: string;
  hashtags: string[];
  fullCaption: string;
};

type SavedCaptions = {
  campaign: string;
  generatedAt: string;
  captions: Caption[];
};

type Campaign = {
  name: string;
  imageCount?: number;
  randomImages?: boolean;
  mainKeyword: string;
  primaryKeywords?: string[];
  productKeywords?: string[];
  audienceKeywords?: string[];
  angles?: string[];
  hashtags?: string[];
  secondaryOccasions?: string[];
  instruction?: string;
};

type PagePostingState = {
  campaign: string;
  nextCaptionIndex: number;
};

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const CAPTIONS_FILE = SHARED_CURRENT_CAPTIONS_FILE;
const STATE_FILE = path.join(
  DATA_DIR,
  "page-posting-state.json"
);

const CAMPAIGN_CONFIG_FILE = path.join(
  ROOT,
  "config",
  "campaign-config.json"
);
const TEST_MODE = false;
const ACTION_TIMEOUT = 15_000;

// Number of image files successfully handed to the active composer chooser.
let composerSelectedImageCount = 0;

/*
 * Cùng profile Facebook đang dùng cho project hiện tại.
 * Không tạo profile/login mới.
 */
const PROFILE_DIR = path.join(
  ROOT,
  ".browser-profile"
);

function readJson<T>(file: string): T {
  if (!fs.existsSync(file)) {
    throw new Error(`Không tìm thấy file:\n${file}`);
  }

  return JSON.parse(
    fs.readFileSync(file, "utf8")
  ) as T;
}

function writeJson(
  file: string,
  data: unknown
): void {
  fs.writeFileSync(
    file,
    JSON.stringify(data, null, 2),
    "utf8"
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}



function shuffle<T>(array: T[]): T[] {
  const result = [...array];

  for (
    let i = result.length - 1;
    i > 0;
    i--
  ) {
    const j =
      Math.floor(
        Math.random() * (i + 1)
      );

    [result[i], result[j]] =
      [result[j], result[i]];
  }

  return result;
}

function getCurrentCampaignName(): string {
  const config =
    readJson<{
      currentCampaign?: string;
      campaign?: string;
      current?: string;
    }>(CAMPAIGN_CONFIG_FILE);

  const campaignName =
    config.currentCampaign ??
    config.campaign ??
    config.current;

  if (
    typeof campaignName === "string" &&
    campaignName.trim()
  ) {
    return campaignName.trim();
  }

  throw new Error(
    "Không xác định được currentCampaign trong campaign-config.json."
  );
}

function loadCampaign(campaignName: string): Campaign {
  return loadSharedCampaign<Campaign>(campaignName);
}

function getImages(
  imageFolder: string
): string[] {
  if (!fs.existsSync(imageFolder)) {
    throw new Error(
      `Không tìm thấy imageFolder:\n${imageFolder}`
    );
  }

  const allowedExtensions =
    new Set([
      ".jpg",
      ".jpeg",
      ".png",
      ".webp",
      ".bmp"
    ]);

  const files =
    fs
      .readdirSync(imageFolder)
      .filter((file) =>
        allowedExtensions.has(
          path.extname(file).toLowerCase()
        )
      )
      .map((file) =>
        path.join(
          imageFolder,
          file
        )
      );

  if (files.length === 0) {
    throw new Error(
      `Không có ảnh hợp lệ trong:\n${imageFolder}`
    );
  }

  return files;
}

function loadState(
  campaignName: string
): PagePostingState {
  if (!fs.existsSync(STATE_FILE)) {
    const initialState: PagePostingState = {
      campaign: campaignName,
      nextCaptionIndex: 0
    };

    writeJson(
      STATE_FILE,
      initialState
    );

    return initialState;
  }

  const state =
    readJson<PagePostingState>(
      STATE_FILE
    );

  /*
   * Campaign đổi:
   * reset vòng caption về đầu.
   */
  if (
    state.campaign !==
    campaignName
  ) {
    console.log(
      `🔄 Campaign đổi: ${state.campaign || "(trống)"} → ${campaignName}`
    );

    state.campaign =
      campaignName;
    state.nextCaptionIndex = 0;

    writeJson(
      STATE_FILE,
      state
    );

    return state;
  }

  return state;
}

async function waitForFacebook(
  page: Page
): Promise<void> {
  const url =
    page.url().toLowerCase();

  if (
    url.includes("/login") ||
    url.includes("/checkpoint") ||
    url.includes("/two_step_verification")
  ) {
    throw new Error(
      "Facebook chưa ở trạng thái đăng nhập ổn định."
    );
  }

  await page.waitForTimeout(1_500);
}

async function findVisibleText(
  page: Page,
  patterns: RegExp[]
): Promise<Locator | null> {
  for (const pattern of patterns) {
    const locator =
      page.getByText(pattern).last();

    if (
      await locator
        .isVisible()
        .catch(() => false)
    ) {
      return locator;
    }
  }

  return null;
}

/* ============================================================
   FACEBOOK PAGE COMPOSER
============================================================ */

/**
 * Detect Facebook's optional customer-chat suggestion without depending on
 * its heading. Meta changes the heading copy frequently. The stable structure
 * is a visible modal containing the optional CTA explanation and its actions.
 * We first use semantic dialog containers, then fall back to the smallest
 * visible common ancestor of the modal actions.
 */
async function findCustomerChatPopup(page: Page): Promise<Locator | null> {
  const visible = async (loc: Locator) => loc.isVisible().catch(() => false);
  const dialogCandidates = page.locator('[role="dialog"], [aria-modal="true"]');
  const dialogCount = await dialogCandidates.count().catch(() => 0);

  for (let i = dialogCount - 1; i >= 0; i--) {
    const dialog = dialogCandidates.nth(i);
    if (!(await visible(dialog))) continue;
    const text = (await dialog.innerText().catch(() => '')).replace(/\s+/g, ' ').toLowerCase();
    const hasDismiss = /\bnot now\b|\bno thanks\b|\bskip\b|\bmaybe later\b/.test(text);
    const hasPositive = /\badd button\b|\badd call now\b|\bcall now\b/.test(text);
    const isOptionalChatPrompt = /\bspeak\b|\bchat\b|\bcall now\b/.test(text);
    if (hasDismiss && hasPositive && isOptionalChatPrompt) return dialog;
  }

  // Some Facebook versions render this overlay without role=dialog.
  // Find the visible dismiss action and walk upwards to its smallest panel
  // that also contains the positive CTA and Call Now explanation.
  const dismissLabels = [/^not now$/i, /^no thanks$/i, /^skip$/i];
  const positiveLabels = [/^add button$/i, /^add call now$/i, /^call now$/i];
  const dismissLocators = [
    page.getByText(dismissLabels[0], { exact: true }),
    page.getByText(dismissLabels[1], { exact: true }),
    page.getByText(dismissLabels[2], { exact: true }),
  ];
  const positiveLocators = [
    page.getByText(positiveLabels[0], { exact: true }),
    page.getByText(positiveLabels[1], { exact: true }),
    page.getByText(positiveLabels[2], { exact: true }),
  ];

  for (const dismiss of dismissLocators) {
    const count = await dismiss.count().catch(() => 0);
    for (let i = count - 1; i >= 0; i--) {
      const action = dismiss.nth(i);
      if (!(await visible(action))) continue;
      const panel = await action.evaluateHandle((el) => {
        let node: HTMLElement | null = el as HTMLElement;
        for (let depth = 0; node && depth < 14; depth++, node = node.parentElement) {
          const text = (node.innerText || '').replace(/\s+/g, ' ').toLowerCase();
          const hasPositive = /add button|add call now|call now/.test(text);
          const hasContext = /speak|chat|call now/.test(text);
          const rect = node.getBoundingClientRect();
          if (hasPositive && hasContext && rect.width >= 280 && rect.height >= 160) return node;
        }
        return null;
      }).catch(() => null);
      if (!panel) continue;
      const locator = page.locator('body').locator('xpath=//*').filter({ has: action }).last();
      // Return the DOM panel by a stable unique locator where possible.
      const panelLocator = page.locator('[role="dialog"], [aria-modal="true"]');
      const pCount = await panelLocator.count().catch(() => 0);
      if (pCount) {
        for (let j = pCount - 1; j >= 0; j--) {
          const candidate = panelLocator.nth(j);
          if (await visible(candidate)) return candidate;
        }
      }
      // The caller can still dismiss via the globally visible action.
      return action.locator('xpath=../..');
    }
  }
  return null;
}

async function isCustomerChatPopupVisible(page: Page): Promise<boolean> {
  return (await findCustomerChatPopup(page)) !== null;
}

async function dismissCustomerChatPopup(page: Page): Promise<void> {
  const deadline = Date.now() + 8_000;
  let panel = await findCustomerChatPopup(page);
  while (!panel && Date.now() < deadline) {
    await page.waitForTimeout(250);
    panel = await findCustomerChatPopup(page);
  }
  if (!panel) return;

  console.log('⚠️ Phát hiện popup gợi ý Call Now bằng cấu trúc hộp thoại; không phụ thuộc tiêu đề.');
  for (let attempt = 1; attempt <= 5; attempt++) {
    panel = await findCustomerChatPopup(page);
    if (!panel) {
      console.log('✅ Popup đã biến mất.');
      return;
    }

    const actionPatterns = [/^Not now$/i, /^No thanks$/i, /^Skip$/i];
    let clicked = false;
    for (const pattern of actionPatterns) {
      const candidates = page.getByText(pattern, { exact: true });
      const count = await candidates.count().catch(() => 0);
      for (let i = count - 1; i >= 0; i--) {
        const target = candidates.nth(i);
        if (!(await target.isVisible().catch(() => false))) continue;
        const box = await target.boundingBox().catch(() => null);
        await target.scrollIntoViewIfNeeded().catch(() => {});
        await target.click({ timeout: 2_000 }).catch(async () => {
          await target.click({ timeout: 2_000, force: true }).catch(() => {});
        });
        await page.waitForTimeout(700);
        if (!(await findCustomerChatPopup(page))) {
          console.log('✅ Đã đóng popup bằng hành động bỏ qua.');
          return;
        }
        if (box) {
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2).catch(() => {});
          await page.waitForTimeout(500);
          if (!(await findCustomerChatPopup(page))) return;
        }
        clicked = true;
      }
    }

    // Last fallback: close X inside the detected modal, not a page-level X.
    const closeSelectors = [
      'button[aria-label*="Close" i]',
      '[role="button"][aria-label*="Close" i]',
      'button[aria-label*="Đóng" i]',
      '[role="button"][aria-label*="Đóng" i]',
    ];
    for (const selector of closeSelectors) {
      const close = panel.locator(selector).last();
      if (!(await close.isVisible().catch(() => false))) continue;
      await close.click({ timeout: 2_000, force: true }).catch(() => {});
      await page.waitForTimeout(700);
      if (!(await findCustomerChatPopup(page))) {
        console.log('✅ Đã đóng popup bằng nút close của modal.');
        return;
      }
    }
    if (!clicked) await page.waitForTimeout(500);
  }

  const screenshotPath = path.join(DATA_DIR, `customer-chat-popup-stuck-${Date.now()}.png`);
  await page.screenshot({ path: screenshotPath, fullPage: false }).catch(() => {});
  throw new Error(`Popup gợi ý Call Now vẫn còn sau 5 lần thử. Đã dừng để tránh click nhầm. Debug: ${screenshotPath}`);
}

async function dismissCustomerChatPopupRepeated(page: Page, attempts = 5): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    if (!(await isCustomerChatPopupVisible(page))) return;
    console.log(`🔄 Popup Call Now đang hiển thị; xử lý lần ${i + 1}/${attempts}...`);
    await dismissCustomerChatPopup(page);
    await page.waitForTimeout(500);
    if (!(await isCustomerChatPopupVisible(page))) {
      console.log('✅ Đã xác nhận popup biến mất khỏi giao diện.');
      return;
    }
  }
  if (await isCustomerChatPopupVisible(page)) {
    const screenshotPath = path.join(DATA_DIR, `customer-chat-popup-still-visible-${Date.now()}.png`);
    await page.screenshot({ path: screenshotPath, fullPage: false }).catch(() => {});
    throw new Error(`Facebook vẫn hiển thị popup Call Now sau ${attempts} lần thử. Đã dừng an toàn. Debug: ${screenshotPath}`);
  }
}


async function getComposerDialog(
  page: Page
): Promise<Locator | null> {
  /*
   * Facebook có HAI kiểu composer:
   * 1) Modal [role="dialog"] trên trang Page.
   * 2) Full-page composer tại /post/create (không có role="dialog").
   *
   * Bản cũ chỉ nhận kiểu 1 nên khi Facebook điều hướng sang
   * facebook.com/post/create, code click thành công nhưng vẫn báo
   * "không mở Create post dialog". Ở kiểu 2, dùng BODY làm scope
   * composer, nhưng CHỈ khi URL đúng /post/create và có dấu hiệu UI
   * tạo bài viết; không dùng body trên feed bình thường.
   */
  await dismissCustomerChatPopupRepeated(page);

  const composerTexts = [
    "Create a post",
    "Tạo bài viết",
    "What's on your mind?",
    "Bạn đang nghĩ gì",
    "Post settings",
    "Cài đặt bài viết",
    "Post preview",
    "Xem trước bài viết",
    "Uploaded media",
    "Add photos or videos",
    "Preview"
  ];

  const dialogs = page.locator('[role="dialog"]');
  const count = await dialogs.count();

  for (let i = count - 1; i >= 0; i--) {
    const dialog = dialogs.nth(i);

    if (!(await dialog.isVisible().catch(() => false))) {
      continue;
    }

    const text = await dialog.innerText().catch(() => "");

    if (/\bnot now\b/i.test(text) && /\badd button\b|\bcall now\b/i.test(text)) {
      continue;
    }

    const hasComposerText = composerTexts.some((value) =>
      text.toLowerCase().includes(value.toLowerCase())
    );

    const hasPostButton =
      await dialog
        .locator(
          '[aria-label="Post"], [aria-label="Đăng"], button:has-text("Post"), button:has-text("Đăng"), div[role="button"]:has-text("Post"), div[role="button"]:has-text("Đăng")'
        )
        .count()
        .catch(() => 0);

    if (hasComposerText || hasPostButton > 0) {
      return dialog;
    }
  }

  // Facebook's current Page flow can be a dedicated full-page route.
  // That page intentionally has no [role="dialog"] wrapper.
  if (/facebook\.com\/post\/create/i.test(page.url())) {
    const body = page.locator("body");
    const bodyText = await body.innerText().catch(() => "");
    const hasFullPageComposer = [
      "Create post",
      "Create a post",
      "Uploaded media",
      "Add photos or videos",
      "Preview",
      "What's on your mind?"
    ].some((value) =>
      bodyText.toLowerCase().includes(value.toLowerCase())
    );

    if (hasFullPageComposer) {
      return body;
    }
  }

  return null;
}


async function findComposer(
  page: Page
): Promise<Locator | null> {
  /*
   * Chỉ tìm composer ở trang Page khi CHƯA có dialog.
   * Nếu dialog đã mở thì tuyệt đối không click lại composer
   * phía sau, vì Facebook có thể re-render toàn bộ trang.
   */
  const existingDialog =
    await getComposerDialog(page);

  if (existingDialog) {
    return existingDialog;
  }

  const exactTexts = [
    "Write something...",
    "Create a post",
    "Tạo bài viết",
    "Bạn đang nghĩ gì",
    "What's on your mind?"
  ];

  for (const text of exactTexts) {
    const locator =
      page
        .getByText(
          text,
          { exact: true }
        )
        .last();

    if (
      await locator
        .isVisible()
        .catch(() => false)
    ) {
      return locator;
    }
  }

  const selectors = [
    '[aria-label*="Create a post"]',
    '[aria-label*="Tạo bài viết"]',
    '[aria-label*="Bạn đang nghĩ gì"]',
    '[aria-label*="What\'s on your mind"]',
    '[role="button"]:has-text("Write something")',
    '[role="button"]:has-text("What\'s on your mind")',
    '[role="button"]:has-text("Bạn đang nghĩ gì")'
  ];

  for (const selector of selectors) {
    const locator =
      page
        .locator(selector)
        .last();

    if (
      await locator
        .isVisible()
        .catch(() => false)
    ) {
      return locator;
    }
  }

  return null;
}

async function openComposer(
  page: Page
): Promise<void> {
  /*
   * Nếu Facebook đã mở composer rồi thì dùng luôn.
   * Không click thêm lần nữa.
   */
  const existingDialog =
    await getComposerDialog(page);

  if (existingDialog) {
    console.log("✅ Composer đã mở sẵn.");
    return;
  }

  const composer =
    await findComposer(page);

  if (!composer) {
    throw new Error(
      "Không tìm thấy ô tạo bài viết trên Facebook Page."
    );
  }

  await composer.click({
    timeout: ACTION_TIMEOUT
  });

  /*
   * Chờ đúng modal Create post xuất hiện.
   * Không dựa vào timeout cố định 1.5s.
   */
  const deadline =
    Date.now() + 15_000;

  while (Date.now() < deadline) {
    const dialog =
      await getComposerDialog(page);

    if (dialog) {
      console.log("✅ Create post composer đã mở.");
      await page.waitForTimeout(700);
      return;
    }

    await page.waitForTimeout(300);
  }

  const debugPath = path.join(
    DATA_DIR,
    `composer-not-detected-${Date.now()}.png`
  );
  await page.screenshot({ path: debugPath, fullPage: false }).catch(() => {});
  const visibleText = (await page.locator("body").innerText().catch(() => ""))
    .replace(/\\s+/g, " ")
    .slice(0, 900);

  throw new Error(
    `Facebook đã click composer nhưng không nhận diện được giao diện tạo bài. ` +
    `URL=${page.url()}. VisibleText=${visibleText}. Debug=${debugPath}`
  );
}

async function findPostTextbox(
  page: Page
): Promise<Locator | null> {
  /*
   * Ưu tiên textbox nằm trong Create post dialog.
   */
  const dialog =
    await getComposerDialog(page);

  const selectors = [
    '[contenteditable="true"][role="textbox"]',
    '[contenteditable="true"]',
    'div[role="textbox"]',
    'textarea',
    '[aria-label*="What\'s on your mind"]',
    '[aria-label*="Bạn đang nghĩ gì"]'
  ];

  if (dialog) {
    for (const selector of selectors) {
      const locators =
        dialog.locator(selector);

      const count =
        await locators.count().catch(() => 0);

      for (let i = count - 1; i >= 0; i--) {
        const locator = locators.nth(i);

        if (
          await locator
            .isVisible()
            .catch(() => false)
        ) {
          return locator;
        }
      }
    }
  }

  /*
   * Fallback quan trọng:
   * Một số phiên bản Facebook render ô nhập caption bên ngoài
   * [role="dialog"], dù modal Create post vẫn đang hiển thị.
   */
  for (const selector of selectors) {
    const locators =
      page.locator(selector);

    const count =
      await locators.count().catch(() => 0);

    for (let i = count - 1; i >= 0; i--) {
      const locator = locators.nth(i);

      if (
        await locator
          .isVisible()
          .catch(() => false)
      ) {
        return locator;
      }
    }
  }

  return null;
}

async function fillCaption(
  page: Page,
  caption: string
): Promise<void> {
  const textbox =
    await findPostTextbox(page);

  if (!textbox) {
    /*
     * Chờ thêm một chút vì Facebook đôi khi render modal trước,
     * rồi mới mount contenteditable.
     */
    const deadline = Date.now() + 8_000;

    while (Date.now() < deadline) {
      await page.waitForTimeout(500);

      const retryTextbox =
        await findPostTextbox(page);

      if (retryTextbox) {
        await retryTextbox.click();
        await retryTextbox.fill(caption);
        await page.waitForTimeout(700);
        return;
      }
    }

    throw new Error(
      "Không tìm thấy ô nhập caption trong Create post dialog."
    );
  }

  await textbox.click();
  await textbox.fill(caption);

  await page.waitForTimeout(700);
}

/*
 * Facebook có thể mở popup gợi ý sau khi nhập caption.
 * Đóng popup trước khi tìm Photo/video.
 */
async function dismissComposerSuggestions(
  page: Page
): Promise<void> {
  /*
   * KHÔNG click tiêu đề "Create post".
   *
   * Facebook có thể re-render composer khi tiêu đề bị click,
   * khiến trang phía sau giật/reload và Playwright mất target.
   *
   * Nếu có suggestion popup thực sự phủ lên composer thì chỉ
   * dùng Escape; còn bình thường không làm gì.
   */
  const dialog =
    await getComposerDialog(page);

  if (!dialog) {
    return;
  }

  const bodyText =
    await dialog
      .innerText()
      .catch(() => "");

  if (
    /suggest|gợi ý|switch|chọn trang/i.test(bodyText)
  ) {
    await page.keyboard
      .press("Escape")
      .catch(() => {});

    await page.waitForTimeout(400);
  }
}

/* ============================================================
   PHOTO / VIDEO
============================================================ */

async function findPhotoVideoButton(
  page: Page
): Promise<Locator | null> {
  const dialog = await getComposerDialog(page);

  // Facebook Page có nhiều biến thể giao diện: nút có thể nằm trong
  // composer dialog hoặc được render ở một lớp khác bên ngoài dialog.
  const roots: Locator[] = dialog
    ? [dialog, page.locator("body")]
    : [page.locator("body")];

  const selectors = [
    '[aria-label*="Photo/video" i]',
    '[aria-label*="Photo / video" i]',
    '[aria-label*="Add photos/videos" i]',
    '[aria-label*="Ảnh/video" i]',
    '[aria-label*="Ảnh / video" i]',
    '[aria-label*="Ảnh và video" i]',
    '[data-testid*="media"]',
    '[role="button"]'
  ];

  for (const root of roots) {
    for (const selector of selectors) {
      const locators = root.locator(selector);
      const count = await locators.count().catch(() => 0);

      for (let i = count - 1; i >= 0; i--) {
        const locator = locators.nth(i);
        if (!(await locator.isVisible().catch(() => false))) continue;

        const aria = await locator.getAttribute("aria-label").catch(() => "") ?? "";
        const title = await locator.getAttribute("title").catch(() => "") ?? "";
        const text = await locator.innerText().catch(() => "");
        const description = `${aria} ${title} ${text}`;

        if (/photo\s*\/?\s*video|add photos|photos?\s+and\s+videos?|ảnh\s*\/?\s*video|ảnh\s+và\s+video/i.test(description)) {
          return locator;
        }
      }
    }
  }

  return null;
}

async function getVisibleComposerImageCount(page: Page, expectedCount: number): Promise<number> {
  const composer = await getComposerDialog(page);
  if (!composer) return 0;

  const countValidImages = async (root: Locator): Promise<number> => {
    // Facebook may render uploaded thumbnails as <img>, role=img, or CSS
    // background-image tiles. Count only visible, loaded image-like elements.
    return root.evaluate((container) => {
      const visible = (el: Element): boolean => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width >= 55 && rect.height >= 55 &&
          style.display !== "none" && style.visibility !== "hidden" &&
          Number(style.opacity || 1) > 0;
      };

      const candidates = Array.from(container.querySelectorAll(
        'img, [role="img"], [style*="background-image"]'
      ));

      const unique = new Set<Element>();
      for (const el of candidates) {
        if (!visible(el)) continue;
        if (el instanceof HTMLImageElement && el.naturalWidth <= 0) continue;
        const style = window.getComputedStyle(el);
        const hasBackground = style.backgroundImage && style.backgroundImage !== "none";
        if (el instanceof HTMLImageElement || el.getAttribute("role") === "img" || hasBackground) {
          unique.add(el);
        }
      }
      return unique.size;
    }).catch(() => 0);
  };

  // Full-page composer: use the Uploaded media heading as the anchor, never
  // count unrelated Page/feed/avatar images elsewhere in BODY.
  const uploadedHeading = composer.getByText("Uploaded media", { exact: true }).last();
  const uploadedHeadingVisible = await uploadedHeading.isVisible().catch(() => false);
  if (uploadedHeadingVisible) {
    let bestScopedCount = 0;

    for (let depth = 1; depth <= 12; depth++) {
      const section = uploadedHeading.locator(`xpath=${"..".repeat(depth)}`);
      if (!(await section.isVisible().catch(() => false))) continue;

      const count = await countValidImages(section);
      if (count > bestScopedCount && count <= 20) bestScopedCount = count;
      if (count >= expectedCount && count <= 20) return count;
    }

    // Fallback: Facebook sometimes stores uploaded files on the composer
    // file input while drawing thumbnails with non-img React components.
    // The heading confirms we are in the media stage; inspect image files only.
    const attachedCount = await composer.locator('input[type="file"]').evaluateAll((inputs) => {
      let maximum = 0;
      for (const node of inputs) {
        const input = node as HTMLInputElement;
        const files = Array.from(input.files || []);
        const imageFiles = files.filter(file =>
          file.type.startsWith("image/") || /\\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(file.name)
        );
        maximum = Math.max(maximum, imageFiles.length);
      }
      return maximum;
    }).catch(() => 0);

    return Math.max(bestScopedCount, attachedCount);
  }

  // Do not count all images in BODY if the Uploaded media grid cannot be
  // identified. Returning 0 is safer than falsely reporting 13/8.
  if (/facebook\.com\/post\/create/i.test(page.url())) return 0;

  return countValidImages(composer);
}

async function waitForComposerImages(
  page: Page,
  expectedCount: number,
  timeoutMs = 90_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let stableSamples = 0;
  let lastCount = -1;
  let readinessSamples = 0;

  while (Date.now() < deadline) {
    await dismissCustomerChatPopupRepeated(page, 2);

    const composer = await getComposerDialog(page);
    if (!composer) {
      await page.waitForTimeout(500);
      continue;
    }

    const count = await getVisibleComposerImageCount(page, expectedCount);
    if (count >= expectedCount) {
      stableSamples = count === lastCount ? stableSamples + 1 : 1;
      lastCount = count;

      if (stableSamples >= 3) {
        console.log(`✅ Đã xác nhận ${count}/${expectedCount} ảnh thumbnail trong composer (ổn định 3 lần).`);
        return;
      }
    } else {
      stableSamples = 0;
      lastCount = count;
    }

    /*
     * Facebook /post/create sometimes renders uploaded media through React
     * tiles that expose neither <img> nor role=img to Playwright. In that case,
     * use a strict UI-readiness fallback:
     *  - setFiles succeeded for exactly the expected number of images;
     *  - the Uploaded media section is visible;
     *  - the Preview pane is visible;
     *  - the actual Post button is visible and enabled.
     *
     * This matches the user's screenshot: the media tiles and Preview are
     * rendered and the blue Post button is active. Never rely on setFiles alone.
     */
    const uploadedHeading = composer.getByText("Uploaded media", { exact: true }).last();
    const uploadedVisible = await uploadedHeading.isVisible().catch(() => false);
    const previewVisible = await composer.getByText("Preview", { exact: true })
      .last().isVisible().catch(() => false);
    const postButton = await findPostButton(page);
    const postEnabled = !!postButton &&
      await postButton.isVisible().catch(() => false) &&
      await postButton.isEnabled().catch(() => false);

    const selectionMatches = composerSelectedImageCount === expectedCount;

    if (
      selectionMatches &&
      uploadedVisible &&
      previewVisible &&
      postEnabled
    ) {
      readinessSamples++;
      if (readinessSamples >= 3) {
        console.log(
          `✅ Facebook composer đã sẵn sàng: đã chọn ${composerSelectedImageCount}/${expectedCount} file, Uploaded media + Preview hiển thị, nút Post đang bật.`
        );
        return;
      }
    } else {
      readinessSamples = 0;
    }

    if (count > 0) {
      console.log(`⏳ Facebook đang xử lý ảnh: thumbnail ${count}/${expectedCount}; readiness ${readinessSamples}/3...`);
    } else if (selectionMatches && uploadedVisible) {
      console.log(`⏳ Đã chọn đủ ${expectedCount} file; đang chờ Facebook render Preview và bật Post...`);
    }

    await page.waitForTimeout(1_000);
  }

  const finalCount = await getVisibleComposerImageCount(page, expectedCount);
  const screenshotPath = path.join(DATA_DIR, `upload-preview-incomplete-${Date.now()}.png`);
  await page.screenshot({ path: screenshotPath, fullPage: false }).catch(() => {});

  throw new Error(
    `CHƯA XÁC NHẬN ĐỦ ẢNH: cần ${expectedCount}, thumbnail=${finalCount}, ` +
    `file chooser=${composerSelectedImageCount}, không thấy đủ điều kiện Uploaded media + Preview + Post enabled. ` +
    `Không bấm Post để tránh đăng thiếu ảnh. Debug: ${screenshotPath}`
  );
}

async function uploadImages(
  page: Page,
  imagePaths: string[]
): Promise<void> {
  if (imagePaths.length === 0) {
    throw new Error("Bài này không có ảnh.");
  }

  for (const imagePath of imagePaths) {
    if (!fs.existsSync(imagePath)) {
      throw new Error(`Không tìm thấy ảnh:\n${imagePath}`);
    }
  }

  await dismissCustomerChatPopupRepeated(page, 5);

  const composer = await getComposerDialog(page);
  if (!composer) {
    throw new Error("Không tìm thấy Create post composer trước khi upload ảnh.");
  }

  console.log(`🖼️ Chuẩn bị upload ${imagePaths.length} ảnh.`);
  composerSelectedImageCount = 0;

  // Record current inputs. Never blindly use the first global file input:
  // Facebook may have unrelated profile/photo inputs elsewhere on the Page.
  const allInputsBefore = page.locator('input[type="file"]');
  const beforeCount = await allInputsBefore.count().catch(() => 0);

  const mediaButton = await findPhotoVideoButton(page);
  if (!mediaButton) {
    // Only allow a pre-mounted input if it is inside the actual composer,
    // accepts images, and supports multiple files.
    const scoped = composer.locator('input[type="file"][accept*="image" i][multiple]');
    const scopedCount = await scoped.count().catch(() => 0);
    if (scopedCount !== 1) {
      throw new Error(
        `Không tìm thấy nút Photo/video và cũng không có đúng 1 image input multiple trong composer (tìm thấy ${scopedCount}). Dừng, không đăng bài.`
      );
    }

    await scoped.setInputFiles(imagePaths, { timeout: ACTION_TIMEOUT });
    const attached = await scoped.evaluate((el) => {
      return Array.from((el as HTMLInputElement).files || []).map((f) => f.name);
    }).catch(() => []);
    if (attached.length !== imagePaths.length) {
      throw new Error(`File input chỉ nhận ${attached.length}/${imagePaths.length} ảnh.`);
    }
    composerSelectedImageCount = attached.length;
  } else {
    // Open the actual media control first so the resulting chooser/input
    // belongs to the post composer, not another Page feature.
    const chooserPromise = page.waitForEvent("filechooser", {
      timeout: 8_000
    }).catch(() => null);

    await mediaButton.click({ timeout: ACTION_TIMEOUT });
    const chooser = await chooserPromise;

    if (chooser) {
      await chooser.setFiles(imagePaths);
      composerSelectedImageCount = imagePaths.length;
      console.log(`✅ Đã gửi ${imagePaths.length} ảnh qua file chooser của composer.`);
    } else {
      // Facebook sometimes mounts a hidden file input without emitting
      // filechooser. Prefer a newly-created image input after the media click.
      const deadline = Date.now() + 8_000;
      let candidate: Locator | null = null;

      while (Date.now() < deadline && !candidate) {
        // First choice: image input physically inside the composer.
        const scopedInputs = composer.locator('input[type="file"][accept*="image" i]');
        const scopedCount = await scopedInputs.count().catch(() => 0);

        for (let i = scopedCount - 1; i >= 0; i--) {
          const input = scopedInputs.nth(i);
          const multiple = await input.getAttribute("multiple").catch(() => null);
          if (multiple !== null || scopedCount === 1) {
            candidate = input;
            break;
          }
        }

        // Second choice: only an image input newly mounted after clicking
        // Photo/video. Never fall back to an old global Page file input.
        if (!candidate) {
          const inputs = page.locator('input[type="file"]');
          const count = await inputs.count().catch(() => 0);

          for (let i = count - 1; i >= beforeCount; i--) {
            const input = inputs.nth(i);
            const accept = (await input.getAttribute("accept").catch(() => "") ?? "").toLowerCase();
            if (accept.includes("image")) {
              candidate = input;
              break;
            }
          }
        }

        if (!candidate) await page.waitForTimeout(300);
      }

      if (!candidate) {
        const screenshotPath = path.join(DATA_DIR, `image-input-not-found-${Date.now()}.png`);
        await page.screenshot({ path: screenshotPath, fullPage: false }).catch(() => {});
        throw new Error(
          `Facebook không tạo image file input sau khi mở Photo/video. Đã dừng, không đăng bài. Debug: ${screenshotPath}`
        );
      }

      await candidate.setInputFiles(imagePaths, { timeout: ACTION_TIMEOUT });
      const attached = await candidate.evaluate((el) => {
        return Array.from((el as HTMLInputElement).files || []).map((f) => f.name);
      }).catch(() => []);

      if (attached.length !== imagePaths.length) {
        throw new Error(
          `Composer image input chỉ nhận ${attached.length}/${imagePaths.length} ảnh. Không tiếp tục đăng.`
        );
      }

      composerSelectedImageCount = attached.length;
      console.log(`✅ Đã gắn ${attached.length} file vào image input thuộc composer.`);
    }
  }

  // Crucial: setting input files is NOT proof that Facebook finished rendering
  // and attaching them. Wait for all visible thumbnails and require stability.
  await waitForComposerImages(page, imagePaths.length, 90_000);
}

async function clickNextAfterUpload(
  page: Page,
  expectedImageCount: number
): Promise<void> {
  // Facebook can inject the customer-chat suggestion immediately after media
  // thumbnails appear. Dismiss it BEFORE trying to click Next or continuing.
  await dismissCustomerChatPopupRepeated(page, 5);

  // Re-verify attachments before navigating to the next composer stage.
  await waitForComposerImages(page, expectedImageCount, 30_000);

  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    await dismissCustomerChatPopupRepeated(page, 2);
    const next = await findNextButton(page);
    if (next) {
      console.log("➡️ Đã xác nhận đủ ảnh. Click Next...");
      await next.click({ timeout: ACTION_TIMEOUT });
      await page.waitForTimeout(1_000);
      await waitForComposerImages(page, expectedImageCount, 30_000);
      console.log("✅ Đã qua bước Next và vẫn xác nhận đủ ảnh.");
      return;
    }
    await page.waitForTimeout(400);
  }

  // Some Page composer variants do not have a Next step. Proceed only if
  // the image previews remain visible and verified.
  await waitForComposerImages(page, expectedImageCount, 15_000);
  console.log("ℹ️ Giao diện composer không có Next; giữ nguyên bước hiện tại vì ảnh đã được xác nhận.");
}

/* ============================================================
   POST
============================================================ */

async function findPostButton(
  page: Page
): Promise<Locator | null> {
  const dialog = await getComposerDialog(page);

  if (!dialog) {
    return null;
  }

  /*
   * Facebook's current Page composer uses a blue "Post" button in
   * Post settings. Depending on the rollout/version, that control may
   * be rendered as a <button>, [role=button], or another clickable node.
   * Therefore do NOT rely on one CSS structure.
   */
  const candidates: Locator[] = [
    dialog.getByRole("button", { name: /^Post$/i }).last(),
    dialog.getByRole("button", { name: /^Đăng$/i }).last(),
    dialog.locator('[role="button"]').filter({ hasText: /^Post$/i }).last(),
    dialog.locator('[role="button"]').filter({ hasText: /^Đăng$/i }).last(),
    dialog.getByText(/^Post$/i).last(),
    dialog.getByText(/^Đăng$/i).last(),
    page.getByRole("button", { name: /^Post$/i }).last(),
    page.getByRole("button", { name: /^Đăng$/i }).last(),
    page.locator('[role="button"]').filter({ hasText: /^Post$/i }).last(),
    page.locator('[role="button"]').filter({ hasText: /^Đăng$/i }).last()
  ];

  for (const locator of candidates) {
    if (!(await locator.isVisible().catch(() => false))) {
      continue;
    }

    if (!(await locator.isEnabled().catch(() => true))) {
      continue;
    }

    const text = await locator.innerText().catch(() => "");
    const aria = await locator.getAttribute("aria-label").catch(() => null);

    if (/^\s*(Post|Đăng)\s*$/i.test(text) || /^\s*(Post|Đăng)\s*$/i.test(aria ?? "")) {
      return locator;
    }
  }

  return null;
}

class PostClickUncertainError extends Error {
  constructor(message: string) {
    super(
      `POST_CLICK_UNCERTAIN: ${message}`
    );
    this.name =
      "PostClickUncertainError";
  }
}

async function findNextButton(
  page: Page
): Promise<Locator | null> {
  const dialog =
    await getComposerDialog(page);

  if (!dialog) {
    return null;
  }

  const selectors = [
    '[aria-label="Next"]',
    '[aria-label="Tiếp"]',
    '[aria-label="Tiếp theo"]',
    'div[role="button"]:has-text("Next")',
    'div[role="button"]:has-text("Tiếp")',
    'button:has-text("Next")',
    'button:has-text("Tiếp")'
  ];

  for (const selector of selectors) {
    const locator =
      dialog
        .locator(selector)
        .last();

    if (
      await locator
        .isVisible()
        .catch(() => false) &&
      await locator
        .isEnabled()
        .catch(() => false)
    ) {
      return locator;
    }
  }

  return null;
}

/* ============================================================
   POST
   ============================================================ */

async function publishPost(
  page: Page,
  expectedImageCount: number
): Promise<void> {
  /*
   * IMPORTANT:
   * Customer-chat popup có thể xuất hiện CẢ TRƯỚC lẫn NGAY SAU khi click Post.
   *
   * Trước đây code chỉ xử lý popup trước click Post.
   * Vì vậy sau khi click Post, nếu Facebook bật:
   *   "Chat directly with customers" → "Not now"
   * thì popup phủ lên Post settings và vòng chờ publish không xử lý nó.
   *
   * FIX V9:
   *   1) Đóng popup trước khi click Post.
   *   2) Click Post đúng 1 lần.
   *   3) Trong suốt thời gian Facebook publish, liên tục kiểm tra và
   *      tự click "Not now" nếu customer-chat popup xuất hiện.
   *   4) Sau khi đóng popup, chờ Facebook tiếp tục "Posting".
   *   5) Chỉ kết luận thành công khi composer biến mất.
   *
   * KHÔNG click Post lần thứ hai sau khi click đầu tiên đã được nhận.
   */

  // ------------------------------------------------------------
  // 1. PRE-CLICK: ensure popup is gone and all media is still attached.
  // Never publish a text-only/partial post when images are expected.
  // ------------------------------------------------------------
  await dismissCustomerChatPopupRepeated(page, 5);
  await waitForComposerImages(page, expectedImageCount, 30_000);

  let button: Locator | null = null;
  const buttonDeadline = Date.now() + 20_000;

  while (Date.now() < buttonDeadline) {
    await dismissCustomerChatPopupRepeated(page, 2);

    button = await findPostButton(page);
    if (button) break;

    await page.waitForTimeout(500);
  }

  if (!button) {
    throw new Error(
      "Không tìm thấy nút Post/Đăng trong composer sau khi upload ảnh."
    );
  }

  // ------------------------------------------------------------
  // 2. CLICK POST — chỉ click đúng 1 lần.
  // ------------------------------------------------------------
  try {
    await dismissCustomerChatPopupRepeated(page, 5);

    // DOM có thể re-render sau khi đóng popup → lấy lại nút Post.
    const freshButton = await findPostButton(page);
    if (freshButton) {
      button = freshButton;
    }

    await waitForComposerImages(page, expectedImageCount, 30_000);
    // Reacquire after readiness checks because Facebook may re-render the footer.
    const finalPostButton = await findPostButton(page);
    if (!finalPostButton) {
      throw new Error("Composer đã sẵn sàng nhưng không tìm thấy nút Post/Đăng hiển thị và bật.");
    }
    button = finalPostButton;

    console.log(`🟦 Đã xác nhận composer sẵn sàng (${expectedImageCount} ảnh) và nút Post đang bật. Đang click đúng 1 lần...`);
    await button.scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(300);

    await button.click({
      timeout: ACTION_TIMEOUT,
      force: false
    });

    console.log("✅ Đã gửi click Post. Facebook đang xử lý...");
  } catch (error) {
    const reason =
      error instanceof Error ? error.message : String(error);

    throw new PostClickUncertainError(reason);
  }

  // ------------------------------------------------------------
  // 3. AFTER-CLICK:
  //    Popup "Chat directly with customers" có thể xuất hiện ngay
  //    sau click Post. Bắt buộc xử lý "Not now".
  //
  //    Không gọi findPostButton() / click Post lại ở giai đoạn này.
  // ------------------------------------------------------------
  const publishDeadline = Date.now() + 180_000;
  let postingDetected = false;
  let chatPopupHandled = false;

  while (Date.now() < publishDeadline) {
    /*
     * FIX QUAN TRỌNG:
     * Kiểm tra popup sau click Post ở MỖI vòng.
     *
     * Nếu popup xuất hiện:
     *   Chat directly with customers
     *       ↓
     *   Not now
     *
     * dismissCustomerChatPopupRepeated() sẽ click "Not now"
     * và chờ popup biến mất.
     */
    // Facebook may show either "Speak to people directly" or
    // "Speak with people directly"; also support the older chat wording.
    const chatPopupVisible = await isCustomerChatPopupVisible(page);

    if (chatPopupVisible) {
      console.log(
        '⚠️ Customer-chat popup xuất hiện SAU click Post → tự click "Not now"...'
      );

      await dismissCustomerChatPopupRepeated(page, 5);
      chatPopupHandled = true;

      console.log(
        '✅ Đã click "Not now". Tiếp tục chờ Facebook hoàn tất đăng bài.'
      );

      /*
       * Facebook thường re-render Post settings ngay sau khi popup
       * đóng. Cho nó một khoảng ngắn để ổn định trước khi kiểm tra
       * trạng thái Posting.
       */
      await page.waitForTimeout(1_000);
    }

    /*
     * Kiểm tra các dialog trực tiếp.
     * Không gọi getComposerDialog() ở đây vì hàm đó cũng có thể
     * thao tác với popup/re-render DOM trong lúc Facebook publish.
     */
    const dialogs = page.locator('[role="dialog"]');
    const count = await dialogs.count().catch(() => 0);

    let visibleDialogCount = 0;
    let postingNow = false;

    for (let i = count - 1; i >= 0; i--) {
      const dialog = dialogs.nth(i);

      if (!(await dialog.isVisible().catch(() => false))) {
        continue;
      }

      visibleDialogCount++;

      const text = await dialog.innerText().catch(() => "");

      if (/\bPosting\b|Đang đăng/i.test(text)) {
        postingNow = true;
        break;
      }
    }

    if (postingNow) {
      if (!postingDetected) {
        postingDetected = true;
        console.log(
          "⏳ Facebook đã nhận bài và đang Posting... tiếp tục chờ."
        );
      }

      await page.waitForTimeout(1_000);
      continue;
    }

    /*
     * Nếu popup vừa được xử lý và Facebook đang chuyển trạng thái,
     * không coi việc chưa thấy Posting ngay lập tức là lỗi.
     */
    if (chatPopupHandled) {
      chatPopupHandled = false;
      await page.waitForTimeout(1_000);
      continue;
    }

    /*
     * Nếu trước đó đã thấy Posting và bây giờ không còn composer/dialog
     * nữa → publish hoàn tất.
     */
    if (postingDetected && visibleDialogCount === 0) {
      console.log(
        "✅ Facebook đã hoàn tất Posting. Composer đã đóng."
      );
      return;
    }

    /*
     * Facebook có thể đóng composer rất nhanh trước khi chúng ta
     * kịp bắt được chữ Posting.
     */
    if (!postingDetected && visibleDialogCount === 0) {
      // A full-page composer has no [role=dialog]. A zero dialog count is
      // therefore not sufficient proof of completion while the chat popup
      // is still on screen.
      if (await isCustomerChatPopupVisible(page)) {
        console.log("⏳ Popup customer-chat vẫn đang hiển thị; tiếp tục xử lý, chưa kết luận đăng xong.");
        await dismissCustomerChatPopupRepeated(page, 5);
        chatPopupHandled = true;
        continue;
      }

      console.log("✅ Composer đã đóng sau khi click Post.");
      return;
    }

    /*
     * Facebook có thể có trạng thái loading trung gian không có chữ
     * "Posting". Tiếp tục chờ, tuyệt đối không click Post lần 2.
     */
    await page.waitForTimeout(1_000);
  }

  if (postingDetected) {
    throw new PostClickUncertainError(
      "Facebook đã nhận click Post và đã hiển thị Posting, nhưng sau 3 phút vẫn chưa xác nhận được bài đăng hoàn tất."
    );
  }

  throw new PostClickUncertainError(
    "Đã click Post nhưng sau 3 phút vẫn chưa xác nhận được composer đã đóng."
  );
}
/* ============================================================
   ONE PERSONAL POST
============================================================ */


/* ============================================================
   POST-COMPLETION POPUP: "Maybe later"
   ============================================================ */

async function dismissPostCompletionPopup(page: Page): Promise<void> {
  /*
   * Facebook đôi khi hiện popup sau khi bài đã đăng thành công:
   * "Done! 🎉 Try sharing your photos in a new way"
   * và nút "Maybe later".
   *
   * Đây là popup hậu xử lý, không phải lỗi đăng bài.
   */
  const deadline = Date.now() + 15_000;

  while (Date.now() < deadline) {
    const popupText = page.getByText(
      /Try sharing your photos in a new way/i
    ).last();

    if (!(await popupText.isVisible().catch(() => false))) {
      await page.waitForTimeout(400);
      continue;
    }

    console.log(
      '🎉 Facebook đã đăng xong → popup "Maybe later" xuất hiện.'
    );

    const maybeLater = page
      .getByRole("button", { name: /^Maybe later$/i })
      .last();

    if (await maybeLater.isVisible().catch(() => false)) {
      console.log('➡️ Click "Maybe later"...');

      await maybeLater.scrollIntoViewIfNeeded().catch(() => {});

      try {
        await maybeLater.click({
          timeout: ACTION_TIMEOUT,
          force: true
        });
      } catch {
        await maybeLater
          .evaluate((el) => (el as HTMLElement).click())
          .catch(() => {});
      }

      await page.waitForTimeout(1_000);

      const gone = !(await popupText
        .isVisible()
        .catch(() => false));

      if (gone) {
        console.log('✅ Đã đóng popup bằng "Maybe later".');
        return;
      }
    } else {
      /*
       * Facebook có thể render text trước button.
       * Thử locator theo text chính xác như fallback.
       */
      const fallback = page
        .getByText("Maybe later", { exact: true })
        .last();

      if (await fallback.isVisible().catch(() => false)) {
        console.log('➡️ Click "Maybe later" (fallback)...');

        await fallback.scrollIntoViewIfNeeded().catch(() => {});

        try {
          await fallback.click({
            timeout: ACTION_TIMEOUT,
            force: true
          });
        } catch {
          await fallback
            .evaluate((el) => (el as HTMLElement).click())
            .catch(() => {});
        }

        await page.waitForTimeout(1_000);

        if (!(await popupText
          .isVisible()
          .catch(() => false))) {
          console.log('✅ Đã đóng popup bằng "Maybe later".');
          return;
        }
      }
    }

    await page.waitForTimeout(500);
  }

  /*
   * Không biến một bài đăng thành công thành lỗi chỉ vì popup
   * hậu xử lý không xuất hiện/không đóng được.
   */
  console.log(
    'ℹ️ Không cần xử lý popup "Maybe later" hoặc popup đã tự biến mất.'
  );
}

async function postOne(
  page: Page,
  caption: Caption,
  images: string[],
  postNumber: number
): Promise<void> {
  console.log(
    "\n------------------------------------------"
  );

  console.log(
    `📝 Facebook Page — 1 bài trong lần chạy này`
  );

  console.log(
    `🖼️ ${images.length} ảnh`
  );

  images.forEach(
    (image, index) => {
      console.log(
        `   ${index + 1}. ${path.basename(image)}`
      );
    }
  );

  /*
   * Luôn mở Facebook Page thật.
   */
  await page.goto(
    "https://www.facebook.com/profile.php?id=61568152018103",
    {
      waitUntil:
        "domcontentloaded",
      timeout: 45_000
    }
  );

  await waitForFacebook(
    page
  );

  await page.waitForTimeout(
    2_500
  );

  /*
   * Xác nhận đang đứng đúng Facebook Page trước khi mở composer.
   * Nếu Facebook vẫn đang chuyển trang/re-render thì chờ thêm.
   */
  const targetPageId =
    "61568152018103";

  const pageDeadline =
    Date.now() + 15_000;

  while (Date.now() < pageDeadline) {
    if (
      page.url().includes(
        `id=${targetPageId}`
      )
    ) {
      break;
    }

    await page.waitForTimeout(500);
  }

  if (
    !page.url().includes(
      `id=${targetPageId}`
    )
  ) {
    throw new Error(
      "Facebook chưa ổn định ở đúng Page Đảo Bánh Quy."
    );
  }

  /*
   * Mở composer.
   */
  await dismissCustomerChatPopupRepeated(page);

  await openComposer(
    page
  );

  // Facebook may display this suggestion immediately after the Page
  // composer opens. Dismiss it before interacting with caption/media.
  await dismissCustomerChatPopupRepeated(page);

  /*
   * Caption.
   */
  await fillCaption(
    page,
    caption.fullCaption
  );

  /*
   * Đóng popup gợi ý trước khi click Photo/video.
   */
  await dismissComposerSuggestions(
    page
  );

  /*
   * Upload đủ 4 ảnh trong một lần.
   */
  await dismissCustomerChatPopupRepeated(page);

  await uploadImages(
    page,
    images
  );

  await clickNextAfterUpload(page, images.length);

  await dismissCustomerChatPopupRepeated(page);

  /*
   * TEST_MODE chỉ dùng khi cần kiểm tra UI.
   */
  if (TEST_MODE) {
    console.log(
      "\n🧪 TEST_MODE = true"
    );

    console.log(
      "⏸️ Đã chuẩn bị bài nhưng KHÔNG click Post."
    );

    await page.pause();

    return;
  }

  /*
   * Chỉ tới đây mới click Post.
   */
  await dismissCustomerChatPopupRepeated(page);

  await publishPost(
    page,
    images.length
  );

  /*
   * Facebook có thể hiện popup "Done! 🎉 Try sharing your photos
   * in a new way" ngay sau khi bài đăng hoàn tất.
   * Popup này phải được đóng bằng "Maybe later" trước khi kết thúc.
   *
   * Đây là bước hậu xử lý, KHÔNG click Post lại.
   */
  await dismissPostCompletionPopup(page);

  console.log(
    "✅ Đã click Post."
  );
}

/* ============================================================
   MAIN
============================================================ */

async function main(): Promise<void> {
  console.log(
    "\n=========================================="
  );

  console.log(`🔧 Version: ${FILE_VERSION}`);

  console.log(
    "       FACEBOOK FACEBOOK PAGE POSTER"
  );

  console.log(
    "==========================================\n"
  );

  const campaignName =
    getCurrentCampaignName();

  const campaign =
    loadCampaign(
      campaignName
    );

  console.log(
    `🎯 Campaign: ${campaign.name}`
  );

  const savedCaptions =
    readJson<SavedCaptions>(
      CAPTIONS_FILE
    );

  if (
    savedCaptions.campaign !==
    campaignName
  ) {
    throw new Error(
      `Campaign hiện tại là "${campaignName}" nhưng shared current.json đang thuộc campaign "${savedCaptions.campaign}". ` +
      "Hãy chạy ensure-shared-captions.ts để kiểm tra bộ caption chung."
    );
  }

  if (
    !Array.isArray(
      savedCaptions.captions
    ) ||
    savedCaptions.captions.length === 0
  ) {
    throw new Error(
      "captions.json không có caption."
    );
  }

  const captions =
    savedCaptions.captions;

  const imagesPerPost = campaign.imageCount ?? 8;

  const randomImages =
    campaign.randomImages ??
    true;

  const campaignImageFolder =
    resolveCampaignImageFolder(IMAGE_FOLDER, campaignName);

  console.log(
    `🖼️ Thư mục ảnh campaign: ${campaignImageFolder}`
  );

  const allImages =
    getImages(
      campaignImageFolder
    );

  if (
    allImages.length <
    imagesPerPost
  ) {
    throw new Error(
      `Không đủ ảnh: cần ${imagesPerPost}, có ${allImages.length}.`
    );
  }

  console.log(
    `🖼️ Tổng ảnh: ${allImages.length}`
  );

  console.log(
    `🖼️ Ảnh / bài: ${imagesPerPost}`
  );

  console.log(
    `🔀 Random ảnh: ${randomImages}`
  );

  const state =
    loadState(
      campaignName
    );

  /*
   * Chỉ mở browser một lần.
   * Mỗi lần chạy chỉ đăng một bài.
   */
  const context:
    BrowserContext =
    await chromium.launchPersistentContext(
      PROFILE_DIR,
      {
        headless: false,
        viewport: null,
        args: [
          "--start-maximized"
        ]
      }
    );

  try {
    const pages =
      context.pages();

    const page =
      pages.length > 0
        ? pages[0]
        : await context.newPage();

    /*
     * Check session.
     */
    await page.goto(
      "https://www.facebook.com/profile.php?id=61568152018103",
      {
        waitUntil:
          "domcontentloaded",
        timeout: 45_000
      }
    );

    await waitForFacebook(
      page
    );

    /*
     * Chờ Facebook ổn định đúng Page trước khi bắt đầu thao tác.
     */
    const targetPageId =
      "61568152018103";

    const pageDeadline =
      Date.now() + 15_000;

    while (Date.now() < pageDeadline) {
      if (
        page.url().includes(
          `id=${targetPageId}`
        )
      ) {
        break;
      }

      await page.waitForTimeout(500);
    }

    if (
      !page.url().includes(
        `id=${targetPageId}`
      )
    ) {
      throw new Error(
        "Facebook chưa ổn định ở đúng Page Đảo Bánh Quy."
      );
    }

    const loginDetected =
      await page
        .locator(
          'input[name="email"], input[name="pass"]'
        )
        .first()
        .isVisible()
        .catch(
          () => false
        );

    if (loginDetected) {
      console.log(
        "\n⚠️ Facebook chưa đăng nhập."
      );

      console.log(
        "👉 Đăng nhập bằng tay rồi chạy lại."
      );

      return;
    }

    console.log(
      "✅ Facebook session OK."
    );

    console.log(
      `📅 Hôm nay: ${new Date().toISOString().slice(0, 10)}`
    );
const captionIndex =
      state.nextCaptionIndex % captions.length;

    const caption = captions[captionIndex];

    const selectedImages = randomImages
      ? shuffle(allImages).slice(0, imagesPerPost)
      : allImages.slice(0, imagesPerPost);

    console.log(
      `\n✍️ Caption ${captionIndex + 1}/${captions.length}`
    );
    console.log(
      `🖼️ Facebook Page: chuẩn bị ${imagesPerPost} ảnh cho bài này.`
    );

    await postOne(
      page,
      caption,
      selectedImages,
      1
    );

    // Handoff the exact successful Facebook post's caption and images to the
    // independent Instagram/Threads publisher. This sidecar does not alter
    // Facebook posting behavior or its existing state.
    const socialHandoffFile = path.join(DATA_DIR, "social-current-post.json");
    const socialHandoff = {
      createdAt: new Date().toISOString(),
      campaign: campaignName,
      campaignName: campaign.name,
      imagesPerPost,
      posts: [{
        index: 1,
        captionIndex,
        caption,
        images: selectedImages
      }]
    };
    const socialHandoffTemp = `${socialHandoffFile}.tmp`;
    fs.writeFileSync(socialHandoffTemp, JSON.stringify(socialHandoff, null, 2), "utf8");
    fs.renameSync(socialHandoffTemp, socialHandoffFile);
    console.log("📦 Đã bàn giao đúng caption + ảnh của bài Facebook cho Instagram/Threads.");

    state.nextCaptionIndex =
      (captionIndex + 1) % captions.length;
writeJson(
      STATE_FILE,
      state
    );

    console.log(
      "🎉 Đăng bài Facebook Page thành công."
    );

    console.log(
      "\n=========================================="
    );

    console.log(
      "              HOÀN TẤT"
    );

    console.log(
      "=========================================="
    );

    console.log(
      `🎯 Campaign: ${campaign.name}`
    );
console.log(
      "==========================================\n"
    );
  } finally {
    await context.close();
  }
}

main().catch(
  (error) => {
    console.error(
      "\n❌ FATAL ERROR:\n"
    );

    console.error(
      error
    );

    process.exit(1);
  }
);