import { useRef, useState } from 'react';
import { Check, Clapperboard, FolderInput } from 'lucide-react';
import { createMediaUrl } from '@shared/ids';
import { sheetSchema, sheetNodes, requiredFiles, type ShotSheet } from '@shared/shot-sheet';
import type { CanvasDocument, ColabSessionInfo, StoryEntity, EpisodeRecord } from '@shared/studio-types';
import { editCanvas, waitForCanvasEdits } from '../canvas-edits';
import { ModalShell } from './SeriesModals';

function seconds(count: number) {
  return (count / 24).toFixed(2) + ' 秒';
}

export function ShotSheetDialog({
  doc,
  cast,
  sessions,
  changed,
  close,
  refresh,
  notify,
}: {
  doc: CanvasDocument;
  cast: StoryEntity[];
  sessions: ColabSessionInfo[];
  changed: (episode: EpisodeRecord, canvas: CanvasDocument) => void;
  close: () => void;
  refresh: () => Promise<void>;
  notify: (s: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [plan, setPlan] = useState<{ sheet: ShotSheet; assets: Map<string, File> }>();
  const [busy, setBusy] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const api = window.videoflow;
  const cards = doc.nodes
    .filter((n) => n.kind === 'Video' && n.shotMeta && n.video)
    .sort((a, b) => (a.shotMeta?.shotIndex ?? 0) - (b.shotMeta?.shotIndex ?? 0));
  const pending = cards.filter(
    (n) => !n.outputPath && !n.selectedTakeId && !['queued', 'running'].includes(n.status),
  );
  const ready = sessions.filter(
    (s) =>
      s.web &&
      s.forwardedUrl &&
      s.webComfy?.reference === 'present' &&
      s.status === 'running' &&
      s.gpu === 'A100' &&
      /\bA100\b/.test(s.webComfy.device),
  );
  const [choice, setChoice] = useState('');
  const target =
    ready.find((s) => s.name === choice) ?? (!choice && ready.length === 1 ? ready[0] : undefined);
  const selected = pending.filter((n) => picked.includes(n.id));
  const doTask = async (message: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(message);
    setError('');
    setStatus('');
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  };
  const parse = async (files: File[]) => {
    setPlan(undefined);
    const flat = files.filter((f) => f.webkitRelativePath.split('/').length === 2);
    const manifest = flat.find((f) => f.name === 'shots.json');
    if (!manifest || manifest.size > 4 * 1024 * 1024)
      throw Error('请选含 shots.json 的拍摄单目录，清单最大 4 MB');
    const parsed = sheetSchema.safeParse(JSON.parse(await manifest.text()));
    if (!parsed.success)
      throw Error(
        '拍摄单格式错误 · ' + parsed.error.issues[0].path.join('.') + ' ' + parsed.error.issues[0].message,
      );
    const assets = new Map(flat.map((file) => [file.name.normalize('NFC'), file]));
    const sheet = parsed.data;
    const check = new Map<string, string>();
    for (const name of requiredFiles(sheet)) {
      if (!assets.get(name.normalize('NFC'))?.size) throw Error('缺少素材 ' + name);
      check.set(name, name);
    }
    sheetNodes(sheet, cast, check);
    setPlan({ sheet, assets });
  };
  const apply = async () => {
    if (!plan) return;
    const { seriesId, episodeId } = doc;
    const paths = new Map<string, string>();
    const all = requiredFiles(plan.sheet);
    const names = new Set(cards.map((n) => n.title.split(' · ')[0]));
    const conflict = plan.sheet.shots.find((s) => names.has(s.id));
    if (conflict) throw Error('本画布已有镜号 ' + conflict.id + '，请切换到新画布或修改重复镜号');
    for (const [i, name] of all.entries()) {
      setBusy('复制本集素材 ' + (i + 1) + ' / ' + all.length);
      const file = plan.assets.get(name.normalize('NFC'))!;
      const target = /\.(png|jpe?g|webp)$/i.test(name)
        ? 'episode_keyframe'
        : /\.(wav|m4a|mp3|flac|ogg)$/i.test(name)
          ? 'episode_audio'
          : 'episode_clip';
      const { assetPath } = await api.importAssetFile({
        seriesId,
        episodeId,
        target,
        sourcePath: api.getPathForFile(file),
      });
      paths.set(name, assetPath);
      if (target === 'episode_keyframe') continue;
      const meta = await api.probeMedia(seriesId, assetPath);
      for (const shot of plan.sheet.shots.filter((s) => [s.audio, s.source, s.depth].includes(name))) {
        if (!(meta.durationSec > 0) || Math.abs(meta.durationSec * 24 - shot.frames) > 1.5)
          throw Error(shot.id + ' · 时长不符，请检查 ' + name);
        if (shot.audio === name ? !meta.hasAudio : !meta.width || Math.abs((meta.fps ?? 0) - 24) > 0.06)
          throw Error(shot.id + ' · 音轨或帧率不符 ' + name);
      }
    }
    const origin = doc.nodes.reduce((max, n) => Math.max(max, n.position.y + 385), 0);
    const result = await editCanvas(doc, sheetNodes(plan.sheet, cast, paths, origin, cards.length));
    changed(result.episode, result.canvas);
    setStatus('已导入 ' + plan.sheet.shots.length + ' 镜，尚未发送到算力端。');
    setPlan(undefined);
    setPicked([]);
  };
  const shoot = async () => {
    if (!target || !selected.length || selected.length !== picked.length) return;
    if (selected.some((s) => s.video?.motion?.kind === 'depth') && target.webComfy?.control !== 'present')
      throw Error('请先补齐 ControlNet');
    const summary =
      '将 ' + selected.length + ' 镜的提示词、出镜参考及引导文件发送到当前网页 A100？使用该会话的现有额度。';
    if (!window.confirm(summary)) return;
    await waitForCanvasEdits(doc);
    const res = await api.runWorkflow(doc.seriesId, doc.episodeId, {
      canvasId: doc.id,
      nodeIds: selected.map((n) => n.id),
      colabSession: target.name,
      modelId: 'minimax_h3_ref2va',
    });
    const message = '已入队 ' + res.orderIds.length + ' 镜，复用 ' + res.reusedOrderIds.length + ' 镜。';
    setStatus(message);
    notify(message);
    const issue = res.preflightErrors[0];
    if (issue)
      setError((selected.find((n) => n.id === issue.nodeId)?.title ?? '') + ' · ' + issue.errors.join('，'));
    else if (res.unknownOrders.length || res.duplicateTakes.length)
      setError('有未确认状态的订单或重复候选，请在任务队列核对。');
    setPicked([]);
    await refresh();
  };
  const total = plan?.sheet.shots.reduce((n, x) => n + (x.end ?? x.frames) - x.start, 0) ?? 0;
  return (
    <ModalShell
      title="整集拍摄"
      maxWidthClass="max-w-4xl"
      onClose={() => {
        if (!busy) close();
      }}
      subtitle="读取本地拍摄单 · 核对镜头与角色 · 选择已接入的网页 A100"
    >
      <div className="space-y-4 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="file"
            hidden
            multiple
            ref={(el) => {
              input.current = el;
              el?.setAttribute('webkitdirectory', '');
            }}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              if (files.length) void doTask('读取拍摄单', () => parse(files));
            }}
          />
          <button
            type="button"
            disabled={!!busy}
            className="vf-btn-dark px-3 py-2"
            onClick={() => input.current?.click()}
          >
            <FolderInput size={15} />
            选择拍摄单目录
          </button>
          <span className="flex-1 text-[var(--ink-secondary)]">
            {plan
              ? plan.sheet.title + ' · ' + plan.sheet.shots.length + ' 镜 · 回剪 ' + seconds(total)
              : '同一目录放 shots.json、参考图、对白和控制素材。导入不会提交订单。'}
          </span>
        </div>
        {error && (
          <div role="alert" className="break-words text-[var(--err)]">
            {error}
          </div>
        )}
        {(status || busy) && (
          <div role="status" className="text-[var(--ink-primary)]">
            {busy || status}
          </div>
        )}
        {plan ? (
          <>
            <section className="max-h-[44vh] divide-y divide-[var(--line-shell)] overflow-y-auto rounded-xl bg-[var(--bg-canvas)] px-3">
              {plan.sheet.shots.map((s) => (
                <div key={s.id} className="grid grid-cols-[75px_1fr_120px_80px] items-center gap-3 py-3">
                  <b>{s.id}</b>
                  <div>
                    <b>{s.title}</b>
                    <p className="mt-1 line-clamp-2 text-[var(--ink-secondary)]">
                      {s.scene} · {s.people.map((p) => p.name).join('、') || '空镜'} ·{' '}
                      {s.subtitles.map((c) => c.text).join('') || s.prompt}
                    </p>
                  </div>
                  <span>
                    {s.source ? '本地回剪' : (s.anchorImage ? '接镜首帧 + ' : '') + (s.depth ? '深度控制' : '多参考') + (s.audio ? ' + 对白' : '')}
                  </span>
                  <span>{seconds((s.end ?? s.frames) - s.start)}</span>
                </div>
              ))}
            </section>
            <div className="flex items-center justify-end gap-2">
              <button className="vf-btn-ghost px-3 py-2" disabled={!!busy} onClick={() => setPlan(undefined)}>
                取消
              </button>
              <button
                className="vf-btn-primary px-3 py-2"
                disabled={!!busy}
                onClick={() => void doTask('准备导入', apply)}
              >
                <Check size={15} />
                导入当前画布 {plan.sheet.shots.length} 镜
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <b>画布 {cards.length} 镜</b>
              <span>待拍 {pending.length}</span>
              <button
                className="vf-btn-ghost px-2 py-1"
                disabled={!!busy || !pending.length}
                onClick={() => setPicked(pending.map((n) => n.id))}
              >
                全选待拍
              </button>
              <button
                className="vf-btn-ghost px-2 py-1"
                disabled={!!busy || !picked.length}
                onClick={() => setPicked([])}
              >
                清空选择
              </button>
              <select
                className="vf-select ml-auto w-56 px-2 py-1"
                aria-label="拍摄算力"
                value={target?.name ?? ''}
                onChange={(e) => setChoice(e.target.value)}
              >
                <option value="" disabled>
                  {ready.length ? '选择网页 A100' : '请先接入网页 A100'}
                </option>
                {ready.map((s) => (
                  <option key={s.name} value={s.name}>
                    {s.raw}
                  </option>
                ))}
              </select>
            </div>
            <div className="max-h-[44vh] divide-y divide-[var(--line-shell)] overflow-y-auto rounded-xl bg-[var(--bg-canvas)] px-3">
              {!cards.length && (
                <p className="py-6 text-center text-[var(--ink-secondary)]">
                  当前画布没有镜头。可以先导入拍摄单。
                </p>
              )}
              {cards.map((n) => {
                const ok = pending.some((v) => v.id === n.id);
                const thumb = n.video?.refImages[0];
                const play = n.video?.motion;
                const sound = play?.kind === 'dialogue' ? play.path : play?.audioPath;
                return (
                  <div className="flex items-center gap-3 py-2.5" key={n.id}>
                    <input
                      type="checkbox"
                      aria-label={'选拍 ' + n.title}
                      disabled={!!busy || !ok}
                      checked={ok && picked.includes(n.id)}
                      onChange={(e) =>
                        setPicked((v) => (e.target.checked ? [...v, n.id] : v.filter((k) => k !== n.id)))
                      }
                    />
                    {thumb && (
                      <img
                        className="h-14 w-10 rounded-md object-cover"
                        src={createMediaUrl(doc.seriesId, thumb)}
                        alt="构图参考"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <b>{n.title}</b>
                      <p className="mt-1 truncate text-[var(--ink-secondary)]">
                        {n.shotMeta?.dialogue || n.prompt}
                      </p>
                    </div>
                    {sound && (
                      <audio
                        controls
                        preload="none"
                        className="h-8 w-48"
                        src={createMediaUrl(doc.seriesId, sound)}
                      />
                    )}
                    <span>{seconds(n.video!.lengthFrames)}</span>
                    <span className="w-16">
                      {n.status === 'running'
                        ? '生成中'
                        : n.status === 'queued'
                          ? '排队中'
                          : n.status === 'failed'
                            ? '失败'
                            : ok
                              ? '待拍'
                              : '已有回片'}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="flex justify-end">
              <button
                className="vf-btn-primary px-4 py-2"
                disabled={!!busy || !target || !selected.length || picked.length !== selected.length}
                onClick={() => void doTask('检查角色与素材', shoot)}
              >
                <Clapperboard size={15} />
                提交所选镜头 · {selected.length}
              </button>
            </div>
          </>
        )}
      </div>
    </ModalShell>
  );
}
