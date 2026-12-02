'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  applyThemeMode,
  readThemeMode,
  saveThemeMode,
  THEME_CHANGE_EVENT,
  type ThemeMode
} from '@/lib/client/theme';
import {
  IconArrowDown,
  IconArrowRight,
  IconArrowUp,
  IconCheck,
  IconClock,
  IconClose,
  IconHelp,
  IconHome,
  IconMonitor,
  IconMoon,
  IconSettings,
  IconSun
} from './Icons';
import TutorialModal from '@/components/TutorialModal';

export function BrandMark() {
  return (
    <span className="brandMark" aria-hidden="true">
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 12.5V5.5a1.5 1.5 0 0 1 1.5-1.5h9A1.5 1.5 0 0 1 15 5.5v7" />
        <path d="M6.5 9.5 9 7l2.5 2.5" />
        <path d="M9 7v7" />
      </svg>
    </span>
  );
}

export default function AppHeader() {
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>('system');
  const toggleBtnRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (dropdownOpen) setDropdownOpen(false);
        if (mobileMenuOpen) {
          setMobileMenuOpen(false);
          toggleBtnRef.current?.focus();
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileMenuOpen, dropdownOpen]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    const current = readThemeMode();
    setTheme(current);
    applyThemeMode(current);

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = () => {
      const latest = readThemeMode();
      if (latest === 'system') applyThemeMode('system');
    };
    const handleThemeChange = (event: Event) => {
      const mode = (event as CustomEvent<ThemeMode>).detail;
      if (mode === 'system' || mode === 'light' || mode === 'dark') setTheme(mode);
    };
    mediaQuery.addEventListener('change', handleChange);
    window.addEventListener(THEME_CHANGE_EVENT, handleThemeChange);
    return () => {
      mediaQuery.removeEventListener('change', handleChange);
      window.removeEventListener(THEME_CHANGE_EVENT, handleThemeChange);
    };
  }, []);

  function handleThemeChange(mode: ThemeMode) {
    setTheme(mode);
    saveThemeMode(mode);
    setDropdownOpen(false);
  }

  function closeMenu() {
    setMobileMenuOpen(false);
    setDropdownOpen(false);
    toggleBtnRef.current?.focus();
  }

  function openTutorial() {
    setTutorialOpen(true);
    closeMenu();
  }

  const isLandingPage = pathname === '/';
  const isSendPage = pathname === '/send';
  const actionHref = isSendPage ? '/receive' : '/send';
  const actionLabel = isSendPage ? 'Receive files' : 'Send files';

  const themeLabels: Record<ThemeMode, { Icon: typeof IconSun; label: string }> = {
    light: { Icon: IconSun, label: 'Light' },
    dark: { Icon: IconMoon, label: 'Dark' },
    system: { Icon: IconMonitor, label: 'System' }
  };
  const ActiveThemeIcon = themeLabels[theme].Icon;

  return (
    <>
      <header className="siteHeader">
        <div className="shell headerInner">
          <Link className="brand" href="/" aria-label="Share Bridge home" onClick={closeMenu}>
            <BrandMark />
            <span>Share Bridge</span>
          </Link>

          <nav className="headerNav desktopNav" aria-label="Primary navigation">
            <Link href="/send" aria-current={pathname === '/send' ? 'page' : undefined}>Send</Link>
            <Link href="/receive" aria-current={pathname === '/receive' ? 'page' : undefined}>Receive</Link>
            <Link href="/offline" aria-current={pathname === '/offline' ? 'page' : undefined}>Hotspot</Link>
            <Link href="/history" aria-current={pathname === '/history' ? 'page' : undefined}>History</Link>
            <Link href="/settings" aria-current={pathname === '/settings' ? 'page' : undefined}>Settings</Link>
            <button type="button" className="navHelpBtn" onClick={openTutorial}>
              <IconHelp />
              <span>How to Use</span>
            </button>
          </nav>

          <div className="headerActions">
            <div className="themeDropdownWrapper" ref={dropdownRef}>
              <button
                type="button"
                className="themeDropdownTrigger"
                onClick={() => setDropdownOpen(!dropdownOpen)}
                aria-expanded={dropdownOpen}
                aria-label="Select theme appearance"
              >
                <ActiveThemeIcon />
                <span className="triggerLabel">{themeLabels[theme].label}</span>
              </button>

              {dropdownOpen && (
                <div className="themeVerticalDropdown" role="menu" aria-label="Theme options">
                  {(['light', 'dark', 'system'] as ThemeMode[]).map((mode) => {
                    const { Icon, label } = themeLabels[mode];
                    return (
                      <button
                        key={mode}
                        type="button"
                        className={`themeDropdownItem ${theme === mode ? 'itemActive' : ''}`}
                        onClick={() => handleThemeChange(mode)}
                        role="menuitem"
                      >
                        <Icon />
                        <span className="itemLabel">{label}</span>
                        {theme === mode && <IconCheck />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <Link className="button buttonPrimary buttonSmall desktopSendBtn" href={actionHref}>
              <span>{actionLabel}</span>
              {isSendPage ? <IconArrowDown /> : <IconArrowRight />}
            </Link>

            <button
              ref={toggleBtnRef}
              type="button"
              className="mobileMenuToggle"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? <IconClose /> : <IconSettings />}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <div className="mobileNavDrawer" role="dialog" aria-modal="true" aria-label="Mobile Navigation Menu">
            <nav className="mobileNavList">
              <Link href="/send" onClick={closeMenu}>Send files</Link>
              <Link href="/receive" onClick={closeMenu}>Receive files</Link>
              <Link href="/offline" onClick={closeMenu}>Offline Hotspot</Link>
              <Link href="/history" onClick={closeMenu}>Transfer history</Link>
              <Link href="/settings" onClick={closeMenu}>Settings</Link>
              <button type="button" className="mobileHelpBtn" onClick={openTutorial}>
                <IconHelp />
                <span>How to Use</span>
              </button>

              <div className="mobileThemeDropdownRow">
                <span className="mobileThemeTitle">Theme Mode</span>
                <div className="themeVerticalList">
                  {(['light', 'dark', 'system'] as ThemeMode[]).map((mode) => {
                    const { Icon, label } = themeLabels[mode];
                    return (
                      <button
                        key={mode}
                        type="button"
                        className={`themeDropdownItem ${theme === mode ? 'itemActive' : ''}`}
                        onClick={() => handleThemeChange(mode)}
                      >
                        <Icon />
                        <span className="itemLabel">{label}</span>
                        {theme === mode && <IconCheck />}
                      </button>
                    );
                  })}
                </div>
              </div>

              <Link className="button buttonPrimary buttonFull" href={actionHref} onClick={closeMenu}>
                <span>{actionLabel}</span>
              </Link>
            </nav>
          </div>
        )}
      </header>

      <nav className="mobileBottomNav" aria-label="Quick navigation">
        <Link className={isLandingPage ? 'bottomNavActive' : ''} href="/" aria-current={isLandingPage ? 'page' : undefined}>
          <IconHome /><small>Home</small>
        </Link>
        <Link className={isSendPage ? 'bottomNavActive' : ''} href="/send" aria-current={isSendPage ? 'page' : undefined}>
          <IconArrowUp /><small>Send</small>
        </Link>
        <Link className={pathname === '/receive' ? 'bottomNavActive' : ''} href="/receive" aria-current={pathname === '/receive' ? 'page' : undefined}>
          <IconArrowDown /><small>Receive</small>
        </Link>
        <Link className={pathname === '/history' ? 'bottomNavActive' : ''} href="/history" aria-current={pathname === '/history' ? 'page' : undefined}>
          <IconClock /><small>History</small>
        </Link>
        <Link className={pathname === '/settings' ? 'bottomNavActive' : ''} href="/settings" aria-current={pathname === '/settings' ? 'page' : undefined}>
          <IconSettings /><small>Settings</small>
        </Link>
      </nav>

      <TutorialModal
        isOpen={tutorialOpen}
        onClose={() => setTutorialOpen(false)}
        autoOpenOnLanding={isLandingPage}
      />
    </>
  );
}
