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
async function sessionRemaining(c: any, secret: string, ipHash: string): Promise<number> {
  try {
    const [payload, signature] = (getCookie(c, COOKIE_NAME) || "").split(".");
    if (!payload || !signature || signature !== await sign(payload, secret)) return 0;
    const data = JSON.parse(new TextDecoder().decode(decode64url(payload)));
    const remaining = Number(data.exp) - Math.floor(Date.now() / 1000);
    return data.ip === ipHash && remaining > 0 ? remaining : 0;
  } catch { return 0; }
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
async function verifyTurnstile(c: any, token: string): Promise<{ passed: boolean; reason: string }> {
  const secret = c.env.BLOG_ICP_TURNSTILE_SECRET_KEY;
  const host = new URL(c.req.url).hostname.toLowerCase();
  const site = siteId(host);
  if (!secret) {
    console.error("[site-security] Siteverify skipped: secret binding missing", { site, host });
    return { passed: false, reason: "secret_missing" };
  }
  const form = new URLSearchParams({
    secret,
    response: token,
    remoteip: ipAddress(c),
    idempotency_key: crypto.randomUUID()
  });
  let response: Response;
  try {
    response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
      signal: AbortSignal.timeout(10000)
    });
  } catch (error) {
    console.error("[site-security] Siteverify network error", { site, host, error: String((error as Error)?.name || "fetch_error") });
    return { passed: false, reason: "siteverify_network_error" };
  }
  if (!response.ok) {
    console.error("[site-security] Siteverify HTTP error", { site, host, status: response.status });
    return { passed: false, reason: "siteverify_http_" + response.status };
  }
  let result: { success?: boolean; action?: string; hostname?: string; "error-codes"?: string[] };
  try {
    result = await response.json() as typeof result;
  } catch {
    console.error("[site-security] Siteverify returned invalid JSON", { site, host });
    return { passed: false, reason: "siteverify_invalid_json" };
  }
  const errorCodes = result["error-codes"] || [];
  if (result.success !== true) {
    const code = errorCodes[0] || "unknown";
    console.error("[site-security] Siteverify rejected token", { site, host, errorCodes });
    return { passed: false, reason: ("siteverify_" + code).slice(0, 64) };
  }
  if (result.action !== ACTION) {
    console.error("[site-security] Siteverify action mismatch", { site, host, expected: ACTION, received: result.action || "" });
    return { passed: false, reason: "siteverify_action_mismatch" };
  }
  if (result.hostname?.toLowerCase() !== host) {
    console.error("[site-security] Siteverify hostname mismatch", { site, host, received: result.hostname || "" });
    return { passed: false, reason: "siteverify_hostname_mismatch" };
  }
  console.info("[site-security] Siteverify completed", { site, host, success: true, actionMatched: true, hostnameMatched: true });
  return { passed: true, reason: "site_access_pass" };
}
function themed(title: string,message: string,detail: string,blockedPage: boolean){return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>'+title+' - 吕吕科技</title><style>:root{color-scheme:light dark;--bg:#f5f7fb;--card:#fff;--fg:#172033;--muted:#667085;--line:#e4e8ef;--blue:#2563eb}html[data-theme=dark]{--bg:#0b0f17;--card:#151e2c;--fg:#f3f6fb;--muted:#a0aec0;--line:#2b394d;--blue:#72aaff}*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100svh;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;padding:24px;background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.panel{width:min(100%,480px);padding:34px 28px;border:1px solid var(--line);border-radius:24px;background:var(--card);box-shadow:0 18px 55px #0001;text-align:center}.mark{width:52px;height:52px;margin:0 auto 20px;border-radius:18px;background:#fee2e2;color:#b91c1c;display:grid;place-items:center;font-size:25px;font-weight:700}h1{font-size:23px;margin:0 0 12px}p{line-height:1.75;color:var(--muted);margin:8px 0}.detail{padding:14px;border-radius:14px;background:var(--bg);margin:20px 0}.small{font-size:12px;margin-top:22px}.site-footer{width:min(100%,560px);margin:auto auto 0;padding:16px 18px;border:1px solid var(--line);border-radius:18px;background:color-mix(in srgb,var(--card) 72%,transparent);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);font-size:12px;line-height:1.9;color:var(--muted);text-align:center}.site-footer a{color:var(--blue);text-decoration:none}.access-denied-overlay{position:fixed;inset:0;z-index:99999;display:grid;place-items:center;padding:22px;background:rgba(8,13,24,.42);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);opacity:1;animation:accessFadeIn .2s ease both}.access-denied-overlay[hidden]{display:none}.access-denied-dialog{width:min(100%,390px);padding:28px 24px 22px;border:1px solid color-mix(in srgb,var(--line) 78%,transparent);border-radius:26px;background:color-mix(in srgb,var(--card) 88%,transparent);box-shadow:0 24px 80px rgba(0,0,0,.22);text-align:center;animation:accessDialogIn .26s cubic-bezier(.2,.8,.2,1) both}.access-denied-icon{width:46px;height:46px;margin:0 auto 14px;display:grid;place-items:center;border-radius:16px;background:rgba(220,90,90,.12);color:#d45c5c;font-size:25px;font-weight:700}.access-denied-dialog h2{margin:0 0 9px;font-size:20px;color:var(--fg)}.access-denied-dialog p{margin:0 0 20px;font-size:13px;line-height:1.7;color:var(--muted)}.access-denied-dialog button{min-width:104px;padding:10px 20px;border:1px solid color-mix(in srgb,var(--blue) 30%,var(--line));border-radius:13px;background:var(--blue);color:white;font-weight:650;cursor:pointer}.modal-open{overflow:hidden}@keyframes accessFadeIn{from{opacity:0}to{opacity:1}}@keyframes accessDialogIn{from{opacity:0;transform:translateY(8px) scale(.97)}to{opacity:1;transform:translateY(0) scale(1)}}@media(prefers-reduced-motion:reduce){.access-denied-overlay,.access-denied-dialog{animation:none}}.theme-picker{display:inline-flex;align-items:center;gap:8px;margin-bottom:10px}.theme-picker select{appearance:auto;padding:7px 12px;border:1px solid var(--line);border-radius:10px;background:color-mix(in srgb,var(--card) 68%,transparent);backdrop-filter:blur(14px);color:var(--fg)}.overview-section-title{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;margin:24px 0 12px}.overview-section-title h3{font-size:16px;margin:0 0 5px}.overview-section-title p{font-size:12px;color:var(--muted);margin:0;line-height:1.6}.overview-total{font-size:12px;color:var(--muted);white-space:nowrap}.overview-verify-layout{display:grid;grid-template-columns:minmax(210px,280px) minmax(0,1fr);gap:24px;align-items:center;padding:20px;border:1px solid var(--line);border-radius:18px;background:var(--card)}.overview-donut-wrap{display:grid;grid-template-columns:minmax(180px,210px) minmax(0,1fr);align-items:center;justify-items:center;gap:20px;min-width:0}.overview-donut{width:210px;height:210px;max-width:100%;display:grid;place-items:center;position:relative;flex:none}.overview-donut svg{display:block;width:100%;height:100%;max-width:210px;max-height:210px;overflow:visible}.overview-donut{background:transparent!important}.overview-donut svg circle{fill:none}.overview-donut svg .donut-center-fill{fill:var(--card)!important;stroke:none!important}.overview-donut .donut-track{fill:none!important;stroke:var(--soft);stroke-width:9}.overview-donut .donut-segment{fill:none!important;stroke-width:9;stroke-linecap:round;transition:stroke-dasharray .35s ease,stroke-dashoffset .35s ease}.overview-donut-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;pointer-events:none}.overview-donut-center strong{font-size:30px;line-height:1.1}.overview-donut-center span,.overview-donut-center small{font-size:11px;color:var(--muted)}.overview-legend{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.overview-legend-item{display:grid;grid-template-columns:12px minmax(0,1fr) auto;gap:9px;align-items:start;padding:11px 12px;border:1px solid var(--line);border-radius:12px;background:var(--bg)}.overview-legend-dot{width:10px;height:10px;border-radius:3px;margin-top:4px}.overview-legend-name{font-size:12px;font-weight:650}.overview-legend-detail{font-size:11px;color:var(--muted);margin-top:4px;line-height:1.5}.overview-legend-value{text-align:right;font-size:13px;font-weight:750;white-space:nowrap}.overview-legend-value small{display:block;color:var(--muted);font-size:11px;font-weight:500;margin-top:3px}.overview-analytics-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}.overview-analytics-grid .overview-box{min-height:190px}.overview-trend{height:145px;display:flex;align-items:flex-end;gap:10px;padding:12px 4px 0}.overview-trend-item{flex:1;min-width:0;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:6px}.overview-trend-bar{width:min(34px,70%);min-height:3px;border-radius:7px 7px 2px 2px;background:linear-gradient(180deg,#4f8ee8,#70b5e8)}.overview-trend-value,.overview-trend-label{font-size:10px;color:var(--muted)}.overview-bars{display:grid;gap:11px}.overview-bar-row{display:grid;grid-template-columns:minmax(64px,105px) minmax(0,1fr) 42px;gap:8px;align-items:center;font-size:11px}.overview-bar-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.overview-bar-track{height:8px;border-radius:20px;background:var(--soft);overflow:hidden}.overview-bar-fill{height:100%;border-radius:20px;background:linear-gradient(90deg,#4f8ee8,#5bb8a5)}.overview-bar-count{text-align:right;color:var(--muted);font-variant-numeric:tabular-nums}.overview-security{display:grid;gap:12px}.overview-security>div{display:flex;justify-content:space-between;gap:12px;padding-bottom:9px;border-bottom:1px solid var(--line);font-size:12px}.overview-security span{color:var(--muted)}.logs-expand-select input[type=checkbox]{appearance:auto!important;-webkit-appearance:checkbox!important;width:17px!important;height:17px!important;min-width:17px!important;min-height:17px!important;accent-color:var(--blue);display:inline-block!important;opacity:1!important;visibility:visible!important;cursor:pointer;margin:0 2px}.select-all-label{display:inline-flex;align-items:center;gap:6px;white-space:nowrap;font-size:11px;font-weight:600}.logs-table input[type=checkbox],#allLogs,#allBlack,#logsBody input[type=checkbox],#blackBody input[type=checkbox]{appearance:auto!important;-webkit-appearance:checkbox!important;width:17px!important;height:17px!important;min-width:17px!important;min-height:17px!important;accent-color:var(--blue);display:inline-block!important;opacity:1!important;visibility:visible!important;cursor:pointer;vertical-align:middle;margin:0 3px}.logs-table th:first-child,#blackPanel table th:first-child{min-width:82px}@media(min-width:1001px){.overview-verify-layout{grid-template-columns:minmax(420px,1fr) minmax(0,1.2fr)}.overview-donut-wrap{grid-template-columns:210px minmax(0,1fr)}}@media(max-width:1000px){.overview-analytics-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.overview-verify-layout{grid-template-columns:1fr}}@media(max-width:600px){.overview-verify-layout{grid-template-columns:minmax(0,1fr)}.overview-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.overview-analytics-grid{grid-template-columns:1fr}.overview-donut-wrap{grid-template-columns:1fr;gap:14px;width:100%}.overview-donut{width:180px;height:180px}.overview-donut svg{max-width:180px;max-height:180px}.overview-legend{grid-template-columns:1fr;width:100%}.overview-section-title{align-items:flex-start;flex-direction:column}.overview-verify-layout{padding:14px}.overview-stat .v{font-size:21px}}#honeypotPanel .hp-dual-donuts{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:12px!important;align-items:center!important;min-width:0!important}#honeypotPanel .hp-donut-card{display:flex!important;flex-direction:column!important;align-items:center!important;gap:8px!important;min-width:0!important}#honeypotPanel .hp-donut-title{font-size:12px!important;font-weight:700!important;color:var(--text,#263a56)!important;text-align:center!important}#honeypotPanel .hp-dual-donuts .overview-donut{width:clamp(112px,13vw,155px)!important;height:clamp(112px,13vw,155px)!important;max-width:100%!important}#honeypotPanel .hp-dual-donuts .overview-donut-center strong{font-size:clamp(20px,2vw,27px)!important}#honeypotPanel .hp-dual-donuts .overview-donut-center span{font-size:10px!important}#honeypotPanel .hp-dual-donuts .overview-donut-center small{font-size:9px!important}@media(max-width:600px){#honeypotPanel .hp-dual-donuts{grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:6px!important}#honeypotPanel .hp-dual-donuts .overview-donut{width:clamp(112px,34vw,145px)!important;height:clamp(112px,34vw,145px)!important}#honeypotPanel .honeypot-overview{grid-template-columns:minmax(0,1fr)!important}}</style><script>(function(){try{var m=document.cookie.match(/(?:^|; )lvlv_theme=([^;]*)/),c=m?decodeURIComponent(m[1]):"system";document.documentElement.dataset.theme=(c==="dark"||(c==="system"&&matchMedia("(prefers-color-scheme: dark)").matches))?"dark":"light"}catch(e){}})();</script></head><body><main class="panel" style="margin:auto"><div class="mark">'+(blockedPage?"×":"!")+'</div><h1>'+title+'</h1><p>'+message+'</p><div class="detail"><p>'+detail+'</p>'+(title==="你的请求被拒绝"?'<p>仅允许正常用户访问。如果您是正常用户但被误判，请关闭 VPN / 虚拟网络后重试。</p>':"")+'</div><p class="small">吕吕科技 · 安全访问保护</p></main><div class="access-denied-overlay" id="accessDeniedModal" hidden role="dialog" aria-modal="true" aria-labelledby="accessDeniedTitle"><div class="access-denied-dialog"><div class="access-denied-icon" aria-hidden="true">!</div><h2 id="accessDeniedTitle">没有权限访问</h2><p>当前设备或网络地址受到访问限制，暂时无法打开此链接。</p><button type="button" data-modal-close>我知道了</button></div></div><footer class="site-footer"><label class="theme-picker">外观 <select id="themePicker"><option value="system">自动适应</option><option value="light">浅色</option><option value="dark">深色</option></select></label><div>联系邮箱：<a href="mailto:otaxoje@outlook.com">otaxoje@outlook.com</a></div><div>免责声明:最终解释权归吕吕科技</div><div>吕吕科技 © 2026 LVLVTECHNOLD</div><div><a href="https://icp.otaoi.top/feed/1" target="_blank" rel="noopener noreferrer" id="restrictedIcp">吕ICP备20240801号</a></div></footer><script>document.addEventListener("DOMContentLoaded",function(){var icp=document.getElementById("restrictedIcp");if(icp&&document.title.indexOf("你已被拉黑")>=0){var modal=document.getElementById("accessDeniedModal");icp.addEventListener("click",function(e){e.preventDefault();e.stopPropagation();if(modal){modal.hidden=false;document.body.classList.add("modal-open");var ok=modal.querySelector("[data-modal-close]");if(ok)ok.focus()}});if(modal){modal.addEventListener("click",function(e){if(e.target===modal||e.target.closest("[data-modal-close]")){modal.hidden=true;document.body.classList.remove("modal-open");icp.focus()}});document.addEventListener("keydown",function(e){if(e.key==="Escape"&&!modal.hidden){modal.hidden=true;document.body.classList.remove("modal-open");icp.focus()}})}}var p=document.getElementById("themePicker");if(!p)return;var m=document.cookie.match(/(?:^|; )lvlv_theme=([^;]*)/);p.value=m?decodeURIComponent(m[1]):"system";p.addEventListener("change",function(){var v=p.value;document.cookie="lvlv_theme="+encodeURIComponent(v)+"; Path=/; Max-Age=31536000; SameSite=Lax";var d=v==="dark"||(v==="system"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.dataset.theme=d?"dark":"light"})});</script></body></html>'}
function blockedPage() { return themed("你已被拉黑","此设备或网络地址已被管理员加入黑名单。","如果您认为这是误判，请通过官网联系邮箱申请复核。",true); }

function challengePage(nonce: string,returnTo: string){
 const safe=JSON.stringify(returnTo).replace(/</g,"\\u003c");
 return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>安全验证 - 吕吕科技</title><style nonce="${nonce}">:root{color-scheme:light dark;--bg:#f5f7fb;--card:#fff;--fg:#172033;--muted:#667085;--line:#e4e8ef;--blue:#2563eb;--soft:#eef2f7}html[data-theme=dark]{--bg:#0b0f17;--card:#151e2c;--fg:#f3f6fb;--muted:#a0aec0;--line:#2b394d;--blue:#72aaff;--soft:#1d2939}*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100svh;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;padding:22px;background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.panel{width:min(100%,520px);padding:30px 24px;border:1px solid var(--line);border-radius:24px;background:var(--card);box-shadow:0 18px 55px #0001;text-align:center}h1{font-size:23px;margin:0 0 10px}.desc{font-size:14px;line-height:1.8;color:var(--muted);margin:0 auto 18px;max-width:420px}.verify-box{min-height:82px;display:flex;justify-content:center;align-items:center;margin:18px auto 10px}.status{min-height:24px;font-size:13px;line-height:1.6;color:var(--muted)}.site-footer{width:min(100%,560px);margin:auto auto 0;padding:15px 18px;border:1px solid var(--line);border-radius:18px;background:color-mix(in srgb,var(--card) 72%,transparent);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);font-size:12px;line-height:1.9;color:var(--muted);text-align:center}.site-footer a{color:var(--blue);text-decoration:none}.theme-picker{display:inline-flex;align-items:center;gap:8px;margin-bottom:10px}.theme-picker select{appearance:auto;padding:7px 12px;border:1px solid var(--line);border-radius:10px;background:color-mix(in srgb,var(--card) 68%,transparent);backdrop-filter:blur(14px);color:var(--fg)}.access-denied-overlay{position:fixed;inset:0;z-index:99999;display:grid;place-items:center;padding:22px;background:rgba(8,13,24,.42);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);animation:accessFadeIn .2s ease both}.access-denied-overlay[hidden]{display:none}.access-denied-dialog{width:min(100%,390px);padding:28px 24px 22px;border:1px solid var(--line);border-radius:26px;background:color-mix(in srgb,var(--card) 88%,transparent);box-shadow:0 24px 80px rgba(0,0,0,.22);text-align:center}.access-denied-icon{width:46px;height:46px;margin:0 auto 14px;display:grid;place-items:center;border-radius:16px;background:rgba(220,90,90,.12);color:#d45c5c;font-size:25px;font-weight:700}.access-denied-dialog h2{margin:0 0 9px;font-size:20px}.access-denied-dialog p{margin:0 0 20px;font-size:13px;line-height:1.7;color:var(--muted)}.access-denied-dialog button{min-width:104px;padding:10px 20px;border:0;border-radius:13px;background:var(--blue);color:white;font-weight:650}.modal-open{overflow:hidden}@keyframes accessFadeIn{from{opacity:0}to{opacity:1}}@media(prefers-reduced-motion:reduce){.access-denied-overlay{animation:none}}@media(max-width:480px){.panel{padding:25px 15px}.verify-box{overflow:hidden}}/* dashboard refinement */\n.table-action{appearance:none!important;-webkit-appearance:none!important;display:inline!important;min-width:0!important;min-height:0!important;margin:0 9px 0 0!important;padding:0!important;border:0!important;border-radius:0!important;background:transparent!important;box-shadow:none!important;color:var(--blue)!important;font:inherit!important;font-size:12px!important;font-weight:600!important;line-height:1.5!important;white-space:nowrap;cursor:pointer;text-decoration:none!important}.table-action:hover{text-decoration:underline!important;text-underline-offset:3px}.table-action.danger{color:#dc2626!important;background:transparent!important}.table-action:disabled{opacity:.45;cursor:not-allowed}.logs-table td:last-child,#blackPanel table td:last-child{white-space:nowrap}.black-detail-trigger{padding:0!important;font-size:12px!important}\n.logs-table .cell-toggle,.logs-table .ua-toggle{appearance:none!important;-webkit-appearance:none!important;display:inline!important;min-width:0!important;padding:0!important;margin:0 2px!important;border:0!important;border-radius:0!important;background:transparent!important;box-shadow:none!important;color:#174ea6!important;font:inherit!important;font-size:12px!important;font-weight:650!important;line-height:1.5!important;text-decoration:none!important;white-space:nowrap;cursor:pointer}\nhtml[data-theme=\"dark\"] .logs-table .cell-toggle,html[data-theme=\"dark\"] .logs-table .ua-toggle{color:#8ab4f8!important}\n.logs-table .cell-toggle:hover,.logs-table .ua-toggle:hover{text-decoration:underline!important}\n.logs-table .data-cell{align-items:flex-start;gap:7px}.logs-table .data-cell .clip{max-width:360px}.logs-table td.cell-expanded .data-cell .clip{max-width:none}\n.ua-cell{min-width:0!important;max-width:760px!important;gap:8px}.ua-text{padding:0!important;border:0!important;border-radius:0!important;background:transparent!important;cursor:default!important}.ua-cell.ua-expanded .ua-text{max-width:none}\n.overview-verify-layout{display:block!important;padding:22px!important}\n.overview-donut-wrap{display:grid!important;grid-template-columns:minmax(250px,320px) minmax(0,1fr)!important;align-items:center!important;justify-items:stretch!important;gap:30px!important;width:100%!important}\n.overview-donut{width:clamp(250px,25vw,310px)!important;height:clamp(250px,25vw,310px)!important;margin:0 auto!important;background:transparent!important;border-radius:0!important}\n.overview-donut svg{width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;display:block!important}\n.overview-donut .donut-track{fill:none!important;stroke:var(--soft)!important;stroke-width:10!important}\n.overview-donut .donut-segment{fill:none!important;stroke-width:10!important;stroke-linecap:butt!important}\n.overview-donut .donut-center-fill{fill:var(--card)!important;stroke:none!important}\n.overview-donut-center{inset:0!important;pointer-events:none!important}.overview-donut-center strong{font-size:34px!important;font-weight:800!important}\n.overview-legend{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:12px!important;align-content:center!important;min-width:0}\n.overview-legend-item{display:grid!important;grid-template-columns:12px minmax(0,1fr) auto!important;gap:10px!important;align-items:center!important;min-width:0;padding:13px 14px!important;border:1px solid var(--line)!important;border-radius:12px!important;background:var(--bg)!important}\n.overview-legend-name{min-width:0!important;font-size:13px!important;line-height:1.45!important}.overview-legend-detail{font-size:11px!important;line-height:1.5!important}.overview-legend-value{font-size:15px!important;font-weight:750!important}\n.honeypot-overview{display:grid!important;grid-template-columns:minmax(220px,280px) minmax(0,1fr)!important;gap:26px!important;align-items:center!important}.honeypot-overview>.overview-donut-wrap{display:block!important}\n.overview-analytics-grid{grid-template-columns:repeat(2,minmax(0,1fr))!important}.overview-analytics-grid .overview-box{min-width:0!important}\n.overview-bar-row{grid-template-columns:minmax(90px,150px) minmax(0,1fr) 38px!important;gap:10px!important}.overview-bar-label{font-size:12px!important;white-space:normal!important;overflow-wrap:anywhere!important;line-height:1.35!important}.overview-bar-count{font-size:12px!important;font-weight:650!important}\n.overview-trend{gap:12px!important}.overview-trend-item{gap:8px!important}.overview-trend-value{font-size:11px!important;font-weight:650!important}.overview-trend-label{font-size:11px!important}\n@media(max-width:760px){.overview-donut-wrap{grid-template-columns:minmax(0,1fr)!important;gap:18px!important}.overview-donut{width:240px!important;height:240px!important}.overview-legend{grid-template-columns:repeat(2,minmax(0,1fr))!important}.honeypot-overview{grid-template-columns:minmax(0,1fr)!important}.overview-analytics-grid{grid-template-columns:1fr!important}}\n@media(max-width:420px){.overview-legend{grid-template-columns:1fr!important}.overview-verify-layout{padding:14px!important}}\n</style><script nonce="${nonce}">(function(){try{var m=document.cookie.match(/(?:^|; )lvlv_theme=([^;]*)/),v=m?decodeURIComponent(m[1]):"system";document.documentElement.dataset.theme=(v==="dark"||(v==="system"&&matchMedia("(prefers-color-scheme: dark)").matches))?"dark":"light"}catch(e){}})();</script><script nonce="${nonce}" id="turnstileApiLoader"></script></head><body><main class="panel"><h1>请完成安全人机验证</h1><p class="desc">系统检测到当前访问需要额外确认。请完成下方 Cloudflare 人机验证，通过后将自动返回您刚才访问的页面，无需再点击其他按钮。</p><div id="verifyWidget" class="verify-box"></div><div id="verifyStatus" class="status" role="status" aria-live="polite">正在加载安全验证组件…</div></main><div class="access-denied-overlay" id="accessDeniedModal" hidden role="dialog" aria-modal="true" aria-labelledby="accessDeniedTitle"><div class="access-denied-dialog"><div class="access-denied-icon" aria-hidden="true">!</div><h2 id="accessDeniedTitle">没有权限访问</h2><p>当前页面不提供该链接的访问权限。</p><button type="button" data-modal-close>我知道了</button></div></div><footer class="site-footer"><label class="theme-picker">外观 <select id="themePicker"><option value="system">自动适应</option><option value="light">浅色</option><option value="dark">深色</option></select></label><div>联系邮箱：<a href="mailto:otaxoje@outlook.com">otaxoje@outlook.com</a></div><div>免责声明:最终解释权归吕吕科技</div><div>吕吕科技 © 2026 LVLVTECHNOLD</div><div><a href="https://icp.otaoi.top/feed/1" target="_blank" rel="noopener noreferrer" id="restrictedIcp">吕ICP备20240801号</a></div></footer><script nonce="${nonce}">var returnTo=${safe};var statusEl=document.getElementById("verifyStatus"),widgetId=null,finished=false,picker=document.getElementById("themePicker"),icp=document.getElementById("restrictedIcp");if(icp){var accessModal=document.getElementById("accessDeniedModal");icp.addEventListener("click",function(e){e.preventDefault();e.stopPropagation();if(accessModal){accessModal.hidden=false;document.body.classList.add("modal-open");var close=accessModal.querySelector("[data-modal-close]");if(close)close.focus()}});if(accessModal){accessModal.addEventListener("click",function(e){if(e.target===accessModal||e.target.closest("[data-modal-close]")){accessModal.hidden=true;document.body.classList.remove("modal-open");icp.focus()}});document.addEventListener("keydown",function(e){if(e.key==="Escape"&&!accessModal.hidden){accessModal.hidden=true;document.body.classList.remove("modal-open");icp.focus()}})}}try{var m=document.cookie.match(/(?:^|; )lvlv_theme=([^;]*)/);picker.value=m?decodeURIComponent(m[1]):"system"}catch(e){}if(picker)picker.addEventListener("change",function(){var v=picker.value;document.cookie="lvlv_theme="+encodeURIComponent(v)+"; Path=/; Max-Age=31536000; SameSite=Lax";document.documentElement.dataset.theme=(v==="dark"||(v==="system"&&matchMedia("(prefers-color-scheme: dark)").matches))?"dark":"light"});function reportVerifyEvent(reason){try{fetch(\"/api/security/event\",{method:\"POST\",credentials:\"same-origin\",keepalive:true,headers:{\"Content-Type\":\"application/json\"},body:JSON.stringify({reason:reason})})}catch(e){}}function mount(){if(finished||!window.turnstile)return;try{widgetId=turnstile.render("#verifyWidget",{sitekey:"${SITE_KEY}",action:"site_access",appearance:"always",execution:"render",callback:async function(token){if(finished)return;statusEl.textContent="正在安全核验…";try{var r=await fetch("/api/security/verify",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:token,path:returnTo})}),d=await r.json();if(r.ok&&d.ok){finished=true;statusEl.textContent="验证通过，正在返回…";location.replace(returnTo);return}if(d.error==="blocked"){location.replace("/api/security/blocked");return}statusEl.textContent="验证未通过，请重新完成验证。";if(widgetId!==null)turnstile.reset(widgetId)}catch(e){statusEl.textContent="暂时无法连接验证服务，请重试。";if(widgetId!==null)turnstile.reset(widgetId)}}, "error-callback":function(){reportVerifyEvent(\"challenge_widget_error\");statusEl.textContent="验证组件出现问题，请检查网络后重试。";return true},"expired-callback":function(){reportVerifyEvent(\"challenge_expired\");statusEl.textContent="验证已过期，请重新完成验证。"}});statusEl.textContent="请完成安全验证。"}catch(e){statusEl.textContent="验证组件暂时无法启动，请刷新页面重试。"}}var loadAttempts=0,apiLoader=document.getElementById("turnstileApiLoader");function loadTurnstile(){if(finished)return;if(window.turnstile){mount();return}if(loadAttempts>=3){reportVerifyEvent(\"challenge_load_failed\");statusEl.textContent="Cloudflare 验证组件连续加载失败。请稍后刷新；若仍失败，请允许 challenges.cloudflare.com，并检查浏览器内容拦截设置。";return}loadAttempts++;statusEl.textContent=loadAttempts===1?"正在连接 Cloudflare 安全验证…":"正在重新连接 Cloudflare（"+loadAttempts+"/3）…";var script;if(loadAttempts===1&&apiLoader&&!apiLoader.src){script=apiLoader}else{if(apiLoader&&apiLoader.parentNode)apiLoader.parentNode.removeChild(apiLoader);script=document.createElement("script");script.id="turnstileApiLoader";script.nonce="${nonce}";document.head.appendChild(script);apiLoader=script}var settled=false;var timer=setTimeout(function(){if(settled)return;settled=true;script.onload=script.onerror=null;loadTurnstile()},12000);script.onload=function(){if(settled)return;settled=true;clearTimeout(timer);if(window.turnstile){mount()}else loadTurnstile()};script.onerror=function(){if(settled)return;settled=true;clearTimeout(timer);loadTurnstile()};script.async=true;script.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"}loadTurnstile();</script></body></html>`;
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
    const expiresIn = await sessionRemaining(c, c.env.BLOG_ICP_TURNSTILE_SECRET_KEY, ipHash);
    return c.json({ verified: expiresIn > 0, expiresIn });
  });
  app.post("/verify", async c => {
    if (!c.env.SECURITY_DB || !c.env.BLOG_ICP_TURNSTILE_SECRET_KEY) return c.json({ error: "security_not_configured" }, 503);
    const ip = ipAddress(c), ipHash = await sha256(ip);
    if (await isBlocked(c, ipHash)) return c.json({ error: "blocked", blocked: true }, 403);
    let body: { token?: string; path?: string } = {};
    try { body = await c.req.json(); } catch {}
    const token = typeof body.token === "string" ? body.token : "";
    const host = new URL(c.req.url).hostname.toLowerCase();
    const site = siteId(host);
    const tokenPresent = token.length >= 10 && token.length <= 2048;
    console.info("[site-security] verification endpoint received", { site, host, tokenPresent, tokenLength: Math.min(token.length, 2048) });
    let verification = { passed: false, reason: tokenPresent ? "siteverify_handler_error" : "token_missing" };
    try { if (tokenPresent) verification = await verifyTurnstile(c, token); } catch (error) {
      console.error("[site-security] verification handler error", { site, host, error: String((error as Error)?.name || "handler_error") });
    }
    await record(c, ip, ipHash, verification.passed, verification.reason);
    if (!verification.passed) return c.json({ ok: false, error: "verification_failed", reason: verification.reason }, 403);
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
    const allowed = new Set(["widget_error","expired","load_failed","verification_timeout","challenge_widget_error","challenge_expired","challenge_load_failed"]);
    const reason = String(body.reason || "");
    if (!allowed.has(reason)) return c.json({ error: "invalid_event" }, 400);
    const ip = ipAddress(c);
    await record(c, ip, await sha256(ip), false, reason);
    return c.json({ ok: true });
  });
  app.get("/challenge", c => {
    const requested = new URL(c.req.url).searchParams.get("return") || "/";
    const safe = requested.startsWith("/") && !requested.startsWith("//") ? requested : "/";
    const nonce = crypto.randomUUID().replace(/-/g, "");
    const policy = "default-src 'none'; script-src 'unsafe-inline' https://challenges.cloudflare.com; style-src 'self' 'nonce-" + nonce + "' https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; img-src 'self' data: https://challenges.cloudflare.com; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'";
    return c.html(challengePage(nonce, safe), 200, { "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Content-Security-Policy": policy });
  });
  app.get("/blocked", async c => {
    if (!await isBlocked(c, await sha256(ipAddress(c)))) return c.redirect("/");
    return c.html(blockedPage(), 403, { "Cache-Control": "no-store" });
  });
  return app;
}
