import { useEffect, useRef, useState } from 'react';
import { frameFor, moveAt, splitAction } from '@shared/stage-tools';
import { type CameraPreset, type Stage3DSnapshot } from '@shared/staging';
import type { StillTarget } from '@shared/stage-publish';
import type { Desk } from './useDesk';

function nextFrame() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}
export function useOutput(d: Desk) {
  const [status, show] = useState('');
  const [progress, update] = useState(0);
  const [preview, setPreview] = useState(false);
  const [lastOutput, setLast] = useState<string>();
  const interrupted = useRef(false);
  const running = useRef(false);
  const { s, e, stage, opts, camera } = d;
  const { frameWidth, frameHeight } = opts;
  const scope = { seriesId: s, episodeId: e, canvasId: opts.canvasId ?? 'main', sceneId: stage.id };
  const api = typeof window === 'undefined' ? undefined : window.videoflow;
  const trajectory = splitAction(stage);
  useEffect(
    () => () => {
      interrupted.current = true;
    },
    [],
  );
  function check() {
    if (interrupted.current) throw new Error('已中止本次操作');
  }
  async function task(label: string, fn: () => Promise<void>) {
    if (running.current || !api || !d.ready) return;
    running.current = true;
    interrupted.current = false;
    update(0);
    show(label);
    setLast(undefined);
    try {
      await fn();
    } catch (error) {
      d.report(error);
    } finally {
      running.current = false;
      show('');
      update(0);
      setPreview(false);
    }
  }
  async function publish(mode: StillTarget, snaps: Stage3DSnapshot[]) {
    if (!api) return;
    check();
    const res = await api.publishDeskViews({ ...scope, mode, snapshotIds: snaps.map((item) => item.id) });
    const last = snaps.at(-1);
    if (last) opts.onSnapshotSaved?.(last.assetRelPath);
    setLast(res.nodeIds.at(-1));
    d.note(
      mode === 'sync'
        ? `已同步 ${snaps.length} 个机位 · 新增 ${res.created} 张，更新 ${res.updated} 张`
        : mode === 'movie'
          ? '已创建机位图和图生视频草稿'
          : '已保存快照并送回画布',
    );
  }
  const take = (all = false) =>
    task(all ? '批量同步机位' : '拍摄快照', async () => {
      const engine = d.viewport.current;
      if (!engine) throw new Error('当前设备未启用 WebGL，无法生成干净的机位图');
      const free = !all && d.mode === 'director';
      const list: CameraPreset[] = all
        ? d.cams
        : free
          ? [{ ...engine.pose(), id: 'director', name: '导演视角', aspect: d.aspect }]
          : [camera];
      let saved = await d.save();
      await engine.ready();
      const captures: Stage3DSnapshot[] = [];
      try {
        for (const [i, pin] of list.entries()) {
          check();
          show(all ? `同步机位 ${i + 1} / ${list.length}` : '拍摄快照');
          const [w, h] = frameFor(pin, frameWidth, frameHeight);
          const pngDataUrl = engine.snapshot(pin, w, h);
          if (!pngDataUrl.startsWith('data:image/png;base64,'))
            throw new Error('画面保存失败，请检查显卡可用内存');
          const label = `${stage.title} · ${pin.name} · ${saved.snapshots.length + 1}`;
          const snap = await api!.saveStage3DSnapshot({
            ...scope,
            label,
            pngDataUrl,
            storeOnly: true,
            ...(free ? { framing: pin } : { cameraId: pin.id }),
          });
          captures.push(snap);
          saved = { ...saved, snapshots: [...saved.snapshots, snap] };
          update((i + 1) / list.length);
          await nextFrame();
        }
        await publish(all ? 'sync' : 'still', captures);
      } finally {
        d.captured(saved);
      }
    });
  function send(snap: Stage3DSnapshot, mode: StillTarget = 'gallery') {
    return task('发送到画布', async () => {
      await d.save();
      await publish(mode, [snap]);
    });
  }
  function arrange(snap: Stage3DSnapshot) {
    return task('载入所选机位', async () => {
      const doc = await api!.getCanvas(s, e, scope.canvasId);
      if (
        !doc.nodes.some(
          (n) =>
            n.stage3d?.snapshotId === snap.id &&
            n.stage3d.snapshotPath === snap.assetRelPath &&
            n.outputPath === snap.assetRelPath,
        )
      )
        await publish('gallery', [snap]);
      check();
      opts.onArrange?.(snap.id);
    });
  }
  function animate(record: boolean) {
    return task(record ? '准备录制' : '预演中', async () => {
      const { a, b, seconds } = trajectory,
        engine = d.viewport.current;
      if (!engine) throw new Error('请启用 WebGL 后再使用运镜');
      if (a.id === b.id) throw new Error('请先保存至少两个机位');
      const [width, height] = frameFor(camera, frameWidth, frameHeight, true);
      const count = Math.round(seconds * 24);
      let handle: string | undefined;
      setPreview(true);
      try {
        await d.save();
        await engine.ready();
        await nextFrame();
        check();
        if (!record) {
          const start = performance.now();
          while (true) {
            const t = Math.min(1, (performance.now() - start) / (1000 * seconds));
            engine.preview(moveAt(a, b, t));
            if (t === 1) break;
            await nextFrame();
            check();
          }
          await new Promise((r) => setTimeout(r, 420));
        } else {
          handle = await api!.beginCameraMove({
            ...scope,
            width,
            height,
            frames: count,
            from: a.id,
            to: b.id,
          });
          const span = Math.max(
            7,
            ...[a, b].map((pin) => Math.hypot(...pin.pos.map((x, i) => x - pin.target[i])) + 3.6),
          );
          for (let i = 0; i < count; i++) {
            check();
            const shot = moveAt(a, b, i / (count - 1));
            engine.preview(shot);
            const { rgb, depth } = engine.record(shot, width, height, span);
            await api!.writeCameraFrame(handle, i, rgb, depth);
            show(`正在录制 A → B · ${i + 1} / ${count}`);
            update((i + 1) / count);
            if (i % 3 === 1) await nextFrame();
          }
          check();
          show('正在编码白模和深度视频');
          const res = await api!.finishCameraMove(handle);
          handle = undefined;
          setLast(res.nodeIds[0]);
          d.note('已回传运镜白模和 H3 深度重绘草稿。尚未提交生成');
        }
      } finally {
        if (handle) await api!.cancelCameraMove(handle).catch(() => {});
        engine.preview();
      }
    });
  }
  return {
    status,
    progress,
    preview,
    lastOutput,
    clearLast: () => setLast(undefined),
    take,
    send,
    arrange,
    animate,
    task,
    stop: () => {
      interrupted.current = true;
    },
  };
}
export type DeskOutput = ReturnType<typeof useOutput>;
