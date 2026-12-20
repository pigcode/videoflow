---
name: storyboard-breakdown
description: 将剧本文本拆解为标准分镜表并批量写入 VideoFlow 画布节点与连线的 SOP
category: 专业影视
license: MIT
---

# 剧本拆解与分镜表生成 SOP（VideoFlow）

## 适用场景
- 已有完整分集剧本或场次文本（`Script` 节点），需要系统拆分为逐镜分镜表，并直接落地为可执行的 VideoFlow 画布节点图。

## 连续场景的分镜字段

同场多人对话需记录角色在画面哪侧、相机在哪侧、每个动作的起始秒、发言人、听者、视线和手接触的对象。道具从上镜出点接到下镜入点。单人近景允许另一人处在画外。镜头变化要注明切镜、同机位续拍、插入特写或场次重置。

已有片场快照时，用 `studio_edit_storyboard` 的 `stageShot` 操作创建或绑定分镜。不要把白模直接交给视频模型。先在场记完成定帧检查。受控镜头由应用根据角色绑定、参考图和发言人计算实际图号与声线编号，避免手工编造编号。未绑定的镜头按下列步骤处理。

## 执行步骤
1. **核对上下文与技术规格**：调用 `studio_get_context` 读取 `series.json` 默认分辨率（`width × height`、`fps`）、当前 `revision` 与 `entities.json` 角色/场景清单，确保拆镜时引用的实体名称与资产库一致。
2. **按情绪与动作断点划镜**：
   - 每个镜头只承载**一个叙事节拍**（一句台词、一次动作或一个反应）。
   - 按 `fps: 24` 估算时长与帧数：快切/反应 `2–3s`（48–72 帧）、常规对白 `4–5s`（96–120 帧）、复杂双人对手戏 `6–8s`（144–192 帧）。
   - 每镜明确标注 `mode`：`Ref2va`（有台词需锁脸锁声线）、`Fl2va`（需精确首尾帧衔接）、`I2v`（无台词由首帧驱动）、`T2v`（纯空镜）、`Lipsync`（口播对口型）。
3. **输出结构化 Markdown 分镜表**：至少包含列：`镜号 | 场次 | 时长(s)/帧数 | 景别与运镜 | 模式 | 画面动作与光影 | 台词/字幕 | 绑定实体与声线`。
4. **校验引用与占位符**：
   - 凡标记 `Ref2va` 的镜头，在提示词中显式使用 `<Picture 1..N>` 与 `<Audio 1..N>` 编号，并提前列出对应的 `refImages[]` 与 `refAudios[]` 顺序。
   - 识别可分流至外部生成的纯空镜（标记 `offloadTarget: "google_flow"`），节省核心 GPU 算力。
5. **批量落画布并排序**：用户确认分镜表后，按场次建立 `Frame` 容器，调用 `studio_edit_storyboard`（携带最新 `expectedRevision`）创建 `Image` / `Audio` / `Video` / `Editor` 节点、合法同通道连线及 `reorderStoryboard` 顺序，同时填充 `shotMeta`（`shotIndex`、`sceneLabel`、`dialogue`、`subtitles`）。

## 约束与避坑
- 常规参考视频先用 4 步试拍，首尾帧衔接用 8 步。逐镜标注开始与结束构图、运动方向和环境声，尽量在动作连续处切镜。
- 利用已有视频补镜时，用 `studio_edit_storyboard` 单独提交 `bridgeShots`，将 `nodeId` 指向切点前一镜，`keepDuration` 指明是否保持片长，`prompt` 写清相机和主体的运动。只在授权范围内生成返回的 `bridgeNodeId`。
- `Image` 关键帧提示词与下游 `Video` 提示词职责分离：前者锁构图、造型与光影，后者锁动作、表情变化与运镜。
- 单条字幕控制在 `<= 16–18` 个汉字，超长台词在 `subtitles[]` 中拆分为多条时间轴。
- 批量写入完成后立即提示先做 `animatic` 预演，再运行 `studio_run`。

## 输出检查清单
- [ ] 分镜表覆盖剧本全部有效剧情与台词，无遗漏或重复。
- [ ] 每镜均具备合理的 `durationSec` / `lengthFrames`、`mode`、景别运镜与 `shotMeta`。
- [ ] 所有 `Ref2va` 镜头的 `<Picture N>` / `<Audio N>` 编号与实体绑定一一对应。
- [ ] 已按场次 `Frame` 整理画布，完成 `Editor` 汇入连线与 `storyboardOrder` 排序。
