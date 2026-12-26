import fs from "node:fs";
import path from "node:path";

export type SocialCampaignConfig = {
  enabled?: boolean;
  instagram?: { enabled?: boolean; captionSuffix?: string };
  threads?: { enabled?: boolean; topicTag?: string; captionSuffix?: string };
};

const ROOT = path.resolve(__dirname, "..");
const CONFIG_FILE = path.join(ROOT, "config", "social-config.json");

export function loadSocialConfig(campaign: string): SocialCampaignConfig {
  if (!fs.existsSync(CONFIG_FILE)) return {};
  const all = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")) as {
    defaults?: SocialCampaignConfig;
    campaigns?: Record<string, SocialCampaignConfig>;
  };
  return {
    ...(all.defaults ?? {}),
    ...(all.campaigns?.[campaign] ?? {}),
    instagram: {
      ...(all.defaults?.instagram ?? {}),
      ...(all.campaigns?.[campaign]?.instagram ?? {}),
    },
    threads: {
      ...(all.defaults?.threads ?? {}),
      ...(all.campaigns?.[campaign]?.threads ?? {}),
    },
  };
}

export function env(name: string, required = true): string {
  const value = process.env[name]?.trim();
  if (!value && required) throw new Error(`Thiếu biến môi trường ${name} trong file .env`);
  return value ?? "";
}

export function graphVersion(): string {
  return process.env.META_GRAPH_VERSION?.trim() || "v25.0";
}

export function threadsApiBase(): string {
  return (process.env.THREADS_API_BASE?.trim() || "https://graph.threads.net/v1.0").replace(/\/$/, "");
}

export function rootPath(...parts: string[]): string {
  return path.join(ROOT, ...parts);
}
