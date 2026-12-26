import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

/**
 * Shared cache for every local project under Desktop\\autopost.
 * Override with SHARED_MEDIA_CACHE_PATH when projects live elsewhere.
 */
const DEFAULT_SHARED_CACHE = path.resolve(__dirname, "../../../cloudinary-cache.csv");
const CACHE_FILE = process.env.SHARED_MEDIA_CACHE_PATH?.trim()
  ? path.resolve(process.env.SHARED_MEDIA_CACHE_PATH.trim())
  : DEFAULT_SHARED_CACHE;
const LOCK_DIR = `${CACHE_FILE}.lock`;
const HEADER = "sha256,cloudinary_url,public_id,uploaded_at,status";

type CacheRow = {
  sha256: string;
  cloudinary_url: string;
  public_id: string;
  uploaded_at: string;
  status: string;
};

function csvEscape(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function parseCsvLine(line: string): string[] {
  const values: string[] = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (char === "," && !quoted) {
      values.push(value); value = "";
    } else value += char;
  }
  values.push(value);
  return values;
}

function ensureCache(): void {
  fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
  if (!fs.existsSync(CACHE_FILE)) {
    fs.writeFileSync(CACHE_FILE, `${HEADER}\n`, { encoding: "utf8", flag: "wx" });
  }
}

function readRows(): CacheRow[] {
  ensureCache();
  const lines = fs.readFileSync(CACHE_FILE, "utf8").split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [];
  return lines.slice(1).map(parseCsvLine).filter(row => row.length >= 5).map(row => ({
    sha256: row[0], cloudinary_url: row[1], public_id: row[2], uploaded_at: row[3], status: row[4],
  }));
}

function writeRows(rows: CacheRow[]): void {
  ensureCache();
  const content = [HEADER, ...rows.map(row => [row.sha256, row.cloudinary_url, row.public_id, row.uploaded_at, row.status].map(csvEscape).join(","))].join("\n") + "\n";
  const temp = `${CACHE_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, content, "utf8");
  fs.renameSync(temp, CACHE_FILE);
}

async function withLock<T>(work: () => Promise<T>): Promise<T> {
  ensureCache();
  const started = Date.now();
  while (true) {
    try {
      fs.mkdirSync(LOCK_DIR);
      fs.writeFileSync(path.join(LOCK_DIR, "owner.json"), JSON.stringify({ pid: process.pid, createdAt: Date.now() }));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        const stat = fs.statSync(LOCK_DIR);
        if (Date.now() - stat.mtimeMs > 5 * 60 * 1000) {
          fs.rmSync(LOCK_DIR, { recursive: true, force: true });
          continue;
        }
      } catch { continue; }
      if (Date.now() - started > 90 * 1000) throw new Error(`Đang có tiến trình khác cập nhật cache ảnh quá lâu: ${CACHE_FILE}`);
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
  try { return await work(); }
  finally { fs.rmSync(LOCK_DIR, { recursive: true, force: true }); }
}

export function sharedMediaCachePath(): string { return CACHE_FILE; }

export async function getOrUploadPublicImage(
  filePath: string,
  upload: (filePath: string) => Promise<{ secureUrl: string; publicId: string }>,
): Promise<string> {
  if (!fs.existsSync(filePath)) throw new Error(`Không tìm thấy ảnh: ${filePath}`);
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");

  return withLock(async () => {
    const rows = readRows();
    const existing = rows.find(row => row.sha256 === sha256 && row.status === "READY" && /^https:\/\//i.test(row.cloudinary_url));
    if (existing) {
      console.log(`♻️ Dùng link Cloudinary trong cache chung: ${path.basename(filePath)}`);
      return existing.cloudinary_url;
    }

    console.log(`☁️ Upload ảnh mới lên Cloudinary: ${path.basename(filePath)}`);
    const uploaded = await upload(filePath);
    const next: CacheRow = {
      sha256,
      cloudinary_url: uploaded.secureUrl,
      public_id: uploaded.publicId,
      uploaded_at: new Date().toISOString(),
      status: "READY",
    };
    const withoutOld = rows.filter(row => row.sha256 !== sha256);
    writeRows([...withoutOld, next]);
    return uploaded.secureUrl;
  });
}
