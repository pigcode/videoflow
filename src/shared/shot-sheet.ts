import { z } from 'zod';
import { castSchema, findCharacter } from './identity';
import type { StoryEntity, CanvasMutationOp } from './studio-types';

const text = z.string().trim().min(1).max(100);
const file = z
  .string()
  .trim()
  .min(1)
  .max(195)
  .regex(/^[^/\\:\0]+$/, '素材须位于拍摄单目录');
const ref = file.regex(/\.(?:png|jpg|jpeg|webp)$/i);
const wav = file.regex(/\.(?:wav|mp3|m4a|flac|ogg)$/i);
const movie = file.regex(/\.(?:mov|mp4|webm)$/i);
const frame = z.number().int().min(0).max(36000);
const dim = z.number().int().min(128).max(4096);
const shot = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,42}$/),
    title: text,
    scene: text,
    prompt: z.string().min(1).max(8000),
    people: z
      .array(z.object({ name: text, use: z.enum(['face', 'voice', 'both']) }))
      .max(12)
      .default([]),
    frames: frame.min(1),
    start: frame.default(0),
    end: frame.optional(),
    width: dim.default(576),
    height: dim.default(1024),
    seed: z.number().int().min(1).max(2147483647),
    steps: z.union([z.literal(4), z.literal(8)]).default(8),
    images: z.array(ref).max(9).default([]),
    anchorImage: ref.optional(),
    audio: wav.optional(),
    depth: movie.optional(),
    strength: z.number().min(0.1).max(2).default(1),
    source: movie.optional(),
    subtitles: z
      .array(
        z.object({
          start: frame,
          end: frame,
          speaker: text.optional(),
          text: z.string().trim().min(1).max(400),
        }),
      )
      .max(160)
      .default([]),
  })
  .strict();
export const sheetSchema = z
  .object({
    format: z.literal('videoflow-shots-v1'),
    title: text,
    shots: z.array(shot).min(1).max(240),
  })
  .strict()
  .superRefine((sheet, ctx) => {
    const seen = new Set<string>();
    sheet.shots.forEach((s, i) => {
      const add = (message: string) =>
        ctx.addIssue({ code: 'custom', path: ['shots', i], message: s.id + ' · ' + message });
      if (seen.has(s.id)) add('镜号重复');
      seen.add(s.id);
      if (new Set(s.images.map(name=>name.normalize('NFC'))).size !== s.images.length) add('参考图不能重复');
      if (s.anchorImage && !s.images.includes(s.anchorImage)) add('接镜首帧必须在本镜参考图中');
      const end = s.end ?? s.frames;
      if (s.start >= end || end > s.frames) add('入出点超出素材范围');
      if (
        !s.source &&
        ((s.frames - 5) % 17 !== 0 || s.frames < 5 || s.frames > 3600 || s.width % 32 || s.height % 32)
      )
        add('H3 需要 17n+5 帧、宽高为 32 的倍数');
      if (s.subtitles.some((v) => v.end <= v.start || v.end > end - s.start)) add('字幕超出回剪区间');
      const f = s.people.filter((p) => p.use !== 'voice').length;
      const a = s.people.filter((p) => p.use !== 'face').length;
      if (s.images.length + f > 9 || a > 3) add('参考图或声线数量超过 H3 限制');
    });
  });
export type ShotSheet = z.infer<typeof sheetSchema>;

export function requiredFiles(sheet: ShotSheet) {
  const files = new Set<string>();
  for (const item of sheet.shots) {
    for (const file of [...item.images, item.audio, item.depth, item.source]) if (file) files.add(file);
  }
  return [...files];
}

export function sheetNodes(
  sheet: ShotSheet,
  entities: StoryEntity[],
  files: Map<string, string>,
  origin = 0,
  first = 0,
): CanvasMutationOp[] {
  const lookup = (key: string) => {
    const path = files.get(key);
    if (!path) throw Error('缺少 ' + key);
    return path;
  };
  return sheet.shots.map((s, i) => {
    const characterCast = castSchema.parse(
      s.people.map((p) => {
        const entity = findCharacter(entities, p.name);
        if (!entity?.identity) throw Error(s.id + ' · 需先在共享库锁定 ' + p.name);
        if (p.use !== 'voice' && !entity.identity.face) throw Error(p.name + ' 缺人脸参考');
        if (p.use !== 'face' && !entity.identity.voice) throw Error(p.name + ' 缺声音参考');
        return { entityId: entity.id, use: p.use };
      }),
    );
    const subtitles = s.subtitles.map((entry, j) => ({
      id: s.id + '-line-' + j,
      text: entry.text,
      speaker: entry.speaker,
      startSec: entry.start / 24,
      endSec: entry.end / 24,
    }));
    const audioPath = s.audio && lookup(s.audio);
    return {
      type: 'addNode',
      node: {
        kind: 'Video',
        title: s.id + ' · ' + s.title,
        prompt: s.prompt,
        position: { x: 64 + (i % 4) * 425, y: origin + 68 + Math.floor(i / 4) * 386 },
        characterCast,
        outputPath: s.source ? lookup(s.source) : null,
        video: {
          mode: 'Ref2va',
          modelId: 'minimax_h3_ref2va',
          refImages: s.images.map(lookup),
          ...(s.anchorImage ? { anchorImage: lookup(s.anchorImage) } : {}),
          refAudios: [],
          motion: s.depth
            ? { kind: 'depth', path: lookup(s.depth), strength: s.strength, audioPath }
            : audioPath
              ? { kind: 'dialogue', path: audioPath, strength: 1 }
              : null,
          width: s.width,
          height: s.height,
          lengthFrames: s.frames,
          nativeAudio: true,
          fps: 24,
          steps: s.steps,
          seed: s.seed,
        },
        shotMeta: {
          shotIndex: first + i + 1,
          sceneLabel: s.scene,
          dialogue: subtitles.map((c) => c.text).join(''),
          audioDuckBgm: true,
          subtitles,
          trimStartSec: s.start / 24,
          trimEndSec: (s.end ?? s.frames) / 24,
          speed: 1,
          transition: 'none',
        },
      },
    };
  });
}
