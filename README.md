# VideoFlow

本地优先的 AI 视频、短剧与漫剧桌面创作工作台（Electron + React + Vite + TypeScript + `better-sqlite3`）。

> **当前状态**：Phase 0 最小骨架与底层联调阶段（`utilityProcess` 加载预编译 `@pigcode/agent-native` + `better-sqlite3` schema 迁移 + 本地 Streamable HTTP MCP 闭环自检）。面向最终用户的使用手册目录见 [docs/README.md](./docs/README.md)。

## 特点

- **零 Rust 工具链开发**：通过 npm 预编译包 `@pigcode/agent-native`（Node-API v9，附带四平台原生子包）复用 7 类 coding agent 适配器（`acp`、`claude`、`codex`、`cursor`、`muse`、`opencode`、`pi`）与进程树清理能力。
- **进程崩溃隔离**：仅 `src/agent-worker/index.ts`（Electron `utilityProcess`）加载 `@pigcode/agent-native`，异常退出后主进程会自动重拉并执行孤儿进程回收。
- **本地优先存储**：`better-sqlite3`（WAL 模式 + 外键约束 + `PRAGMA user_version` 迁移）管理索引、订单、用量与导演会话状态。
- **MIT 开源许可**：详见 [LICENSE](./LICENSE)。

## 快速开始

环境要求：Node.js `>= 22`、`pnpm`。

```bash
pnpm install
pnpm run dev
```

## 常用脚本

| 命令 | 说明 |
| :--- | :--- |
| `pnpm run dev` | 启动 Electron 开发模式 |
| `pnpm run typecheck` | 运行主进程 / Preload / Renderer TypeScript 检查 |
| `pnpm run lint` | 运行 ESLint |
| `pnpm run test` | 运行 Vitest 单元测试 |
| `pnpm run build` | 使用 `electron-vite` 构建产物至 `out/` |
| `pnpm run test:e2e` | 在真实 Electron `utilityProcess` 中运行 Phase 0 端到端冒烟验证 |
| `pnpm run rebuild:electron` | 按需重编 `better-sqlite3` |
| `pnpm run pack` | 构建并生成未打包目录至 `dist/` |

## 本地联调提示

在非生产环境（`NODE_ENV !== 'production'`）调试本地构建的 `@pigcode/agent-native` `.node` 二进制时，可临时通过环境变量覆盖：

```bash
PIGCODE_AGENT_NATIVE_PATH=/path/to/agent-native.darwin-arm64.node pnpm run dev
```

## 许可证

[MIT](./LICENSE)
