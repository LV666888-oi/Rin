import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { Variables } from "../core/hono-types";

const SITE_KEY = "0x4AAAAAAGKowduOW9jDZSdd";
const COOKIE_NAME = "lv_site_security";
const TTL_SECONDS = 900;
const ACTION = "site_access";

function siteId(host: string): "blog" | "icp" {
  return host.toLowerCase() === "icp.otaoi.top" ? "icp" : "blog";
}
function ipAddress(c: any): string {
  return c.req.header("CF-Connecting-IP") || "0.0.0.0";
}
async function sha256(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes)).map(v => v.toString(16).padStart(2, "0")).join("");
}
function b64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function decode64url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64 + "=".repeat((4 - base64.length % 4) % 4)), ch => ch.charCodeAt(0));
}
async function sign(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload))));
}
async function makeSession(ipHash: string, secret: string) {
  const sessionId = crypto.randomUUID();
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + TTL_SECONDS, ip: ipHash, sid: sessionId })));
  return { value: payload + "." + await sign(payload, secret), sessionId };
}
async function validSession(c: any, secret: string, ipHash: string): Promise<boolean> {
  try {
    const [payload, signature] = (getCookie(c, COOKIE_NAME) || "").split(".");
    if (!payload || !signature || signature !== await sign(payload, secret)) return false;
    const data = JSON.parse(new TextDecoder().decode(decode64url(payload)));
    return Number(data.exp) > Math.floor(Date.now() / 1000) && data.ip === ipHash;
  } catch { return false; }
}
async function isBlocked(c: any, ipHash: string): Promise<boolean> {
  if (!c.env.SECURITY_DB) return false;
  return !!(await c.env.SECURITY_DB.prepare("SELECT 1 AS hit FROM blacklist WHERE target_type='ip' AND target_hash=? LIMIT 1").bind(ipHash).first());
}
function agent(ua: string) {
  return {
    browser: /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : /MicroMessenger/.test(ua) ? "微信内置浏览器" : "Other",
    os: /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "Other",
    device: /iPad|Tablet/.test(ua) ? "Tablet" : /Mobile|iPhone|Android/.test(ua) ? "Mobile" : "Desktop"
  };
}
async function record(c: any, ip: string, ipHash: string, success: boolean, reason: string) {
  if (!c.env.SECURITY_DB) return;
  await c.env.SECURITY_DB.prepare("INSERT INTO site_security_verifications(site_id,ip,ip_hash,success,reason,ray_id) VALUES(?,?,?,?,?,?)")
    .bind(siteId(new URL(c.req.url).hostname), ip, ipHash, success ? 1 : 0, reason.slice(0, 64), c.req.header("CF-Ray") || null).run();
}
async function verifyTurnstile(c: any, token: string): Promise<boolean> {
  const secret = c.env.BLOG_ICP_TURNSTILE_SECRET_KEY;
  if (!secret) return false;
  const host = new URL(c.req.url).hostname.toLowerCase();
  const form = new URLSearchParams({ secret, response: token, remoteip: ipAddress(c) });
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form, signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) return false;
  const result = await response.json() as { success?: boolean; action?: string; hostname?: string };
  return result.success === true && result.action === ACTION && result.hostname?.toLowerCase() === host;
}
function blockedPage() {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>访问受限 - 吕吕科技</title><style>:root{color-scheme:light dark;--bg:#f5f7fb;--card:#fff;--fg:#172033;--muted:#667085;--line:#e4e8ef;--blue:#2563eb}html[data-theme=dark]{--bg:#0b0f17;--card:#151e2c;--fg:#f3f6fb;--muted:#a0aec0;--line:#2b394d;--blue:#72aaff}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:22px;background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.panel{width:min(100%,480px);padding:32px 26px;border:1px solid var(--line);border-radius:24px;background:var(--card);box-shadow:0 18px 55px #0001;text-align:center}.mark{width:52px;height:52px;margin:0 auto 18px;border-radius:18px;background:#fee2e2;color:#b91c1c;display:grid;place-items:center;font-size:25px;font-weight:700}h1{font-size:23px;margin:0 0 12px}p{line-height:1.75;color:var(--muted);margin:8px 0}.small{font-size:12px;margin-top:22px}</style></head><body><main class="panel"><div class="mark">!</div><h1>访问受限</h1><p>此 IP 地址已被吕吕科技安全中心列入共享黑名单。</p><p>如果你认为这是误判，请通过官网联系管理员处理。</p><p class="small">Security protection provided by Cloudflare · 吕吕科技</p></main></body></html>`;
}
function challengePage(returnTo: string) {
  const safe = JSON.stringify(returnTo).replace(/</g, "\\u003c");
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>安全验证 - 吕吕科技</title><script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" async defer></script><style>:root{color-scheme:light dark;--bg:#f5f7fb;--card:#fff;--fg:#172033;--muted:#667085;--line:#e4e8ef;--blue:#2563eb}html[data-theme=dark]{--bg:#0b0f17;--card:#151e2c;--fg:#f3f6fb;--muted:#a0aec0;--line:#2b394d;--blue:#72aaff}*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100svh;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;padding:22px;background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.panel{width:min(100%,520px);margin:auto;padding:30px 24px;border:1px solid var(--line);border-radius:24px;background:var(--card);box-shadow:0 18px 55px #0001;text-align:center}h1{font-size:23px;margin:0 0 10px}.desc{font-size:14px;line-height:1.8;color:var(--muted);margin:0 auto 18px;max-width:420px}.verify-box{min-height:82px;display:flex;justify-content:center;align-items:center;margin:18px auto 10px}.status{min-height:24px;font-size:13px;line-height:1.6;color:var(--muted)}.site-footer{width:min(100%,560px);margin:auto auto 0;padding:15px 18px;border:1px solid var(--line);border-radius:18px;background:color-mix(in srgb,var(--card) 72%,transparent);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);font-size:12px;line-height:1.9;color:var(--muted);text-align:center}.site-footer a{color:var(--blue);text-decoration:none}</style></head><body><main class="panel"><h1>请完成安全验证</h1><p class="desc">为了保护网站和访问者，请完成 Cloudflare 安全验证。验证通过后将自动返回原页面。</p><div id="verifyWidget" class="verify-box"></div><div id="verifyStatus" class="status" aria-live="polite">正在连接 Cloudflare 安全验证…</div></main><footer class="site-footer">Website verification provided by Cloudflare · <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener">Privacy</a> · <a href="https://developers.cloudflare.com/turnstile/" target="_blank" rel="noopener">Help</a></footer><script>
(function(){var back=${safe};var status=document.getElementById("verifyStatus");var widget=null;var done=false;function report(reason){fetch("/api/security/event",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({reason:reason})}).catch(function(){});}function mount(){if(done||!window.turnstile)return;widget=turnstile.render("#verifyWidget",{sitekey:"${SITE_KEY}",action:"site_access",appearance:"always",callback:async function(token){status.textContent="正在安全核验…";try{var r=await fetch("/api/security/verify",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:token,path:location.pathname+location.search})});var d=await r.json();if(r.ok&&d.ok){done=true;status.textContent="验证通过，正在返回…";location.replace(back);return;}if(d.blocked){location.replace("/api/security/blocked");return;}status.textContent="验证未通过，请重新完成验证。";if(widget!==null)turnstile.reset(widget);}catch(e){status.textContent="暂时无法连接验证服务，请重试。";if(widget!==null)turnstile.reset(widget);}}, "error-callback":function(){report("challenge_widget_error");status.textContent="验证组件出现问题，请检查网络后重试。";return true;},"expired-callback":function(){report("challenge_expired");status.textContent="验证已过期，请重新完成验证。";}});status.textContent="请完成下方人机验证。";}var tries=0;function wait(){if(window.turnstile){mount();return;}if(++tries>30){report("challenge_load_failed");status.textContent="Cloudflare 验证组件加载失败，请检查网络后刷新页面。";return;}setTimeout(wait,400);}wait();})();
</script></body></html>`;
}

export async function sharedBlockedResponse(request: Request, env: Env): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (!env.SECURITY_DB || path === "/api/security/status" || path === "/api/security/blocked" || path === "/api/security/event") return null;
  const ip = request.headers.get("CF-Connecting-IP") || "0.0.0.0";
  const ipHash = await sha256(ip);
  const row = await env.SECURITY_DB.prepare("SELECT 1 AS hit FROM blacklist WHERE target_type='ip' AND target_hash=? LIMIT 1").bind(ipHash).first();
  if (!row) return null;
  if (path.startsWith("/api/")) return new Response(JSON.stringify({ error: "blocked", blocked: true }), { status: 403, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  return new Response(blockedPage(), { status: 403, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex,nofollow" } });
}

export function SiteSecurityService(): Hono<{ Bindings: Env; Variables: Variables }> {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.get("/status", async c => {
    if (!c.env.SECURITY_DB || !c.env.BLOG_ICP_TURNSTILE_SECRET_KEY) return c.json({ error: "security_not_configured" }, 503);
    const ip = ipAddress(c), ipHash = await sha256(ip);
    if (await isBlocked(c, ipHash)) return c.json({ verified: false, blocked: true }, 403);
    return c.json({ verified: await validSession(c, c.env.BLOG_ICP_TURNSTILE_SECRET_KEY, ipHash) });
  });
  app.post("/verify", async c => {
    if (!c.env.SECURITY_DB || !c.env.BLOG_ICP_TURNSTILE_SECRET_KEY) return c.json({ error: "security_not_configured" }, 503);
    const ip = ipAddress(c), ipHash = await sha256(ip);
    if (await isBlocked(c, ipHash)) return c.json({ error: "blocked", blocked: true }, 403);
    let body: { token?: string; path?: string } = {};
    try { body = await c.req.json(); } catch {}
    const token = typeof body.token === "string" ? body.token : "";
    let passed = false;
    try { if (token.length >= 10 && token.length <= 2048) passed = await verifyTurnstile(c, token); } catch {}
    await record(c, ip, ipHash, passed, passed ? "site_access_pass" : "site_access_failed");
    if (!passed) return c.json({ ok: false, error: "verification_failed" }, 403);
    const session = await makeSession(ipHash, c.env.BLOG_ICP_TURNSTILE_SECRET_KEY);
    const ua = c.req.header("User-Agent") || "", a = agent(ua);
    const cf = (c.req.raw as Request & { cf?: Record<string, unknown> }).cf || {};
    let deviceId = getCookie(c, "otaoi_device") || "";
    if (!deviceId) {
      deviceId = crypto.randomUUID();
      setCookie(c, "otaoi_device", deviceId, { path: "/", maxAge: 31536000, httpOnly: true, secure: true, sameSite: "Lax" });
    }
    const deviceHash = await sha256(deviceId);
    await c.env.SECURITY_DB.prepare("INSERT OR IGNORE INTO site_security_visitors(site_id,session_id,ip,ip_hash,device_hash,country,region,city,asn,as_organization,colo,user_agent,browser,os,device_type,referer,pathname,method,language,ray_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(siteId(new URL(c.req.url).hostname), session.sessionId, ip, ipHash, deviceHash, String(cf.country || ""), String(cf.region || ""), String(cf.city || ""), Number(cf.asn || 0) || null, String(cf.asOrganization || ""), String(cf.colo || ""), ua.slice(0,1024), a.browser, a.os, a.device, (c.req.header("Referer") || "").slice(0,1024), (body.path || "/").slice(0,1024), "GET", (c.req.header("Accept-Language") || "").slice(0,128), c.req.header("CF-Ray") || null).run();
    setCookie(c, COOKIE_NAME, session.value, { path: "/", maxAge: TTL_SECONDS, httpOnly: true, secure: true, sameSite: "Lax" });
    return c.json({ ok: true, expiresIn: TTL_SECONDS });
  });
  app.post("/event", async c => {
    if (!c.env.SECURITY_DB) return c.json({ error: "security_not_configured" }, 503);
    let body: { reason?: string } = {};
    try { body = await c.req.json(); } catch {}
    const allowed = new Set(["widget_error","expired","load_failed","challenge_widget_error","challenge_expired","challenge_load_failed"]);
    const reason = String(body.reason || "");
    if (!allowed.has(reason)) return c.json({ error: "invalid_event" }, 400);
    const ip = ipAddress(c);
    await record(c, ip, await sha256(ip), false, reason);
    return c.json({ ok: true });
  });
  app.get("/challenge", c => {
    const requested = new URL(c.req.url).searchParams.get("return") || "/";
    const safe = requested.startsWith("/") && !requested.startsWith("//") ? requested : "/";
    return c.html(challengePage(safe), 200, { "Cache-Control": "no-store" });
  });
  app.get("/blocked", async c => {
    if (!await isBlocked(c, await sha256(ipAddress(c)))) return c.redirect("/");
    return c.html(blockedPage(), 403, { "Cache-Control": "no-store" });
  });
  return app;
}
