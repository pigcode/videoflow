import { useSaveOnLeave } from './useSaveOnLeave';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCode2,
  Flag,
  GitBranch,
  Play,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { createMediaUrl, slugify, uuidv7 } from '@shared/ids';
import type {
  InteractiveChoice,
  InteractiveNode,
  InteractivePlaythroughResult,
  InteractiveStory,
  InteractiveValidationResult,
} from '@shared/ipc';

export function createEmptyInteractiveNode(index: number): InteractiveNode {
  return {
    id: `inode-${uuidv7().slice(-8)}`,
    title: `剧情节点 ${index}`,
    prompt: '',
    videoRelPath: null,
    isEnding: false,
    endingLabel: null,
    choices: [],
  };
}

export function removeInteractiveNode(story: InteractiveStory, nodeId: string): InteractiveStory {
  const remaining = story.nodes
    .filter((n) => n.id !== nodeId)
    .map((n) => ({
      ...n,
      choices: n.choices.map((c) => (c.targetNodeId === nodeId ? { ...c, targetNodeId: '' } : c)),
    }));
  const startNodeId =
    story.startNodeId === nodeId ? (remaining[0]?.id ?? '') : story.startNodeId;
  return {
    ...story,
    startNodeId,
    nodes: remaining,
  };
}

export function formatPlaythroughBreadcrumb(story: InteractiveStory, path: string[]): string[] {
  const map = new Map(story.nodes.map((n) => [n.id, n.title || n.id]));
  return path.map((id) => map.get(id) ?? id);
}

export function InteractiveWorkbench({
  seriesId,
  episodeId,
  clips = [],
  onClose,
  onNotify,
}: {
  seriesId: string;
  episodeId: string;
  clips?: Array<{ title: string; path: string }>;
  onClose?: () => void;
  onNotify?: (msg: string) => void;
}) {
  const [story, setStory] = useState<InteractiveStory | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [validation, setValidation] = useState<InteractiveValidationResult | null>(null);
  const [simChoiceIds, setSimChoiceIds] = useState<string[]>([]);
  const [simResult, setSimResult] = useState<InteractivePlaythroughResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [dirty, setDirty] = useState(false);
  useSaveOnLeave(story, dirty, target => window.videoflow.saveInteractiveStory(seriesId, episodeId, target), onNotify);
  const [saving, setSaving] = useState(false);
  const [validating, setValidating] = useState(false);
  const [exporting, setExporting] = useState<'html' | 'zip' | null>(null);

  const simSeqRef = useRef(0);
  const storyRef = useRef<InteractiveStory | null>(null);
  storyRef.current = story;

  // Load interactive story
  useEffect(() => {
    if (typeof window === 'undefined' || !window.videoflow) return;
    let cancelled = false;
    setLoading(true);
    void window.videoflow
      .loadInteractiveStory(seriesId, episodeId)
      .then((loaded) => {
        if (cancelled) return;
        setStory(loaded);
        setSelectedNodeId(loaded.startNodeId || loaded.nodes[0]?.id || null);
        setSimChoiceIds([]);
        setValidation(null);
        setDirty(false);
      })
      .catch((err) => {
        if (cancelled) return;
        onNotify?.(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [seriesId, episodeId, onNotify]);

  // Run live simulator via simulateInteractiveStory IPC whenever story or chosen path changes
  useEffect(() => {
    if (typeof window === 'undefined' || !window.videoflow || !story) return;
    const seq = ++simSeqRef.current;
    void window.videoflow
      .simulateInteractiveStory(story, simChoiceIds)
      .then((res) => {
        if (seq !== simSeqRef.current) return;
        setSimResult(res);
      })
      .catch((err) => {
        if (seq !== simSeqRef.current) return;
        setSimResult({
          ok: false,
          path: [],
          currentNodeId: null,
          ended: false,
          endingLabel: null,
          error: err instanceof Error ? err.message : String(err),
        });
      });
  }, [story, simChoiceIds]);

  const updateStory = useCallback((updater: (prev: InteractiveStory) => InteractiveStory) => {
    setStory((prev) => (prev ? updater(prev) : prev));
    setDirty(true);
  }, []);

  const selectedNode = useMemo(
    () => story?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [story, selectedNodeId],
  );

  const issueSeverityByNode = useMemo(() => {
    const map = new Map<string, 'error' | 'warning'>();
    if (!validation) return map;
    for (const issue of validation.issues) {
      if (!issue.nodeId) continue;
      const existing = map.get(issue.nodeId);
      if (existing === 'error') continue;
      map.set(issue.nodeId, issue.severity);
    }
    return map;
  }, [validation]);

  const simCurrentNode = useMemo(() => {
    if (!story || !simResult?.currentNodeId) return null;
    return story.nodes.find((n) => n.id === simResult.currentNodeId) ?? null;
  }, [story, simResult?.currentNodeId]);

  const breadcrumbs = useMemo(
    () => (story && simResult ? formatPlaythroughBreadcrumb(story, simResult.path) : []),
    [story, simResult],
  );

  const handleAddNode = () => {
    if (!story) return;
    const nextNode = createEmptyInteractiveNode(story.nodes.length + 1);
    updateStory((prev) => ({
      ...prev,
      startNodeId: prev.startNodeId || nextNode.id,
      nodes: [...prev.nodes, nextNode],
    }));
    setSelectedNodeId(nextNode.id);
  };

  const handleDeleteNode = (nodeId: string) => {
    if (!story) return;
    const next = removeInteractiveNode(story, nodeId);
    setStory(next);
    setDirty(true);
    setSimChoiceIds([]);
    setSelectedNodeId((prev) => (prev === nodeId ? (next.nodes[0]?.id ?? null) : prev));
  };

  const patchNode = (nodeId: string, patch: Partial<InteractiveNode>) => {
    updateStory((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => (n.id === nodeId ? { ...n, ...patch } : n)),
    }));
  };

  const importClip = async (nodeId: string) => {
    try {
      const path = await window.videoflow.openFile({
        title: '选择剧情视频', filters: [{ name: '视频', extensions: ['mp4', 'mov', 'webm', 'm4v'] }],
      });
      if (!path) return;
      const { assetPath } = await window.videoflow.importAssetFile({
        seriesId, episodeId, sourcePath: path, target: 'episode_clip',
      });
      patchNode(nodeId, { videoRelPath: assetPath });
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err));
    }
  };

  const addChoice = (node: InteractiveNode) => {
    const fallbackTarget = story?.nodes.find((n) => n.id !== node.id)?.id ?? '';
    const choice: InteractiveChoice = {
      id: `ch-${uuidv7().slice(-8)}`,
      label: `选项 ${node.choices.length + 1}`,
      targetNodeId: fallbackTarget,
    };
    patchNode(node.id, { choices: [...node.choices, choice] });
  };

  const patchChoice = (node: InteractiveNode, choiceId: string, patch: Partial<InteractiveChoice>) => {
    patchNode(node.id, {
      choices: node.choices.map((c) => (c.id === choiceId ? { ...c, ...patch } : c)),
    });
  };

  const removeChoice = (node: InteractiveNode, choiceId: string) => {
    patchNode(node.id, {
      choices: node.choices.filter((c) => c.id !== choiceId),
    });
  };

  const handleSave = async (silent = false): Promise<InteractiveStory | null> => {
    const target = storyRef.current;
    if (!target) return null;
    setSaving(true);
    try {
      const saved = await window.videoflow.saveInteractiveStory(seriesId, episodeId, target);
      if (storyRef.current === target) {
        setStory(saved);
        setDirty(false);
      }
      if (!silent) onNotify?.('互动剧已保存');
      return saved;
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleValidate = async () => {
    if (!story) return;
    setValidating(true);
    try {
      const res = await window.videoflow.validateInteractiveStory(story);
      setValidation(res);
      if (res.valid && res.issues.length === 0) {
        onNotify?.('分支校验通过，无问题');
      } else {
        const errors = res.issues.filter((i) => i.severity === 'error').length;
        const warnings = res.issues.filter((i) => i.severity === 'warning').length;
        onNotify?.(`校验完成：${errors} 项错误，${warnings} 项警告`);
      }
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err));
    } finally {
      setValidating(false);
    }
  };

  const handleExport = async (kind: 'html' | 'zip') => {
    if (!story) return;
    const checked = await window.videoflow.validateInteractiveStory(story);
    setValidation(checked);
    if (!checked.valid) {
      onNotify?.(checked.issues.find(issue => issue.severity === 'error')?.message ?? '请先修复剧情分支错误');
      return;
    }
    const baseName = slugify(story.title || 'interactive-story', 'interactive-story');
    const outPath = await window.videoflow.saveFile({
      title: kind === 'html' ? '导出离线 HTML 播放器' : '导出互动影游 ZIP 包',
      defaultPath: `${baseName}.${kind}`,
      filters:
        kind === 'html'
          ? [{ name: 'HTML 文件', extensions: ['html'] }]
          : [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    });
    if (!outPath) return;

    setExporting(kind);
    try {
      if (dirty) {
        const saved = await handleSave(true);
        if (!saved) return;
      }
      const res =
        kind === 'html'
          ? await window.videoflow.exportInteractiveHtml(seriesId, episodeId, outPath)
          : await window.videoflow.exportInteractiveZip(seriesId, episodeId, outPath);
      const kb = (res.sizeBytes / 1024).toFixed(1);
      onNotify?.(`${kind === 'html' ? '离线 HTML' : 'ZIP 包'}导出完成 (${kb} KB)`);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(null);
    }
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      style={{ background: 'var(--bg-canvas)', color: 'var(--ink-primary)' }}
    >
      {/* Top toolbar */}
      <header
        className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
        style={{ background: 'var(--bg-surface)', borderBottom: '1px solid var(--line-default)' }}
      >
        <div className="flex items-center gap-2.5">
          <GitBranch className="h-4 w-4" style={{ color: 'var(--accent-edge)' }} />
          <span className="text-xs font-semibold">互动影游</span>
          <span className="vf-pill vf-tabular">{story?.nodes.length ?? 0} 个节点</span>
          {dirty && (
            <span className="text-[11px]" style={{ color: 'var(--warn)' }}>
              未保存
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!story || saving}
            onClick={() => void handleSave()}
            className="vf-btn-dark px-3 py-1.5 text-xs"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? '保存中…' : '保存'}</span>
          </button>
          <button
            type="button"
            disabled={!story || validating}
            onClick={() => void handleValidate()}
            className="vf-btn-outline px-3 py-1.5 text-xs"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>{validating ? '校验中…' : '校验分支'}</span>
          </button>
          <button
            type="button"
            disabled={!story || exporting !== null}
            onClick={() => void handleExport('html')}
            className="vf-btn-outline px-3 py-1.5 text-xs"
          >
            <FileCode2 className="h-3.5 w-3.5" />
            <span>{exporting === 'html' ? '导出中…' : '导出离线 HTML'}</span>
          </button>
          <button
            type="button"
            disabled={!story || exporting !== null}
            onClick={() => void handleExport('zip')}
            className="vf-btn-primary px-3 py-1.5 text-xs"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{exporting === 'zip' ? '打包中…' : '导出 ZIP'}</span>
          </button>
          {onClose && (
            <button type="button" onClick={onClose} className="vf-btn-ghost h-8 w-8" title="关闭互动影游">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </header>

      {/* 3-column workbench */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left column: Story title & node list */}
        <aside
          className="flex w-[264px] shrink-0 flex-col overflow-hidden"
          style={{ background: 'var(--bg-surface)', borderRight: '1px solid var(--line-default)' }}
        >
          <div className="space-y-2.5 p-3" style={{ borderBottom: '1px solid var(--line-subtle)' }}>
            <div>
              <label className="mb-1 block text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                作品标题
              </label>
              <input
                value={story?.title ?? ''}
                disabled={!story}
                onChange={(e) => updateStory((prev) => ({ ...prev, title: e.target.value }))}
                placeholder="未命名互动剧"
                className="vf-input px-2.5 py-1.5 text-xs"
              />
            </div>
            <button
              type="button"
              disabled={!story}
              onClick={handleAddNode}
              className="vf-btn-outline w-full py-1.5 text-xs"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新增节点</span>
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3">
            {loading && !story ? (
              <p className="py-6 text-center text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                正在加载互动剧…
              </p>
            ) : (story?.nodes.length ?? 0) === 0 ? (
              <p className="py-6 text-center text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                点击「新增节点」创建第一个剧情分支
              </p>
            ) : (
              story!.nodes.map((node) => {
                const isSel = node.id === selectedNodeId;
                const isStart = story!.startNodeId === node.id;
                const severity = issueSeverityByNode.get(node.id);
                return (
                  <div
                    key={node.id}
                    onClick={() => setSelectedNodeId(node.id)}
                    className="group cursor-pointer rounded-xl p-2.5 transition-colors"
                    style={{
                      background: isSel ? 'var(--bg-elevated)' : 'var(--bg-canvas)',
                      border: `1px solid ${isSel ? 'var(--accent-edge)' : 'var(--line-subtle)'}`,
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium">{node.title || node.id}</span>
                          {severity && (
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{
                                background: severity === 'error' ? 'var(--err)' : 'var(--warn)',
                              }}
                              title={severity === 'error' ? '存在分支错误' : '存在分支警告'}
                            />
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          {isStart && (
                            <span
                              className="rounded px-1.5 py-0.5 text-[9px] font-medium"
                              style={{
                                background: 'var(--accent-edge-soft)',
                                color: 'var(--accent-edge)',
                              }}
                            >
                              起点
                            </span>
                          )}
                          {node.isEnding && (
                            <span
                              className="rounded px-1.5 py-0.5 text-[9px] font-medium"
                              style={{ background: 'var(--ok-soft)', color: 'var(--ok)' }}
                            >
                              结局
                            </span>
                          )}
                          {!node.isEnding && (
                            <span className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                              {node.choices.length} 个选项
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteNode(node.id);
                        }}
                        className="vf-btn-ghost h-6 w-6 shrink-0 opacity-70 hover:opacity-100"
                        title="删除节点"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                    {!isStart && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateStory((prev) => ({ ...prev, startNodeId: node.id }));
                          setSimChoiceIds([]);
                        }}
                        className="mt-2 cursor-pointer text-[10px] hover:underline"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        设为起点
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* Center column: Selected node editor */}
        <main className="min-w-0 flex-1 overflow-y-auto p-5">
          <div className="mx-auto max-w-2xl space-y-4">
            {/* Validation banner */}
            {validation && (
              <div
                className="space-y-1.5 rounded-xl p-3 text-xs"
                style={{
                  background: validation.valid
                    ? validation.issues.length === 0
                      ? 'var(--ok-soft)'
                      : 'var(--warn-soft)'
                    : 'var(--err-soft)',
                  border: `1px solid ${
                    validation.valid
                      ? validation.issues.length === 0
                        ? 'var(--ok)'
                        : 'var(--warn)'
                      : 'var(--err)'
                  }`,
                }}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 font-medium">
                    {validation.valid && validation.issues.length === 0 ? (
                      <>
                        <CheckCircle2 className="h-4 w-4" style={{ color: 'var(--ok)' }} />
                        <span style={{ color: 'var(--ok)' }}>分支结构校验通过</span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle
                          className="h-4 w-4"
                          style={{ color: validation.valid ? 'var(--warn)' : 'var(--err)' }}
                        />
                        <span style={{ color: validation.valid ? 'var(--warn)' : 'var(--err)' }}>
                          发现 {validation.issues.length} 条校验提示
                        </span>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setValidation(null)}
                    className="vf-btn-ghost h-5 w-5"
                    title="收起校验结果"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
                {validation.issues.length > 0 && (
                  <ul className="space-y-1 pl-1 text-[11px]">
                    {validation.issues.map((issue, idx) => (
                      <li key={`${issue.code}-${issue.nodeId ?? idx}`} className="flex items-center gap-2">
                        <span
                          className="rounded px-1 py-0.5 text-[9px] font-medium"
                          style={{
                            background: 'var(--bg-surface)',
                            color: issue.severity === 'error' ? 'var(--err)' : 'var(--warn)',
                          }}
                        >
                          {issue.severity === 'error' ? '错误' : '警告'}
                        </span>
                        <span style={{ color: 'var(--ink-primary)' }}>{issue.message}</span>
                        {issue.nodeId && (
                          <button
                            type="button"
                            onClick={() => setSelectedNodeId(issue.nodeId!)}
                            className="cursor-pointer underline"
                            style={{ color: 'var(--accent-edge)' }}
                          >
                            定位
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {selectedNode && story ? (
              <div
                className="space-y-4 rounded-2xl p-5"
                style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                      {selectedNode.id}
                    </span>
                    {story.startNodeId === selectedNode.id && (
                      <span
                        className="vf-pill"
                        style={{
                          background: 'var(--accent-edge-soft)',
                          color: 'var(--accent-edge)',
                          borderColor: 'var(--brand-border)',
                        }}
                      >
                        起点
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {story.startNodeId !== selectedNode.id && (
                      <button
                        type="button"
                        onClick={() => {
                          updateStory((prev) => ({ ...prev, startNodeId: selectedNode.id }));
                          setSimChoiceIds([]);
                        }}
                        className="vf-btn-outline px-2.5 py-1 text-[11px]"
                      >
                        <Flag className="h-3 w-3" /> 设为起点
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDeleteNode(selectedNode.id)}
                      className="vf-btn-ghost px-2 py-1 text-[11px]"
                      style={{ color: 'var(--err)' }}
                    >
                      <Trash2 className="h-3 w-3" /> 删除节点
                    </button>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs" style={{ color: 'var(--ink-secondary)' }}>
                    节点标题
                  </label>
                  <input
                    value={selectedNode.title}
                    onChange={(e) => patchNode(selectedNode.id, { title: e.target.value })}
                    placeholder="输入场景或节点名称"
                    className="vf-input px-3 py-2 text-sm"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs text-[var(--ink-secondary)]" htmlFor="story-clip">剧情视频</label>
                  <div className="flex items-center gap-2">
                    <select id="story-clip" className="vf-select min-w-0 flex-1 text-xs"
                      value={selectedNode.videoRelPath ?? ''}
                      onChange={e => patchNode(selectedNode.id, { videoRelPath: e.target.value || null })}>
                      <option value="">不使用视频</option>
                      {selectedNode.videoRelPath && !clips.some(clip => clip.path === selectedNode.videoRelPath) && (
                        <option value={selectedNode.videoRelPath}>{selectedNode.videoRelPath.split('/').pop()}</option>
                      )}
                      {clips.map((clip, i) => <option key={i} value={clip.path}>{clip.title}</option>)}
                    </select>
                    <button type="button" className="vf-btn-dark shrink-0 text-xs"
                      onClick={() => void importClip(selectedNode.id)}>导入视频</button>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs" style={{ color: 'var(--ink-secondary)' }}>
                    剧情正文 / 镜头提示词
                  </label>
                  <textarea
                    rows={5}
                    value={selectedNode.prompt}
                    onChange={(e) => patchNode(selectedNode.id, { prompt: e.target.value })}
                    placeholder="编写该节点的旁白、对话或视频生成提示词…"
                    className="vf-textarea p-3 text-xs leading-relaxed"
                  />
                </div>

                <div
                  className="space-y-2.5 rounded-xl p-3"
                  style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
                >
                  <label className="flex cursor-pointer items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={selectedNode.isEnding}
                      onChange={(e) =>
                        patchNode(selectedNode.id, {
                          isEnding: e.target.checked,
                          endingLabel: e.target.checked ? (selectedNode.endingLabel ?? '结局') : null,
                        })
                      }
                    />
                    <span>结局节点</span>
                  </label>
                  {selectedNode.isEnding && (
                    <div>
                      <label className="mb-1 block text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        结局徽章文案
                      </label>
                      <input
                        value={selectedNode.endingLabel ?? ''}
                        onChange={(e) => patchNode(selectedNode.id, { endingLabel: e.target.value })}
                        placeholder="例如：真结局 · 黎明"
                        className="vf-input px-2.5 py-1.5 text-xs"
                      />
                    </div>
                  )}
                </div>

                {/* Choices */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium">分支选项 ({selectedNode.choices.length})</span>
                    <button
                      type="button"
                      onClick={() => addChoice(selectedNode)}
                      className="vf-btn-outline px-2.5 py-1 text-[11px]"
                    >
                      <Plus className="h-3 w-3" /> 添加选项
                    </button>
                  </div>

                  {selectedNode.isEnding && selectedNode.choices.length > 0 && (
                    <p className="text-[11px]" style={{ color: 'var(--warn)' }}>
                      提示：当前节点已标记为结局，播放器到达此处时会直接结算而不展示下方选项。
                    </p>
                  )}

                  {selectedNode.choices.length === 0 ? (
                    <div
                      className="rounded-xl py-6 text-center text-[11px]"
                      style={{
                        background: 'var(--bg-canvas)',
                        border: '1px dashed var(--line-default)',
                        color: 'var(--ink-muted)',
                      }}
                    >
                      {selectedNode.isEnding ? '结局节点无需添加分支选项' : '点击「+ 添加选项」连接下一个剧情节点'}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {selectedNode.choices.map((choice) => (
                        <div
                          key={choice.id}
                          className="flex flex-wrap items-center gap-2 rounded-xl p-2.5"
                          style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
                        >
                          <input
                            value={choice.label}
                            onChange={(e) =>
                              patchChoice(selectedNode, choice.id, { label: e.target.value })
                            }
                            placeholder="选项按钮文案"
                            className="vf-input min-w-[160px] flex-1 px-2.5 py-1.5 text-xs"
                          />
                          <select
                            value={choice.targetNodeId}
                            onChange={(e) =>
                              patchChoice(selectedNode, choice.id, { targetNodeId: e.target.value })
                            }
                            className="vf-select w-48 px-2 py-1.5 text-xs"
                          >
                            <option value="">请选择目标节点…</option>
                            {story.nodes.map((target) => (
                              <option key={target.id} value={target.id}>
                                {target.title || target.id}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => removeChoice(selectedNode, choice.id)}
                            className="vf-btn-ghost h-7 w-7 shrink-0"
                            title="删除选项"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div
                className="flex h-64 flex-col items-center justify-center gap-2 rounded-2xl text-xs"
                style={{
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--line-subtle)',
                  color: 'var(--ink-muted)',
                }}
              >
                <span>在左侧选择或新增一个剧情节点开始编辑</span>
              </div>
            )}
          </div>
        </main>

        {/* Right column: Live Playthrough Simulator */}
        <aside
          className="flex w-[328px] shrink-0 flex-col overflow-hidden"
          style={{ background: 'var(--bg-surface)', borderLeft: '1px solid var(--line-default)' }}
        >
          <div
            className="flex h-11 shrink-0 items-center justify-between px-3.5"
            style={{ borderBottom: '1px solid var(--line-subtle)' }}
          >
            <div className="flex items-center gap-1.5 text-xs font-medium">
              <Play className="h-3.5 w-3.5" style={{ color: 'var(--accent-edge)' }} />
              <span>剧情模拟器</span>
            </div>
            <button
              type="button"
              onClick={() => setSimChoiceIds([])}
              className="vf-btn-outline px-2 py-1 text-[11px]"
            >
              <RotateCcw className="h-3 w-3" /> 重新开始
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3.5">
            {/* Visited path breadcrumb */}
            {breadcrumbs.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 text-[10px]">
                {breadcrumbs.map((label, idx) => (
                  <span key={`${idx}-${label}`} className="flex items-center gap-1">
                    {idx > 0 && <span style={{ color: 'var(--ink-muted)' }}>›</span>}
                    <button
                      type="button"
                      onClick={() => setSimChoiceIds((prev) => prev.slice(0, idx))}
                      className="cursor-pointer rounded px-1.5 py-0.5 transition-colors"
                      style={{
                        background:
                          idx === breadcrumbs.length - 1 ? 'var(--bg-btn-dark)' : 'var(--bg-chip)',
                        color:
                          idx === breadcrumbs.length - 1 ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                      }}
                      title="点击回退到此节点"
                    >
                      {label}
                    </button>
                  </span>
                ))}
              </div>
            )}

            {simResult && !simResult.ok && simResult.error && (
              <div
                className="rounded-xl p-2.5 text-[11px]"
                style={{
                  background: 'var(--err-soft)',
                  border: '1px solid var(--err)',
                  color: 'var(--err)',
                }}
              >
                {simResult.error}
              </div>
            )}

            {simCurrentNode ? (
              <div
                className="overflow-hidden rounded-xl"
                style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-default)' }}
              >
                {simCurrentNode.videoRelPath && (
                  <video
                    key={simCurrentNode.videoRelPath}
                    controls
                    playsInline
                    src={createMediaUrl(seriesId, simCurrentNode.videoRelPath)}
                    className="aspect-video w-full bg-black object-contain"
                  />
                )}
                <div className="space-y-3 p-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold">{simCurrentNode.title || simCurrentNode.id}</h3>
                    {simResult?.ended && (
                      <span
                        className="vf-pill"
                        style={{
                          background: 'var(--accent-edge-soft)',
                          color: 'var(--accent-edge)',
                          borderColor: 'var(--brand-border)',
                        }}
                      >
                        {simResult.endingLabel || '结局'}
                      </span>
                    )}
                  </div>
                  <p
                    className="whitespace-pre-wrap text-xs leading-relaxed"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {simCurrentNode.prompt || '（此节点暂无正文）'}
                  </p>
                  <div className="space-y-2 pt-1">
                    {simResult?.ended ? (
                      <button
                        type="button"
                        onClick={() => setSimChoiceIds([])}
                        className="vf-btn-primary w-full py-2 text-xs"
                      >
                        从头再玩一次
                      </button>
                    ) : simCurrentNode.choices.length === 0 ? (
                      <p className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        此节点暂无后续分支
                      </p>
                    ) : (
                      simCurrentNode.choices.map((choice) => (
                        <button
                          key={choice.id}
                          type="button"
                          onClick={() => setSimChoiceIds((prev) => [...prev, choice.id])}
                          className="vf-btn-dark w-full justify-start px-3 py-2 text-left text-xs"
                        >
                          {choice.label || choice.targetNodeId || '继续'}
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div
                className="rounded-xl p-6 text-center text-[11px]"
                style={{
                  background: 'var(--bg-canvas)',
                  border: '1px solid var(--line-subtle)',
                  color: 'var(--ink-muted)',
                }}
              >
                {story?.nodes.length ? '请先指定一个有效起点以启动模拟' : '添加节点后可在此实时试玩'}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
