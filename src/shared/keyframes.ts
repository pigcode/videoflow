import {spatialProjection,type Projection} from './space/projection';
import { pointLabel, stationeryGuide } from './control/still-layout';
import type { TransferRecord, ShotFiles } from './control/types';
import { croppedTableFace, type ControlFrame } from './control/tracks';
import type { DeskScope } from './stage-publish';
import type { ProviderConfigRecord } from './studio-types';

export type FrameScope = DeskScope & { release: string };
export interface StillRef {
  path: string;
  label: string;
  kind: 'blocking' | 'portrait' | 'outfit' | 'set' | 'continuity';
}
export interface StillRecipe {
  key: string;
  name: string;
  time: number;
  anchor: number;
  refs: StillRef[];
  prompt: string;
  width: number;
  height: number;
  detail: string;
  missing?: string[];
  projection?:Projection;
}
export interface SpatialReview{verdict:'possible'|'mismatch'|'unclear';observations:string[];correction:string;agent:string;model:string;createdAt:string;hash:string;signature:string}
export interface StillVersion {
  spatialReview?:SpatialReview;
  reused?:{release:string;id:string;identicalStill:boolean};
  id: string;
  key: string;
  path: string;
  createdAt: string;
  provider: string;
  model: string;
  prompt: string;
  refs: StillRef[];
  width: number;
  height: number;
  hash: string;
  source: 'provider' | 'agent' | 'import';
}
export interface FrameRow extends StillRecipe {
  current?: string;
  versions: StillVersion[];
  nodeId?: string;
  status: string;
}
export interface StillBoard {
  scope: FrameScope;
  name: string;
  rows: FrameRow[];
}
export interface ImageRoute {
  providerId: string;
  modelId: string;
}
export interface StillRequest extends FrameScope {
  key: string;
  route: ImageRoute;
  note?: string;
  continuityId?: string;
}
export const imageSetting = 'director.imageRoute';
export function supportsEdit(p: ProviderConfigRecord) {
  return p.enabled && (p.kind === 'gemini' || p.kind === 'openai_compat');
}
export function imageSize(w: number, h: number, model: string) {
  if (w === h) return [1024, 1024] as const;
  if (/^gpt-image-1(?:$|[-.])/i.test(model) && Math.abs(Math.max(w, h) / Math.min(w, h) - 1.5) > 0.06)
    throw Error('该定帧模型的固定尺寸无法保留当前白模画幅，请改用支持该比例的编辑模型');
  const long = Math.max(w, h) / Math.min(w, h) > 2 ? 1696 : 1536;
  const short = Math.round((long * Math.min(w, h)) / Math.max(w, h) / 16) * 16;
  return w < h ? ([short, long] as const) : ([long, short] as const);
}
const refText = (refs: StillRef[]) =>
  refs
    .slice(1)
    .map((a, i) => '图 ' + (i + 2) + ' 只参考' + a.label)
    .join('。');
export function includeContinuity(recipe: StillRecipe, image: StillVersion): StillRecipe {
  if (image.key === recipe.key) throw Error('请选择同场的其他镜头作为连续性参考');
  const refs: StillRef[] = [
    ...recipe.refs.slice(0, 4),
    { kind: 'continuity', path: image.path, label: '同场定帧 ' + image.key },
  ];
  const before = refText(recipe.refs);
  const text = before ? recipe.prompt.replace(before, refText(refs)) : recipe.prompt + '\n' + refText(refs);
  return {
    ...recipe,
    refs,
    prompt: text + '\n最后一张是同场真人定帧，仅参考人物、服装与光线，动作仍以图 1 为准。',
  };
}
const count = (points: number[]) => points.filter((n, i) => i % 3 === 2 && n > 0).length;
export function frameRecipe(r: TransferRecord, shot: ShotFiles, first: ControlFrame): StillRecipe {
  if (!first || first.frame !== shot.start || first.index !== shot.head)
    throw new Error('参考帧与回剪起点不一致');
  const { width: w, height: h, source: scene } = r;
  const name = (id: string) =>
    scene.actors.find((a) => a.id === id)?.name ??
    (id === '$camera' ? '镜头' : id === '$free' ? '自然前方' : '画外目标');
  const active = first.people
    .map((p) => {
      const face =
        count(p.face_keypoints_2d) > 34 &&
        !croppedTableFace(first, p) &&
        p.pose_keypoints_2d[2] > 0 &&
        p.pose_keypoints_2d[0] > w * 0.1 &&
        p.pose_keypoints_2d[0] < w * 0.9;
      const hands = [count(p.hand_left_keypoints_2d), count(p.hand_right_keypoints_2d)];
      return { p, face, hands, visible: face || count(p.pose_keypoints_2d) > 2 || hands.some((v) => v >= 5) };
    })
    .filter((x) => x.visible);
  const projection=spatialProjection(scene,first);
  const insert = !projection&&active.every((p) => !p.face) && active.some((p) => p.hands.some((n) => n >= 5));
  const refs: StillRef[] = [{ kind: 'blocking', label: '白模构图', path: r.path + '/' + shot.still }];
  function reference(kind: 'portrait' | 'outfit' | 'set', label: string, id?: string) {
    const asset = r.assets.find((a) => a.kind === kind && a.actorId === id);
    if(kind==='portrait'&&asset?.identityVersion&&refs.length>=5&&!refs.some(r=>r.path===asset.path))throw Error('本镜已超过定帧可用的人脸参考位，请拆分镜头');
    if (asset && refs.length < 5 && !refs.some((r) => r.path === asset.path))
      refs.push({ kind, label, path: asset.path });
  }
  for (const a of active) if (a.face) reference('portrait', name(a.p.id) + '面部', a.p.id);
  if(projection)reference('set','场景材质和自然光，不要重置拍摄视角');
  for (const a of active) if (a.face || insert||projection) reference('outfit', name(a.p.id) + '服装', a.p.id);
  if (!insert) reference('set', '场景光线和材质');
  const missing = active
    .filter((a) => a.face || insert)
    .flatMap((a) => {
      const kind = a.face ? 'portrait' : 'outfit';
      const id = a.p.id;
      return refs.some(
        (ref) => ref.kind === kind && r.assets.some((x) => x.path === ref.path && x.actorId === id),
      )
        ? []
        : [name(id) + (a.face ? '定妆照' : '服装参考')];
    });
  const pose = active.map(({ p, face, hands }) => {
    const detail = r.style.cast.find((c) => c.actorId === p.id);
    const focus = face
      ? '脸部中心位于约' +
        pointLabel(p.pose_keypoints_2d[0], p.pose_keypoints_2d[1], w, h) +
        '，视线目标是' +
        name(p.eyes.target)
      : '面部不完整入画，保留裁切';
    const arms = hands
      .map((n, i) => {
        if (n < 5) return '';
        const points = i === 0 ? p.hand_left_keypoints_2d : p.hand_right_keypoints_2d;
        const link = p.contacts.find((c) => c.side === (i === 0 ? 'Left' : 'Right'));
        const text = link
          ? ({ pen: '持笔', push: '推表', press: '压纸', cover: '扶文件夹', receive: '接表' }[link.action] ??
            '接触目标')
          : '保持白模手势';
        const i0 = points.findIndex((v, i) => i % 3 === 2 && v > 0) - 2;
        const xy = points.slice(i0, i0 + 2);
        return (i ? '右手' : '左手') + text + '，位置约' + pointLabel(xy[0], xy[1], w, h);
      })
      .filter(Boolean)
      .join('。');
    return [name(p.id), focus, arms, detail?.description?.trim().replace(/[。，]+$/, '')]
      .filter(Boolean)
      .join('，');
  });
  const objects = stationeryGuide(scene, first);
  const detail = [...pose, objects].filter(Boolean).join('。');
  const prompt = [
    '将图 1 中的三维白模构图转换成单张真实电影摄影定帧。完整保留图 1 的画幅、焦距感、俯仰角、画外裁切、留白和人物左右位置。用真人和真实材质替换模型。',
    refText(refs),
    projection?.summary,
    '只呈现本镜起点的瞬间，不提前演完下一步。' +
      (insert
        ? '桌面动作插入镜头，保持画外裁切，禁止额外加入人脸。'
        : '按白模视线表演，避免看向机位，除非指定看镜头。'),
    '参考图只决定身份、衣着与材质。背景、道具、裁切和动作一律服从图 1。不要把其他参考里的物件挪到这个镜头。' +
      (insert ? '画面只保留原有的手、袖口和可见物，不额外添加肩膀、耳朵或头发。' : ''),
    r.style.direction ? '全场设定，仅在图 1 中可见时适用。' + r.style.direction : '',
    detail,
    '保持真实手指、皮肤细节与接触阴影。不要加入无关人物、重复文件、字幕、边框、水印、分格或调度辅助线。只输出一张实拍风格画面。',
  ]
    .filter(Boolean)
    .join('\n');
  return {
    key: shot.key,
    name: shot.name,
    time: shot.start / 24,
    anchor: shot.head,
    width: w,
    height: h,
    refs,
    prompt,
    detail,projection,
    missing,
  };
}
