---
name: canvas-wiring-auditor
description: 提交批量生成前审计画布节点连线、端口通道、Ref2VA/FL2VA 占位符引用与资产路径完整性
category: 通用技能
license: MIT
---

# 画布连线与引用完整性审计 SOP（VideoFlow）

## 适用场景
- 在执行 `studio_run` 或导出离线 `batch_package` 之前，进行 0 算力静态体检，防止漏绑参考图、声线编号错位或断线浪费 GPU/API 费用。
- 适用于多人协作改稿、模板套用或大规模拆镜后的最终核查。

## 执行步骤
1. **拉取全量上下文**：调用 `studio_get_context` 获取当前单集画布 `nodes`、`edges`、`revision` 与实体库 `entities`，必要时用 `studio_get_node` 逐个抽查高成本 `Video` 节点。
2. **核查拓扑与端口通道**：
   - 确认每条边的 `fromNodeId` / `toNodeId` 均存在且无自环、无有向环。
   - 核对通道严格匹配（`Text↔Text`、`Image↔Image`、`Audio↔Audio`、`Video↔Video`），`Frame` 容器不参与数据连线。
   - 找出孤立的 `Video` / `Audio` 节点或未接入最终 `Editor` 节点的成片分支（刻意标记为 A/B 对比或弃用者除外）。
3. **核查 `<Picture N>` 与 `<Audio N>` 槽位对齐**：
   - 扫描每个 `Video` 节点提示词中的 `<Picture N>` 与 `<Audio N>`（1-based 索引）。
   - 核实 `N <= refImages.length` 与 `N <= refAudios.length`，且不存在引用了未绑定或路径失效的资产文件。
   - `Fl2va` 模式必须同时具备首帧与尾帧；`I2v` 必须具备首帧；`Lipsync` 必须具备画面与音频；`Ref2va` 至少绑定一张参考图与一段声线（若 `nativeAudio: true`）。
4. **核查参数与成本边界**：
   - 核对 `width × height`、`fps` 是否与系列 `series.json` 一致，是否存在异常 `lengthFrames`（如单镜过长导致显存溢出）。
   - 检查是否误将全部常规镜头直接设为 `steps: 8`（建议先 4 步粗抽）。
5. **输出分级修复清单**：按 `阻塞（Error）`、`告警（Warning）`、`优化建议（Info）` 汇总节点 ID、问题原因与最小修复动作；经用户确认后用 `studio_edit_storyboard` 一次性修复。

## 约束与避坑
- 审计阶段只读不写，**不得**擅自触发 `studio_run` 或删除用户已有 `Take`。
- 发现 `expectedRevision` 变化时，先重新 `studio_get_context` 再应用修复。
- 区分「空镜外部分流节点（`offloadTarget`）」与「未配置模型节点」，不要误报阻塞。

## 输出检查清单
- [ ] 无悬空边、无通道错配、无循环依赖。
- [ ] 所有 `<Picture N>` / `<Audio N>` 引用编号均严格落在绑定数组范围内。
- [ ] `Ref2va` / `Fl2va` / `I2v` / `Lipsync` 必填输入全部就绪。
- [ ] 分辨率、帧率、步数与系列默认及预算策略一致，已给出清晰分级报告。
