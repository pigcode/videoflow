import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { type ComponentType, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Position, getBezierPath, type EdgeProps } from '@xyflow/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

type ThemeMode = 'dark' | 'light' | 'system';
type ResolvedTheme = 'dark' | 'light';

interface ThemeModule {
  THEME_BACKGROUND_HEX: Record<ResolvedTheme, string>;
  resolveThemeMode: (mode: ThemeMode, systemTheme?: ResolvedTheme) => ResolvedTheme;
  getNextThemeMode: (mode: ThemeMode) => ThemeMode;
  applyTheme: (mode: ThemeMode, systemTheme?: ResolvedTheme) => ResolvedTheme;
  commitThemeMode: (mode: ThemeMode) => ResolvedTheme;
}

interface ThemeToggleModule {
  ThemeToggle: (props: {
    mode: ThemeMode;
    onChange: (next: ThemeMode) => void;
    compact?: boolean;
  }) => ReactElement<{ title?: string; onClick?: () => void }>;
}

interface AnimatedGlowEdgeModule {
  AnimatedGlowEdge: ComponentType<EdgeProps>;
  default: ComponentType<EdgeProps>;
}

const CSS_PATH = resolve(import.meta.dirname, '../src/renderer/src/index.css');
const THEME_MODULE_PATH = resolve(import.meta.dirname, '../src/renderer/src/theme.ts');
const THEME_TOGGLE_PATH = resolve(import.meta.dirname, '../src/renderer/src/components/ThemeToggle.tsx');
const EDGE_MODULE_PATH = resolve(import.meta.dirname, '../src/renderer/src/components/canvas/AnimatedGlowEdge.tsx');

const cssSource = readFileSync(CSS_PATH, 'utf8');

function extractBlock(css: string, selectorPattern: RegExp): string {
  const match = selectorPattern.exec(css);
  if (!match || match.index === undefined) {
    throw new Error(`Missing CSS block matching ${selectorPattern}`);
  }
  const openBrace = css.indexOf('{', match.index + match[0].length - 1);
  let depth = 0;
  for (let i = openBrace; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  throw new Error(`Unclosed CSS block matching ${selectorPattern}`);
}

function parseCustomProperties(block: string): Record<string, string> {
  const props: Record<string, string> = {};
  for (const match of block.matchAll(/(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g)) {
    props[match[1]] = match[2].trim().replace(/\s+/g, ' ');
  }
  return props;
}

const EXPECTED_DARK_TOKENS: Record<string, string> = {
  '--bg-shell': '#131313',
  '--bg-canvas': '#191919',
  '--bg-surface': '#1c1c1c',
  '--bg-popover': '#202020',
  '--bg-elevated': '#232323',
  '--bg-hover': '#1f1f1f',
  '--bg-tab-active': '#232323',
  '--bg-node': '#222222',
  '--bg-node-selected': '#1d1d1d',
  '--bg-card-start': '#252525',
  '--bg-btn-dark': '#2b2b2b',
  '--bg-chip': '#2b2b2b',
  '--line-shell': '#242424',
  '--line-sidebar': '#262626',
  '--line-canvas': '#2b2b2b',
  '--line-subtle': '#242424',
  '--line-default': '#2e2e30',
  '--line-strong': '#45454a',
  '--line-selected': '#e7e7e7',
  '--ink-primary': '#f5f5f5',
  '--ink-secondary': '#a8a8a8',
  '--ink-muted': '#707070',
  '--accent-edge': '#5ca8f6',
  '--accent-edge-soft': 'rgba(92, 168, 246, 0.16)',
  '--brand': '#5ca8f6',
  '--brand-soft': 'rgba(92, 168, 246, 0.14)',
  '--brand-border': 'rgba(92, 168, 246, 0.45)',
  '--cta-primary-bg': '#f6f6f6',
  '--cta-primary-fg': '#131313',
  '--btn-primary-bg': '#f6f6f6',
  '--btn-primary-fg': '#131313',
  '--btn-primary-hover': '#ffffff',
  '--dot-color': 'rgba(255, 255, 255, 0.09)',
};

const EXPECTED_LIGHT_TOKENS: Record<string, string> = {
  '--bg-shell': '#f5f5f7',
  '--bg-canvas': '#ededf0',
  '--bg-surface': '#ffffff',
  '--bg-popover': '#ffffff',
  '--bg-elevated': '#ececf0',
  '--bg-hover': '#e8e8ec',
  '--bg-tab-active': '#ffffff',
  '--bg-node': '#ffffff',
  '--bg-node-selected': '#ffffff',
  '--bg-card-start': '#e6e6eb',
  '--bg-btn-dark': '#e4e4e9',
  '--bg-chip': '#ededf1',
  '--line-shell': '#e2e2e6',
  '--line-sidebar': '#e2e2e6',
  '--line-canvas': '#d8d8de',
  '--line-subtle': '#e5e5e9',
  '--line-default': '#d4d4da',
  '--line-strong': '#a1a1aa',
  '--line-selected': '#18181b',
  '--ink-primary': '#141416',
  '--ink-secondary': '#52525b',
  '--ink-muted': '#71717a',
  '--accent-edge': '#2563eb',
  '--accent-edge-soft': 'rgba(37, 99, 235, 0.12)',
  '--brand': '#2563eb',
  '--brand-soft': 'rgba(37, 99, 235, 0.10)',
  '--brand-border': 'rgba(37, 99, 235, 0.40)',
  '--cta-primary-bg': '#131313',
  '--cta-primary-fg': '#ffffff',
  '--btn-primary-bg': '#131313',
  '--btn-primary-fg': '#ffffff',
  '--btn-primary-hover': '#262629',
  '--dot-color': 'rgba(20, 20, 22, 0.12)',
};

const SUPPORTING_TOKENS = [
  '--bg-glass',
  '--bg-glass-strong',
  '--bg-scrim',
  '--ok',
  '--ok-soft',
  '--warn',
  '--warn-soft',
  '--err',
  '--err-soft',
  '--info',
  '--info-soft',
  '--port-text',
  '--port-image',
  '--port-video',
  '--port-audio',
  '--shadow-float',
  '--shadow-modal',
];

const originalDocument = Reflect.get(globalThis, 'document');
const originalWindow = Reflect.get(globalThis, 'window');

function setGlobal(name: string, value: unknown): void {
  if (value === undefined) {
    Reflect.deleteProperty(globalThis, name);
  } else {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
}

afterEach(() => {
  setGlobal('document', originalDocument);
  setGlobal('window', originalWindow);
});

describe('dual-theme CSS design tokens (index.css)', () => {
  it('defines exact neutral dark tokens under :root, [data-theme="dark"]', () => {
    const darkBlock = extractBlock(cssSource, /:root\s*,\s*\[data-theme="dark"\]\s*\{/);
    const tokens = parseCustomProperties(darkBlock);
    expect(darkBlock).toMatch(/color-scheme\s*:\s*dark\s*;/);

    for (const [name, expected] of Object.entries(EXPECTED_DARK_TOKENS)) {
      expect(tokens[name], `dark ${name}`).toBe(expected);
    }
    for (const name of SUPPORTING_TOKENS) {
      expect(tokens[name], `dark supporting ${name}`).toBeTruthy();
    }
  });

  it('defines exact neutral light tokens under [data-theme="light"]', () => {
    const lightBlock = extractBlock(cssSource, /(?:^|\n)\[data-theme="light"\]\s*\{/);
    const tokens = parseCustomProperties(lightBlock);
    expect(lightBlock).toMatch(/color-scheme\s*:\s*light\s*;/);

    for (const [name, expected] of Object.entries(EXPECTED_LIGHT_TOKENS)) {
      expect(tokens[name], `light ${name}`).toBe(expected);
    }
    for (const name of SUPPORTING_TOKENS) {
      expect(tokens[name], `light supporting ${name}`).toBeTruthy();
    }
  });

  it('removes legacy warm brown/orange palette values', () => {
    for (const legacyHex of ['#141413', '#f5f4f0', '#d97745', '#c25d2c', '#1a1917', '#f4f2ec']) {
      expect(cssSource.toLowerCase()).not.toContain(legacyHex);
    }
  });

  it('preserves Tailwind v4 @layer components with existing and new reusable primitives', () => {
    const componentsLayer = extractBlock(cssSource, /@layer\s+components\s*\{/);

    const requiredPrimitives = [
      '.vf-float',
      '.vf-float-strong',
      '.vf-card',
      '.vf-btn-primary',
      '.vf-btn-ghost',
      '.vf-btn-outline',
      '.vf-btn-dark',
      '.vf-hero-dots',
      '.vf-folder-silhouette',
      '.vf-otv-card',
      '.vf-port-plus',
      '.vf-agent-orb',
      '.vf-input',
      '.vf-select',
      '.vf-textarea',
      '.vf-pill',
      '.vf-tabular',
    ];

    for (const selector of requiredPrimitives) {
      expect(componentsLayer, `missing ${selector} inside @layer components`).toContain(selector);
    }

    expect(componentsLayer).toContain('var(--bg-btn-dark)');
    expect(componentsLayer).toContain('var(--dot-color)');
    expect(cssSource).toContain('.titlebar-drag');
    expect(cssSource).toContain('.titlebar-no-drag');
    expect(cssSource).toContain('.react-flow__handle');
  });

  it('defines @keyframes vf-edge-pulse and pulse path styling', () => {
    const keyframes = extractBlock(cssSource, /@keyframes\s+vf-edge-pulse\s*\{/);
    expect(keyframes).toContain('stroke-dashoffset');
    expect(cssSource).toContain('.vf-edge-pulse-path');
    expect(cssSource).toContain('vf-edge-pulse');
  });

  it('refines hero dots, folder silhouette, agent orb, and OpenTV onboarding card with sampled dual-theme tokens', () => {
    const darkTokens = parseCustomProperties(extractBlock(cssSource, /:root\s*,\s*\[data-theme="dark"\]\s*\{/));
    const lightTokens = parseCustomProperties(extractBlock(cssSource, /(?:^|\n)\[data-theme="light"\]\s*\{/));
    const componentsLayer = extractBlock(cssSource, /@layer\s+components\s*\{/);

    expect(darkTokens['--hero-top']).toBe('#282828');
    expect(darkTokens['--hero-bottom']).toBe('#373737');
    expect(darkTokens['--hero-border']).toBe('#4b4b4b');
    expect(lightTokens['--hero-top']).toBeTruthy();
    expect(lightTokens['--hero-bottom']).toBeTruthy();
    expect(lightTokens['--hero-border']).toBeTruthy();

    const heroDots = extractBlock(componentsLayer, /\.vf-hero-dots\s*\{/);
    expect(heroDots).toContain('18px 18px');
    expect(heroDots).toContain('var(--hero-top)');
    expect(heroDots).toContain('var(--hero-bottom)');
    expect(heroDots).toContain('var(--hero-border)');

    expect(darkTokens['--folder-top']).toBe('#3a3a3a');
    expect(darkTokens['--folder-mid']).toBe('#2b2b2b');
    expect(darkTokens['--folder-bottom']).toBe('#1a1a1a');
    expect(darkTokens['--folder-highlight']).toBe('#535353');
    expect(darkTokens['--folder-flap']).toBe('#333333');
    expect(lightTokens['--folder-flap']).toBeTruthy();
    expect(componentsLayer).toContain('var(--folder-flap)');
    expect(componentsLayer).toContain('var(--folder-highlight)');

    const agentOrb = extractBlock(componentsLayer, /\.vf-agent-orb\s*\{/);
    expect(agentOrb).toMatch(/width\s*:\s*28px\s*;/);
    expect(agentOrb).toMatch(/height\s*:\s*28px\s*;/);
    for (const hex of ['#3af8e7', '#21a0f3', '#1997f6', '#42ede5']) {
      expect(agentOrb.toLowerCase()).toContain(hex);
    }

    expect(darkTokens['--otv-card-top']).toBe('#303030');
    expect(darkTokens['--otv-card-mid']).toBe('#1f1f1f');
    expect(darkTokens['--otv-card-bottom']).toBe('#1a1a1a');
    expect(darkTokens['--otv-card-border-top']).toBe('#484848');
    expect(lightTokens['--otv-card-top']).toBeTruthy();
    expect(lightTokens['--otv-card-mid']).toBeTruthy();
    expect(lightTokens['--otv-card-bottom']).toBeTruthy();
    expect(lightTokens['--otv-card-border-top']).toBeTruthy();

    const otvCard = extractBlock(componentsLayer, /\.vf-otv-card\s*\{/);
    expect(otvCard).toContain('var(--otv-card-top)');
    expect(otvCard).toContain('var(--otv-card-mid)');
    expect(otvCard).toContain('var(--otv-card-bottom)');
    expect(otvCard).toContain('var(--otv-card-border-top)');
  });
});

describe('theme helpers & ThemeToggle', () => {
  it('exposes exact shell background hex constants for main window syncing', async () => {
    const mod = (await import(THEME_MODULE_PATH)) as ThemeModule;
    expect(mod.THEME_BACKGROUND_HEX).toEqual({ dark: '#131313', light: '#f5f5f7' });
    expect(mod.THEME_BACKGROUND_HEX.dark).toBe(EXPECTED_DARK_TOKENS['--bg-shell']);
    expect(mod.THEME_BACKGROUND_HEX.light).toBe(EXPECTED_LIGHT_TOKENS['--bg-shell']);
  });

  it('resolves and cycles dark / light / system modes cleanly', async () => {
    const mod = (await import(THEME_MODULE_PATH)) as ThemeModule;
    expect(mod.resolveThemeMode('dark', 'light')).toBe('dark');
    expect(mod.resolveThemeMode('light', 'dark')).toBe('light');
    expect(mod.resolveThemeMode('system', 'dark')).toBe('dark');
    expect(mod.resolveThemeMode('system', 'light')).toBe('light');

    expect(mod.getNextThemeMode('dark')).toBe('light');
    expect(mod.getNextThemeMode('light')).toBe('system');
    expect(mod.getNextThemeMode('system')).toBe('dark');
  });

  it('applies data-theme and colorScheme immediately and stays safe without document', async () => {
    const mod = (await import(THEME_MODULE_PATH)) as ThemeModule;
    expect(mod.applyTheme('light')).toBe('light');

    const fakeDoc = {
      documentElement: {
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
      },
    };
    setGlobal('document', fakeDoc);

    expect(mod.applyTheme('light', 'dark')).toBe('light');
    expect(fakeDoc.documentElement.dataset.theme).toBe('light');
    expect(fakeDoc.documentElement.style.colorScheme).toBe('light');

    expect(mod.applyTheme('system', 'dark')).toBe('dark');
    expect(fakeDoc.documentElement.dataset.theme).toBe('dark');
    expect(fakeDoc.documentElement.style.colorScheme).toBe('dark');
  });

  it('commits theme mode immediately to DOM, localStorage, and window.videoflow.setTheme', async () => {
    const mod = (await import(THEME_MODULE_PATH)) as ThemeModule;
    const stored = new Map<string, string>();
    const setTheme = vi.fn(async () => {});
    const fakeDoc = {
      documentElement: {
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
      },
    };
    setGlobal('document', fakeDoc);
    setGlobal('window', {
      localStorage: {
        getItem: (k: string) => stored.get(k) ?? null,
        setItem: (k: string, v: string) => {
          stored.set(k, v);
        },
      },
      matchMedia: (query: string) => ({
        matches: query.includes('light'),
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      videoflow: { setTheme },
    });

    expect(mod.commitThemeMode('light')).toBe('light');
    expect(fakeDoc.documentElement.dataset.theme).toBe('light');
    expect(stored.get('videoflow.ui.theme')).toBe('light');
    expect(setTheme).toHaveBeenCalledWith('light');

    expect(mod.commitThemeMode('system')).toBe('light');
    expect(fakeDoc.documentElement.dataset.theme).toBe('light');
    expect(stored.get('videoflow.ui.theme')).toBe('system');
    expect(setTheme).toHaveBeenCalledWith('system');
  });

  it('renders ThemeToggle in segmented and compact modes with accurate active state', async () => {
    const { ThemeToggle } = (await import(THEME_TOGGLE_PATH)) as ThemeToggleModule;
    const onChange = vi.fn();
    const segmentedHtml = renderToStaticMarkup(
      React.createElement(ThemeToggle, { mode: 'light', onChange }),
    );
    expect(segmentedHtml).toContain('暗');
    expect(segmentedHtml).toContain('亮');
    expect(segmentedHtml).toContain('系统');
    expect(segmentedHtml.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(segmentedHtml).toContain('var(--bg-tab-active)');

    const compactEl = ThemeToggle({ mode: 'dark', onChange, compact: true });
    expect(compactEl.props.title).toContain('暗色');
    compactEl.props.onClick?.();
    expect(onChange).toHaveBeenCalledWith('light');
  });
});

describe('AnimatedGlowEdge', () => {
  function makeEdgeProps(overrides: Partial<EdgeProps> = {}): EdgeProps {
    return {
      id: 'edge-1',
      source: 'node-a',
      target: 'node-b',
      sourceX: 120,
      sourceY: 80,
      targetX: 360,
      targetY: 200,
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
      selected: false,
      animated: false,
      ...overrides,
    };
  }

  it('exports the same component as named and default export', async () => {
    const mod = (await import(EDGE_MODULE_PATH)) as AnimatedGlowEdgeModule;
    expect(mod.default).toBe(mod.AnimatedGlowEdge);
  });

  it('renders a smooth bezier base hairline and animated accent pulse overlay', async () => {
    const { AnimatedGlowEdge } = (await import(EDGE_MODULE_PATH)) as AnimatedGlowEdgeModule;
    const props = makeEdgeProps();
    const [expectedPath] = getBezierPath({
      sourceX: props.sourceX,
      sourceY: props.sourceY,
      sourcePosition: props.sourcePosition,
      targetX: props.targetX,
      targetY: props.targetY,
      targetPosition: props.targetPosition,
    });

    const html = renderToStaticMarkup(
      React.createElement('svg', null, React.createElement(AnimatedGlowEdge, props)),
    );

    expect(html).toContain(`d="${expectedPath}"`);
    expect(html).toContain('var(--line-strong)');
    expect(html).toContain('vf-edge-pulse-path');
    expect(html).not.toContain('drop-shadow');
  });

  it('switches base stroke to --accent-edge when animated', async () => {
    const { AnimatedGlowEdge } = (await import(EDGE_MODULE_PATH)) as AnimatedGlowEdgeModule;
    const html = renderToStaticMarkup(
      React.createElement('svg', null, React.createElement(AnimatedGlowEdge, makeEdgeProps({ animated: true }))),
    );
    expect(html).toContain('var(--accent-edge)');
    expect(html).toContain('vf-edge-pulse-path');
  });

  it('switches base stroke to --accent-edge and adds glow filter when selected (including horizontal edges)', async () => {
    const { AnimatedGlowEdge } = (await import(EDGE_MODULE_PATH)) as AnimatedGlowEdgeModule;
    const html = renderToStaticMarkup(
      React.createElement(
        'svg',
        null,
        React.createElement(
          AnimatedGlowEdge,
          makeEdgeProps({ selected: true, sourceY: 160, targetY: 160, style: { stroke: 'var(--port-image)' } }),
        ),
      ),
    );
    expect(html).toContain('var(--accent-edge)');
    expect(html).toContain('drop-shadow');
    expect(html).toContain('vf-edge-pulse-path');
  });

  it('respects custom idle style.stroke when neither selected nor animated', async () => {
    const { AnimatedGlowEdge } = (await import(EDGE_MODULE_PATH)) as AnimatedGlowEdgeModule;
    const html = renderToStaticMarkup(
      React.createElement(
        'svg',
        null,
        React.createElement(AnimatedGlowEdge, makeEdgeProps({ style: { stroke: 'var(--port-audio)' } })),
      ),
    );
    expect(html).toContain('var(--port-audio)');
  });
});
