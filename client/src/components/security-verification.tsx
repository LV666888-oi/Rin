import { useEffect, useState } from "react";

const SITE_KEY = "0x4AAAAAAGKowduOW9jDZSdd";
type WidgetId = string;
type TurnstileApi = {
  render: (target: HTMLElement, options: Record<string, unknown>) => WidgetId;
  execute: (widgetId: WidgetId) => void;
  remove?: (widgetId: WidgetId) => void;
};
function turnstileApi(): TurnstileApi | undefined {
  return (window as unknown as { turnstile?: TurnstileApi }).turnstile;
}

export default function WebsiteSecurityStatus() {
  const [verified, setVerified] = useState(false);

  useEffect(() => {
    let active = true;
    let widgetId: WidgetId | null = null;
    let redirecting = false;
    let verificationTimer: number | null = null;

    const challenge = (reason: string) => {
      if (redirecting) return;
      redirecting = true;
      if (verificationTimer !== null) window.clearTimeout(verificationTimer);
      fetch("/api/security/event", {
        method: "POST", credentials: "same-origin", keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      }).catch(() => {});
      if (active) location.assign("/api/security/challenge?return=" + encodeURIComponent(location.pathname + location.search + location.hash));
    };

    const start = async () => {
      try {
        const statusResponse = await fetch("/api/security/status", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000) });
        const status = await statusResponse.json();
        if (status.blocked) {
          location.replace("/api/security/blocked");
          return;
        }
        if (statusResponse.ok && status.verified) {
          if (active) setVerified(true);
          return;
        }
        if (!statusResponse.ok && statusResponse.status !== 503) throw new Error("security_status_failed");

        if (!turnstileApi()) {
          await new Promise<void>((resolve, reject) => {
            const existing = document.querySelector<HTMLScriptElement>("script[data-lvlv-turnstile]");
            const script = existing || document.createElement("script");
            const timer = window.setTimeout(() => reject(new Error("turnstile_load_timeout")), 12000);
            script.addEventListener("load", () => { window.clearTimeout(timer); resolve(); }, { once: true });
            script.addEventListener("error", () => { window.clearTimeout(timer); reject(new Error("turnstile_load_failed")); }, { once: true });
            if (!existing) {
              script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
              script.async = true;
              script.defer = true;
              script.dataset.lvlvTurnstile = "true";
              document.head.appendChild(script);
            }
            if (turnstileApi()) { window.clearTimeout(timer); resolve(); }
          });
        }
        if (!active || !turnstileApi()) throw new Error("turnstile_unavailable");

        const host = document.createElement("div");
        host.setAttribute("role", "region");
        host.setAttribute("aria-label", "Cloudflare 安全验证");
        // Keep the interaction-only widget's full frame available. When Cloudflare
        // escalates to an interactive challenge, it must not be clipped to a 1px box.
        host.style.cssText = "position:fixed;width:min(300px,calc(100vw - 24px));height:65px;overflow:visible;opacity:1;pointer-events:auto;right:12px;bottom:12px;z-index:2147483000";
        document.body.appendChild(host);

        widgetId = turnstileApi()!.render(host, {
          sitekey: SITE_KEY,
          action: "site_access",
          size: "invisible",
          appearance: "interaction-only",
          execution: "execute",
          callback: async (token: string) => {
            if (redirecting) return;
            if (verificationTimer !== null) window.clearTimeout(verificationTimer);
            verificationTimer = null;
            try {
              const response = await fetch("/api/security/verify", {
                method: "POST", credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ token, path: location.pathname + location.search }),
                signal: AbortSignal.timeout(10000),
              });
              const result = await response.json();
              if (response.ok && result.ok) {
                if (active) setVerified(true);
              } else if (result.blocked) {
                location.replace("/api/security/blocked");
              } else {
                if (active) location.assign("/api/security/challenge?return=" + encodeURIComponent(location.pathname + location.search + location.hash));
              }
            } catch {
              challenge("widget_error");
            }
          },
          "error-callback": () => { challenge("widget_error"); return true; },
          "expired-callback": () => { challenge("expired"); },
        });
        turnstileApi()!.execute(widgetId);
        verificationTimer = window.setTimeout(() => challenge("verification_timeout"), 15000);
      } catch {
        challenge("load_failed");
      }
    };

    void start();
    return () => {
      active = false;
      if (verificationTimer !== null) window.clearTimeout(verificationTimer);
      if (widgetId !== null) {
        try { turnstileApi()?.remove?.(widgetId); } catch {}
      }
    };
  }, []);

  return (
    <>
      <style>{`@keyframes lvlvSecuritySpin{to{transform:rotate(360deg)}}.lvlv-security-spinner{display:inline-block;width:11px;height:11px;border:1.6px solid currentColor;border-right-color:transparent;border-radius:50%;animation:lvlvSecuritySpin .75s linear infinite;vertical-align:-1px;margin-right:5px}.lvlv-security-check{display:inline-block;font-weight:700;margin-right:5px;color:#16a34a}`}</style>
      <p className="text-xs text-neutral-500 font-normal text-center" aria-live="polite">
        {verified ? <span className="lvlv-security-check">✓</span> : <span className="lvlv-security-spinner" aria-label="Verifying" />}
        Website verification provided by Cloudflare ·{" "}
        <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer" className="hover:underline">Privacy</a>
        {" · "}
        <a href="https://developers.cloudflare.com/turnstile/" target="_blank" rel="noopener noreferrer" className="hover:underline">Help</a>
      </p>
    </>
  );
}
