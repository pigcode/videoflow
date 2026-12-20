import { z } from 'zod';
import type { AgentInstanceRecord, DirectorThreadRecord } from './studio-types';
export const localWriter = 'vf-local';
export const apiWriter = 'vf-chat';
export const modelKey = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .refine((v) => ![...v].some((c) => c.charCodeAt(0) < 32), '不能包含控制字符');
export const effortKey = z.string().trim().min(1).max(50);
export const routingSchema = z.object({
  instanceId: modelKey,
  modelId: modelKey.nullish(),
  effort: effortKey.nullish(),
  handoff: z.boolean().default(true),
});
export type Route = z.input<typeof routingSchema>;
export type DirectMode = 'chat' | 'script' | 'rehearse' | 'stills';
export const writerOnly = (id: string) => id === localWriter || id === apiWriter;
export function defaultRoute(agent?: AgentInstanceRecord): Route {
  return {
    instanceId: agent?.instanceId ?? '',
    modelId: agent?.config.defaultModelId || null,
    effort: agent?.config.defaultEffort || null,
  };
}
export function threadRoute(t: DirectorThreadRecord): Route {
  return { instanceId: t.instanceId, modelId: t.modelId, effort: t.effort ?? null };
}
export function sameRoute(a: Route, b: Route) {
  return (
    a.instanceId === b.instanceId &&
    (a.modelId || '') === (b.modelId || '') &&
    (a.effort || '') === (b.effort || '')
  );
}
export const scriptInput = z.object({
  nodeId: modelKey.optional(),
  useBible: z.boolean().optional(),
  lock: z.enum(['actions', 'dialogue', 'free']).optional(),
  facts: z.array(z.string().min(1).max(100)).max(32).optional(),
  instruction: z.string().trim().min(1).max(12000),
});
export type ScriptInput = z.infer<typeof scriptInput>;
export interface ScriptDraft {
  id: string;
  title: string;
  body: string;
  parent?: string;
  agent: string;
  model: string;
  createdAt: string;
  instruction: string;
}
export function activeIntent(text: string, mode: DirectMode = 'chat'): DirectMode {
  const p = text.trim().replace(/^(?:你好[，, ]*)?(?:请(?!问)你?|麻烦你?)?(?:帮我|给我)?/, '');
  if (/^\/(?:剧本|编剧|润色)/.test(p)) return 'script';
  if (/^\/排演/.test(p)) return 'rehearse';
  if (/^\/(?:定帧|真人)/.test(p)) return 'stills';
  if (mode === 'rehearse' || mode === 'stills') return mode;
  // Only infer an action from an affirmative command. A question stays in chat.
  if (
    /^(?:我想知道|我想了解|请问|怎么|如何|为什么|是否|能否|可不可以|能不能|怎样|解释|讨论|分析|评估|教我|告诉我|讲讲)/.test(
      p,
    ) ||
    /(?:怎么|如何|为什么|会不会|能否|可不可以|能不能).{0,34}(?:写|改|生成|排演|定帧)/.test(p) ||
    /[吗呢][?？]?$/.test(p)
  )
    return 'chat';
  const positive = p
    .split(/[，。；,;\n]/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        s &&
        !/(?:不要|别再|别去|别[写改做出给帮]|无需|暂不|不必|不用|不想|先别|先不|取消|停止|别生成|别排演)/.test(
          s,
        ),
    );
  const wants = (pattern: RegExp) => positive.some((s) => pattern.test(s.slice(0, 92)));
  if (
    wants(
      /(?:写个剧本|写剧本|(?:写成|改成|变成|编成|生成|写出).{0,13}(?:剧本|短剧|对白)|写一.{0,18}(?:戏|剧|对白|脚本|场景)|润色|打磨|改写|改台词|(?:把|让|修改|精简|优化|压缩|调整|重写).{0,18}(?:剧本|脚本|台词|对白).{0,10}(?:改|压|调|精简|润色|写得)|(?:修改|精简|优化|压缩|调整|重写|创作).{0,10}(?:剧本|台词|对白|短剧|脚本)|续写|扩写|(?:台词|剧本|对白).{0,7}(?:短一点|精简|优化|再改))/,
    )
  )
    return 'script';
  if (
    wants(
      /(?:生成|制作|出|准备|做|查看|打开|对比|看|转成|补齐|重做|重出|重画).{0,22}(?:真人定帧|真人关键帧|真人画面|写实定帧|白模转真人|定帧对比)|白模.{0,4}转真人|^(?:重做|准备|打开|生成).{0,12}定帧/,
    )
  )
    return 'stills';
  if (
    wants(
      /(?:开始排演|排练这段|排演(?:一下|这段|这版|此稿|这一|本场)|生成.{0,8}白模(?:预演)?|转成白模|排成.{0,6}白模|做.{0,12}白模预演|用.{0,15}排演|按.{0,16}排演|^排演$)/,
    )
  )
    return 'rehearse';
  return mode;
}
export function targetShot(text: string) {
  const digits = text.match(/\bS(\d{1,3})\b/i)?.[1] ?? text.match(/第\s*(\d{1,3})\s*(?:个)?镜/)?.[1];
  return digits ? 'S' + digits.padStart(2, '0') : undefined;
}
export const routePreferences = 'director.stagePreferences';
export const routeNames = { chat: '导演对话', script: 'AI 编剧', rehearse: '排演', stills: '真人定帧' };
export function routeSummary(route: Route, label: string) {
  return [label, route.modelId || '跟随 Agent', route.effort].filter(Boolean).join(' · ');
}

export type StartAspect = 'auto' | '9:16' | '16:9' | '1:1';
export function firstMaster(text: string, preference: StartAspect = 'auto') {
  if (preference === 'auto') {
    if (/横屏|横版|16\s*[：:]\s*9/.test(text)) preference = '16:9';
    else if (/方形画幅|正方形|\b1\s*[：:]\s*1\b/.test(text)) preference = '1:1';
    else if (/竖屏|竖版|短剧|9\s*[：:]\s*16/.test(text)) preference = '9:16';
    else return null;
  }
  return preference === '9:16'
    ? { width: 1080, height: 1920 }
    : preference === '16:9'
      ? { width: 1920, height: 1080 }
      : { width: 1080, height: 1080 };
}
