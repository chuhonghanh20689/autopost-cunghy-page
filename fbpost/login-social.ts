import { chromium, BrowserContext, Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

type Platform = 'instagram' | 'threads';
const platform = (process.argv[2] || '').toLowerCase() as Platform;
if (platform !== 'instagram' && platform !== 'threads') {
  throw new Error('Cách dùng: npx tsx fbpost/login-social.ts instagram|threads');
}

const root = path.resolve(__dirname);
const profileDir = path.join(root, `.browser-profile-${platform}`);
const statusFile = path.join(profileDir, 'profile-status.json');
const stateFile = path.join(profileDir, 'storage-state.json');
const homeUrl = platform === 'instagram' ? 'https://www.instagram.com/' : 'https://www.threads.com/';

function waitForEnter(message: string): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(message, () => { rl.close(); resolve(); }));
}

async function looksLoggedOut(page: Page): Promise<boolean> {
  const url = page.url().toLowerCase();
  if (/accounts\/login|\/login|challenge\/|checkpoint|recaptcha|auth_platform|accounts\.google\.com/.test(url)) return true;
  if (platform === 'instagram') {
    return await page.locator('input[name="username"], input[name="password"]').first().isVisible().catch(() => false);
  }
  const loginPrompt = page.getByText(/Log in with Instagram|Đăng nhập bằng Instagram|Log in|Đăng nhập/i).first();
  const composer = page.locator('[contenteditable="true"], a[href*="/compose"], button[aria-label*="New thread"]').first();
  return (await loginPrompt.isVisible().catch(() => false)) && !(await composer.isVisible().catch(() => false));
}

async function main() {
  fs.mkdirSync(profileDir, { recursive: true });
  console.log(`\n=== LOGIN RIÊNG: ${platform.toUpperCase()} ===`);
  console.log(`Profile sẽ lưu tại: ${profileDir}`);
  const context: BrowserContext = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    viewport: null,
    args: ['--disable-notifications'],
  });
  try {
    const page = context.pages()[0] || await context.newPage();
    page.setDefaultTimeout(30000);
    await page.goto(homeUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    console.log('\nCửa sổ browser đã mở. Hãy tự đăng nhập và hoàn tất Google/OTP/CAPTCHA nếu được yêu cầu.');
    console.log('Khi đã vào được trang chủ tài khoản, quay lại terminal và nhấn ENTER.');
    await waitForEnter('\nĐã đăng nhập xong? Nhấn ENTER để kiểm tra và lưu profile... ');
    await page.goto(homeUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(2500);
    if (await looksLoggedOut(page)) {
      throw new Error(`Chưa xác nhận được phiên ${platform} đã đăng nhập. Profile chưa được đánh dấu hợp lệ. Giữ browser mở để kiểm tra lại.`);
    }
    await context.storageState({ path: stateFile });
    const stats = fs.statSync(stateFile);
    if (stats.size < 100) throw new Error('Storage state quá nhỏ; không xác nhận được dữ liệu phiên đăng nhập.');
    fs.writeFileSync(statusFile, JSON.stringify({
      platform,
      loggedIn: true,
      savedAt: new Date().toISOString(),
      profileDirectory: profileDir,
      storageStateFile: stateFile,
      storageStateBytes: stats.size,
    }, null, 2), 'utf8');
    console.log(`\n✅ ${platform} đã đăng nhập và lưu profile riêng thành công.`);
    console.log(`   Profile: ${profileDir}`);
    console.log(`   Storage: ${stateFile} (${stats.size} bytes)`);
    console.log(`   Status:  ${statusFile}`);
  } catch (error) {
    console.error(`\n❌ Login ${platform} chưa hoàn tất:`, error instanceof Error ? error.message : error);
    console.log('Browser sẽ được giữ mở 2 phút để b kiểm tra màn hình.');
    await new Promise(resolve => setTimeout(resolve, 120000));
    process.exitCode = 1;
  } finally {
    await context.close().catch(() => undefined);
  }
}

main().catch(error => { console.error(error); process.exit(1); });
