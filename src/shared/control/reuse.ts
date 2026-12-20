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
export function inheritStyle(s: Stage3DScene, entities: StoryEntity[], info?: TransferInfo): LiveStyle {
  const cast = actors(s).map((a) => {
    const asset = info?.assets.find(
      (x) => x.actorId && (a.entityId ? x.entityId === a.entityId : x.label === a.name),
    );
    const original = info?.style.cast.find((r) => r.actorId === asset?.actorId);
    if (original) return { ...original, actorId: a.id };
    const role = entities.find((e) => e.id === a.entityId && e.kind === 'Character');
    const person: Appearance = {
      actorId: a.id,
      description: role?.description.slice(0, 300) ?? '',
      portrait: role?.images.find((img) => img.role === 'Primary')?.assetPath,
      outfit: role?.images.find((img) => img.role === 'Angle' || img.role === 'Sheet')?.assetPath,
      voice: role?.voiceAnchors.find((v) => v.isDefault)?.assetPath,
    };
    return person;
  });
  return {cast,set:s.space?.floor.photos[0]?.path??info?.style.set,
     direction:s.space?'使用同一楼层，同一工位。' +s.space.floor.survey.title+'。固定工位号只用于数据定位，不在画面写编号。':info?.style.direction??''};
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
