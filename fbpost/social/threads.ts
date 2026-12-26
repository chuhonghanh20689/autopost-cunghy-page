import { env, threadsApiBase } from "./config";
import { graphGetWithToken, graphPost, waitForContainer } from "./http";

/**
 * Keep the business footer (Vietnamese hashtags, phone/Zalo and addresses)
 * intact. Only shorten the Vietnamese body to fit Threads' 500-code-point cap.
 */
export function fitThreadsCaption(caption: string, maxLength = 500): string {
  const normalized = caption.trim();
  const chars = Array.from(normalized);
  if (chars.length <= maxLength) return normalized;

  // Our social caption format is body, then hashtag/contact footer. The last
  // two blocks are preserved verbatim so contact details are never clipped.
  const blocks = normalized.split(/\n\s*\n/u);
  const footerBlocks: string[] = [];
  while (blocks.length > 1) {
    const candidate = blocks[blocks.length - 1];
    if (/^#/.test(candidate) || /(?:\+?\d[\d\s().-]{6,}|\b(?:Zalo|ADD\d*|Địa chỉ|Hotline|Điện thoại)\s*[:：])/iu.test(candidate)) {
      footerBlocks.unshift(blocks.pop()!);
    } else break;
  }
  const footer = footerBlocks.join("\n\n");
  const footerLength = Array.from(footer).length;
  const separatorLength = footer ? 2 : 0;
  const bodyBudget = maxLength - footerLength - separatorLength - 1; // ellipsis
  if (bodyBudget < 80) {
    throw new Error(`Phần hashtag/địa chỉ/số điện thoại dài ${footerLength} ký tự, không đủ chỗ trong giới hạn ${maxLength} ký tự của Threads. Không tự cắt thông tin liên hệ.`);
  }

  const body = blocks.join("\n\n").trim();
  const bodyChars = Array.from(body);
  const head = bodyChars.slice(0, bodyBudget).join("");
  const sentenceBreaks = [...head.matchAll(/[.!?…](?=\s|$)/gu)];
  const sentenceEnd = sentenceBreaks.length ? sentenceBreaks[sentenceBreaks.length - 1].index! + 1 : -1;
  let cutAt = sentenceEnd >= Math.min(100, Math.floor(bodyBudget * 0.55)) ? sentenceEnd : -1;
  if (cutAt < 0) {
    const lastSpace = head.lastIndexOf(" ");
    cutAt = lastSpace >= Math.floor(bodyBudget * 0.65) ? lastSpace : bodyBudget;
  }
  const shortenedBody = `${bodyChars.slice(0, cutAt).join("").trimEnd()}…`;
  return [shortenedBody, footer].filter(Boolean).join("\n\n");
}

export async function publishThreadsCarousel(
  imageUrls: string[],
  caption: string,
): Promise<string> {
  if (imageUrls.length < 2 || imageUrls.length > 20) {
    throw new Error(`Threads carousel cần 2–20 ảnh; batch hiện có ${imageUrls.length} ảnh.`);
  }
  const threadsCaption = fitThreadsCaption(caption);
  const textLength = Array.from(threadsCaption).length;
  if (threadsCaption !== caption.trim()) {
    console.log(`ℹ️ Threads dùng caption riêng: ${Array.from(caption.trim()).length} → ${textLength} ký tự; caption Facebook không thay đổi.`);
  }
  const token = env("THREADS_ACCESS_TOKEN");
  const base = threadsApiBase();
  const childIds: string[] = [];

  for (const imageUrl of imageUrls) {
    const child = await graphPost(`${base}/me/threads`, {
      media_type: "IMAGE",
      image_url: imageUrl,
      is_carousel_item: true,
      access_token: token,
    });
    if (!child.id) throw new Error("Threads không trả về ID ảnh carousel.");
    const childId = String(child.id);

    // Threads may return the child container ID before image processing ends.
    // Wait for FINISHED before using it in the parent carousel, otherwise
    // Meta can reject the children as invalid, missing, or expired.
    await waitForContainer(id => `${base}/${id}`, childId, token, "Threads");
    childIds.push(childId);
  }

  const fields: Record<string, string> = {
    media_type: "CAROUSEL",
    children: childIds.join(","),
    text: threadsCaption,
    access_token: token,
  };
  // Do not force topic_tag through the API; publish the carousel normally.

  const container = await graphPost(`${base}/me/threads`, fields);
  if (!container.id) throw new Error("Threads không trả về ID carousel container.");
  const containerId = String(container.id);

  await waitForContainer(id => `${base}/${id}`, containerId, token, "Threads");
  const published = await graphPost(`${base}/me/threads_publish`, {
    creation_id: containerId,
    access_token: token,
  });
  if (!published.id) throw new Error("Threads không trả về ID bài đã đăng.");
  return String(published.id);
}


/** Best-effort lookup after publish. A lookup failure must never trigger a duplicate retry. */
export async function getThreadsPostPermalink(postId: string): Promise<string | undefined> {
  const token = env("THREADS_ACCESS_TOKEN");
  const data = await graphGetWithToken(`${threadsApiBase()}/${encodeURIComponent(postId)}?fields=id,permalink,timestamp,username,text`, token);
  return typeof data.permalink === "string" && data.permalink ? data.permalink : undefined;
}
