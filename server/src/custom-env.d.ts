import type { QueueTask } from "./queue";

declare global {
  interface Env {
    TASK_QUEUE?: Queue<QueueTask>;
    R2_BUCKET?: R2Bucket;

    /** 站点公开访问地址（可选）。未设置时 sitemap/robots 回退到请求来源 origin */
    FRONTEND_URL?: string;

    /** Cloudflare Turnstile 服务端密钥 */
    TURNSTILE_SECRET_KEY?: string;
    /** Shared central security database for blog and ICP */
    SECURITY_DB?: D1Database;
    /** Site-wide Turnstile secret; independent from the login Turnstile secret */
    BLOG_ICP_TURNSTILE_SECRET_KEY?: string;
    /** Shared managed Turnstile secret for visible login, comment, and challenge widgets */
    BLOG_ICP_VISIBLE_TURNSTILE_SECRET_KEY?: string;
  }
}

export {};
