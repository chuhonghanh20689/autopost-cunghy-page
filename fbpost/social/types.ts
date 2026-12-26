export type SocialBatchPost = {
  index: number;
  caption: { fullCaption?: string; content?: string };
  images: string[];
};

export type SocialBatch = {
  createdAt: string;
  campaign: string;
  campaignName: string;
  posts: SocialBatchPost[];
};

export type PlatformResult = {
  status: "posted" | "failed" | "skipped";
  postId?: string;
  permalink?: string;
  error?: string;
  completedAt?: string;
};

export type SocialRunState = {
  batchKey: string;
  campaign: string;
  createdAt: string;
  instagram: PlatformResult;
  threads: PlatformResult;
};
