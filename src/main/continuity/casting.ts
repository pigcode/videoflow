import type { CanvasNode, CanvasDocument } from '@shared/studio-types';
import type { StudioStore } from '../studio/store';

export type CastContext = Awaited<ReturnType<StudioStore['generationContext']>>;

/** Explicit references keep their ordering. The layout contributes only visible
 * faces; an offscreen line can still carry the speaker's voice. */
export function castBindings(n: CanvasNode, canvas?: CanvasDocument | null, context?: CastContext) {
  const lock = n.consistencyLock ?? canvas?.consistencyLock ?? context?.seriesLock;
  const plan = n.shotMeta?.blocking;
  const frameMode = !!plan && (n.video?.mode === 'Fl2va' || n.video?.mode === 'I2v');
  const visible = plan?.view.actors.filter((a) => a.visible && a.entityId).sort((a, b) => a.x - b.x) ?? [];
  const actors = plan?.view.actors ?? [];
  const speakers = new Set(plan?.beats.map((b) => b.speakerId).filter(Boolean));
  const castIds = actors
    .filter((a) => a.entityId && (a.visible || speakers.has(a.id)))
    .map((a) => a.entityId!);
  const ids = new Set([...(n.entityIds ?? []), ...(lock?.entityIds ?? []), ...castIds]);
  if (plan?.control)
    return {
      refs: [],
      style: lock?.stylePrompt?.trim() || undefined,
      bible: lock?.bibleIncluded ? context?.bible.trim() : undefined,
    };
  const refs = [];
  for (const id of ids) {
    const entity = context?.entities.find((e) => e.id === id);
    if (!entity || frameMode) continue;
    const actor = actors.find((a) => a.entityId === id);
    const picture =
      entity.images.find((i) => i.role === 'Primary') ?? entity.images.find((i) => i.role === 'Sheet');
    const voice = entity.voiceAnchors.find((v) => v.isDefault);
    const show =
      !plan ||
      entity.kind !== 'Character' ||
      visible.some((a) => a.entityId === id) ||
      n.entityIds?.includes(id);
    const speak = !plan || (!!actor && speakers.has(actor.id) && n.video?.nativeAudio);
    refs.push({
      id,
      name: actor?.name ?? entity.name,
      image: show && n.kind !== 'Audio' ? picture?.assetPath : undefined,
      voice: speak && n.kind !== 'Image' ? voice?.assetPath : undefined,
    });
  }
  return {
    refs,
    style: lock?.stylePrompt?.trim() || undefined,
    bible: lock?.bibleIncluded ? context?.bible.trim() : undefined,
  };
}
