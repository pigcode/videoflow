import { z } from 'zod';
const label = z.string().trim().min(1).max(256);
const xyz = z.tuple([z.number(), z.number(), z.number()]);
export const verbs = [
  'move',
  'pivot',
  'rise',
  'sit',
  'gaze',
  'lean',
  'nod',
  'point',
  'reach',
  'relax',
  'speak',
  'pick',
  'sign',
  'put',
  'pass',
  'receive',
  'file',
  'close',
] as const;
export const cueSchema = z.object({
  actorId: label,
  kind: z.enum(verbs),
  start: z.number().min(0).max(120),
  duration: z.number().positive().max(120),
  targetId: label.optional(),
  hand: z.enum(['left', 'right']).optional(),
  to: xyz.optional(),
  yaw: z.number().min(-Math.PI).max(Math.PI).optional(),
  value: z.number().min(-80).max(80).optional(),
  note: z.string().max(500).optional(),
});
export type Cue = z.infer<typeof cueSchema>;
export const verbLabel: Record<Cue['kind'], string> = {
  move: '走到',
  pivot: '转身',
  rise: '起身',
  sit: '坐下',
  gaze: '看向',
  lean: '探身',
  nod: '点头',
  reach: '接触',
  point: '指向',
  relax: '手放松',
  speak: '说话',
  pick: '执笔',
  sign: '签字',
  put: '放笔',
  pass: '递表',
  receive: '接表',
  file: '入夹',
  close: '合夹',
};
export const cutSchema = z.object({
  start: z.number().nonnegative(),
  cameraId: label,
  label: z.string().max(100).optional(),
});
export const scoreSchema = z.object({
  id: label,
  script: z.string().max(18000),
  seconds: z.number().min(1).max(120),
  actions: z.array(cueSchema).min(1).max(512),
  origin: z.enum(['assistant', 'local', 'manual', 'rules']),
  cuts: z.array(cutSchema).max(128),
  stationery: z
    .object({
      writer: label,
      receiver: label,
      desk: label,
      document: label,
      pen: label,
      folder: label,
      second: label.optional(),
      heading: label.optional(),
      subject: label.optional(),
      secondTitle: label.optional(),
      strokes: z
        .array(
          z
            .array(z.tuple([z.number().min(0).max(3.5), z.number().min(0).max(1.1)]))
            .min(2)
            .max(16),
        )
        .min(1)
        .max(64)
        .optional(),
    })
    .optional(),
  proposal: z.object({ model: label, raw: z.string().max(8192), notes: z.array(label).max(16) }).optional(),
  dialogue: z.string().max(512).optional(),
  style: z.enum(['slate', 'clay']).default('clay'),
});
export type Score = z.infer<typeof scoreSchema>;
export const localCastSchema = z.object({
  writer: label,
  receiver: label,
  document: label,
  sign: z.enum(['left', 'right']),
  pass: z.enum(['left', 'right']),
  receive: z.enum(['left', 'right']),
  file: z.enum(['left', 'right']),
  glances: z.array(label).min(2).max(12).optional(),
});
export type CastDecision = z.infer<typeof localCastSchema>;
export const rigSchema = z.object({
  path: label,
  mode: z.enum(['humanoid', 'auto']),
  facing: z.enum(['forward', 'backward']).default('forward'),
});
export type RigBinding = z.infer<typeof rigSchema>;
export const propsNeeded = new Set<Cue['kind']>(['pick', 'sign', 'put', 'pass', 'receive', 'file', 'close']);
export const endOf = (a: Cue) => a.start + a.duration;
