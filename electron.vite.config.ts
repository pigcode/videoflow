import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

export default defineConfig({
  main: {
    plugins: [
      {
        name: 'local-portrait',
        buildStart() {
          if (process.platform !== 'darwin') return;
          const output = resolve(__dirname, 'resources/bin/videoflow-portrait');
          mkdirSync(resolve(__dirname, 'resources/bin'), { recursive: true });
          rmSync(output, { force: true });
          // Keep the rest of VideoFlow buildable without the macOS developer tools.
          const tools = spawnSync('/usr/bin/xcode-select', ['-p']);
          if (tools.status !== 0) {
            this.warn('未安装开发者工具，保留手动导入定型图。');
            return;
          }
          const build = spawnSync(
            '/usr/bin/xcrun',
            [
              'swiftc',
              '-O',
              '-target',
              (process.arch === 'x64' ? 'x86_64' : 'arm64') + '-apple-macosx12.0',
              resolve(__dirname, 'native/portrait.swift'),
              '-o',
              output,
            ],
            { encoding: 'utf8' },
          );
          if (build.status !== 0) {
            rmSync(output, { force: true });
            this.warn('本机构建不含自动去背景功能。' + (build.stderr || build.error?.message || ''));
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared'),
      },
    },
    build: {
      externalizeDeps: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          'agent-worker': resolve(__dirname, 'src/agent-worker/index.ts'),
          'continuity-worker': resolve(__dirname, 'src/main/continuity/worker.ts'),
          'codex-relay': resolve(__dirname, 'src/main/director/codex-relay.ts'),
        },
        external: ['@pigcode/agent-native', 'better-sqlite3'],
      },
    },
  },
  preload: {
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared'),
      },
    },
    build: {
      externalizeDeps: false,
      isolatedEntries: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: 'index.cjs',
        },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared'),
        '@renderer': resolve(__dirname, 'src/renderer/src'),
      },
    },
    plugins: [react(), tailwindcss()],
  },
});
