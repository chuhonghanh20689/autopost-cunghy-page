import path from "node:path";
import dotenv from "dotenv";

// Always load the .env beside package.json, independent of the caller's cwd.
export const PROJECT_ROOT = path.resolve(__dirname, "..");
export const ENV_FILE = path.join(PROJECT_ROOT, ".env");
const envResult = dotenv.config({ path: ENV_FILE, override: false });
if (envResult.error && !process.env.SHARED_CAPTIONS_DIR?.trim()) {
  console.warn(`[SHARED CAPTIONS] Không đọc được .env tại ${ENV_FILE}; dùng đường dẫn mặc định.`);
}

// One source of truth shared by all autopost projects.
export const SHARED_CAPTIONS_DIR = process.env.SHARED_CAPTIONS_DIR?.trim()
  ? path.resolve(PROJECT_ROOT, process.env.SHARED_CAPTIONS_DIR.trim())
  : path.resolve(PROJECT_ROOT, "..", "captions");
export const SHARED_CURRENT_CAPTIONS_FILE = path.join(SHARED_CAPTIONS_DIR, "current.json");
