import fs from "node:fs";
import path from "node:path";

const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".bmp"]);

/**
 * IMAGE_FOLDER is the stable root (Google Drive\Ảnh icing tổng hợp\automate).
 * Campaign image folders live directly under that root and are resolved
 * case-insensitively from the shared calendar campaign id.
 * If the root itself contains images (legacy layout), it remains supported.
 */
export function resolveCampaignImageFolder(imageRoot: string, campaign: string): string {
  if (!fs.existsSync(imageRoot)) {
    throw new Error(`Không tìm thấy thư mục ảnh gốc: ${imageRoot}`);
  }

  const entries = fs.readdirSync(imageRoot, { withFileTypes: true });
  const campaignFolder = entries.find(
    entry => entry.isDirectory() && entry.name.toLocaleLowerCase() === campaign.toLocaleLowerCase()
  );

  if (campaignFolder) {
    return path.join(imageRoot, campaignFolder.name);
  }

  const rootHasImages = entries.some(
    entry => entry.isFile() && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
  );
  if (rootHasImages) return imageRoot;

  throw new Error(
    `Không tìm thấy thư mục ảnh cho campaign "${campaign}" bên trong:\n${imageRoot}\n` +
    `Tên thư mục cần khớp campaign (không phân biệt chữ hoa/thường), ví dụ: Valentine, Tet, 8-3.`
  );
}
