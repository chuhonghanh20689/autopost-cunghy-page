import "dotenv/config";
import { env, graphVersion, threadsApiBase } from "./social/config";

async function getJson(url: string, token: string, platform: string): Promise<Record<string, unknown>> {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok || data.error) {
    const error = data.error as { message?: string; code?: number; type?: string } | undefined;
    throw new Error(`${platform} API ${response.status}${error?.code ? ` (code ${error.code})` : ""}: ${error?.message || JSON.stringify(data)}`);
  }
  return data;
}

async function main(): Promise<void> {
  console.log("\n=== KIỂM TRA CREDENTIALS INSTAGRAM + THREADS ===\n");

  const igId = env("INSTAGRAM_USER_ID");
  const igToken = env("INSTAGRAM_ACCESS_TOKEN");
  const igUrl = `https://graph.facebook.com/${graphVersion()}/${encodeURIComponent(igId)}?fields=id,username`;
  const ig = await getJson(igUrl, igToken, "Instagram");
  if (String(ig.id) !== igId) throw new Error("Instagram trả về ID không khớp INSTAGRAM_USER_ID trong .env.");
  console.log(`✅ Instagram OK: @${String(ig.username || "(không trả username)")} | ID ${ig.id}`);

  const threadsToken = env("THREADS_ACCESS_TOKEN");
  const threadsUrl = `${threadsApiBase()}/me?fields=id,username`;
  const threads = await getJson(threadsUrl, threadsToken, "Threads");
  if (!threads.id || !threads.username) throw new Error("Threads API không trả về đủ id/username.");
  console.log(`✅ Threads OK: @${String(threads.username)} | ID ${String(threads.id)}`);
  console.log("\nHOÀN TẤT: Token và quyền đọc thông tin tài khoản của cả hai nền tảng hoạt động.");
  console.log("Lưu ý: đây chỉ là kiểm tra credentials, KHÔNG tạo container và KHÔNG đăng bài.");
}

main().catch(error => {
  console.error("\n❌ KIỂM TRA CREDENTIALS THẤT BẠI:");
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
