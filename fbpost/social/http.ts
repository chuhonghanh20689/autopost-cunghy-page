export async function graphPost(
  url: string,
  fields: Record<string, string | number | boolean>,
): Promise<Record<string, unknown>> {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) body.set(key, String(value));
  const response = await fetch(url, { method: "POST", body });
  const json = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok || json.error) {
    const error = json.error as {
      message?: string; type?: string; code?: number; error_subcode?: number;
      error_user_title?: string; error_user_msg?: string; fbtrace_id?: string;
    } | undefined;
    const details = error
      ? [
          error.message,
          error.type ? `type=${error.type}` : "",
          error.code !== undefined ? `code=${error.code}` : "",
          error.error_subcode !== undefined ? `subcode=${error.error_subcode}` : "",
          error.error_user_title ? `title=${error.error_user_title}` : "",
          error.error_user_msg ? `user_msg=${error.error_user_msg}` : "",
          error.fbtrace_id ? `fbtrace_id=${error.fbtrace_id}` : "",
        ].filter(Boolean).join(" | ")
      : JSON.stringify(json);
    throw new Error(`Meta API ${response.status}: ${details || JSON.stringify(json)}`);
  }
  return json;
}

export async function graphGet(url: string): Promise<Record<string, unknown>> {
  const response = await fetch(url);
  const json = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok || json.error) {
    const error = json.error as { message?: string } | undefined;
    throw new Error(`Meta API ${response.status}: ${error?.message || JSON.stringify(json)}`);
  }
  return json;
}

export async function waitForContainer(
  urlForId: (id: string) => string,
  id: string,
  token: string,
  platform: string,
): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const url = new URL(urlForId(id));
    // Instagram and Threads expose different media-container status fields.
    // Instagram uses status_code; Threads uses status + error_message.
    const fields = platform.toLowerCase() === "threads"
      ? "id,status,error_message"
      : "id,status_code,status";
    url.searchParams.set("fields", fields);
    url.searchParams.set("access_token", token);
    const result = await graphGet(url.toString());
    const status = String(result.status_code ?? result.status ?? "").toUpperCase();
    if (["FINISHED", "PUBLISHED"].includes(status)) return;
    if (["ERROR", "EXPIRED"].includes(status)) {
      throw new Error(`${platform} container ${status}: ${String(result.error_message ?? "Không rõ nguyên nhân")}`);
    }
    await new Promise(resolve => setTimeout(resolve, 4000));
  }
  throw new Error(`${platform} xử lý media quá thời gian chờ.`);
}


/** GET a Graph API object with the access token kept out of logs. */
export async function graphGetWithToken(
  url: string,
  token: string,
): Promise<Record<string, unknown>> {
  const requestUrl = new URL(url);
  requestUrl.searchParams.set("access_token", token);
  return graphGet(requestUrl.toString());
}
