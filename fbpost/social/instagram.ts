import { env, graphVersion } from "./config";
import { graphGetWithToken, graphPost, waitForContainer } from "./http";

const graph = () => `https://graph.facebook.com/${graphVersion()}`;

export async function publishInstagramCarousel(imageUrls: string[], caption: string): Promise<string> {
  if (imageUrls.length < 2 || imageUrls.length > 10) {
    throw new Error(`Instagram carousel cần 2–10 ảnh; batch hiện có ${imageUrls.length} ảnh.`);
  }
  if (caption.length > 2200) throw new Error(`Caption Instagram dài ${caption.length} ký tự; giới hạn là 2.200.`);
  const userId = env("INSTAGRAM_USER_ID");
  const token = env("INSTAGRAM_ACCESS_TOKEN");
  const childIds: string[] = [];

  for (const imageUrl of imageUrls) {
    const child = await graphPost(`${graph()}/${userId}/media`, {
      image_url: imageUrl,
      is_carousel_item: true,
      access_token: token,
    });
    if (!child.id) throw new Error("Instagram không trả về ID ảnh carousel.");
    childIds.push(String(child.id));
  }

  const container = await graphPost(`${graph()}/${userId}/media`, {
    media_type: "CAROUSEL",
    children: childIds.join(","),
    caption,
    access_token: token,
  });
  if (!container.id) throw new Error("Instagram không trả về ID carousel container.");
  const containerId = String(container.id);

  await waitForContainer(id => `${graph()}/${id}`, containerId, token, "Instagram");
  const published = await graphPost(`${graph()}/${userId}/media_publish`, {
    creation_id: containerId,
    access_token: token,
  });
  if (!published.id) throw new Error("Instagram không trả về ID bài đã đăng.");
  return String(published.id);
}


/** Best-effort lookup after publish. A lookup failure must never turn a live post into a retry. */
export async function getInstagramPostPermalink(postId: string): Promise<string | undefined> {
  const token = env("INSTAGRAM_ACCESS_TOKEN");
  const data = await graphGetWithToken(`${graph()}/${encodeURIComponent(postId)}?fields=id,permalink,timestamp,media_type`, token);
  return typeof data.permalink === "string" && data.permalink ? data.permalink : undefined;
}
