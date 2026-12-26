import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { env } from "./config";
import { getOrUploadPublicImage } from "./media-cache";

/** Upload a local image only when its content hash is not already in the shared cache. */
export async function uploadImageToCloudinary(filePath: string): Promise<string> {
  if (!fs.existsSync(filePath)) throw new Error(`Không tìm thấy ảnh: ${filePath}`);

  return getOrUploadPublicImage(filePath, async (localPath) => {
    const cloudName = env("CLOUDINARY_CLOUD_NAME");
    const apiKey = env("CLOUDINARY_API_KEY");
    const apiSecret = env("CLOUDINARY_API_SECRET");
    const folder = process.env.CLOUDINARY_FOLDER?.trim() || "social-shared";
    const timestamp = Math.floor(Date.now() / 1000);
    const paramsToSign = `folder=${folder}&timestamp=${timestamp}`;
    const signature = crypto.createHash("sha1").update(paramsToSign + apiSecret).digest("hex");
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(fs.readFileSync(localPath))]), path.basename(localPath));
    form.set("api_key", apiKey);
    form.set("timestamp", String(timestamp));
    form.set("folder", folder);
    form.set("signature", signature);
    const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`, {
      method: "POST",
      body: form,
    });
    const result = await response.json() as { secure_url?: string; public_id?: string; error?: { message?: string } };
    if (!response.ok || !result.secure_url || !result.public_id) {
      throw new Error(`Cloudinary upload lỗi ${response.status}: ${result.error?.message || "Không nhận được secure_url/public_id"}`);
    }
    return { secureUrl: result.secure_url, publicId: result.public_id };
  });
}
