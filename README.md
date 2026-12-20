# VideoFlow

VideoFlow 是一款本地优先的 AI 视频、短剧和漫剧桌面工作台。你可以在同一个系列中为多集共用角色和素材，用自然语言与导演协作，在节点画布上安排镜头，再用时间线剪辑、加字幕和导出成片。

当前为本地测试版。基础编辑和本地媒体导出无需云账户。使用导演、云模型或 GPU 时，需要自行配置相应的工具和服务。详见[使用手册](./docs/README.md)。

## 快速开始

使用 Node.js 22 或更新版本及 pnpm。桌面端采用 Electron、React、Vite、TypeScript 和 `better-sqlite3`。导演通过预编译的 `@pigcode/agent-native` 连接本地 Agent，常规安装无需 Rust 工具链。

```sh
pnpm install --frozen-lockfile
pnpm run dev
```

要检测镜头、抽帧、生成质检拼图或导出视频，请准备可用的 FFmpeg 和 FFprobe。应用优先使用手动选择的程序，再查找系统 PATH 和已安装的托管版。当前内置清单没有已发布的托管构建，下载入口会显示「托管版暂未发布」。

## 创作功能

- **系列与剧集**　首页可新建独立剧集，也可在「项目」里建立系列文件夹。系列共享角色、声线、场景、空镜和视觉圣经。支持共享库标签页、跨集引用查询、选角批次、星标、对比、归档、回收站和跨文件夹移动。移动时按 SHA-256 去重所引用的共享文件。
- **画布与版本**　同一集可有多张画布。支持文本、脚本、导演、图像、视频、音频、合成输出、3D 场景、Colab 插件和分组框十类节点。支持连线指定首尾帧、拖入本地素材、分组、撤销与重做、A/B 分支和历史版本。附竖屏短剧、漫剧、数字人、双模型对比四套工作流，也可保存自定义模板。
- **导演协作**　面板可悬浮或停靠。用 `/` 选择技能，或从「插件扩展」搜索内置的 18 个技能。独立的 Electron 工作进程加载原生模块，内置 MCP 服务提供 10 个工具。每轮绑定系列、单集和画布，按 CU 与美元估算检查生成预算，默认逐次确认。
- **专业工作台**　3D 虚拟片场可保存场景和快照。拉片改片可检测切点、审核镜头并将通过的镜头送回当前画布。互动影游可关联片段、模拟分支并导出离线 HTML 或 ZIP。时间线可裁剪、切分、调速、调色、叠化、混音并导出母版、动态分镜及质检拼图。
- **外观和存储**　支持暗色、亮色和跟随系统。作品保存在本地系列目录，应用索引、订单和用量使用 SQLite。支持只读导入 OpenTV 项目及导出 `.videoflow.zip`。设置页的凭据使用系统密钥环加密保存。

## 可选算力

内置模型目录提供 56 条预设，涵盖 ComfyUI、MiniMax、Gemini、AtlasCloud、Fal、OpenAI 兼容接口和 WaveSpeed。预设用于选择模型，实际可用性取决于账户、地域、接口版本和工作流。部分 ComfyUI 模型需要自行提供 API 格式工作流。方舟视频接口需要单独启用并填写视频模型或接入点 ID。

ComfyUI 支持多端点排队、上传复用、WebSocket 预览、按订单中断及断线续查。内置 MiniMax H3 参考生视频和首尾帧工作流。可选的 `google-colab-cli` 通过本地端口转发接入远端 ComfyUI，也支持远程脚本。离线批处理包可分片并回流。可选的 `colab-mcp` 默认关闭。`google-colab-cli`、`colab-mcp`、`sculta` 和模型权重均需独立准备。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `pnpm run dev` | 启动开发模式 |
| `pnpm run typecheck` | 检查主进程、预加载脚本、渲染进程与测试类型 |
| `pnpm run lint` | 运行 ESLint |
| `pnpm run test` | 运行单元与集成测试，本地媒体测试需要 FFmpeg 和 FFprobe |
| `pnpm run build` | 构建至 `out/`，先执行此命令再运行以下 Electron 测试 |
| `pnpm run test:e2e` | 验证原生 Agent 工作进程、工具调用与异常恢复 |
| `pnpm run test:e2e:phase1` | 验证作品、批处理、字幕、母版和媒体分段读取 |
| `pnpm run test:e2e:studio` | 用 Playwright 驱动 Electron，验证连线、分组、双主题、导演审批、草稿、上传与订单恢复 |
| `pnpm run rebuild:electron` | 按需重编 `better-sqlite3` |
| `pnpm run pack` | 在 `dist/` 生成当前平台的应用目录 |

Electron 测试在隔离目录中使用本地模拟 Agent 和媒体服务，不需要付费密钥。可将 `VIDEOFLOW_QA_OUTPUT` 设为截图目录。将 `VIDEOFLOW_E2E_APP` 设为打包程序的可执行文件路径，可以对该程序运行界面测试。

开发联调时可通过环境变量 `PIGCODE_AGENT_NATIVE_PATH` 临时指定自己构建的本地原生模块。常规运行使用已发布的预编译包。

## 许可证

[MIT](./LICENSE)
