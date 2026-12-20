import { readFile } from 'node:fs/promises';
import type { CanvasDocument, CanvasMutationOp, ShotMeta } from '@shared/studio-types';
import { uid } from '@shared/stage-tools';
import {
  stageView,
  stagePlan,
  planSchema,
  type ActionBeat,
  type Stage3DScene,
  type Vec3,
} from '@shared/staging';
import { endOf, type Cue } from '@shared/acting/types';
import { tableAt } from '@shared/acting/step';
import { positionForNewNode } from '@shared/continuity';
import type { TransferRecord, ShotFiles, DraftPlan } from '@shared/control/types';
import { croppedTableFace, type ControlFrame } from '@shared/control/tracks';
import { resolveAssetAbsPath } from '../studio/store';
import { phrase, visible, who } from './describe';

function objectState(scene: Stage3DScene, id: string, frame: number, old: string) {
  const p = scene.performance?.stationery;
  if (!p) return old;
  const q = tableAt(scene, scene.performance!, frame / 24);
  if (!q) return old;
  if (id === p.pen) return q.penHeld ? '握在手中' : '桌面';
  if (id === p.folder) return q.open > 0.1 ? '已打开' : '闭合';
  if (id === p.document)
    return (q.ink < 0.001 ? '未签' : q.ink < 1 ? '书写中' : '已签') + ' · ' + who(scene, q.owner);
  return old;
}
const actions: Partial<Record<Cue['kind'], NonNullable<ActionBeat['gesture']>['verb']>> = {
  pick: 'take',
  sign: 'sign',
  pass: 'push',
  put: 'release',
  receive: 'receive',
  file: 'touch',
  close: 'touch',
};
export function blockFor(record: TransferRecord, shot: ShotFiles, tracks: ControlFrame[]) {
  const scene = record.source,
    score = scene.performance!;
  const relative = (file: string) => record.path + '/' + file;
  const first = tracks[shot.head],
    last = tracks[shot.length - shot.tail - 1];
  if (!first || !last || first.frame !== shot.start || last.frame !== shot.end - 1)
    throw new Error('回剪记录已损坏');
  const camera = { ...first.camera, id: 'shot-' + shot.key };
  const needed = new Set(score.actions.map((a) => a.targetId).filter(Boolean));
  const view = stageView(
    {
      ...scene,
      cameras: [camera],
      activeCameraId: camera.id,
      camera,
      actors: scene.actors.map((a) => ({ ...a, tracked: a.tracked || needed.has(a.id) })),
    },
    record.width,
    record.height,
  );
  function setMark(mark: { visible: boolean; x: number; y: number }, point: Vec3) {
    mark.x = point[0] / record.width;
    mark.y = point[1] / record.height;
    mark.visible = point[2] > 0;
  }
  for (const a of view.actors) {
    const p = first.people.find((v) => v.id === a.id);
    if (!p) {
      a.visible = false;
      continue;
    }
    setMark(a, p.pose_keypoints_2d.slice(0, 3) as Vec3);
    a.visible = a.visible && visible(p.face_keypoints_2d) > 26 && !croppedTableFace(first, p);
    a.pos = p.root;
    a.gazeAt = p.eyes.target;
  }
  const props = score.stationery;
  for (const a of view.props) {
    a.state = objectState(scene, a.id, shot.start, a.state);
    if (!first.props || !props) continue;
    if (a.id === props.document) setMark(a, first.props.page);
    if (a.id === props.pen) setMark(a, first.props.pen);
    if (a.id === props.folder) setMark(a, first.props.cover);
  }
  const plan = stagePlan({
    id: record.id + '-' + shot.key,
    view,
    label: shot.name,
    assetRelPath: relative(shot.still),
    createdAt: record.createdAt,
  });
  const control = (k: keyof ShotFiles['clips']) => relative('inputs/' + shot.clips[k]);
  const pinned = scene.actors.flatMap((a) => {
    const items = (record.assets ?? []).filter((r) => r.actorId === a.id && r.identityVersion);
    const pin = items[0];
    if (!pin?.entityId || !pin.identityVersion) return [];
    const face = items.some((p) => p.kind === 'portrait' && shot.refs.some((x) => x.includes(p.sha256)));
    const voice = items.some((p) => p.kind === 'voice' && shot.voices.some((x) => x.includes(p.sha256)));
    if (!face && !voice) return [];
    return [
      {
        entityId: pin.entityId,
        version: pin.identityVersion,
        use: face ? (voice ? ('both' as const) : ('face' as const)) : ('voice' as const),
      },
    ];
  });
  plan.control = {
    ...(record.assets?.some((r) => r.identityVersion) ? { cast: pinned } : {}),
    release: record.id,
    shot: shot.key,
    length: shot.length,
    first: shot.head,
    last: shot.length - shot.tail,
    moving: JSON.stringify(first.camera) !== JSON.stringify(last.camera),
    pose: control('pose'),
    depth: control('depth'),
    matte: control('matte'),
    tracks: relative(shot.tracks),
  };
  plan.props = plan.props.map((p) => ({ ...p, end: objectState(scene, p.id, shot.end, p.end) }));
  const times = new Map<number, Cue[]>();
  times.set(0, []);
  for (const a of score.actions) {
    if (a.start * 24 >= shot.offset + shot.length || endOf(a) * 24 <= shot.offset) continue;
    const i = Math.min(shot.length - 1, Math.max(0, Math.round(24 * a.start) - shot.offset));
    times.set(i, [...(times.get(i) ?? []), a]);
  }
  plan.beats = Array.from(times.entries())
    .sort(([a], [b]) => a - b)
    .map(([n, batch]) => {
      const active = score.actions.find(
        (c) =>
          c.kind === 'speak' && c.start <= (shot.offset + n + 0.5) / 24 && endOf(c) > (shot.offset + n) / 24,
      );
      const touch = batch.find(
        (c) => actions[c.kind] && c.targetId && view.props.some((p) => p.id === c.targetId),
      );
      const speakers = tracks[n].people;
      return {
        startSec: n / 24,
        speakerId: active?.actorId ?? null,
        looks: Object.fromEntries(speakers.map((p) => [p.id, p.eyes.target])),
        action: batch
          .filter((a) => a.kind !== 'speak' && a.kind !== 'gaze')
          .map((c) => phrase(scene, c))
          .join('，')
          .slice(0, 880),
        gesture: touch
          ? {
              actorId: touch.actorId,
              hand: touch.hand ?? 'right',
              targetId: touch.targetId!,
              verb: actions[touch.kind]!,
            }
          : undefined,
      };
    });
  if (plan.beats.length > 100) throw new Error('单镜动作太多，请增加切点');
  return planSchema.parse(plan);
}

export async function drafts(root: string, doc: CanvasDocument, record: TransferRecord): Promise<DraftPlan> {
  const ops: CanvasMutationOp[] = [],
    nodes: string[] = [];
  const prior = doc.nodes.filter((n) => n.shotMeta?.blocking?.control?.release === record.id);
  const clone = { ...doc, nodes: doc.nodes.slice() };
  const origin = doc.nodes.find((n) => n.stage3d?.sceneId === record.sceneId && n.stage3d?.role === 'desk')
    ?.position ?? { x: 0, y: 0 };
  let shotIndex = doc.nodes.filter((n) => n.shotMeta).length;
  for (const s of record.shots) {
    const old = prior.find((n) => n.shotMeta?.blocking?.control?.shot === s.key);
    if (old) {
      nodes.push(old.id);
      continue;
    }
    const tracks: ControlFrame[] = JSON.parse(
      await readFile(resolveAssetAbsPath(root, record.path + '/' + s.tracks), 'utf8'),
    );
    const blocking = blockFor(record, s, tracks);
    const paths = (p: string) => record.path + '/inputs/' + p;
    const id = uid('control');
    const shotMeta: ShotMeta = {
      blocking,
      shotIndex: ++shotIndex,
      sceneLabel: record.name,
      dialogue: '',
      subtitles: [],
      audioDuckBgm: true,
      trimStartSec: s.head / 24,
      trimEndSec: (s.length - s.tail) / 24,
      transition: 'none',
      speed: 1,
    };
    const position = positionForNewNode(
      clone,
      { x: origin.x + (s.index % 3) * 408, y: origin.y + 508 + Math.floor(s.index / 3) * 420 },
      373,
      398,
    );
    const node = {
      id,
      kind: 'Video' as const,
      title: s.key + ' · ' + s.name.replace(/^\d+\s*·\s*/, ''),
      position,
      prompt: s.prompt,
      shotMeta,
      video: {
        mode: 'Ref2va' as const,
        modelId: 'minimax_h3_ref2va',
        refImages: s.refs.map(paths),
        refAudios: s.voices.map(paths),
        seed: s.seed,
        steps: record.settings.steps,
        width: record.width,
        height: record.height,
        lengthFrames: s.length,
        fps: 24,
        nativeAudio: true,
        motion: {
          kind: s.mode,
          path: paths(s.clips[s.mode]),
          strength: record.settings.strength,
          anchorFrame: s.head,
          ...(s.sound ? { audioPath: paths(s.sound) } : {}),
        },
      },
    };
    nodes.push(id);
    ops.push({ type: 'addNode', node });
    clone.nodes.push({ ...node, takes: [], status: 'idle', stale: false });
  }
  return { ops, nodes };
}
