import { useCallback, useEffect, useRef, useState } from 'react';

export type ThemeMode = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';

export const THEME_BACKGROUND_HEX: Record<ResolvedTheme, string> = {
  dark: '#131313',
  light: '#f5f5f7',
};

const STORAGE_KEY = 'videoflow.ui.theme';

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'dark' || value === 'light' || value === 'system';
}

function readStoredMode(): ThemeMode {
  if (typeof window === 'undefined') return 'dark';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (isThemeMode(raw)) {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'dark';
}

function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || !window.matchMedia) return 'dark';
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function resolveThemeMode(mode: ThemeMode, systemTheme: ResolvedTheme = getSystemTheme()): ResolvedTheme {
  return mode === 'system' ? systemTheme : mode;
}

export function getNextThemeMode(mode: ThemeMode): ThemeMode {
  return mode === 'dark' ? 'light' : mode === 'light' ? 'system' : 'dark';
}

export function applyTheme(mode: ThemeMode, systemTheme?: ResolvedTheme): ResolvedTheme {
  const resolved = resolveThemeMode(mode, systemTheme);
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
  }
  return resolved;
}

function persistStoredMode(mode: ThemeMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

export function commitThemeMode(mode: ThemeMode, onHostSynced?: () => void): ResolvedTheme {
  persistStoredMode(mode);
  const resolved = applyTheme(mode);
  if (typeof window !== 'undefined' && window.videoflow?.setTheme) {
    void Promise.resolve(window.videoflow.setTheme(mode))
      .then(() => {
        onHostSynced?.();
      })
      .catch(() => {});
  }
  return resolved;
}

export function useTheme() {
  const [mode, setModeState] = useState<ThemeMode>(() => {
    const initial = readStoredMode();
    applyTheme(initial);
    return initial;
  });

  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => getSystemTheme());
  const modeRef = useRef<ThemeMode>(mode);
  const mountedRef = useRef(true);
  const userChangedRef = useRef(false);

  const resolved: ResolvedTheme = resolveThemeMode(mode, systemTheme);

  useEffect(() => {
    modeRef.current = mode;
    applyTheme(mode, systemTheme);
  }, [mode, systemTheme]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (e: MediaQueryListEvent) => setSystemTheme(e.matches ? 'light' : 'dark');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.videoflow?.getSetting) return;
    let cancelled = false;
    void window.videoflow
      .getSetting<string>('ui.theme')
      .then((saved) => {
        if (cancelled || userChangedRef.current) return;
        if (isThemeMode(saved)) {
          setModeState(saved);
          persistStoredMode(saved);
          applyTheme(saved);
        }
      })
      .catch(() => {
        // ignore
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const setMode = useCallback((next: ThemeMode) => {
    userChangedRef.current = true;
    modeRef.current = next;
    setModeState(next);
    const resolvedNext = commitThemeMode(next, () => {
      if (mountedRef.current && modeRef.current === 'system') {
        const synced = getSystemTheme();
        setSystemTheme(synced);
        applyTheme('system', synced);
      }
    });
    if (next === 'system') {
      setSystemTheme(resolvedNext);
    }
  }, []);

  const cycleMode = useCallback(() => {
    setMode(getNextThemeMode(modeRef.current));
  }, [setMode]);

  return { mode, resolved, setMode, cycleMode };
}
