---
name: stage3d-blocking
description: 用同一片场安排对谈、正反打、视线、手部动作与场记复核
category: 专业影视
license: MIT
---

# 连续场景的排镜与复核

## 先确定空间关系

读 `studio_get_context` 中当前画布的节点、演员和 `revision`。双人对谈先定座位、桌面两侧、门窗、灯光方向和道具状态。既有快照可直接用于排镜。已有场景请复用其场景 ID 和相机，避免逐镜重搭房间。

没有合适片场时，单独提交以下操作，把示例人名换成实际角色名或实体 ID。每次调用 `studio_edit_storyboard` 都传当前 `expectedRevision` 和一个 `ops` 数组。返回的新 `revision` 用于下一次编辑。冲突时重新读取画布。

```json
[{"type":"dialogueStage","title":"档案室","names":["主管","同事"]}]
```

其他场景可单独提交 `[{"type":"buildStage","title":"夜巷","prompt":"雨夜霓虹街巷，两人追逐，低机位，竖屏","names":["侦探","目击人"]}]`。使用本地预设搭景，角色名或实体 ID 最多传三位。要产生运镜深度引导，先在导演台选择 A、B 两个不同机位和时长，再由用户录制。仅创建运镜参考和待重绘草稿。

请用户打开 3D 场景确认角色、朝向、目标物、对话轴和画幅，点「批量同步全部机位」或逐张拍摄。新快照不会替换之前的引用。俯视机位适合检查走位，通常不作为对白的构图。

## 先排演员表演

用户要白模排练、签字接物、眼神或人物走动时，先用 `studio_get_node` 读取 3D 场景入口的 `stage.cast`、`stage.props`、`stage.cameras` 和已有动作。保留既有座位与对话轴。单独调用 `studio_edit_storyboard`，传最新 `expectedRevision` 和下面形式的 `ops`。来源可传当前画布的 `scriptNodeId`，也可直接传 `script`。返回的场景是副本，打开「表演预演」查看。不要调用 `studio_run` 排演。

```json
[{"type":"directPerformance","stageNodeId":"片场入口节点","script":"甲签字，放笔，递表给乙。乙收表入夹并合夹。","seconds":16}]
```

隔桌签字用 `dialogueStage` 的桌、表、笔与文件夹。省略 `actions` 时由本地规则编排。按纸面交接检查 `pick / sign / put / pass / receive / file / close` 的顺序，递和接在时间上要有重叠，文件入夹后另一只手合夹。动作手用 `left` 或 `right`。动作单位为秒，使用演员和道具的 ID 或场上唯一名称。站姿需要自由走位时，可传整组定时 `actions` 取代自动编排。地面使用 X、Z 米坐标，Y 为高度。动作支持 move、gaze、nod、lean、reach、point、relax、speak。手势持续到新手势或放松动作。可用 `cuts` 传入已有机位和切点。不要让角色无故直视镜头。

```json
[{"type":"directPerformance","stageNodeId":"站姿片场入口","seconds":7,"script":"甲走近乙，抬手指向乙，再收手。","actions":[
{"actorId":"甲","kind":"move","start":0.2,"duration":2.5,"to":[-0.3,0,0.25]},
{"actorId":"甲","kind":"gaze","start":1.8,"duration":0.4,"targetId":"乙"},
{"actorId":"甲","kind":"point","start":3,"duration":0.6,"targetId":"乙","hand":"right"},
{"actorId":"乙","kind":"nod","start":4.1,"duration":0.7,"value":9},
{"actorId":"甲","kind":"relax","start":4.8,"duration":0.6,"hand":"right"}
]}]
```

## 从排演创建转绘镜头

用户只要求本地准备时，可在「表演预演 → ComfyUI 转绘」准备逐镜的白模、姿态、深度、遮罩、导演目标和音轨，操作本身不申请资源。查看控制包时区分 CPU 媒体检查、API 图结构检查和真实模型采样。用户要求暂停生成时，禁止调用生成、上传和排队操作。不得将素材自动标记为审核通过。

用 `studio_get_node` 确认 `shotMeta.blocking.control` 的版本、镜头编号、回剪帧号和控制路径。保留控制区间与帧率。实拍定帧对应第一帧保留画面。外观照不能替代正确构图。交接要核对双方接触同一物体、正确用手、目光目标和回坐。真人输出可能漂移，请先在本地比较白模和回片。场记审过后才能归档。未经许可不要用角色素材训练模型。

## 按已拍机位安排动作

重新读上下文。选择含机位信息的 Image 图片节点，或已有项目里的 Stage3D 快照节点。不要把控制整个片场的入口节点当成某个已拍机位。先看 `studio_get_node` 的 `node.stage3d.view`。核对演员和道具 ID、左右关系及画外人物。每个操作单独提交，示例中的 ID 仅用于说明，按实际快照替换。

```json
[{
  "type":"stageShot",
  "stageNodeId":"已拍快照节点 ID",
  "title":"交还文件",
  "entry":"cut",
  "dialogue":"你再仔细看看。",
  "prompt":"两人隔桌而坐，保持同一方向的自然光。",
  "beats":[
    {"startSec":0,"speakerId":"actor-a","listenerId":"actor-b","looks":{"actor-a":"paper","actor-b":"paper"},"action":"签完后松开笔。","gesture":{"actorId":"actor-a","hand":"right","verb":"release","targetId":"pen"}},
    {"startSec":1.5,"speakerId":"actor-a","listenerId":"actor-b","looks":{"actor-a":"actor-b","actor-b":"paper"},"action":"把纸推到对面。","gesture":{"actorId":"actor-a","hand":"left","verb":"push","targetId":"paper"}}
  ]
}]
```

- 省略 `nodeId` 创建新镜头。填写已有 Video 节点 ID 会重新绑定，保留原有视频。不得把新镜头的旧定帧默认为已确认。
- 第一段从 0 秒开始，各段起始时间严格递增并小于镜头时长。无台词可用 `speakerId: null`。视线可指向人、道具、`$camera` 或 `$free`。正反打时一方看向画外的另一人，不能默认改成看镜头。
- `hand` 选 `left`、`right`、`both`。动作选 `touch`、`take`、`release`、`push`、`receive`、`point`、`sign`。在场记的道具交接栏核对开始和结束状态。改变道具状态后，不应直接复用旧图。
- `cut` 保持空间关系并切镜，`continuous` 从同一机位合格尾帧续拍，`insert` 拍动作细节，`reset` 用于明确的新场次或有意重置轴线。避免为跳过告警而重置场次。

## 定帧与视频分开审核

可以单独提交以下操作。它会新建图像草稿节点，并接入该镜头使用的片场快照。用户也可以从场记导入定稿图。

```json
[{"type":"draftFrame","nodeId":"前一步的 shotNodeId"}]
```

1. 用参考图模型将白模构图转换为目标质感。使用入画人物主图，避免多出手臂、人物或换座。用关键帧对照与相邻分镜检查位置和朝向，在固定背景处框选区域。生成指令需遵循实际素材编号。
2. 调用 `studio_get_node` 查看 `assessment`。若 `keyframe.status` 尚未为 `approved`，只说明待核对事项并请用户在场记确认。不能把抽检通过当作人工确认。每次生成或离线打包都限定用户同意的 `nodeIds`。
3. 成片进入新版本后，检查 `assessment.take.scan.alerts` 和末尾一秒。自动检查依据头部朝向、手掌和位置变化，无法证明身份、眼神和手指正确。有疑点时说明时段及建议，不代为复核。
4. 同机位续拍要先复核上镜的所选版本及实际出点。尾段已经跑偏时，选择保留原声换画面、切反应镜、缩短后重审或单独重拍。保留源版本。禁止把错误尾帧向后传递。
