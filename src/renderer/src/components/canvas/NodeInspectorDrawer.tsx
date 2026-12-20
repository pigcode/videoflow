import {RoleBindings} from '../identity/RoleBindings';
import {selectedCast} from '@shared/identity';
import type {SpaceLaunch} from '@shared/space/types';
import { frameSlots, frameWorkflow, withVideoMode } from '@shared/frames';
import { editCanvas, waitForCanvasEdits } from '../../canvas-edits';
import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  Clapperboard,
  Copy,
  Cpu,
  FolderOpen,
  FolderUp,
  GitBranch,
  Image as ImageIcon,
  Play,
  Recycle,
  Scissors,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { createMediaUrl, uuidv7 } from '@shared/ids';
import type {
  CanvasDocument,
  CanvasNode,
  ColabGpuTier,
  ColabSessionInfo,
  EpisodeRecord,
  PreflightResult,
  SeriesDetail,
  TakeTag,
  VideoMode,
} from '@shared/studio-types';

const ALL_TAKE_TAGS: TakeTag[] = ['口型好', '演技好', '可作空镜', '声线佳', '串脸'];

function suggestSec(dialogue: string): 3 | 4 | 5 | 8 {
  const clean = dialogue.replace(/[\s，。！？、；：“”‘’（）()[\]【】,.!?;:'"-]+/g, '');
  if (!clean) return 3;
  const est = clean.length / 4.5;
  if (est <= 3.2) return 3;
  if (est <= 4.3) return 4;
  if (est <= 5.6) return 5;
  return 8;
}

export function NodeInspectorDrawer({
  detail,
  episode,
  canvas,
  canvasId = 'main',
  node,
  colabSessions = [],
  embedded = false,
  onToggleColab,
  onStudioTask,
  onOpenStage3D,
  onOpenContinuity,
  onClose,
  onRefreshSeriesDetail,
  onCanvasUpdated,
  onOrdersUpdated,
  onNotify,
}: {
  detail: SeriesDetail;
  episode: EpisodeRecord;
  canvas: CanvasDocument;
  canvasId?: string;
  node: CanvasNode;
  colabSessions?: ColabSessionInfo[];
  embedded?: boolean;
  onStudioTask?:(s:SpaceLaunch)=>void;
  onToggleColab?: (nodeId: string, action: 'start' | 'stop' | 'run_script') => void;
  onOpenStage3D?: (sceneId: string) => void;
  onOpenContinuity?: () => void;
  onClose: () => void;
  onRefreshSeriesDetail?: () => Promise<void>;
  onCanvasUpdated: (ep: EpisodeRecord, c: CanvasDocument) => void;
  onOrdersUpdated: () => Promise<void>;
  onNotify: (msg: string) => void;
}) {
  const seriesId = detail.series.id;
  const [drawCount, setDrawCount] = useState(2);
  const [preflight, setPreflight] = useState<PreflightResult | null>(null);
  const [dupPrompt, setDupPrompt] = useState<{ takeId: string; suggestedSeed: number } | null>(null);
  const [unknownPrompt, setUnknownPrompt] = useState<string | null>(null);
  const [customFramesMode, setCustomFramesMode] = useState(false);

  const [draftTitle, setDraftTitle] = useState(node.title);
  const [draftPrompt, setDraftPrompt] = useState(node.prompt ?? '');
  const [draftDialogue, setDraftDialogue] = useState(node.shotMeta?.dialogue ?? '');
  const draftTimers = useRef<Record<string, number>>({});

  useEffect(() => {
    setDraftTitle(node.title);
    setDraftPrompt(node.prompt ?? '');
    setDraftDialogue(node.shotMeta?.dialogue ?? '');
  }, [node.id]);

  useEffect(() => {
    if (!draftTimers.current.title) setDraftTitle(node.title);
  }, [node.title]);
  useEffect(() => {
    if (!draftTimers.current.prompt) setDraftPrompt(node.prompt ?? '');
  }, [node.prompt]);
  useEffect(() => {
    if (!draftTimers.current.dialogue) setDraftDialogue(node.shotMeta?.dialogue ?? '');
  }, [node.shotMeta?.dialogue]);

  const isVideo = node.kind === 'Video' && Boolean(node.video) && Boolean(node.shotMeta);
  const slots = frameSlots(node, canvas.edges);
  const fixedFrameSteps = frameWorkflow(node.video);
  const isColabPlugin = node.kind === 'ColabPlugin' && Boolean(node.plugin);
  const isDirector = node.kind === 'Director';
  const isStage3D = node.kind === 'Stage3D';
  const matchedColab = node.plugin
    ? colabSessions.find((s) => s.name === node.plugin?.sessionName) ?? null
    : null;
  const fps = node.video?.fps || 24;
  const lengthFrames = node.video?.lengthFrames ?? 120;
  const secFloat = lengthFrames / fps;
  const presetMatch = [3, 4, 5, 8].find((s) => Math.abs(s - secFloat) < 0.05);

  useEffect(() => {
    setCustomFramesMode(presetMatch === undefined && isVideo);
  }, [node.id, isVideo, presetMatch]);

  useEffect(() => {
    setPreflight(null);
    setDupPrompt(null);
    setUnknownPrompt(null);
    if (isVideo) {
      void window.videoflow
        .preflightShot(seriesId, episode.id, node.id, canvasId)
        .then(setPreflight)
        .catch(() => {});
    }
  }, [
    seriesId,
    episode.id,
    node.id,
    canvasId,
    canvas.revision,
    detail.entities,
    isVideo,
    node.prompt,
    node.video?.lengthFrames,
    node.video?.refImages.length,
    node.video?.refAudios.length,
  ]);

  const mutate = async (ops: Parameters<typeof window.videoflow.mutateCanvas>[3]) => {
    const res = await editCanvas(canvas, ops);
    onCanvasUpdated(res.episode, res.canvas);
    return res;
  };

  const updateNode = (patch: Partial<CanvasNode>) =>
    mutate([{ type: 'updateNode', nodeId: node.id, patch }]);

  const updateVideo = (patch: Partial<NonNullable<CanvasNode['video']>>) => {
    if (!node.video) return Promise.resolve();
    return updateNode({ video: { ...node.video, ...patch } });
  };

  const updateShotMeta = (patch: Partial<NonNullable<CanvasNode['shotMeta']>>) => {
    if (!node.shotMeta) return Promise.resolve();
    return updateNode({ shotMeta: { ...node.shotMeta, ...patch } });
  };

  const scheduleDraft = (key: 'title' | 'prompt' | 'dialogue', fn: () => Promise<unknown>) => {
    if (draftTimers.current[key]) window.clearTimeout(draftTimers.current[key]);
    draftTimers.current[key] = window.setTimeout(() => {
      delete draftTimers.current[key];
      void fn();
    }, 450);
  };

  const flushDraft = (key: 'title' | 'prompt' | 'dialogue', fn: () => Promise<unknown>) => {
    if (draftTimers.current[key]) {
      window.clearTimeout(draftTimers.current[key]);
      delete draftTimers.current[key];
    }
    void fn();
  };

  const runShot = async (opts: { steps?: number; count?: number; forceNewSeed?: boolean; confirmNewDespiteUnknown?: boolean }) => {
    setDupPrompt(null);
    setUnknownPrompt(null);
    try {
      await waitForCanvasEdits(canvas);
      if(node.kind==='Image'&&onStudioTask){
        const pref=await window.videoflow.getSetting<{providerId:string;modelId?:string}>('media.default.Image');
        const id=node.compute?.providerId||pref?.providerId;
        if(id?.startsWith('agent:')){
           const sources=canvas.edges.filter(a=>a.toNodeId===node.id&&a.fromChannel==='Image').map(a=>a.fromNodeId);
           if(!sources.length&&node.outputPath)sources.push(node.id);
           const modelId=node.compute?.modelId||(pref?.providerId===id?pref.modelId:undefined);
           onStudioTask({mode:'image',targetId:node.id,prompt:draftPrompt,sources,route:{instanceId:id.slice(6),modelId:modelId==='@default'?undefined:modelId}});return;
        }
      }
      const res = await window.videoflow.runWorkflow(seriesId, episode.id, { canvasId, nodeIds: [node.id], ...opts });
      await onOrdersUpdated();
      if (res.preflightErrors.length > 0) {
        onNotify(`预检未通过：${res.preflightErrors[0].errors.join('；')}`);
      } else if (res.duplicateTakes.length > 0) {
        setDupPrompt(res.duplicateTakes[0]);
      } else if (res.unknownOrders.length > 0) {
        setUnknownPrompt(res.unknownOrders[0].orderId);
      } else if (res.reusedOrderIds.length > 0) {
        onNotify(`已复用在途订单 ${res.reusedOrderIds[0].slice(-6)} 继续轮询`);
      } else if (res.skippedOffloadNodeIds.length > 0) {
        onNotify('该镜头已标记为外部分流（Google Flow），已跳过队列');
      } else {
        onNotify(`已加入队列：${res.orderIds.length} 单，预估 ${res.estimatedCu} CU`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    }
  };

  const entityImages = detail.entities.flatMap((e) =>
    e.images.map((i) => ({ label: `${e.name} · ${i.role}`, assetPath: i.assetPath })),
  );
  const entityVoices = detail.entities.flatMap((e) =>
    e.voiceAnchors.map((v) => ({ label: `${e.name} · ${v.label ?? '声线'}`, assetPath: v.assetPath })),
  );
  const lock = node.consistencyLock ?? canvas.consistencyLock ?? detail.series.consistencyLock;
  const fixedUses=node.shotMeta?.blocking?(preflight?.characterReferences??[]).map(v=>({entityId:v.entityId,use:v.picture?(v.voice?'both' as const:'face' as const):'voice' as const})):
    selectedCast({...node,prompt:draftPrompt},detail.entities,canvas,detail.series.consistencyLock)
       .filter(ref=>node.characterCast!=null||detail.entities.find(a=>a.id===ref.entityId)?.identity);
  const customWorkflow = (node.video ?? node.compute)?.customWorkflowJson;
  const activeTake =
    node.takes.find((t) => t.takeId === node.selectedTakeId) ?? node.takes[node.takes.length - 1] ?? null;

  return (
    <aside
      className={
        embedded
          ? 'flex h-full min-h-0 w-full flex-col overflow-hidden text-xs'
          : 'vf-float-strong flex h-full w-[340px] shrink-0 flex-col overflow-hidden rounded-2xl text-xs'
      }
      style={{ background: embedded ? 'var(--bg-surface)' : 'var(--bg-popover)' }}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between gap-2 px-4 py-2.5"
        style={{ borderBottom: '1px solid var(--line-subtle)' }}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[10px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            <span>
              {isVideo
                ? `镜头属性 S${String(node.shotMeta?.shotIndex ?? 0).padStart(2, '0')}`
                : isColabPlugin
                  ? 'Colab 插件节点'
                  : `节点属性 · ${node.kind}`}
            </span>
            {node.abBranchLabel && (
              <span
                className="rounded px-1 py-0.5 font-mono text-[9px]"
                style={{
                  background: 'var(--bg-chip)',
                  border: '1px solid var(--line-default)',
                  color: 'var(--ink-primary)',
                }}
              >
                {node.abBranchLabel}
              </span>
            )}
          </div>
          <div className="truncate text-xs font-medium" style={{ color: 'var(--ink-primary)' }}>
            {draftTitle}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {(node.kind === 'Image' || node.kind === 'Video') && (
            <button
              type="button"
              onClick={() =>
                void mutate([{ type: 'duplicateAsAbBranch', nodeId: node.id }])
                  .then(() => onNotify('已创建 A/B 对比分支'))
                  .catch((err) => onNotify(err instanceof Error ? err.message : String(err)))
              }
              className="vf-btn-dark h-7 gap-1 px-2 text-[10px]"
              title="复制当前节点与上游连线为 A/B 对比分支"
            >
              <GitBranch className="h-3 w-3" />
              <span>A/B 对比分支</span>
            </button>
          )}
          {!detail.index.isInbox &&
            node.outputPath?.startsWith('episodes/') &&
            (node.kind === 'Image' || node.kind === 'Video' || node.kind === 'Audio') && (
              <button
                type="button"
                onClick={() => {
                  const target =
                    node.kind === 'Image' ? 'scenes' : node.kind === 'Video' ? 'broll' : 'voices';
                  void window.videoflow
                    .promoteAssetToLibrary({
                      seriesId,
                      relPath: node.outputPath!,
                      target,
                      label: node.title,
                    })
                    .then(async (res) => {
                      await onRefreshSeriesDetail?.();
                      onNotify(
                        res.deduplicated
                          ? `本系列共享库已存在相同素材（${res.assetPath}）`
                          : `已复制到「${detail.series.name}」共享库（${target}）`,
                      );
                    })
                    .catch((err) => onNotify(err instanceof Error ? err.message : String(err)));
                }}
                className="vf-btn-ghost h-7 w-7"
                title="复制到本系列共享库"
              >
                <FolderUp className="h-3.5 w-3.5" />
              </button>
            )}
          <button
            type="button"
            onClick={() => void mutate([{ type: 'deleteNode', nodeId: node.id }]).then(onClose)}
            className="vf-btn-ghost h-7 w-7"
            title="删除节点"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          {!embedded && (
            <button type="button" onClick={onClose} className="vf-btn-ghost h-7 w-7" title="关闭">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {isVideo&&onOpenContinuity&&<button type="button" onClick={onOpenContinuity}
         className="vf-btn-outline mx-4 mt-3 flex min-w-0 shrink-0 justify-start gap-2 px-3 py-2">
         <Clapperboard size={14}/><span className="truncate">{node.shotMeta?.blocking?.view.camera.name??'自由镜头'}</span>
         <span className="ml-auto shrink-0">分镜与场记</span>
       </button>}
      {/* Body */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <div>
          <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
            标题
          </label>
          <input
            value={draftTitle}
            onChange={(e) => {
              const v = e.target.value;
              setDraftTitle(v);
              scheduleDraft('title', () => updateNode({ title: v }));
            }}
            onBlur={() => {
              if (draftTitle !== node.title) {
                flushDraft('title', () => updateNode({ title: draftTitle }));
              }
            }}
            className="vf-input px-2.5 py-1.5"
          />
        </div>

        {['Video','Image','Audio'].includes(node.kind)&&!node.stage3d&&<>
          <RoleBindings seriesId={seriesId} entities={detail.entities} kind={node.kind} value={fixedUses}
            manual={node.characterCast!=null} staged={!!node.shotMeta?.blocking} change={v=>void updateNode({characterCast:v})}/>
          {!!preflight?.characterReferences?.length&&<div data-testid="reference-slots" style={{color:'var(--ink-secondary)'}}>{preflight.characterReferences.map(r=>
           <div key={r.entityId}>{[r.name+' V'+r.version,r.picture?'图 '+r.picture:'',r.voice?'声音 '+r.voice:''].filter(Boolean).join(' · ')}</div>)}</div>}
        </>}
        {['Video', 'Image', 'Audio'].includes(node.kind) && (
          <details className="rounded-xl border border-[var(--line-default)] p-3">
            <summary className="cursor-pointer font-medium">一致性锁与自定义工作流</summary>
            <div className="mt-3 space-y-2">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={lock?.bibleIncluded ?? false}
                  onChange={e => void updateNode({ consistencyLock: {
                    entityIds: lock?.entityIds ?? [], ...lock, bibleIncluded: e.target.checked,
                  } })} /> 引用系列视觉圣经
              </label>
              {detail.entities.filter(entity=>!entity.identity).map(entity => (
                <label key={entity.id} className="flex items-center gap-2">
                  <input type="checkbox" checked={lock?.entityIds.includes(entity.id) ?? false}
                    onChange={e => {
                      const ids = new Set(lock?.entityIds ?? []);
                      if (e.target.checked) ids.add(entity.id);
                      else ids.delete(entity.id);
                      void updateNode({ consistencyLock: { bibleIncluded: false, ...lock, entityIds: [...ids] } });
                    }} />
                  <span>{entity.name}</span>
                  <span className="text-[10px] text-[var(--ink-muted)]">
                    {entity.images.some(i => i.role === 'Primary' || i.role === 'Sheet') ? '参考图 ' : ''}
                    {entity.voiceAnchors.some(v => v.isDefault) ? '默认声线' : ''}
                  </span>
                </label>
              ))}
              <input key={node.id + '-style-' + lock?.stylePrompt} defaultValue={lock?.stylePrompt ?? ''}
                placeholder="统一画风与光线" className="vf-input px-2 py-1.5"
                onBlur={e => {
                  const value = e.target.value.trim();
                  if ((lock?.stylePrompt ?? '') !== value) void updateNode({
                    consistencyLock: { entityIds: [], bibleIncluded: false, ...lock, stylePrompt: value || null },
                  });
                }} />
              {node.consistencyLock && <button className="vf-btn-ghost px-2 py-1" type="button"
                onClick={() => void updateNode({consistencyLock: null})}>恢复画布默认设置</button>}
              <label className="block pt-2">
                ComfyUI API 工作流
                <textarea key={node.id + '-workflow'} defaultValue={customWorkflow ?? ''} rows={4}
                  className="vf-textarea mt-1 p-2 font-mono text-[11px]"
                  placeholder="粘贴 API 格式 JSON，可使用 {{PROMPT}}、{{SEED}}、{{FIRST_FRAME}} 等参数"
                  onBlur={e => {
                    const value = e.target.value.trim();
                    if ((customWorkflow ?? '') === value) return;
                    if (value) {
                      try { JSON.parse(value); } catch { onNotify('工作流 JSON 无效，未保存'); return; }
                    }
                    const customWorkflowJson = value || null;
                    void updateNode(node.video
                      ? {video:{...node.video,customWorkflowJson}}
                      : {compute:{...node.compute,customWorkflowJson}});
                  }} />
              </label>
            </div>
          </details>
        )}

        {isColabPlugin && node.plugin && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 rounded-xl p-2.5" style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}>
              <div className="flex items-center gap-2">
                <Cpu className="h-4 w-4" style={{ color: 'var(--brand)' }} />
                <span className="text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                  {matchedColab?.status === 'running' ? `运行中 (${matchedColab.forwardedUrl ?? matchedColab.gpu ?? ''})` : '未启动'}
                </span>
              </div>
              {node.plugin.mode === 'shared_comfy' ? (
                <button
                  type="button"
                  onClick={() => onToggleColab?.(node.id, matchedColab?.status === 'running' ? 'stop' : 'start')}
                  className={matchedColab?.status === 'running' ? 'vf-btn-outline px-2.5 py-1 text-[10px]' : 'vf-btn-primary px-2.5 py-1 text-[10px]'}
                >
                  {matchedColab?.status === 'running' ? (
                    <>
                      <Square className="h-3 w-3" fill="currentColor" /> 释放
                    </>
                  ) : (
                    <>
                      <Play className="h-3 w-3" /> 开机转发
                    </>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onToggleColab?.(node.id, 'run_script')}
                  className="vf-btn-primary px-2.5 py-1 text-[10px]"
                >
                  <Play className="h-3 w-3" /> 运行脚本
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                  节点模式
                </label>
                <select
                  value={node.plugin.mode}
                  onChange={(e) =>
                    void updateNode({
                      plugin: { ...node.plugin!, mode: e.target.value as 'shared_comfy' | 'script' },
                    })
                  }
                  className="vf-select px-2 py-1.5"
                >
                  <option value="shared_comfy">共享 ComfyUI</option>
                  <option value="script">自定义脚本</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                  GPU 规格
                </label>
                <select
                  value={node.plugin.gpu}
                  onChange={(e) =>
                    void updateNode({
                      plugin: { ...node.plugin!, gpu: e.target.value as ColabGpuTier },
                    })
                  }
                  className="vf-select px-2 py-1.5"
                >
                  {(['A100', 'L4', 'T4', 'H100', 'TPU', 'CPU'] as ColabGpuTier[]).map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                  会话名
                </label>
                <input
                  value={node.plugin.sessionName}
                  onChange={(e) =>
                    void updateNode({ plugin: { ...node.plugin!, sessionName: e.target.value } })
                  }
                  className="vf-input px-2 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                  远端端口
                </label>
                <input
                  type="number"
                  value={node.plugin.remotePort}
                  onChange={(e) =>
                    void updateNode({
                      plugin: { ...node.plugin!, remotePort: Number(e.target.value) || 8188 },
                    })
                  }
                  className="vf-input vf-tabular px-2 py-1.5 font-mono"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-4 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={node.plugin.highMem}
                  onChange={(e) =>
                    void updateNode({ plugin: { ...node.plugin!, highMem: e.target.checked } })
                  }
                />
                <span>高内存</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={node.plugin.keepRuntime}
                  onChange={(e) =>
                    void updateNode({ plugin: { ...node.plugin!, keepRuntime: e.target.checked } })
                  }
                />
                <span>跑完保活</span>
              </label>
            </div>

            {node.plugin.mode === 'script' && (
              <>
                <div>
                  <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                    脚本文件（可选，优先于内联代码）
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      value={node.plugin.scriptPath ?? ''}
                      onChange={(e) =>
                        void updateNode({ plugin: { ...node.plugin!, scriptPath: e.target.value || null } })
                      }
                      placeholder="/path/to/process.py 或 .ipynb"
                      className="vf-input flex-1 px-2 py-1 font-mono text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        void window.videoflow
                          .openFile({ title: '选择 Python 或 Notebook 脚本', filters: [{ name: '脚本', extensions: ['py', 'ipynb'] }] })
                          .then((f) => {
                            if (f) void updateNode({ plugin: { ...node.plugin!, scriptPath: f } });
                          })
                      }
                      className="vf-btn-outline shrink-0 px-2 py-1"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                    内联 Python 代码（输入在 /content/vf_in，输出写到 /content/vf_out）
                  </label>
                  <textarea
                    rows={6}
                    value={node.plugin.inlineScript ?? ''}
                    onChange={(e) =>
                      void updateNode({ plugin: { ...node.plugin!, inlineScript: e.target.value } })
                    }
                    className="vf-textarea p-2 font-mono text-[11px] leading-relaxed"
                    placeholder="import json, pathlib&#10;cfg = json.loads(pathlib.Path('/content/vf_in/manifest.json').read_text())"
                  />
                </div>
              </>
            )}
          </div>
        )}

        {isDirector && (
          <div className="space-y-3">
            <div className="flex items-center gap-1.5 text-[11px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              <Clapperboard className="h-3.5 w-3.5" style={{ color: 'var(--accent-edge)' }} />
              <span>导演节点指令</span>
            </div>
            <div>
              <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                系统提示 / 导演约束 (systemHint)
              </label>
              <textarea
                rows={6}
                defaultValue={node.directorNode?.systemHint ?? ''}
                key={`dir-${node.id}-${node.directorNode?.systemHint ?? ''}`}
                onBlur={(e) => {
                  const next = e.target.value;
                  if (next !== (node.directorNode?.systemHint ?? '')) {
                    void updateNode({
                      directorNode: { ...(node.directorNode ?? {}), systemHint: next || null },
                    });
                  }
                }}
                placeholder="例如：保持暗黑悬疑色调，每集控制在 6 个镜头以内，强调低角度仰拍与慢推。"
                className="vf-textarea p-2.5 leading-relaxed"
              />
            </div>
            {node.directorNode?.lastPlan && (
              <div>
                <div className="mb-1 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                  最近一次规划摘要
                </div>
                <div
                  className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-lg p-2.5 text-[11px] leading-relaxed"
                  style={{
                    background: 'var(--bg-canvas)',
                    border: '1px solid var(--line-subtle)',
                    color: 'var(--ink-muted)',
                  }}
                >
                  {node.directorNode.lastPlan}
                </div>
              </div>
            )}
          </div>
        )}

        {isStage3D && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[11px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                <Box className="h-3.5 w-3.5" style={{ color: 'var(--accent-edge)' }} />
                <span>3D 虚拟片场</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  const sid = node.stage3d?.sceneId || 'default';
                  if (onOpenStage3D) onOpenStage3D(sid);
                  else onNotify('请双击画布上的 3D 场景节点或从左侧栏打开 3D 导演台');
                }}
                className="vf-btn-dark px-2.5 py-1 text-[11px]"
              >
                打开 3D 导演台
              </button>
            </div>
            {(node.stage3d?.snapshotPath||node.stage3d?.thumb) && (
              <div
                className="overflow-hidden rounded-xl"
                style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
              >
                <img
                  src={createMediaUrl(seriesId,node.stage3d.snapshotPath??node.stage3d.thumb!)}
                  alt={node.title}
                  className="max-h-64 w-full object-contain"
                />
              </div>
            )}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                  场景 ID (sceneId)
                </label>
                <input
                  readOnly={!!node.stage3d?.snapshotPath||node.stage3d?.role==='desk'}
                  defaultValue={node.stage3d?.sceneId ?? 'default'}
                  key={`s3d-${node.id}-${node.stage3d?.sceneId ?? 'default'}`}
                  onBlur={(e) => {
                    const next = e.target.value.trim();
                    if (next && next !== (node.stage3d?.sceneId ?? '')) {
                      void updateNode({
                        stage3d: {
                          sceneId: next,
                          snapshotPath: node.stage3d?.snapshotPath ?? null,
                          fov: node.stage3d?.fov ?? 45,
                        },
                      });
                    }
                  }}
                  className="vf-input px-2.5 py-1.5 font-mono text-[11px]"
                />
              </div>
              <div>
                <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                  镜头 FOV
                </label>
                <input
                  type="number"
                  min={20}
                  max={120}
                  readOnly={!!node.stage3d?.snapshotPath||node.stage3d?.role==='desk'}
                  value={node.stage3d?.fov ?? 45}
                  onChange={(e) => {
                    const val = Math.max(20, Math.min(120, Number(e.target.value) || 45));
                    void updateNode({
                      stage3d: {
                        sceneId: node.stage3d?.sceneId || 'default',
                        snapshotPath: node.stage3d?.snapshotPath ?? null,
                        fov: val,
                      },
                    });
                  }}
                  className="vf-input vf-tabular px-2.5 py-1.5 font-mono text-[11px]"
                />
              </div>
            </div>
          </div>
        )}

        {!isVideo && !isColabPlugin && !isDirector && !isStage3D && (
          <div>
            <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
              {node.kind === 'Text' || node.kind === 'Script' ? '内容' : '说明 / 提示词'}
            </label>
            <textarea
              rows={8}
              value={node.kind === 'Text' || node.kind === 'Script' ? node.textContent ?? '' : draftPrompt}
              onChange={(e) => {
                const v = e.target.value;
                if (node.kind === 'Text' || node.kind === 'Script') {
                  void updateNode({ textContent: v });
                } else {
                  setDraftPrompt(v);
                  scheduleDraft('prompt', () => updateNode({ prompt: v }));
                }
              }}
              onBlur={() => {
                if (node.kind !== 'Text' && node.kind !== 'Script' && draftPrompt !== node.prompt) {
                  flushDraft('prompt', () => updateNode({ prompt: draftPrompt }));
                }
              }}
              className="vf-textarea p-2.5 leading-relaxed"
            />
          </div>
        )}

        {isVideo && node.video && node.shotMeta && (
          <>
            {/* Quick run bar */}
            <div className="flex flex-wrap gap-1.5">
              <button type="button" onClick={() => void runShot({})} className="vf-btn-primary flex-1 py-1.5">
                <Play className="h-3.5 w-3.5" />
                <span>生成本镜</span>
              </button>
              <div
                className="inline-flex overflow-hidden rounded-lg"
                style={{ border: '1px solid var(--line-default)', background: 'var(--bg-canvas)' }}
              >
                <input
                  type="number"
                  min={2}
                  max={8}
                  value={drawCount}
                  onChange={(e) => setDrawCount(Math.max(2, Math.min(8, Number(e.target.value) || 2)))}
                  className="vf-tabular w-9 bg-transparent px-1 text-center font-mono outline-none"
                  style={{ color: 'var(--ink-primary)' }}
                />
                <button
                  type="button"
                  onClick={() => void runShot({ count: drawCount, forceNewSeed: true })}
                  className="vf-btn-ghost rounded-none px-2 py-1 text-[11px]"
                  style={{ borderLeft: '1px solid var(--line-default)' }}
                >
                  <Copy className="h-3 w-3" /> 连抽
                </button>
              </div>
              {activeTake?.steps === 4 && activeTake.modelId === 'minimax_h3_ref2va' && (
                <button
                  type="button"
                  title="4步(v1.0)与8步(v1.1)为不同LoRA权重，构图接近但不保证逐像素一致"
                  onClick={() =>
                    void window.videoflow
                      .upgradeTakeTo8Step(seriesId, episode.id, node.id, activeTake.takeId, canvasId)
                      .then(result => {
                        if (result.preflightErrors.length) onNotify(result.preflightErrors[0].errors.join('，'));
                        else if (result.duplicateTakes.length) onNotify('已有相同参数的 8 步版本');
                        else if (result.unknownOrders.length) onNotify('旧单状态未知，请先在任务队列中核实');
                        else if (result.reusedOrderIds.length) onNotify('该版本已在精修队列中');
                        else if (result.orderIds.length) onNotify('已提交同种子 8 步精修');
                        return onOrdersUpdated();
                      }).catch(error => onNotify(error instanceof Error ? error.message : String(error)))
                  }
                  className="vf-btn-outline px-2.5 py-1.5 text-[11px]"
                >
                  <Sparkles className="h-3 w-3" style={{ color: 'var(--warn)' }} /> 升 8 步
                </button>
              )}
            </div>

            {preflight && preflight.errors.length > 0 && (
              <div className="rounded-lg px-3 py-2 text-[11px]" style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}>
                <div className="mb-1 flex items-center gap-1 font-medium">
                  <AlertTriangle className="h-3.5 w-3.5" /> 预检提醒
                </div>
                <ul className="list-inside list-disc space-y-0.5">
                  {preflight.errors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              </div>
            )}

            {dupPrompt && (
              <div
                className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-[11px]"
                style={{ background: 'var(--info-soft)', color: 'var(--ink-primary)' }}
              >
                <span>配方与 Take {dupPrompt.takeId.slice(-6)} 一致</span>
                <button type="button" onClick={() => void runShot({ forceNewSeed: true })} className="vf-btn-primary px-2 py-1 text-[10px]">
                  换 Seed
                </button>
              </div>
            )}

            {unknownPrompt && (
              <div
                className="space-y-2 rounded-lg px-3 py-2 text-[11px]"
                style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}
              >
                <div>旧单 {unknownPrompt.slice(-6)} 状态未知</div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void window.videoflow.retryPollOrder(unknownPrompt).then(async order => {
                      onNotify(order?.status === 'Polling' ? '正在续查原订单' : order?.errorMessage ?? '请在队列中核对订单状态');
                      await onOrdersUpdated();
                    }).catch(error => onNotify(String(error)))}
                    className="vf-btn-outline px-2 py-0.5 text-[10px]"
                  >
                    查旧单
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm('旧单可能仍在运行。确定要更换随机种子并单独付费生成新版本吗？')) {
                        void runShot({ confirmNewDespiteUnknown: true, forceNewSeed: true });
                      }
                    }}
                    className="vf-btn-primary px-2 py-0.5 text-[10px]"
                  >
                    仍新建
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                  生成模式
                </label>
                <select
                  value={node.video.mode}
                  onChange={(e) => void updateVideo(withVideoMode(node.video!, e.target.value as VideoMode))}
                  className="vf-select px-2 py-1.5"
                >
                  {(['Ref2va', 'Fl2va', 'I2v', 'T2v', 'Extend', 'Lipsync'] as VideoMode[]).map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                  步数
                </label>
                <select
                  disabled={fixedFrameSteps}
                  value={fixedFrameSteps ? 8 : node.video.steps}
                  onChange={(e) => void updateVideo({ steps: Number(e.target.value) })}
                  className="vf-select px-2 py-1.5"
                >
                  <option value={4}>4 步（快速粗抽）</option>
                  <option value={8}>8 步（精修）</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                  时长档位
                </label>
                <select
                  value={customFramesMode ? 'custom' : String(presetMatch ?? 'custom')}
                  onChange={(e) => {
                    if (e.target.value === 'custom') {
                      setCustomFramesMode(true);
                      return;
                    }
                    setCustomFramesMode(false);
                    void updateVideo({ lengthFrames: Number(e.target.value) * fps });
                  }}
                  className="vf-select px-2 py-1.5"
                >
                  <option value="3">3s</option>
                  <option value="4">4s</option>
                  <option value="5">5s</option>
                  <option value="8">8s</option>
                  <option value="custom">自定义帧数</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                  Seed
                </label>
                <input
                  type="number"
                  value={node.video.seed}
                  onChange={(e) => void updateVideo({ seed: Number(e.target.value) || 0 })}
                  className="vf-input vf-tabular px-2.5 py-1.5 font-mono"
                />
              </div>
            </div>

            {customFramesMode && (
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                    帧数 ({fps}fps)
                  </label>
                  <input
                    type="number"
                    min={12}
                    step={1}
                    value={lengthFrames}
                    onChange={(e) => void updateVideo({ lengthFrames: Math.max(12, Number(e.target.value) || 96) })}
                    className="vf-input vf-tabular px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div className="flex items-end pb-1.5 font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  ≈ {secFloat.toFixed(2)}s
                </div>
              </div>
            )}

            <div>
              <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                片头裁剪（秒）
              </label>
              <input
                type="number"
                min={0}
                step={0.1}
                value={Number((node.shotMeta?.trimStartSec ?? node.video.trimStartSec ?? 0).toFixed(3))}
                onChange={(e) => {
                  const trimStartSec = Math.max(0, Number(e.target.value) || 0);
                  void updateNode({
                    video: { ...node.video!, trimStartSec },
                    ...(node.shotMeta?.trimStartSec != null && { shotMeta: { ...node.shotMeta, trimStartSec } }),
                  });
                }}
                className="vf-input vf-tabular px-2.5 py-1.5 font-mono"
              />
            </div>

            <div>
              <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                画面提示词
              </label>
              <textarea
                rows={4}
                value={draftPrompt}
                onChange={(e) => {
                  const v = e.target.value;
                  setDraftPrompt(v);
                  scheduleDraft('prompt', () => updateNode({ prompt: v }));
                }}
                onBlur={() => {
                  if (draftPrompt !== node.prompt) {
                    flushDraft('prompt', () => updateNode({ prompt: draftPrompt }));
                  }
                }}
                className="vf-textarea p-2.5 leading-relaxed"
                placeholder="描述画面构图、运镜、人物动作（可引用 <Picture 1> / <Audio 1>）"
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label style={{ color: 'var(--ink-secondary)' }}>台词</label>
                <span className="vf-tabular text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                  建议 {suggestSec(draftDialogue)}s
                </span>
              </div>
              <textarea
                rows={2}
                value={draftDialogue}
                onChange={(e) => {
                  const v = e.target.value;
                  setDraftDialogue(v);
                  scheduleDraft('dialogue', () => updateShotMeta({ dialogue: v }));
                }}
                onBlur={() => {
                  if (draftDialogue !== node.shotMeta?.dialogue) {
                    flushDraft('dialogue', () => updateShotMeta({ dialogue: draftDialogue }));
                  }
                }}
                className="vf-textarea p-2 leading-relaxed"
              />
            </div>

            <div className="flex flex-col gap-2 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={node.video.nativeAudio}
                  onChange={(e) => void updateVideo({ nativeAudio: e.target.checked })}
                />
                <span>保留原生音轨</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={node.video.offloadTarget === 'google_flow'}
                  onChange={(e) => void updateVideo({ offloadTarget: e.target.checked ? 'google_flow' : null })}
                />
                <span>标记外部分流（Google Flow）</span>
              </label>
            </div>

            {/* Frame inputs share the same precedence as the generation request. */}
            {slots.length > 0 && <div className="space-y-2 border-t border-[var(--line-subtle)] pt-3">
              {slots.map(slot => {
                const source = canvas.nodes.find(n => n.id === slot.edge?.fromNodeId);
                return <label className="flex items-center gap-3" key={slot.field}>
                  <span className="shrink-0">{slot.label}</span>
                  {source ? <span className="truncate" title={source.title}>来自连线 · {source.title}</span>
                    : <select value={slot.path ?? ''} className="vf-select min-w-0 flex-1 px-2 py-1"
                      onChange={e => void updateVideo({ [slot.field]: e.target.value || null,
                        ...(slot.legacy && { refImages: node.video!.refImages.filter(path => path !== slot.path) }) })}>
                      <option value="">未挂载</option>
                      {slot.path && !entityImages.some(i => i.assetPath === slot.path) &&
                        <option value={slot.path}>{slot.path.split('/').at(-1)}</option>}
                      {entityImages.map(img => <option key={img.assetPath} value={img.assetPath}>{img.label}</option>)}
                    </select>}
                </label>;
              })}
            </div>}
            {slots.length === 0 && <div className="space-y-2 pt-3" style={{ borderTop: '1px solid var(--line-subtle)' }}>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5" style={{ color: 'var(--ink-secondary)' }}>
                  <ImageIcon className="h-3.5 w-3.5" style={{ color: 'var(--port-image)' }} />
                  参考图 ({node.video.refImages.length})
                </span>
                <select
                  defaultValue=""
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) return;
                    e.target.value = '';
                    if (!node.video!.refImages.includes(val)) {
                      void updateVideo({ refImages: [...node.video!.refImages, val].slice(0, 9) });
                    }
                  }}
                  className="vf-select w-32 px-1.5 py-0.5 text-[11px]"
                >
                  <option value="">+ 挂载</option>
                  {entityImages.map((img) => (
                    <option key={img.assetPath} value={img.assetPath}>
                      {img.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {node.video.refImages.map((rel, i) => (
                  <div
                    key={rel}
                    className="group relative h-12 w-16 overflow-hidden rounded-lg"
                    style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
                  >
                    <img src={createMediaUrl(seriesId, rel)} alt={`P${i + 1}`} className="h-full w-full object-cover" />
                    <span
                      className="absolute left-0.5 top-0.5 rounded px-1 font-mono text-[9px] text-white"
                      style={{ background: 'var(--bg-scrim)' }}
                    >
                      P{i + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => void updateVideo({
                        refImages: node.video!.refImages.filter((x) => x !== rel),
                        ...(node.video?.anchorImage === rel ? { anchorImage: null } : {}),
                      })}
                      className="absolute right-0.5 top-0.5 hidden cursor-pointer rounded px-1 text-[9px] text-white group-hover:block"
                      style={{ background: 'var(--bg-scrim)' }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
              {node.video.mode === 'Ref2va' && !node.shotMeta?.blocking &&
                (node.video.refImages.length > 0 || node.video.anchorImage) && (
                <label className="block space-y-1 text-[11px] text-[var(--ink-secondary)]">
                  <span>接镜首帧</span>
                  <select className="vf-select w-full px-2 py-1.5" aria-label="接镜首帧"
                    value={node.video.anchorImage ?? ''}
                    onChange={(e) => void updateVideo({anchorImage:e.target.value || null})}>
                    <option value="">不指定，按提示词构图</option>
                    {node.video.refImages.map((rel,i) =>
                      <option key={rel} value={rel}>P{i+1} · {rel.split('/').pop()}</option>)}
                  </select>
                  <span className="block leading-relaxed">同机位续拍可选上一镜尾帧。换机位时选新构图。共享库人脸只用于定型。</span>
                </label>
              )}
            </div>}

            {/* Ref Audios */}
            <div className="space-y-2 pt-3" style={{ borderTop: '1px solid var(--line-subtle)' }}>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5" style={{ color: 'var(--ink-secondary)' }}>
                  <Volume2 className="h-3.5 w-3.5" style={{ color: 'var(--port-audio)' }} />
                  声线锚点 ({node.video.refAudios.length})
                </span>
                <select
                  defaultValue=""
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) return;
                    e.target.value = '';
                    if (!node.video!.refAudios.includes(val)) {
                      void updateVideo({ refAudios: [...node.video!.refAudios, val] });
                    }
                  }}
                  className="vf-select w-32 px-1.5 py-0.5 text-[11px]"
                >
                  <option value="">+ 挂载</option>
                  {entityVoices.map((v) => (
                    <option key={v.assetPath} value={v.assetPath}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
              {node.video.refAudios.map((rel, i) => (
                <div
                  key={rel}
                  className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-[11px]"
                  style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
                >
                  <span className="truncate font-mono" style={{ color: 'var(--ink-secondary)' }}>
                    A{i + 1}: {rel.split('/').pop()}
                  </span>
                  <button
                    type="button"
                    onClick={() => void updateVideo({ refAudios: node.video!.refAudios.filter((x) => x !== rel) })}
                    className="vf-btn-ghost h-5 w-5"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>

            {/* Subtitles */}
            <div className="space-y-2 pt-3" style={{ borderTop: '1px solid var(--line-subtle)' }}>
              <div className="flex items-center justify-between">
                <span style={{ color: 'var(--ink-secondary)' }}>字幕条 ({node.shotMeta.subtitles.length})</span>
                <button
                  type="button"
                  onClick={() =>
                    void updateShotMeta({
                      subtitles: [
                        ...node.shotMeta!.subtitles,
                        {
                          id: uuidv7().slice(-6),
                          startSec: 0,
                          endSec: Math.min(3, secFloat),
                          text: node.shotMeta!.dialogue || '新字幕',
                        },
                      ],
                    })
                  }
                  className="cursor-pointer text-[11px]"
                  style={{ color: 'var(--brand)' }}
                >
                  + 添加
                </button>
              </div>
              {node.shotMeta.subtitles.map((cue, idx) => (
                <div key={cue.id} className="space-y-1 rounded-lg p-2" style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      step={0.1}
                      value={cue.startSec}
                      onChange={(e) => {
                        const next = [...node.shotMeta!.subtitles];
                        next[idx] = { ...cue, startSec: Number(e.target.value) || 0 };
                        void updateShotMeta({ subtitles: next });
                      }}
                      className="vf-input vf-tabular w-14 px-1.5 py-0.5 font-mono text-[11px]"
                    />
                    <span style={{ color: 'var(--ink-muted)' }}>–</span>
                    <input
                      type="number"
                      step={0.1}
                      value={cue.endSec}
                      onChange={(e) => {
                        const next = [...node.shotMeta!.subtitles];
                        next[idx] = { ...cue, endSec: Number(e.target.value) || 0 };
                        void updateShotMeta({ subtitles: next });
                      }}
                      className="vf-input vf-tabular w-14 px-1.5 py-0.5 font-mono text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const next = node.shotMeta!.subtitles.filter((c) => c.id !== cue.id);
                        void updateShotMeta({ subtitles: next });
                      }}
                      className="vf-btn-ghost ml-auto h-5 w-5"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                  <input
                    value={cue.text}
                    onChange={(e) => {
                      const next = [...node.shotMeta!.subtitles];
                      next[idx] = { ...cue, text: e.target.value };
                      void updateShotMeta({ subtitles: next });
                    }}
                    className="vf-input px-2 py-1 text-[11px]"
                  />
                </div>
              ))}
            </div>

            {/* Title card */}
            <div className="space-y-2 pt-3" style={{ borderTop: '1px solid var(--line-subtle)' }}>
              <div className="flex items-center justify-between">
                <span style={{ color: 'var(--ink-secondary)' }}>花字 / 标题卡</span>
                <button
                  type="button"
                  onClick={() =>
                    void updateShotMeta({
                      titleCard: node.shotMeta?.titleCard
                        ? null
                        : { text: node.title, subtitle: '', startSec: 0, endSec: Math.min(2.5, secFloat), position: 'bottom-left' },
                    })
                  }
                  className="cursor-pointer text-[11px]"
                  style={{ color: 'var(--brand)' }}
                >
                  {node.shotMeta.titleCard ? '移除' : '+ 启用'}
                </button>
              </div>
              {node.shotMeta.titleCard && (
                <div className="space-y-1.5 rounded-lg p-2.5" style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}>
                  <input
                    value={node.shotMeta.titleCard.text}
                    onChange={(e) => void updateShotMeta({ titleCard: { ...node.shotMeta!.titleCard!, text: e.target.value } })}
                    placeholder="主标题"
                    className="vf-input px-2 py-1 text-[11px]"
                  />
                  <input
                    value={node.shotMeta.titleCard.subtitle ?? ''}
                    onChange={(e) => void updateShotMeta({ titleCard: { ...node.shotMeta!.titleCard!, subtitle: e.target.value } })}
                    placeholder="副标题（可选）"
                    className="vf-input px-2 py-1 text-[11px]"
                  />
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      step={0.1}
                      value={node.shotMeta.titleCard.startSec}
                      onChange={(e) =>
                        void updateShotMeta({ titleCard: { ...node.shotMeta!.titleCard!, startSec: Number(e.target.value) || 0 } })
                      }
                      className="vf-input vf-tabular w-14 px-1.5 py-0.5 font-mono text-[11px]"
                    />
                    <span style={{ color: 'var(--ink-muted)' }}>–</span>
                    <input
                      type="number"
                      step={0.1}
                      value={node.shotMeta.titleCard.endSec}
                      onChange={(e) =>
                        void updateShotMeta({ titleCard: { ...node.shotMeta!.titleCard!, endSec: Number(e.target.value) || 0 } })
                      }
                      className="vf-input vf-tabular w-14 px-1.5 py-0.5 font-mono text-[11px]"
                    />
                    <select
                      value={node.shotMeta.titleCard.position ?? 'bottom-left'}
                      onChange={(e) =>
                        void updateShotMeta({
                          titleCard: {
                            ...node.shotMeta!.titleCard!,
                            position: e.target.value as 'bottom-left' | 'bottom-center' | 'top-left',
                          },
                        })
                      }
                      className="vf-select flex-1 px-1.5 py-0.5 text-[11px]"
                    >
                      <option value="bottom-left">左下</option>
                      <option value="bottom-center">底部居中</option>
                      <option value="top-left">左上</option>
                    </select>
                  </div>
                </div>
              )}
            </div>

            {/* Take history */}
            <div className="space-y-2 pt-3" style={{ borderTop: '1px solid var(--line-subtle)' }}>
              <div style={{ color: 'var(--ink-secondary)' }}>版本历史 ({node.takes.length})</div>
              {node.takes.length === 0 ? (
                <p className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  尚无生成记录
                </p>
              ) : (
                node.takes.map((t, idx) => {
                  const isActive = t.takeId === (node.selectedTakeId ?? activeTake?.takeId);
                  return (
                    <div
                      key={t.takeId}
                      className="rounded-lg p-2.5"
                      style={{
                        background: 'var(--bg-canvas)',
                        border: `1px solid ${isActive ? 'var(--brand-border)' : 'var(--line-subtle)'}`,
                      }}
                    >
                      <div className="flex items-center justify-between">
                        <button
                          type="button"
                          onClick={() =>
                            void mutate([{ type: 'selectTake', nodeId: node.id, takeId: t.takeId, approve: true }])
                          }
                          className="cursor-pointer font-mono text-[11px] font-medium"
                          style={{ color: isActive ? 'var(--brand)' : 'var(--ink-primary)' }}
                        >
                          Take #{idx + 1} · {t.steps ?? '-'}步
                        </button>
                        <span className="vf-tabular font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                          {t.computeUnits.toFixed(2)} CU
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {ALL_TAKE_TAGS.map((tag) => {
                          const has = t.tags.includes(tag);
                          return (
                            <button
                              key={tag}
                              type="button"
                              onClick={() => {
                                const next = has ? t.tags.filter((x) => x !== tag) : [...t.tags, tag];
                                void mutate([{ type: 'updateTakeTags', nodeId: node.id, takeId: t.takeId, tags: next }]);
                              }}
                              className="cursor-pointer rounded px-1.5 py-0.5 text-[10px]"
                              style={{
                                background: has ? 'var(--brand-soft)' : 'var(--bg-elevated)',
                                color: has ? 'var(--brand)' : 'var(--ink-muted)',
                              }}
                            >
                              {tag}
                            </button>
                          );
                        })}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void window.videoflow
                              .extractFrame({ seriesId, episodeId: episode.id, canvasId, nodeId: node.id, takeId: t.takeId, timeSec: 0.5 })
                              .then((r) => onNotify(`已抽帧：${r.assetPath}`))
                          }
                          className="vf-btn-outline px-2 py-0.5 text-[10px]"
                        >
                          <ImageIcon className="h-3 w-3" /> 抽帧
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void window.videoflow
                              .extractAudioClip({ seriesId, episodeId: episode.id, canvasId, nodeId: node.id, takeId: t.takeId, startSec: 0, endSec: 5 })
                              .then((r) => onNotify(`已抽声线：${r.assetPath}`))
                          }
                          className="vf-btn-outline px-2 py-0.5 text-[10px]"
                        >
                          <Scissors className="h-3 w-3" /> 抽声线
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void window.videoflow
                              .recycleTakeToBroll(seriesId, episode.id, node.id, t.takeId, undefined, canvasId)
                              .then((r) => onNotify(`已移入空镜库：${r.brollAssetPath}`))
                          }
                          className="vf-btn-outline px-2 py-0.5 text-[10px]"
                        >
                          <Recycle className="h-3 w-3" /> 入空镜库
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
