import {spatialProjection} from '@shared/space/projection';
import { endOf, verbLabel, type Cue } from '@shared/acting/types';
import type { Stage3DScene } from '@shared/staging';
import type { ControlShot, TransferSettings } from '@shared/control/plan';
import { croppedTableFace, type ControlFrame } from '@shared/control/tracks';
import type { AssetRef } from '@shared/control/types';
import { basename } from 'node:path';

export const visible = (pts: number[]) => pts.filter((v, i) => i % 3 === 2 && v > 0).length;
export function who(scene: Stage3DScene, id: string) {
  return id === '$camera'
    ? '镜头'
    : id === '$free'
      ? '前方'
      : (scene.actors.find((a) => a.id === id)?.name ?? id);
}
export function phrase(scene: Stage3DScene, a: Cue) {
  let target = a.targetId ? who(scene, a.targetId) : '';
  if (a.kind === 'move' && a.to) target = '指定位置';
  if (a.kind === 'lean' && (a.value ?? 0) < 1) return who(scene, a.actorId) + (scene.space?'上身回正，保留脚下位置':'向后回坐');
  if(a.kind==='relax'&&a.hand)return who(scene,a.actorId)+(a.hand==='left'?'左手':'右手')+'放松';
  const hand = a.hand ? (a.hand === 'left' ? '左手' : '右手') : '';
  return [who(scene, a.actorId), hand, verbLabel[a.kind], target].join('');
}
export function describe(
  scene: Stage3DScene,
  settings: TransferSettings,
  assets: AssetRef[],
  shot: ControlShot,
  frames: ControlFrame[],
) {
  const names = scene.actors.filter((a) => a.kind === 'character' && !a.hidden);
  const score = scene.performance!;
  const refs: string[] = [],
    voices: string[] = [];
  const picture = (asset: AssetRef) => {
    const item = basename(asset.path);
    if (!refs.includes(item)) refs.push(item);
    return '<Picture ' + (refs.indexOf(item) + 1) + '>';
  };
  const brackets: string[] = [];
  const set = assets.find((a) => a.kind === 'set');
  if (set) brackets.push(picture(set) + ' 只参考同一空间、光线和材质，机位和人物位置按本镜控制视频。');
  const focus = frames.slice(shot.head, shot.length - shot.tail);
  const roles = names.map((actor) => {
    const ps = focus.map((f) => f.people.find((item) => item.id === actor.id)!).filter(Boolean);
    const face = focus.some((frame) => {
      const person = frame.people.find((item) => item.id === actor.id);
      return (
        person &&
        visible(person.face_keypoints_2d) > 35 &&
        person.pose_keypoints_2d[2] === 1 &&
        person.pose_keypoints_2d[0] > frame.canvas_width * 0.12 &&
        person.pose_keypoints_2d[0] < frame.canvas_width * 0.88 &&
        !croppedTableFace(frame, person)
      );
    });
    const body = ps.some((p) => visible(p.pose_keypoints_2d.slice(3, 24)) >= 2);
    const fingers = ps.some((p) =>
      [p.hand_left_keypoints_2d, p.hand_right_keypoints_2d].some((h) => visible(h) >= 4),
    );
    return { actor, face, body, fingers, ps };
  });
  const insert = !scene.space&&roles.every((r) => !r.face);
  if (insert && set)
    brackets[0] = picture(set) + ' 只参考桌面材质和光线，保持手部特写的景别，不扩成双人全景。';
  const item = (id: string, kind: AssetRef['kind']) =>
    assets.find((a) => a.actorId === id && a.kind === kind);
  // Identity first, then wardrobe. Do not fill a hand insert with face refs.
  for (const { actor: a, face } of roles) {
    const portrait = item(a.id, 'portrait');
    if(face&&portrait?.identityVersion&&refs.length>=8&&!refs.includes(basename(portrait.path)))throw Error('锁定人脸超出本镜可用参考位，请拆分镜头');
    if (face && portrait && refs.length < 8)
      brackets.push(a.name + '的面部仅参考 ' + picture(portrait) + '。');
  }
  for (const { actor: a, face, body, fingers, ps } of roles) {
    const appearance = settings.style.cast.find((c) => c.actorId === a.id);
    const outfit = item(a.id, 'outfit'),
      voice = item(a.id, 'voice');
    const speaks = score.actions.some(
      (c) =>
        c.actorId === a.id &&
        c.kind === 'speak' &&
        c.start * 24 < shot.offset + shot.length &&
        endOf(c) * 24 > shot.offset,
    );
    if(voice?.identityVersion&&speaks&&voices.length>=3&&!voices.includes(basename(voice.path)))throw Error('本镜超过三条固定声线，请拆分对白');
    if (voice && speaks && voices.length < 3) {
      const file = basename(voice.path);
      if (!voices.includes(file)) voices.push(file);
      brackets.push(a.name + '的声线参考 <Audio ' + (voices.indexOf(file) + 1) + '>。');
    }
    if (!face && !body && !fingers) continue;
    const ref = outfit && refs.length < 8 && !insert ? '服装参考 ' + picture(outfit) + '。' : '';
    const center = ps[Math.floor(ps.length / 2)];
    const x = center?.pose_keypoints_2d[0] / frames[0].canvas_width;
    const side = insert
      ? '只露入镜的手和衣袖'
      : face
        ? x < 0.42
          ? '画左'
          : x > 0.58
            ? '画右'
            : '画面中部'
        : '面部在画外';
    const looks = Array.from(new Set(ps.map((p) => who(scene, p.eyes.target)))).join('、');
    brackets.push(
      a.name +
        '，' +
        side +
        '。' +
        ref +
        (appearance?.description ?? '') +
        (face ? '视线目标依次为' + looks + '。' : ''),
    );
  }
  const timed = score.actions.filter(
    (a) =>
      a.start * 24 < shot.offset + shot.length &&
      endOf(a) * 24 > shot.offset &&
      a.kind !== 'speak' &&
      a.kind !== 'gaze',
  );
  const beats = timed
    .map((c) => Math.max(0, c.start - shot.offset / 24).toFixed(2) + '秒' + phrase(scene, c))
    .join('，');
  const active = focus[Math.floor(focus.length / 2)],
    prop = active.props;
  const table = score.stationery;
  const direction =
    table && prop
      ? [
          '同一张红头白纸、黑笔和文件夹。纸张只移动一次，不增生道具。',
          '签字人' + who(scene, table.writer) + '，收件人' + who(scene, table.receiver) + '。',
          prop.ink > 0 && prop.ink < 1 ? '笔尖接触纸面留下墨迹，另一只手压纸。' : '',
          focus.some((f) => f.people.some((p) => p.contacts.some((c) => c.action === 'push')))
            ? '两人同时接触纸张的两端，递件手撤回后接件手才收回原件。'
            : '',
          /入夹/.test(shot.name) ? '接件手送纸入夹，另一手控制夹盖。' : '',
        ].join('')
      : '';
  const cameraMove =
    JSON.stringify(focus[0].camera.pos) !== JSON.stringify(focus.at(-1)?.camera.pos) ||
    JSON.stringify(focus[0].camera.target) !== JSON.stringify(focus.at(-1)?.camera.target);
  const prompt = [
    '真人实拍，写实自然光，单镜头连续动作。' +
      shot.name +
      '。' +
      (cameraMove ? '严格沿控制画面的运镜取景。' : '保持固定机位，不推拉。'),
    insert ? '桌面插入镜头，禁止新增脸部和画外人物。' : '保持人物身份、造型、相互朝向，不额外看镜头。',
    settings.style.direction,
    scene.space?spatialProjection(scene,focus[0])?.summary:'',
    brackets.join(' '),
    direction,
    '控制视频从 0 秒计时。' + beats + '。不跳切，不镜像，不加字幕、水印或骨骼线。',
  ]
    .filter(Boolean)
    .join('\n');
  return { refs, voices, prompt };
}
