import type { CanvasNode, CanvasDocument, StoryEntity } from '@shared/studio-types';
import {
  faceFor,
  voiceFor,
  identityMode,
  selectedCast,
  findCharacter,
  type CharacterUse,
} from '@shared/identity';
import type { StudioStore } from '../studio/store';

export type CastContext = Awaited<ReturnType<StudioStore['generationContext']>>;
export type CastRef = {
  id: string;
  name: string;
  image?: string;
  voice?: string;
  version?: number;
  appearance?: string;
  offscreen?: boolean;
};
export function resolveCharacterUse(
  context: CastContext | undefined,
  uses: CharacterUse[],
  kind: CanvasNode['kind'],
) {
  const refs: CastRef[] = [],
    errors: string[] = [];
  for (const pick of uses) {
    const role = context?.entities.find((a) => a.id === pick.entityId && a.kind === 'Character');
    if (!role) {
      errors.push('本镜绑定的角色已不存在，请重新选择');
      continue;
    }
    const face = kind !== 'Audio' && pick.use !== 'voice',
      voice = kind !== 'Image' && pick.use !== 'face';
    const name = role.name,
      lock = role.identity;
    if (!lock) {
      errors.push(name + ' 的档案未锁定，请先在共享库确认');
      continue;
    }
    if (face && lock.mode === 'voice') errors.push(name + ' 已设为仅声音，不能出镜');
    if (voice && lock.mode === 'silent') errors.push(name + ' 只锁定了人脸，请选择无对白或补齐声线');
    const img = face ? faceFor(role) : undefined,
      audio = voice ? voiceFor(role) : undefined;
    if (face && (!img || context?.identityErrors?.[name + '.face']))
      errors.push(context?.identityErrors?.[name + '.face'] ?? name + ' 缺少已锁定的主图');
    if (voice && (!audio || context?.identityErrors?.[name + '.voice']))
      errors.push(context?.identityErrors?.[name + '.voice'] ?? name + ' 缺少已锁定的声线');
    if (face || voice)
      refs.push({
        id: role.id,
        name,
        image: img,
        voice: audio,
        version: lock.version,
        appearance: face ? (role.faceAnchor ?? undefined) : undefined,
        offscreen: !face && voice,
      });
  }
  return { refs, errors: [...new Set(errors)] };
}

export function roleSignature(refs: CastRef[]) {
  const locked = refs.filter((a) => a.version);
  return locked.length
    ? JSON.stringify(locked.map(({ id, version, image, voice }) => [id, version, image, voice]))
    : undefined;
}
export function castBindings(n: CanvasNode, canvas?: CanvasDocument | null, context?: CastContext) {
  const lock = n.consistencyLock ?? canvas?.consistencyLock ?? context?.seriesLock;
  const plan = n.shotMeta?.blocking;
  const frameMode = !!plan && (n.video?.mode === 'Fl2va' || n.video?.mode === 'I2v');
  const actors = plan?.view.actors ?? [],
    roles = context?.entities ?? [];
  const speakers = new Set(plan?.beats.map((b) => b.speakerId).filter(Boolean));
  const ids = new Set([
    ...(n.entityIds ?? []),
    ...(lock?.entityIds ?? []),
    ...actors.filter((a) => a.visible || speakers.has(a.id)).flatMap((a) => (a.entityId ? [a.entityId] : [])),
  ]);
  const refs: CastRef[] = [],
    errors: string[] = [],
    pins: CastRef[] = [];
  const choice = new Map<string, CharacterUse>();
  for (const p of selectedCast(n, roles, canvas, context?.seriesLock)) {
    const actor = roles.find((a) => a.id === p.entityId);
    if (n.characterCast != null || actor?.identity || actor?.identityVersion) choice.set(p.entityId, p);
  }
  for (const id of ids) {
    const entity = roles.find((e) => e.id === id);
    if (!entity || frameMode || plan?.control) continue;
    if (entity.kind === 'Character' && (n.characterCast != null || entity.identity || entity.identityVersion))
      continue;
    const actor = actors.find((a) => a.entityId === id);
    const picture =
      faceFor(entity) ??
      (identityMode(entity) === 'voice'
        ? undefined
        : entity.images.find((i) => i.role === 'Sheet')?.assetPath);
    const show = !plan || entity.kind !== 'Character' || !!actor?.visible || n.entityIds?.includes(id);
    const speak = !plan || !!(actor && speakers.has(actor.id) && n.video?.nativeAudio);
    refs.push({
      id,
      name: actor?.name ?? entity.name,
      image: show && n.kind !== 'Audio' ? picture : undefined,
      voice: speak && n.kind !== 'Image' ? voiceFor(entity) : undefined,
    });
  }
  // Visibility, dialogue beats and the frozen transfer have priority over a broad canvas selection.
  for (const actor of actors) {
    const role = roles.find((r) => r.id === actor.entityId) ?? findCharacter(roles, actor.name);
    if (!role || (!role.identity && !role.identityVersion)) continue;
    const speaking = speakers.has(actor.id);
    choice.delete(role.id);
    if (!actor.visible && !speaking) continue;
    if (actor.visible && identityMode(role) === 'voice') errors.push(role.name + ' 为画外音角色，请移出画面');
    choice.set(role.id, { entityId: role.id, use: speaking ? (actor.visible ? 'both' : 'voice') : 'face' });
  }
  if (plan?.control) {
    // Controls already contain copies keyed by content. Do not append the same assets twice.
    const embedded = plan.control.cast ?? [...choice.values()];
    for (const item of plan.control.cast ?? [])
      if (item.version !== roles.find((a) => a.id === item.entityId)?.identity?.version)
        errors.push('镜头角色锁定版本已变化，请重新拆镜');
    const check = resolveCharacterUse(context, embedded, n.kind);
    errors.push(...check.errors);
    for (const ref of check.refs) {
      const role = roles.find((e) => e.id === ref.id)!;
      if (
        (ref.image && !includesHash(n.video?.refImages, role.identity?.face?.hash)) ||
        (ref.voice && !includesHash(n.video?.refAudios, role.identity?.voice?.hash))
      )
        errors.push(ref.name + ' 的锁定素材与旧控制不一致，请重新拆镜');
    }
    pins.push(...check.refs);
  } else {
    const check = resolveCharacterUse(context, [...choice.values()], n.kind);
    errors.push(...check.errors);
    refs.push(...check.refs);
    pins.push(...check.refs);
  }
  if (pins.length && ['I2v', 'Fl2va'].includes(n.video?.mode ?? ''))
    errors.push('首尾帧模式无法直接传递独立的角色参考，请使用 Ref2va');
  if (pins.some((a) => a.voice) && n.video?.nativeAudio === false)
    errors.push('本镜已绑定声线，请打开原生音频或只选人脸');
  const metadata = {
    ...(errors.length ? { errors: [...new Set(errors)] } : {}),
    ...(pins.length ? { pins } : {}),
  };
  return {
    refs,
    ...metadata,
    style: lock?.stylePrompt?.trim() || undefined,
    bible: lock?.bibleIncluded ? context?.bible.trim() : undefined,
  };
}
function includesHash(files: string[] | undefined, hash?: string) {
  return !!hash && !!files?.some((file) => file.split('/').pop()?.split('.')[0] === hash);
}
export function characterNote(role: StoryEntity, slot: number) {
  return (
    role.name +
    '的脸只参考第 ' +
    slot +
    ' 张图。' +
    (role.faceAnchor ?? '') +
    '。保持面部特征与年龄，避免把不同角色的脸混用。'
  );
}
