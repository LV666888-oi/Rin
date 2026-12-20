import { useContext, useEffect, useRef, useState } from 'react';
import Popup from 'reactjs-popup';
import { useLocation } from 'wouter';
import { ClientConfigContext } from '../state/config';
import { Helmet } from "react-helmet";
import { siteName } from '../utils/constants';
import { useTranslation } from "react-i18next";
import { buildLoginPath, HIDDEN_LOGIN_REDIRECT } from "../utils/auth-redirect";
import WebsiteSecurityStatus from "./security-verification";
type ThemeMode = 'light' | 'dark' | 'system';
function Footer() {
    const { t } = useTranslation()
    const [, setLocation] = useLocation()
    const [modeState, setModeState] = useState<ThemeMode>('system');
    const config = useContext(ClientConfigContext);
    const footerHtml = config.get<string>('footer');
    const footerHtmlRef = useRef<HTMLDivElement | null>(null);
    const mountedScriptNodesRef = useRef<HTMLScriptElement[]>([]);
    const loginEnabled = config.getBoolean('login.enabled');
    const [doubleClickTimes, setDoubleClickTimes] = useState(0);
    useEffect(() => {
        const match = document.cookie.match(/(?:^|; )lvlv_theme=([^;]*)/);
        const sharedMode = match ? decodeURIComponent(match[1]) as ThemeMode : null;
        const legacyMode = localStorage.getItem('theme') as ThemeMode | null;
        const mode = sharedMode || legacyMode || 'system';
        if (!sharedMode) {
            document.cookie = `lvlv_theme=${encodeURIComponent(mode)}; Domain=.otaoi.top; Path=/; Max-Age=31536000; SameSite=Lax; Secure`;
        }
        setModeState(mode);
        setMode(mode);
    }, [])
    useEffect(() => {
        const container = footerHtmlRef.current;
        if (!container) {
            return;
        }
        mountedScriptNodesRef.current.forEach((script) => script.remove());
        mountedScriptNodesRef.current = [];
        container.replaceChildren();
        if (!footerHtml) {
            return;
        }
        const template = document.createElement('template');
        template.innerHTML = footerHtml;
        const scripts = Array.from(template.content.querySelectorAll('script'));
        scripts.forEach((script) => script.remove());
        container.appendChild(template.content.cloneNode(true));
        scripts.forEach((script) => {
            const nextScript = document.createElement('script');
            Array.from(script.attributes).forEach((attribute) => {
                nextScript.setAttribute(attribute.name, attribute.value);
            });
            nextScript.textContent = script.textContent;
            container.appendChild(nextScript);
            mountedScriptNodesRef.current.push(nextScript);
        });
        return () => {
            mountedScriptNodesRef.current.forEach((script) => script.remove());
            mountedScriptNodesRef.current = [];
        };
    }, [footerHtml])
    const setMode = (mode: ThemeMode) => {
        setModeState(mode);
        localStorage.setItem('theme', mode);
        document.cookie = `lvlv_theme=${encodeURIComponent(mode)}; Domain=.otaoi.top; Path=/; Max-Age=31536000; SameSite=Lax; Secure`;
        if (mode !== 'system' || (!('theme' in localStorage) && window.matchMedia(`(prefers-color-scheme: ${mode})`).matches)) {
            document.documentElement.setAttribute('data-color-mode', mode);
        } else {
            const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
            if (mediaQuery.matches) {
                document.documentElement.setAttribute('data-color-mode', 'dark');
            } else {
                document.documentElement.setAttribute('data-color-mode', 'light');
            }
        }
        window.dispatchEvent(new Event("colorSchemeChange"));
        window.dispatchEvent(new CustomEvent("lvlv-theme-change", { detail: { theme: mode, effective: document.documentElement.getAttribute('data-color-mode') } }));
    };
    return (
        <footer>
            <Helmet>
                <link rel="alternate" type="application/rss+xml" title={siteName} href="/rss.xml" />
                <link rel="alternate" type="application/atom+xml" title={siteName} href="/atom.xml" />
                <link rel="alternate" type="application/json" title={siteName} href="/rss.json" />
            </Helmet>
            <div className="flex flex-col mb-8 space-y-2 justify-center items-center t-primary ani-show">
                <div ref={footerHtmlRef} />
                <WebsiteSecurityStatus />
                <p className='text-sm text-neutral-500 font-normal link-line'>
                    <span onDoubleClick={() => {
                        if (doubleClickTimes >= 2) {
                            setDoubleClickTimes(0)
                            if (!loginEnabled) {
                                setLocation(buildLoginPath(HIDDEN_LOGIN_REDIRECT))
                            }
                        } else {
                            setDoubleClickTimes(doubleClickTimes + 1)
                        }
                    }}>
                        吕吕科技 © {new Date().getFullYear()} LVLVTECHNOLD
                    </span>
                    {config.getBoolean('rss') && <>
                        <Spliter />
                        <Popup trigger={
                            <button className="hover:underline" type="button">
                                RSS
                            </button>
                        }
                            position="top center"
                            arrow={false}
                            closeOnDocumentClick>
                            <div className="border-card">
                                <p className='font-bold t-primary'>
                                    {t('footer.rss')}
                                </p>
                                <p>
                                    <a href='/rss.xml'>
                                        RSS
                                    </a> <Spliter />
                                    <a href='/atom.xml'>
                                        Atom
                                    </a> <Spliter />
                                    <a href='/rss.json'>
                                        JSON
                                    </a>
                                </p>
                            </div>
                        </Popup>
                    </>}
                </p>
                {/* ICP 备案链接 */}
                <p className="text-sm text-neutral-500 font-normal">
                    <a
                        href="https://icp.otaoi.top/feed/3"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hover:underline"
                    >
                        吕ICP备20261112号
                    </a>
                </p>
                <div className="w-fit-content inline-flex rounded-full border border-zinc-200 p-[3px] dark:border-zinc-700">
                    <ThemeButton mode='light' current={modeState} label="Toggle light mode" icon="ri-sun-line" onClick={setMode} />
                    <ThemeButton mode='system' current={modeState} label="Toggle system mode" icon="ri-computer-line" onClick={setMode} />
                    <ThemeButton mode='dark' current={modeState} label="Toggle dark mode" icon="ri-moon-line" onClick={setMode} />
                </div>
            </div>
        </footer>
    );
}
function Spliter() {
    return (
        <span className='px-1'>
            |
        </span>
    )
}
function ThemeButton({ current, mode, label, icon, onClick }: { current: ThemeMode, label: string, mode: ThemeMode, icon: string, onClick: (mode: ThemeMode) => void }) {
    return (
        <button
            aria-label={label}
            type="button"
            onClick={() => onClick(mode)}
            className={`rounded-inherit inline-flex h-[32px] w-[32px] items-center justify-center border-0 t-primary ${current === mode ? "bg-w rounded-full shadow-xl shadow-light" : ""}`}
        >
            <i className={`${icon}`} />
        </button>
    )
}
export default Footer;
