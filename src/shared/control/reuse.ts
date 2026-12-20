import { findCharacter, profilePrompt, identityMode, faceFor, voiceFor } from '../identity';
import { type Stage3DScene } from '../staging';
import { type Score, scoreSchema } from '../acting/types';
import { validatePerformance } from '../acting/score';
import { uid } from '../stage-tools';
import type { Appearance, LiveStyle } from './plan';
import type { StoryEntity } from '../studio-types';
import type { TransferInfo } from './types';

export function actors(scene: Stage3DScene) {
  return scene.actors.filter((a) => a.kind === 'character' && !a.hidden);
}
export function actorRole(actor: { entityId?: string | null; name: string }, entities: StoryEntity[]) {
  return (
    entities.find((a) => a.id === actor.entityId && a.kind === 'Character') ??
    findCharacter(entities, actor.name)
  );
}
export function transferMatches(s: Stage3DScene, entities: StoryEntity[], info: TransferInfo) {
  const cast = actors(s);
  return cast.every((a) => {
    const role = actorRole(a, entities),
      pin = role?.identity;
    const bySlot = info.assets.filter((ref) => ref.actorId === a.id);
    if (!pin) return !role?.identityVersion && !bySlot.some((r) => r.identityVersion);
    return (
      pin.mode !== 'voice' &&
      (['portrait', 'voice'] as const).every((kind) => {
        const expected = kind === 'portrait' ? pin.face : pin.voice;
        const item = bySlot.find((ref) => ref.kind === kind);
        return expected
          ? item?.sha256 === expected.hash &&
              item.entityId === role?.id &&
              item.identityVersion === pin.version
          : !item;
      })
    );
  });
}
export function inheritStyle(s: Stage3DScene, entities: StoryEntity[], info?: TransferInfo): LiveStyle {
  const cast = actors(s).map((a) => {
    const asset = info?.assets.find(
      (x) => x.actorId && (a.entityId ? x.entityId === a.entityId : x.label === a.name),
    );
    const original = info?.style.cast.find((r) => r.actorId === asset?.actorId);
    const role = actorRole(a, entities);
    if (original && !role?.identity && !role?.identityVersion) return { ...original, actorId: a.id };
    const person: Appearance = {
      actorId: a.id,
      description: role?.identity ? profilePrompt(role) : (role?.description.slice(0, 300) ?? ''),
      portrait: role && faceFor(role),
      outfit:
        role && identityMode(role) !== 'voice'
          ? (
              role.images.find(
                (img) => img.role === 'Sheet' && /turnaround|三视/.test(img.label ?? img.assetPath),
              ) ?? role.images.find((img) => img.role === 'Angle' || img.role === 'Sheet')
            )?.assetPath
          : undefined,
      voice: role && voiceFor(role),
    };
    return person;
  });
  return {
    cast,
    set: s.space?.floor.photos[0]?.path ?? info?.style.set,
    direction: s.space
      ? '使用同一楼层，同一工位。' +
        s.space.floor.survey.title +
        '。固定工位号只用于数据定位，不在画面写编号。'
      : (info?.style.direction ?? ''),
  };
}
// Recipients and roles are mapped by stage slot so the same blocking can be
// reused with new actors. Never carry a different character's signature.
export function restage(from: Stage3DScene, to: Stage3DScene): Score {
  const score = from.performance;
  if (!score) throw new Error('源片场缺少动作');
  const src = actors(from),
    dst = actors(to);
  if (src.length !== dst.length) throw new Error('请先匹配两个片场的演员人数');
  const map = new Map(src.map((a, i) => [a.id, dst[i].id]));
  const rename = (id: string) => map.get(id) ?? id;
  const stationery = score.stationery ? structuredClone(score.stationery) : undefined;
  if (stationery) {
    const old = src.find((a) => a.id === stationery.writer);
    const replacement = dst.find((a) => a.id === rename(stationery.writer));
    if (!old || !replacement || old.name !== replacement.name || old.entityId !== replacement.entityId)
      delete stationery.strokes;
    stationery.writer = rename(stationery.writer);
    stationery.receiver = rename(stationery.receiver);
  }
  const actions = score.actions.map((a) => ({
    ...a,
    actorId: rename(a.actorId),
    targetId: a.targetId ? rename(a.targetId) : undefined,
  }));
  const fresh = scoreSchema.parse({
    ...score,
    actions,
    stationery,
    id: uid('act'),
    origin: 'manual',
    dialogue: to.performance?.dialogue,
    proposal: undefined,
    script:
      to.performance?.script ||
      actions
        .map((a) => a.note)
        .filter(Boolean)
        .join('，') ||
      '套用「' + from.title + '」动作',
  });
  const issues = validatePerformance(to, fresh);
  if (issues.length) throw new Error(issues.join('，'));
  return fresh;
}
