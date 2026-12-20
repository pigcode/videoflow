import { Monitor, Moon, Sun } from 'lucide-react';
import { getNextThemeMode, type ThemeMode } from '../theme';

const THEME_OPTIONS: ReadonlyArray<{
  id: ThemeMode;
  label: string;
  title: string;
  Icon: typeof Moon;
}> = [
  { id: 'dark', label: '暗', title: '暗色主题', Icon: Moon },
  { id: 'light', label: '亮', title: '亮色主题', Icon: Sun },
  { id: 'system', label: '系统', title: '跟随系统主题', Icon: Monitor },
];

export function ThemeToggle({
  mode,
  onChange,
  compact = false,
}: {
  mode: ThemeMode;
  onChange: (next: ThemeMode) => void;
  compact?: boolean;
}) {
  if (compact) {
    const next = getNextThemeMode(mode);
    const Icon = mode === 'dark' ? Moon : mode === 'light' ? Sun : Monitor;
    const label =
      mode === 'dark'
        ? '暗色主题（点击切换亮色）'
        : mode === 'light'
          ? '亮色主题（点击跟随系统）'
          : '跟随系统（点击切换暗色）';
    return (
      <button
        type="button"
        onClick={() => onChange(next)}
        title={label}
        aria-label={label}
        className="vf-btn-ghost titlebar-no-drag h-8 w-8"
      >
        <Icon className="h-4 w-4" />
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-label="主题切换"
      className="titlebar-no-drag inline-flex items-center rounded-lg p-0.5"
      style={{
        background: 'var(--bg-shell)',
        border: '1px solid var(--line-default)',
      }}
    >
      {THEME_OPTIONS.map(({ id, label, title, Icon }) => {
        const active = mode === id;
        return (
          <button
            key={id}
            type="button"
            title={title}
            aria-pressed={active}
            onClick={() => onChange(id)}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] transition-colors hover:text-[var(--ink-primary)]"
            style={{
              background: active ? 'var(--bg-tab-active)' : 'transparent',
              color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
              boxShadow: active ? '0 1px 2px rgba(0, 0, 0, 0.16), inset 0 0 0 1px var(--line-subtle)' : 'none',
            }}
          >
            <Icon className="h-3 w-3" />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
