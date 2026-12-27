# Instagram + Threads publisher (isolated from Facebook)

This add-on reads `fbpost/data/daily-batch.json` created by the existing Facebook preparation step. It does **not** modify the Facebook posting scripts, selectors, group list, delays, browser profile, or Facebook state.

## Posting behavior

- One Instagram carousel and one Threads carousel per daily batch, using the first prepared batch item's caption and images. It deliberately does not repeat the same post 25 times for the 25 Facebook Groups.
- The same `fullCaption` and image set are used for Facebook, Instagram and Threads. Instagram captions are validated against its 2,200-character limit. Threads carousel text is validated against 500 characters; the publisher refuses to silently truncate or rewrite the Facebook caption. If a source caption exceeds 500 characters, Instagram can still publish while Threads is marked failed for a safe retry after the source caption is shortened.
- Threads topic is configured per campaign in `fbpost/config/social-config.json` (`topicTag`). For the `tet` campaign it is set to `Quà Tết 2027`.
- The Threads API publishes a normal post with `topic_tag`; when the topic corresponds to a Threads Community, the post is categorized under that community. The API does not expose a reliable general-purpose community directory/search endpoint for dynamically discovering five communities, so this add-on does not pretend to search/join arbitrary communities.
- A separate tracker (`fbpost/data/social-posting-state.json`) prevents duplicate publishing. If Instagram succeeds and Threads fails, rerunning retries Threads only.
- Local images are uploaded to Cloudinary only when the image content hash is not already in the shared local cache.
- The shared cache is stored outside this project at `..\cloudinary-cache.csv`, which resolves to `C:\Users\ADMIN\OneDrive\Desktop\autopost\cloudinary-cache.csv` when this project folder is directly inside `Desktop\autopost`. The CSV is created automatically on first upload.
- Other local projects (including Đảo Bánh Quy) can use the same CSV and cache module pattern. No Google Drive lookup is performed. The cache key is SHA-256 of the image bytes, so renamed copies of the same image reuse the same public URL; edited images upload as new entries.
- If this project is stored elsewhere, set `SHARED_MEDIA_CACHE_PATH` in `.env` to the one shared CSV path. All projects must point to the same file to share links. A short-lived lock prevents two local projects from uploading the same image simultaneously.
- This is a local-machine cache; it is not shared automatically with GitHub Actions or another computer.

## Setup

1. Copy `.env.example` to `.env` in the project root.
2. Create/configure a Meta app with Instagram API publishing and Threads API use cases. Authorize the intended Instagram Professional account and Threads profile.
3. Fill `INSTAGRAM_USER_ID`, `INSTAGRAM_ACCESS_TOKEN`, and `THREADS_ACCESS_TOKEN`. Keep tokens private; do not commit `.env`.
4. Create a Cloudinary account and fill `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET`.
5. Confirm the campaign's Threads `topicTag` is exactly the community/topic name as displayed in Threads. Remove or change it if the account cannot publish to that topic.
6. Run `fbpost\run-social-post.bat` to test the current prepared batch, or use `fbpost\run-daily-all.bat` for the daily sequence.

## Meta app permissions

This implementation uses the Facebook Login route through `graph.facebook.com`. The Instagram Professional account must be connected to the Facebook Page, and the authorized token needs the current Instagram publishing permissions for Facebook Login (typically `instagram_basic`, `instagram_content_publish`, plus the required Page permissions such as `pages_show_list` and `pages_read_engagement`). If you choose Instagram Login instead, the endpoint host and permission set must be changed to match that flow.

For Threads, request `threads_basic` and `threads_content_publish`. The exact review/authorization requirements depend on the app setup and account type; follow Meta's current developer dashboard and docs.

## API version

`META_GRAPH_VERSION` is configurable. Confirm the currently supported Graph API version in the Meta developer dashboard before production use; do not blindly upgrade it. Threads uses `THREADS_API_BASE` separately.

## Notes

- Instagram carousel supports 2–10 media items; Threads carousel supports up to 20. The prepared 8-image batch fits both.
- If a batch has fewer than 2 images, the publisher stops with a clear error rather than silently changing the post format.
- Facebook workflow remains the source of the daily batch. Social publisher failures do not alter Facebook state.

## Kiểm tra token trước khi đăng (không đăng bài)

Sau khi điền `INSTAGRAM_USER_ID`, `INSTAGRAM_ACCESS_TOKEN` và `THREADS_ACCESS_TOKEN` trong `.env`, chạy:

```bat
fbpost\test-social-credentials.bat
```

Lệnh này chỉ gọi API đọc thông tin tài khoản:
- Instagram Unified Login: `GET https://graph.facebook.com/{META_GRAPH_VERSION}/{INSTAGRAM_USER_ID}?fields=id,username` với System User access token.
- Threads: `GET https://graph.threads.net/v1.0/me?fields=id,username` với Threads access token.

Lệnh kiểm tra KHÔNG tạo media container, KHÔNG đăng bài và KHÔNG chạy Facebook Playwright. Chỉ khi cả hai tài khoản trả về đúng ID/username mới chạy `fbpost\run-social-post.bat` để đăng nội dung trong `daily-batch.json`.

## Đăng nhập Instagram và Threads riêng trước khi đăng bài (Playwright)

Hai nền tảng dùng hai persistent browser profile tách biệt, không dùng chung với Facebook:

- Instagram: `fbpost/.browser-profile-instagram/`
- Threads: `fbpost/.browser-profile-threads/`

Chạy đăng nhập một lần riêng cho từng nền tảng:

1. Chạy `fbpost/login-instagram.bat`, đăng nhập/xác minh trong cửa sổ browser, quay lại terminal nhấn ENTER. Chỉ khi kiểm tra được phiên đăng nhập, chương trình mới tạo `profile-status.json` và `storage-state.json`.
2. Chạy `fbpost/login-threads.bat`, làm tương tự cho Threads.
3. Sau khi cả hai profile được lưu, chạy `fbpost/run-social-post.bat` để đăng bài. Publisher chỉ mở profile đã lưu; không tự khởi chạy quy trình đăng nhập.

Nếu Meta/Google yêu cầu xác minh lại, chạy lại file login tương ứng. Không xóa các thư mục profile hoặc file state.
