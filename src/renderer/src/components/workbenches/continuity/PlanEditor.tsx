import { createMediaUrl } from '@shared/ids';
import { useState } from 'react';
import { ArrowRight, Clapperboard, Plus, Trash2 } from 'lucide-react';
import {
  FREE,
  LENS,
  gestureLabels,
  handLabels,
  blockingPrompt,
  type ActionBeat,
  type BlockingPlan,
} from '@shared/staging';
import type { CanvasNode } from '@shared/studio-types';
import type { MotionGuide } from '@shared/continuity';

const field = 'vf-input min-w-0 w-full px-2 py-1.5 text-xs';
const select = 'vf-select mt-1 min-w-0 w-full px-2 py-1.5 text-[11px]';
export function CommitText({
  value,
  placeholder,
  label,
  onSave,
  lines = 1,
}: {
  value: string;
  label: string;
  placeholder?: string;
  onSave: (text: string) => void;
  lines?: number;
}) {
  const props = {
    defaultValue: value,
    placeholder,
    'aria-label': label,
    onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const s = e.currentTarget.value.trim();
      if (s !== value) onSave(s);
    },
  };
  return lines === 1 ? (
    <input
      key={value}
      className={field}
      {...props}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
    />
  ) : (
    <textarea
      key={value}
      rows={lines}
      className="vf-textarea w-full resize-y px-2 py-1.5 text-xs leading-relaxed"
      {...props}
    />
  );
}

export function PlanEditor({
  seriesId,
  node,
  plan,
  prior,
  save,
  onGuide,
  importGuide,
  onActionImage,
  onFrame,
}: {
  seriesId: string;
  node: CanvasNode;
  plan: BlockingPlan;
  prior?: BlockingPlan | null;
  save: (plan: BlockingPlan) => void;
  onGuide: (motion: MotionGuide | null) => void;
  importGuide: (kind: MotionGuide['kind']) => void;
  onActionImage: (frame: number) => void;
  onFrame: () => void;
}) {
  const { actors, props } = plan.view;
  const maxDuration = (node.video?.lengthFrames ?? 120) / (node.video?.fps || 24);
  const patchBeat = (index: number, patch: Partial<ActionBeat>) =>
    save({ ...plan, beats: plan.beats.map((b, j) => (j === index ? { ...b, ...patch } : b)) });
  const last = plan.beats.at(-1)!;
  const nextTime = Math.round((maxDuration + last.startSec) * 500) / 1000;
  const guide = node.video?.motion;
  const [kind, setKind] = useState<MotionGuide['kind']>(guide?.kind ?? 'rehearsal');
  const action = guide?.actionGuide;
  const [frameInput, setFrameInput] = useState(String(action?.frame ?? (plan.control?.last ?? 1) - 1));
  const targetFrame = Number(frameInput);
  const validFrame =
    plan.control &&
    Number.isInteger(targetFrame) &&
    targetFrame > plan.control.first &&
    targetFrame < plan.control.last;
  const canCarry =
    prior?.view.sceneId === plan.view.sceneId &&
    prior.props.some((p) => plan.props.some((o) => p.id === o.id));
  return (
    <div className="space-y-4">
      <label className="block text-xs font-medium">
        与上一镜的关系
        <select
          aria-label="与上一镜的关系"
          className={select}
          value={plan.entry}
          onChange={(e) => {
            const entry = e.target.value as BlockingPlan['entry'];
            save({ ...plan, entry, tail: entry === 'continuous' ? plan.tail : null });
          }}
        >
          <option value="cut">切换机位 · 延续场景</option>
          <option value="continuous">同机位续拍 · 取上镜尾帧</option>
          <option value="insert">插入特写 · 人物可在画外</option>
          <option value="reset">新场次或有意改变轴线</option>
        </select>
      </label>
      <div className="space-y-2">
        <h4 className="flex items-center justify-between text-xs font-medium">
          表演调度
          <button
            type="button"
            className="vf-btn-outline px-2 py-1 text-[11px]"
            disabled={nextTime <= last.startSec || nextTime >= maxDuration}
            onClick={() =>
              save({
                ...plan,
                beats: [...plan.beats, { ...last, startSec: nextTime, action: '', gesture: null }],
              })
            }
          >
            <Plus size={13} />
            添加动作
          </button>
        </h4>
        {plan.beats.map((beat, i) => (
          <section
            key={i}
            className="space-y-2 rounded-xl border border-[var(--line-subtle)] bg-[var(--bg-canvas)] p-3"
          >
            <div className="flex items-end gap-2">
              <label className="w-[76px] shrink-0 text-[11px] text-[var(--ink-secondary)]">
                起始秒
                <input
                  aria-label={`动作 ${i + 1} 起始秒`}
                  type="number"
                  min="0"
                  max={maxDuration}
                  step="0.1"
                  readOnly={!i}
                  key={beat.startSec}
                  className={field + ' mt-1 font-mono read-only:opacity-70'}
                  defaultValue={beat.startSec}
                  onBlur={(e) => {
                    const n = e.target.valueAsNumber;
                    if (i > 0 && Number.isFinite(n) && n >= 0 && n < maxDuration) {
                      if (n !== beat.startSec) patchBeat(i, { startSec: n });
                    } else e.currentTarget.value = String(beat.startSec);
                  }}
                />
              </label>
              <label className="min-w-0 flex-1 text-[11px] text-[var(--ink-secondary)]">
                说话者
                <select
                  aria-label={`动作 ${i + 1} 说话者`}
                  className={select}
                  value={beat.speakerId ?? ''}
                  onChange={(e) =>
                    patchBeat(i, {
                      speakerId: e.target.value || null,
                      listenerId: beat.listenerId === e.target.value ? null : beat.listenerId,
                    })
                  }
                >
                  <option value="">无指定</option>
                  {actors.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                      {a.visible ? '' : ' · 画外'}
                    </option>
                  ))}
                </select>
              </label>
              {i > 0 && (
                <button
                  type="button"
                  className="vf-btn-ghost h-7 w-7"
                  title="删除动作"
                  onClick={() => save({ ...plan, beats: plan.beats.filter((_, j) => j !== i) })}
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
            {actors.length > 1 && (
              <label className="flex items-center gap-2 text-[11px]">
                <span className="w-[82px]">听者</span>
                <select
                  className={select + ' !mt-0 flex-1'}
                  aria-label={`动作 ${i + 1} 听者`}
                  value={beat.listenerId ?? ''}
                  onChange={(e) => patchBeat(i, { listenerId: e.target.value || null })}
                >
                  <option value="">其他人</option>
                  {actors
                    .filter((a) => a.id !== beat.speakerId)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            {actors.map((a) => (
              <label key={a.id} className="flex items-center gap-2 text-[11px]">
                <span className="w-[82px] shrink-0 truncate">
                  {a.name}
                  {a.visible ? '' : ' · 画外'}
                </span>
                <ArrowRight size={13} className="shrink-0 text-[var(--ink-muted)]" />
                <select
                  aria-label={`动作 ${i + 1} · ${a.name} 看向`}
                  className={select + ' !mt-0 flex-1'}
                  value={beat.looks[a.id] ?? a.gazeAt}
                  onChange={(e) => patchBeat(i, { looks: { ...beat.looks, [a.id]: e.target.value } })}
                >
                  <option value={FREE}>自由视线</option>
                  <option value={LENS}>看镜头</option>
                  {[...actors, ...props]
                    .filter((b) => a.id !== b.id)
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                </select>
              </label>
            ))}
            {!!props.length && !!actors.length && (
              <div className="space-y-2">
                {beat.gesture ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      手部动作
                      <button
                        type="button"
                        className="vf-btn-ghost px-1.5 py-1"
                        onClick={() => patchBeat(i, { gesture: null })}
                      >
                        移除
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-x-1.5">
                      {(['actorId', 'hand', 'verb', 'targetId'] as const).map((key, k) => {
                        const items =
                          key === 'hand'
                            ? Object.entries(handLabels)
                            : key === 'verb'
                              ? Object.entries(gestureLabels)
                              : (key === 'actorId' ? actors : props).map((a) => [a.id, a.name]);
                        return (
                          <select
                            key={key}
                            className={select}
                            aria-label={`动作 ${i + 1} ${['动作角色', '用手', '手部动作', '目标道具'][k]}`}
                            value={beat.gesture![key]}
                            onChange={(e) =>
                              patchBeat(i, { gesture: { ...beat.gesture!, [key]: e.target.value } })
                            }
                          >
                            {items.map(([id, label]) => (
                              <option key={id} value={id}>
                                {label}
                              </option>
                            ))}
                          </select>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="vf-btn-outline w-full px-2 py-1 text-[11px]"
                    onClick={() =>
                      patchBeat(i, {
                        gesture: {
                          actorId: beat.speakerId ?? actors.find((n) => n.visible)?.id ?? actors[0].id,
                          hand: 'right',
                          verb: 'touch',
                          targetId: props[0].id,
                        },
                      })
                    }
                  >
                    <Plus size={12} />
                    手部动作
                  </button>
                )}
              </div>
            )}
            <CommitText
              label={`动作 ${i + 1} 描述`}
              value={beat.action}
              placeholder="例如，右手放笔，抬眼看向对方"
              lines={2}
              onSave={(action) => patchBeat(i, { action })}
            />
          </section>
        ))}
      </div>
      {!!plan.props.length && (
        <section className="space-y-2">
          <h4 className="flex items-center justify-between font-medium">
            道具交接
            {canCarry && (
              <button
                type="button"
                className="vf-btn-outline px-2 py-1 text-[11px]"
                onClick={() =>
                  save({
                    ...plan,
                    props: plan.props.map((p) => {
                      const prev = prior?.props.find((other) => other.id === p.id);
                      return prev ? { ...p, start: prev.end, end: p.start === p.end ? prev.end : p.end } : p;
                    }),
                  })
                }
              >
                沿用上镜状态
              </button>
            )}
          </h4>
          <div className="grid grid-cols-2 gap-2 text-[11px] text-[var(--ink-secondary)]">
            <span>本镜开始</span>
            <span>本镜结束</span>
          </div>
          {plan.props.map((prop) => (
            <div className="space-y-1" key={prop.id}>
              <span className="text-[11px]">{prop.name}</span>
              <div className="grid grid-cols-2 gap-2">
                {(['start', 'end'] as const).map((k) => (
                  <CommitText
                    key={k}
                    label={prop.name + (k === 'start' ? '开始状态' : '结束状态')}
                    value={prop[k]}
                    placeholder="状态或持有人"
                    onSave={(value) => {
                      save({
                        ...plan,
                        props: plan.props.map((p) => (p.id === prop.id ? { ...p, [k]: value } : p)),
                      });
                    }}
                  />
                ))}
              </div>
            </div>
          ))}
        </section>
      )}
      <details open={!!guide} className="space-y-2 rounded-lg border border-[var(--line-default)] px-3 py-2">
        <summary className="cursor-pointer font-medium">
          H3 动作引导 ·{' '}
          {guide ? (guide.kind === 'dialogue' ? '对白' : guide.kind === 'pose' ? '姿态' : guide.kind === 'rehearsal' ? '排练' : '深度') : '可选'}
        </summary>
        <p className="text-[11px] leading-relaxed text-[var(--ink-secondary)]">
          {kind === 'dialogue' ? '使用本镜的纯对白引导表演和口型，保留该音轨并随任务发送。无需另附控制视频。' : kind === 'rehearsal'
            ? '选一段同画幅的单人或双人排练，最长按本镜时长取 15 秒。本地转为 24 fps，去除音轨。生成时会把有真人画面的静音副本发送到所选 ComfyUI 提取姿态，需安装 SDPose 和 H3 Fun ControlNet。'
            : '使用同画幅、同长度的 24 fps 骨架或深度视频。需安装 H3 Fun ControlNet，生成时会上传到所选 ComfyUI。'}
        </p>
        {plan.control ? (
          <div className="space-y-2">
            <div className="text-[11px] leading-relaxed text-[var(--ink-secondary)]">
              {plan.control.shot} · 回剪区间 {plan.control.first}–{plan.control.last - 1} 帧，定帧对准第{' '}
              {plan.control.first} 帧（从 0 起算）。
              {guide?.audioPath ? '原对白会作为独立时间引导发送。' : ''}
            </div>
            {guide && plan.control.last > plan.control.first + 1 && (
              <div
                className="space-y-2 rounded-lg bg-[var(--bg-canvas)] p-2 text-[11px]"
                data-testid="action-guide"
              >
                <b>动作完成帧 · 可选</b>
                <p className="text-[var(--ink-secondary)]">
                  导入同机位的收笔、接表或合夹图，生成时会随控制视频一起发送。
                </p>
                <div className="flex items-center gap-2">
                  {action && (
                    <img
                      width={44}
                      height={60}
                      className="h-[60px] rounded object-contain"
                      alt="动作完成帧"
                      src={createMediaUrl(seriesId, action.path)}
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <label>
                      控制帧 F
                      <input
                        className={field}
                        type="number"
                        aria-label="动作完成帧号"
                        min={plan.control.first + 1}
                        max={plan.control.last - 1}
                        value={frameInput}
                        step={1}
                        onChange={(e) => setFrameInput(e.target.value)}
                      />
                    </label>
                    <div className="mt-1 text-[var(--ink-muted)]">
                      允许 {plan.control.first + 1}–{plan.control.last - 1}{' '}
                      {action ? ' · 已设 F' + action.frame : ''}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    className="vf-btn-dark px-2 py-1"
                    disabled={!plan.keyframePath || !validFrame}
                    onClick={() => onActionImage(targetFrame)}
                  >
                    {action ? '更换完成图' : '导入完成图'}
                  </button>
                  {action && (
                    <>
                      <button
                        className="vf-btn-dark px-2 py-1"
                        type="button"
                        disabled={!validFrame || targetFrame === action.frame}
                        onClick={() => onGuide({ ...guide, actionGuide: { ...action, frame: targetFrame } })}
                      >
                        应用帧号
                      </button>
                      <button
                        className="vf-btn-ghost px-2 py-1"
                        type="button"
                        onClick={() => onGuide({ ...guide, actionGuide: undefined })}
                      >
                        移除完成图
                      </button>
                    </>
                  )}
                </div>
                {!plan.keyframePath && <p>请先选用主定帧。</p>}
              </div>
            )}
            <div className="flex gap-2">
              {(['pose', 'depth'] as const).map((mode) => (
                <button
                  key={mode}
                  className={
                    guide?.kind === mode ? 'vf-btn-primary flex-1 py-1.5' : 'vf-btn-dark flex-1 py-1.5'
                  }
                  aria-pressed={guide?.kind === mode}
                  onClick={() =>
                    onGuide({
                      ...guide,
                      kind: mode,
                      path: plan.control![mode],
                      strength: guide?.strength ?? 1,
                      anchorFrame: plan.control!.first,
                    })
                  }
                >
                  {mode === 'pose' ? '使用姿态' : '使用深度'}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <select
              className={select + ' !mt-0 flex-1'}
              aria-label="引导类型"
              value={kind}
              onChange={(e) => setKind(e.target.value as MotionGuide['kind'])}
            >
              <option value="dialogue">独立对白</option>
              <option value="rehearsal">普通排练视频</option>
              <option value="pose">姿态视频</option>
              <option value="depth">深度视频</option>
            </select>
            <button type="button" className="vf-btn-dark px-3 py-1.5" onClick={() => importGuide(kind)}>
              {guide ? '更换' : '导入'}引导
            </button>
          </div>
        )}
        {guide && (
          <>
            <div className="flex items-center gap-2 text-[11px]">
              <span className="truncate" title={guide.path}>
                {guide.path.split('/').pop()}
              </span>
              {!plan.control && (
                <button className="vf-btn-ghost ml-auto shrink-0 p-1" onClick={() => onGuide(null)}>
                  移除
                </button>
              )}
            </div>
            {guide.kind === 'dialogue' ? (
              <audio className="w-full" controls src={createMediaUrl(seriesId, guide.path)} aria-label="本镜对白" />
            ) : <>
            <video
              key={guide.path}
              className="max-h-48 w-full rounded-lg bg-[var(--bg-canvas)] object-contain"
              controls
              muted
              playsInline
              src={createMediaUrl(seriesId, guide.path)}
            />
            <label className="flex items-center justify-between">
              引导强度
              <input
                aria-label="引导强度"
                type="number"
                step={0.05}
                min={0.01}
                max={2}
                key={guide.strength}
                defaultValue={guide.strength}
                className="vf-input max-w-20 px-2 py-1"
                onBlur={(e) => {
                  const v = e.target.valueAsNumber;
                  if (v > 0 && v <= 2) onGuide({ ...guide, strength: v });
                  else e.target.value = String(guide.strength);
                }}
              />
            </label>
            </>}
          </>
        )}
      </details>
      <details className="space-y-2">
        <summary className="cursor-pointer text-[var(--ink-secondary)]">随镜发送的调度指令</summary>
        <div className="whitespace-pre-wrap rounded-lg bg-[var(--bg-canvas)] p-3 text-[11px] leading-relaxed">
          {blockingPrompt(plan)}
        </div>
      </details>
      <button type="button" className="vf-btn-primary w-full px-3 py-2" onClick={onFrame}>
        <Clapperboard size={14} />
        核对关键帧
      </button>
    </div>
  );
}
