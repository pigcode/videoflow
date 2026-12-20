import { z } from 'zod';
import type { StoryEntity, CanvasNode, CanvasDocument, ConsistencyLock } from './studio-types';

export const identityModes = ['actor', 'voice', 'silent'] as const;
export type IdentityMode = (typeof identityModes)[number];
export interface IdentityAsset {
  id: string;
  path: string;
  hash: string;
}
export interface IdentityLock {
  version: number;
  lockedAt: string;
  mode: IdentityMode;
  face?: IdentityAsset;
  voice?: IdentityAsset;
}
const code = z.string().trim().min(1).max(180);
export const characterEdit = z
  .object({
    id: code,
    updatedAt: code,
    action: z.enum(['save', 'lock', 'unlock', 'replacePortrait']),
    portraitPath: z.string().min(1).max(512).optional(),
    mode: z.enum(identityModes).optional(),
    aliases: z.array(z.string().trim().min(1).max(48)).max(28).optional(),
    faceId: code.optional(),
    voiceId: code.optional(),
    description: z.string().trim().max(2400).optional(),
    faceAnchor: z.string().trim().max(1200).optional(),
    voiceTarget: z.string().trim().max(1200).optional(),
    wardrobe: z.array(z.string().trim().max(300)).max(36).optional(),
  })
  .strict();
export type CharacterEdit = z.infer<typeof characterEdit>;
export const useSchema = z.object({ entityId: code, use: z.enum(['both', 'face', 'voice']) }).strict();
export type CharacterUse = z.infer<typeof useSchema>;
export const castSchema = z
  .array(useSchema)
  .max(48)
  .refine((a) => new Set(a.map((p) => p.entityId)).size === a.length, '同一镜头请勿重复选择一个人');
export const identityMode = (e: StoryEntity): IdentityMode => e.identity?.mode ?? e.castMode ?? 'actor';
export const identityNames = { actor: '人脸与声线', voice: '仅声音', silent: '仅人脸' };
export const normalName = (v: string) => v.trim().normalize('NFKC').toLowerCase();
export const namesFor = (e: StoryEntity) => [e.name, ...(e.aliases ?? [])].filter(Boolean);
export function findCharacter(entities: StoryEntity[], name?: string | null) {
  if (!name) return;
  const list = entities.filter((x) => x.kind === 'Character');
  const byId = list.find((x) => x.id === name);
  if (byId) return byId;
  const matches = list.filter((x) => namesFor(x).some((n) => normalName(n) === normalName(name)));
  if (matches.length > 1) throw Error('角色称呼「' + name + '」对应多个档案，请在共享库核对');
  return matches[0];
}
export function faceFor(e: StoryEntity) {
  if (identityMode(e) === 'voice') return;
  return e.identity ? e.identity.face?.path : e.images.find((i) => i.role === 'Primary')?.assetPath;
}
export function voiceFor(e: StoryEntity) {
  if (identityMode(e) === 'silent') return;
  return e.identity ? e.identity.voice?.path : e.voiceAnchors.find((a) => a.isDefault)?.assetPath;
}
export function lockIssue(e: StoryEntity) {
  const mode = identityMode(e);
  if (mode !== 'voice' && !faceFor(e)) return '缺定妆主图';
  if (mode !== 'silent' && !voiceFor(e)) return '缺默认声线';
  return '';
}
export function profilePrompt(e: StoryEntity) {
  return [e.faceAnchor, e.wardrobe?.[0]].filter(Boolean).join('，').slice(0, 260);
}
export function roleHeader(e: StoryEntity) {
  const name = namesFor(e).join(' / ');
  return (
    name +
    (identityMode(e) === 'voice' ? '（仅声音，不出镜）' : identityMode(e) === 'silent' ? '（仅人脸）' : '')
  );
}
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The person addressed inside a line of dialogue is not necessarily in the shot.
// Only descriptive text and the speaker before the colon are casting cues.
export function matchCharacters(text: string, entities: StoryEntity[]) {
  const cast = entities.filter((a) => a.kind === 'Character');
  const keys = [...new Set(cast.flatMap(namesFor).map(normalName))]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (!keys.length) return [];
  const rx = new RegExp(
    keys
      .map((k) => (/^[a-z0-9_ -]+$/i.test(k) ? '(?<![a-z0-9_])' + escaped(k) + '(?![a-z0-9_])' : escaped(k)))
      .join('|'),
    'giu',
  );
  const clean = normalName(text)
    .replace(/\*{1,2}/g, '')
    .replace(/「[^」]*」|“[^”]*”|"[^"\n]*"|『[^』]*』/g, '「」');
  const matches = new Map<
    string,
    { entity: StoryEntity; voiceOnly: boolean; spoken: boolean; speechAt?: number }
  >();
  for (const hit of clean.matchAll(rx)) {
    const before = clean.slice(Math.max(0, hit.index! - 13), hit.index);
    const after = clean.slice(hit.index! + hit[0].length, hit.index! + hit[0].length + 62);
    if (
      /(?:不出现|不要(?:出现|画|添加)?|提到|提及|不含|排除|谈论|不画|没有|聊到)\s*$/.test(before) ||
      /^\s*(?:不在场|不出场|被提及|只被提到|未出场|没来)/.test(after)
    )
      continue;
    // Ignore the rest of unquoted dialogue after a recognised speaker.
    const head =
      clean
        .slice(0, hit.index)
        .split(/[\n。!?！；|]/)
        .at(-1) ?? '';
    if (
      head.includes(':') &&
      !head.includes('」') &&
      new RegExp('(?:' + rx.source + ')(?:\\([^)]{0,60}\\))?\\s*:', 'iu').test(head)
    )
      continue;
    const role = findCharacter(cast, hit[0]);
    if (!role) continue;
    const old = matches.get(role.id);
    const voiceOnly =
      identityMode(role) === 'voice' ||
      /(?:画外音|免提音|旁白|电话音)\s*[:：]?\s*$/.test(before) ||
      /^\s*(?:[(【]?(?:仅|只用|只)?(?:画外音|旁白|免提|电话音|声音|出声|发声)|不入镜)/.test(after);
    const listener = /(?:面对|转向|对着?|朝|向|冲|看着|望着)\s*$/.test(before);
    const spoken =
      voiceOnly ||
      (!listener &&
        (/^\s*(?:\([^)]{0,54}\))?\s*(?::|说|问|回答|开口|喊|答道|「)/.test(after) ||
          /^\s*(?:面对|转向|对着?|朝|向|冲|看着|望着)[^,。!?：:\n]{1,12}(?:说|喊|问|回答|开口|答道|:)/.test(
            after,
          )));
    matches.set(role.id, {
      entity: role,
      spoken: spoken || !!old?.spoken,
      speechAt: old?.speechAt ?? (spoken ? hit.index! : undefined),
      voiceOnly: voiceOnly && (old?.voiceOnly ?? true),
    });
  }
  return [...matches.values()];
}
export function autoCast(text: string, entities: StoryEntity[], kind: CanvasNode['kind']): CharacterUse[] {
  if (!['Image', 'Audio', 'Video'].includes(kind)) return [];
  const seen = matchCharacters(
    text,
    entities.filter((x) => !!x.identity || !!x.identityVersion),
  );
  const hasSpeech = seen.some((m) => m.spoken);
  return seen.flatMap(({ entity, voiceOnly, spoken }): CharacterUse[] => {
    if (kind === 'Image' && voiceOnly) return [];
    if (kind === 'Audio' && (identityMode(entity) === 'silent' || (hasSpeech && !spoken))) return [];
    const use = kind === 'Audio' || voiceOnly ? 'voice' : kind === 'Image' || !spoken ? 'face' : 'both';
    return [{ entityId: entity.id, use }];
  });
}
export function selectedCast(
  n: CanvasNode,
  entities: StoryEntity[],
  canvas?: CanvasDocument | null,
  series?: ConsistencyLock | null,
) {
  if (n.characterCast != null) return n.characterCast;
  const lock = n.consistencyLock ?? canvas?.consistencyLock ?? series;
  const ids = new Set([...(n.entityIds ?? []), ...(lock?.entityIds ?? [])]);
  const selected = entities
    .filter((e) => e.kind === 'Character' && ids.has(e.id))
    .map(
      (e): CharacterUse => ({
        entityId: e.id,
        use:
          identityMode(e) === 'voice' || n.kind === 'Audio'
            ? 'voice'
            : n.kind === 'Image' || identityMode(e) === 'silent'
              ? 'face'
              : 'both',
      }),
    );
  if (n.shotMeta?.blocking || selected.length) return selected;
  return autoCast([n.prompt, n.shotMeta?.dialogue].filter(Boolean).join('\n'), entities, n.kind);
}

export function imageRoles(
  prompt: string,
  entities: StoryEntity[],
  target?: CanvasNode,
  manual?: CharacterUse[] | null,
) {
  if (manual != null) return manual;
  if (manual !== null && target?.characterCast != null)
    return target.characterCast
      .filter((r) => r.use !== 'voice')
      .map((r) => ({ entityId: r.entityId, use: 'face' as const }));
  const found = autoCast(prompt, entities, 'Image');
  if (target) {
    const linked = new Set([...(target.entityIds ?? []), ...(target.consistencyLock?.entityIds ?? [])]);
    for (const role of entities)
      if (
        linked.has(role.id) &&
        role.identity &&
        identityMode(role) !== 'voice' &&
        !found.some((v) => v.entityId === role.id)
      )
        found.push({ entityId: role.id, use: 'face' });
  }
  return found;
}
export function imageCastKey(uses: CharacterUse[], entities: StoryEntity[]) {
  return JSON.stringify(
    uses.map((r) => {
      const role = entities.find((e) => e.id === r.entityId);
      return [r.entityId, role?.identity?.version, role?.identity?.face?.hash];
    }),
  );
}
