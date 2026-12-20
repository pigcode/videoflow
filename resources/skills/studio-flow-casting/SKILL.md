---
name: studio-flow-casting
description: 整理外部 Google Flow 等平台的 x4 选角抽卡批次并回流至 VideoFlow 选角画廊
category: 通用技能
license: MIT
---

# 外部选角抽卡批次导入 SOP（VideoFlow）

## 1. 适用场景
- 当角色定妆图、场景底图或无台词空镜在外部平台（如 Google Flow）生成并下载到本地文件夹时，用本流程将其规范化回流至系列共享资产库。

## 2. 导入步骤
1. 调用 `studio_get_context` 获取当前系列 ID 与已有角色列表（`entities`）。
2. 调用 `studio_import_asset`（`target: "batch"`）将本地 `x4` 文件夹批量导入选角批次；若目录内包含 `profile.json` 结构化角色档案，会自动识别并建立对应角色实体（自动剥离原绝对路径）。
3. 提醒用户在「选角画廊」中用 `2×2` / `1:1` 放大对比挑选定妆图，标星并绑定为角色的 `Primary` / `Sheet` / `Angle`。
4. 旧批次使用「归档」而非删除，以便随时对比或恢复。
5. 若角色已有试镜视频，可用 `studio_mutate_entity` 一键抽帧作参考图并裁切干净对白作为默认声线锚点 WAV。
