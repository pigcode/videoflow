---
name: studio-short-drama
description: 竖屏 9:16 短剧与漫剧快节奏钩子拆镜、多 Take 对比与母版输出 SOP
category: 短剧漫剧
license: MIT
---

# 竖屏短剧 / 漫剧快节奏 SOP（VideoFlow）

## 1. 画面与节奏基线
- 默认竖屏 `9:16`（如 `768×1344`）或横屏 `16:9`（`1344×768`），以系列 `series.json` 为准。
- 前 3 秒必须出现强视觉钩子或高冲突台词；单镜尽量控制在 `3s–5s`，用正反打、特写与空镜转场制造爽点节奏。

## 2. 一致性与分流
- 有台词镜头优先走 `Ref2va`（音画同出、锁脸锁声线），无台词空镜/转场可标记 `offloadTarget: "google_flow"` 外部分流，把 GPU 算力留给核心对白镜。
- 对高价值镜头一次规划 2–4 个不同 `seed` 的 `Take`，在检查器中对比演技、口型与情绪后标记标签（`口型好`、`演技好`、`可作空镜`、`声线佳`、`串脸`）。

## 3. 质检与成片交付
- 先生成 `studio_export(format="qc_sheet")` 多格质检图检查跨镜服装/光影/脸型漂移。
- 导出母版前确认字幕（每行尽量 `<= 16–18` 个汉字）与人物花字 `titleCard` 位置；如本机 FFmpeg 无 `libass`，使用 `hard_png_overlay`（Chromium Canvas 透明 PNG 叠加）确保中文清晰不乱码。
