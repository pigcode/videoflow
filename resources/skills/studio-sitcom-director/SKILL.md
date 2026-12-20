---
name: studio-sitcom-director
description: 4–10 分钟系列情景剧导演 SOP（Series → Episode、Ref2VA 锁脸锁声线、4 步粗抽 → 8 步精修、Animatic 预演）
category: 专业影视
license: MIT
---

# 系列情景剧导演流程（VideoFlow）

## 1. 先读上下文与视觉圣经
- 开始拆镜或修改前，先调用 `studio_get_context` 获取当前绑定系列/单集摘要、`series-bible.md` 片段、镜头列表与 `revision`。
- 如涉及角色/声线/场景一致性，确认 `library/entities.json` 中每个出场角色都有稳定的参考图（`Primary` / `Sheet`）与默认声线锚点 WAV。

## 2. 拆镜与 `<Picture N>` / `<Audio N>` 绑定
- 每个对白镜默认使用 `mode: "Ref2va"`、`nativeAudio: true`（保留音画同出原轨）、`fps: 24`。
- 按中文台词估算时长：短反应镜 `3s`（72 帧），常规一句台词 `5s`（120 帧），长对白/双人对手戏 `8s`（192 帧）。
- 提示词中引用的 `<Picture 1..N>` 与 `<Audio 1..N>` 编号必须严格对齐该镜头绑定的 `refImages[]` 与 `refAudios[]` 数量。
- 使用 `studio_edit_storyboard` 批量写入时务必带上最新 `expectedRevision`；遇到 `CanvasRevisionConflict` 时重新 `studio_get_context` 后合并修改。

## 3. 省算力三段式抽卡漏斗
1. **0 算力预检 + Animatic 预演**：先调用 `studio_export(format="animatic")` 核对节奏、台词与字幕断行，避免忘绑声线或提示词笔误白烧 GPU。
2. **默认 4 步粗抽**：先对中远景/常规镜头设 `steps: 4` 抽卡挑演技、口型与不串声；4 步过关即可直接定稿（相比 8 步立省约 49% 算力）。
3. **定向同 Seed 升 8 步**：仅对特写/高光镜保留原 `seed` 切 `steps: 8` 精修。提醒用户 4 步（`v1.0`）与 8 步（`v1.1`）为不同 LoRA 权重，构图接近但不逐像素一致。

## 4. 审批、异步与废片复用
- 调用 `studio_run` 默认异步返回 `orderIds` / `estimatedCu` / `estimatedUsd`，不要阻塞等待；用 `studio_job_status` 查询进度。
- 整集 28+ 镜头优先建议用 `studio_export(format="batch_package")` 导出离线 `batch_jobs.json`（可均衡拆为 `N` 份分片）跑完后用 `batch_import` 增量回流。
- 废片不删除：优质表情帧用 `studio_mutate_entity` 抽作参考图，干净对白裁切作声线锚点，无台词好画面移入系列空镜库复用。
