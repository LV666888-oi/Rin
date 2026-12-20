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
        const priorCookie = document.cookie.match(/(?:^|; )lvlv_theme=([^;]*)/);
        document.cookie = "lvlv_theme=; Path=/; Max-Age=0; SameSite=Lax";
        const sharedCookie = document.cookie.match(/(?:^|; )lvlv_theme=([^;]*)/);
        const sharedMode = sharedCookie ? decodeURIComponent(sharedCookie[1]) as ThemeMode : null;
        const legacyMode = priorCookie ? decodeURIComponent(priorCookie[1]) as ThemeMode : localStorage.getItem('theme') as ThemeMode | null;
        const mode = sharedMode || legacyMode || 'system';
        document.cookie = `lvlv_theme=${encodeURIComponent(mode)}; Domain=.otaoi.top; Path=/; Max-Age=31536000; SameSite=Lax; Secure`;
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
    useEffect(() => {
        const readSharedMode = (): ThemeMode => {
            const match = document.cookie.match(/(?:^|; )lvlv_theme=([^;]*)/);
            return (match ? decodeURIComponent(match[1]) : localStorage.getItem('theme') || 'system') as ThemeMode;
        };
        const syncSharedTheme = () => setMode(readSharedMode());
        const syncSystemTheme = () => {
            if (readSharedMode() === 'system') setMode('system');
        };
        const media = window.matchMedia('(prefers-color-scheme: dark)');
        window.addEventListener('focus', syncSharedTheme);
        const handleVisibility = () => {
            if (!document.hidden) syncSharedTheme();
        };
        document.addEventListener('visibilitychange', handleVisibility);
        if (media.addEventListener) media.addEventListener('change', syncSystemTheme);
        else media.addListener(syncSystemTheme);
        return () => {
            window.removeEventListener('focus', syncSharedTheme);
            document.removeEventListener('visibilitychange', handleVisibility);
            if (media.removeEventListener) media.removeEventListener('change', syncSystemTheme);
            else media.removeListener(syncSystemTheme);
        };
    }, []);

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
                <ThemeSwitcher current={modeState} onChange={setMode} />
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
function ThemeSwitcher({ current, onChange }: { current: ThemeMode; onChange: (mode: ThemeMode) => void }) {
    const ref = useRef<HTMLDivElement | null>(null);
    const drag = useRef<{ pointerId: number; startX: number; moved: boolean; captured: boolean } | null>(null);
    const ignoreClick = useRef(false);
    const [preview, setPreview] = useState<ThemeMode | null>(null);
    const [offset, setOffset] = useState(2.667);
    const options: ThemeMode[] = ['light', 'system', 'dark'];
    const active = preview || current;
    const buttonCenters = () => {
        const root = ref.current;
        if (!root) return null;
        const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-theme-option]'));
        if (buttons.length !== 3) return null;
        return buttons.map((button) => {
            const rect = button.getBoundingClientRect();
            return rect.left + rect.width / 2;
        });
    };
    const updateOffset = () => {
        const root = ref.current;
        const centers = buttonCenters();
        if (!root || !centers) return;
        const rect = root.getBoundingClientRect();
        const thumb = root.querySelector<HTMLElement>('span[aria-hidden="true"]');
        const thumbWidth = thumb?.getBoundingClientRect().width || 40;
        setOffset(centers[options.indexOf(active)] - (rect.left + root.clientLeft + 4 + thumbWidth / 2));
    };
    useEffect(() => {
        const root = ref.current;
        updateOffset();
        window.addEventListener('resize', updateOffset);
        const observer = typeof ResizeObserver !== 'undefined' && root ? new ResizeObserver(updateOffset) : null;
        if (observer && root) {
            observer.observe(root);
            root.querySelectorAll('[data-theme-option]').forEach((button) => observer.observe(button));
        }
        return () => {
            window.removeEventListener('resize', updateOffset);
            observer?.disconnect();
        };
    }, [active]);
    const at = (clientX: number) => {
        const centers = buttonCenters();
        if (!centers) return current;
        let nearest = 0;
        for (let i = 1; i < centers.length; i += 1) {
            if (Math.abs(clientX - centers[i]) < Math.abs(clientX - centers[nearest])) nearest = i;
        }
        return options[nearest];
    };
    return (
        <div
            ref={ref}
            role="radiogroup"
            aria-label="页面外观"
            className="relative grid h-12 w-36 grid-cols-3 items-center rounded-full border border-white/40 bg-white/20 p-[3px] shadow-lg shadow-slate-900/10 backdrop-blur-2xl touch-pan-y select-none dark:border-slate-400/20 dark:bg-slate-800/40"
            onPointerDown={(event) => {
                if (event.button !== undefined && event.button !== 0) return;
                drag.current = { pointerId: event.pointerId, startX: event.clientX, moved: false, captured: false };
            }}
            onPointerMove={(event) => {
                const state = drag.current;
                if (!state || state.pointerId !== event.pointerId) return;
                if (Math.abs(event.clientX - state.startX) > 6) {
                    state.moved = true;
                    if (!state.captured) {
                        try {
                            event.currentTarget.setPointerCapture(event.pointerId);
                            state.captured = true;
                        } catch { /* pointer capture is optional; keep normal touch behavior */ }
                    }
                }
                if (state.moved) setPreview(at(event.clientX));
            }}
            onPointerUp={(event) => {
                const state = drag.current;
                if (!state || state.pointerId !== event.pointerId) return;
                drag.current = null;
                if (state.moved) {
                    const next = at(event.clientX);
                    setPreview(null);
                    onChange(next);
                    ignoreClick.current = true;
                } else {
                    setPreview(null);
                }
            }}
            onPointerCancel={() => {
                drag.current = null;
                setPreview(null);
            }}
            onClick={(event) => {
                if (ignoreClick.current) {
                    ignoreClick.current = false;
                    return;
                }
                const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-theme-option]');
                if (button) onChange(button.dataset.themeOption as ThemeMode);
            }}
        >
            <span
                aria-hidden="true"
                className="pointer-events-none absolute left-[4px] top-[3px] z-[1] box-border h-10 w-10 rounded-full border border-white/40 bg-white/30 shadow-md shadow-slate-900/10 backdrop-blur-xl transition-transform duration-500 dark:border-slate-200/20 dark:bg-slate-400/20"
                style={{ transform: `translateX(${offset}px)` }}
            />
            {options.map((mode) => (
                <button
                    key={mode}
                    type="button"
                    role="radio"
                    data-theme-option={mode}
                    aria-checked={active === mode}
                    aria-label={mode === 'light' ? '浅色模式' : mode === 'dark' ? '深色模式' : '自动适应'}
                    title={mode === 'light' ? '浅色模式' : mode === 'dark' ? '深色模式' : '自动适应'}
                    className={`relative z-[2] flex h-10 w-full min-w-0 items-center justify-center justify-self-stretch rounded-full border-0 bg-transparent text-neutral-500 touch-manipulation dark:text-slate-300 ${active === mode ? 'text-neutral-900 dark:text-white' : ''}`}
                    onKeyDown={(event) => {
                        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                        event.preventDefault();
                        const index = (options.indexOf(current) + (event.key === 'ArrowRight' ? 1 : 2)) % 3;
                        onChange(options[index]);
                        ref.current?.querySelectorAll<HTMLButtonElement>('[data-theme-option]')[index]?.focus();
                    }}
                >
                    {mode === 'light' ? (
                        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42M17.65 17.65l1.42 1.42M2 12h2M20 12h2M4.93 19.07l1.42-1.42M17.65 6.35l1.42-1.42" /></svg>
                    ) : mode === 'dark' ? (
                        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20.2 15.4A8.5 8.5 0 0 1 8.6 3.8 8.6 8.6 0 1 0 20.2 15.4Z" /></svg>
                    ) : (
                        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8m-4-4v4" /></svg>
                    )}
                </button>
            ))}
        </div>
    );
}

export default Footer;
