import { existsSync } from 'node:fs';
import { blockingPrompt } from '@shared/staging';
import {matchCharacters} from '@shared/identity';
import { castBindings } from '../continuity/casting';
import { gateForGeneration } from '../continuity/gate';
import { stableStringify } from '@shared/ids';
import { frameSlots } from '@shared/frames';
import { getDynamicInputPorts, inputPortForEdge } from '@shared/studio-types';
import type { CanvasDocument, CanvasNode, PortChannel, PreflightResult } from '@shared/studio-types';
import { resolveAssetAbsPath, sha256File, sha256String, type StudioStore } from '../studio/store';

export interface ResolvedNodeInputs {
  anchorIndex?: number;
  effectivePrompt: string;
  refImages: string[];
  refAudios: string[];
  refVideos: string[];
  firstFrame: string | null;
  lastFrame: string | null;
  linkedColabSession: string | null;
  inheritedFrom: Array<{ nodeId: string; title: string; channel: PortChannel; preview: string }>;
}

export function resolveNodeInputs(
  node: CanvasNode,
  canvas?: CanvasDocument | null,
  context?: Awaited<ReturnType<StudioStore['generationContext']>>,
  outputOverrides?: ReadonlyMap<string, string>,
): ResolvedNodeInputs {
  const refImages: string[] = [...(node.video?.refImages ?? [])];
  const refAudios: string[] = [...(node.video?.refAudios ?? [])];
  const refVideos: string[] = [];
  const promptParts: string[] = [];
  const inheritedFrom: ResolvedNodeInputs['inheritedFrom'] = [];
  let linkedColabSession: string | null = null;
  const [start, end] = frameSlots(node, canvas?.edges ?? []);
  let firstFrame = start?.path ?? null;
  let lastFrame = end?.path ?? null;

  const pushUnique = (arr: string[], val: string, max?: number) => {
    if (!val || arr.includes(val)) return;
    if (max !== undefined && arr.length >= max) return;
    arr.push(val);
  };

  if (canvas) {
    const nodeMap = new Map(canvas.nodes.map((n) => [n.id, n]));
    const incoming = canvas.edges.filter((e) => e.toNodeId === node.id);
    for (const edge of incoming) {
      const upstream = nodeMap.get(edge.fromNodeId);
      if (!upstream) continue;

      if (upstream.kind === 'ColabPlugin' && upstream.plugin?.mode === 'shared_comfy') {
        linkedColabSession = upstream.plugin.sessionName;
        inheritedFrom.push({
          nodeId: upstream.id,
          title: upstream.title,
          channel: edge.fromChannel,
          preview: `Colab ${upstream.plugin.sessionName}`,
        });
        continue;
      }

      const selectedTake =
        upstream.takes.find((t) => t.takeId === upstream.selectedTakeId) ??
        upstream.takes[upstream.takes.length - 1];
      const primaryAsset =
        outputOverrides?.get(upstream.id) ??
        selectedTake?.outputAssets[0] ??
        upstream.outputPath ??
        upstream.stage3d?.snapshotPath ??
        null;
      const textVal = (
        upstream.directorNode?.lastPlan ||
        upstream.directorNode?.systemHint ||
        upstream.textContent ||
        upstream.prompt ||
        ''
      ).trim();

      if (edge.fromChannel === 'Image' && primaryAsset) {
        const port = inputPortForEdge(node, edge, incoming);
        if (port?.id === 'first_frame') firstFrame = primaryAsset;
        else if (port?.id === 'last_frame') lastFrame = primaryAsset;
        else pushUnique(refImages, primaryAsset, 9);
        inheritedFrom.push({
          nodeId: upstream.id,
          title: upstream.title,
          channel: 'Image',
          preview: primaryAsset,
        });
      } else if (edge.fromChannel === 'Audio' && primaryAsset) {
        pushUnique(refAudios, primaryAsset);
        inheritedFrom.push({
          nodeId: upstream.id,
          title: upstream.title,
          channel: 'Audio',
          preview: primaryAsset,
        });
      } else if (edge.fromChannel === 'Video' && primaryAsset) {
        if (edge.toPortId === 'stage_depth') {
          if (upstream.stage3d?.depthPath !== node.video?.motion?.path) continue;
        } else pushUnique(refVideos, primaryAsset);
        inheritedFrom.push({
          nodeId: upstream.id,
          title: upstream.title,
          channel: 'Video',
          preview: primaryAsset,
        });
      } else if (edge.fromChannel === 'Text' && textVal) {
        if (!promptParts.includes(textVal)) {
          promptParts.push(textVal);
        }
        inheritedFrom.push({
          nodeId: upstream.id,
          title: upstream.title,
          channel: 'Text',
          preview: textVal.slice(0, 48),
        });
      }
    }
  }

  const ownPrompt = (node.prompt ?? '').trim();
  if (ownPrompt && !promptParts.includes(ownPrompt)) promptParts.push(ownPrompt);
  for (const value of Object.values(node.stylePresets ?? {})) {
    if (typeof value === 'string' && value.trim() && !promptParts.includes(value.trim()))
      promptParts.push(value.trim());
  }
  const plan = node.shotMeta?.blocking;
  const cast = castBindings(node, canvas, context);
  if(!plan&&node.characterCast==null&&context&&cast.pins?.length){
    const speakers=matchCharacters([node.prompt,node.shotMeta?.dialogue].filter(Boolean).join('\n'),context.entities.filter(e=>!!e.identity))
      .filter(r=>r.spoken).sort((a,b)=>(a.speechAt??Infinity)-(b.speechAt??Infinity));
    for(const {entity} of speakers){
      const sample=cast.pins.find(v=>v.id===entity.id)?.voice;
      if(sample)pushUnique(refAudios,sample);
    }
  }
  for (const { image, voice, name } of cast.refs) {
    if (image) pushUnique(refImages, image, 9);
    if (voice) pushUnique(refAudios, voice);
    if (plan || cast.pins?.some(v=>v.name===name)) {
      if (image && refImages.includes(image))
        promptParts.push(`${name}的外观参考 <Picture ${refImages.indexOf(image) + 1}>。`);
      if (voice) promptParts.push(`${name}的声音参考 <Audio ${refAudios.indexOf(voice) + 1}>。`);
    }
  }
  for(const ref of cast.pins??[]){
    if(!plan?.control&&ref.offscreen&&node.kind==='Video')promptParts.push(ref.name+'仅作画外音，不安排出镜。');
  }
  if (cast.bible) promptParts.push(cast.bible);
  if (cast.style) promptParts.push(cast.style);
  if (plan) {
    const line = node.shotMeta?.dialogue?.trim();
    if (line && !promptParts.some((p) => p.includes(line))) promptParts.push('台词「' + line + '」');
    const frame = plan.keyframePath;
    if (node.video?.mode === 'Fl2va' || node.video?.mode === 'I2v') {
      firstFrame ??= frame ?? null;
    } else if (frame) {
      // Append, never shift the director's existing <Picture N> character bindings.
      pushUnique(refImages, frame, 9);
      if (refImages.includes(frame))
        promptParts.push(
          `以 <Picture ${refImages.indexOf(frame) + 1}> 为本镜定稿构图，保持人物位置与空间关系。`,
        );
    }
    promptParts.push(blockingPrompt(plan));
  }
  const manual = node.video?.mode === 'Ref2va' && !plan && node.video.anchorImage;
  const anchorIndex = manual
    ? node.video!.refImages.indexOf(manual)
    : (plan?.entry === 'continuous' || node.video?.motion?.anchorFrame!==undefined) && plan?.keyframePath && !firstFrame
      ? refImages.indexOf(plan.keyframePath)
      : -1;
  const effectivePrompt = promptParts.join('\n\n');

  return {
    effectivePrompt,
    ...(anchorIndex >= 0 ? { anchorIndex } : {}),
    refImages,
    refAudios,
    refVideos,
    firstFrame,
    lastFrame,
    linkedColabSession,
    inheritedFrom,
  };
}

export async function computeInputFingerprint(
  params: Record<string, unknown>,
  inputFilePaths: string[],
): Promise<string> {
  // The order of references is significant (e.g. first vs last frame). Paths are not.
  const fileDigests: string[] = [];
  for (const p of inputFilePaths) {
    fileDigests.push(existsSync(p) ? await sha256File(p) : 'MISSING');
  }
  return sha256String(stableStringify({ params, fileDigests }));
}

export function suggestDurationFromDialogue(dialogue: string): 3 | 5 | 8 {
  const clean = dialogue.replace(/[\s，。！？、；：“”‘’（）()[\]【】,.!?;:'"-]+/g, '');
  if (clean.length === 0) return 3;
  const estSec = clean.length / 4.5;
  if (estSec <= 3.2) return 3;
  if (estSec <= 5.6) return 5;
  return 8;
}

export function alignLengthFrames(durationSec: number, fps = 24, frameStep = 1): number {
  const raw = Math.max(1, Math.round(durationSec * fps));
  if (frameStep <= 1) return raw;
  return Math.max(frameStep, Math.round(raw / frameStep) * frameStep);
}

export function preflightShot(
  node: CanvasNode,
  seriesRoot: string,
  frameStep = 1,
  canvas?: CanvasDocument | null,
  resolved = resolveNodeInputs(node, canvas),
  plannedFiles = new Set<string>(),
  context?: Awaited<ReturnType<StudioStore['generationContext']>>,
): PreflightResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!resolved.effectivePrompt || resolved.effectivePrompt.trim().length === 0) {
    errors.push('提示词不能为空');
  }

  if (node.video?.mode === 'Ref2va' && node.video.anchorImage && !node.shotMeta?.blocking &&
      (resolved.anchorIndex == null || resolved.refImages[resolved.anchorIndex] !== node.video.anchorImage))
    errors.push('接镜首帧已移除，请重新选择参考图');
  const references: [string, string[]][] = [
    ['动作完成帧', node.video?.motion?.actionGuide ? [node.video.motion.actionGuide.path] : []],
    [node.video?.motion?.kind === 'dialogue' ? '独立对白' : '控制视频', node.video?.motion ? [node.video.motion.path] : []],
    ['对白时间引导', node.video?.motion?.audioPath ? [node.video.motion.audioPath] : []],
    ['参考图', resolved.refImages],
    ['声线音频', resolved.refAudios],
    ['源视频', resolved.refVideos],
    ['首帧', resolved.firstFrame ? [resolved.firstFrame] : []],
    ['尾帧', resolved.lastFrame ? [resolved.lastFrame] : []],
  ];
  for (const [label, paths] of references) {
    for (const path of paths) {
      if (plannedFiles.has(path)) {
        if (node.shotMeta?.blocking) errors.push('上游素材将重新生成，请等待完成后重新确认关键帧');
        continue;
      }
      try {
        if (!existsSync(resolveAssetAbsPath(seriesRoot, path))) errors.push(`${label}文件缺失：${path}`);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : `${label}路径非法：${path}`);
      }
    }
  }
  const cast=castBindings(node,canvas,context);
  if(!canvas)errors.push(...(cast.errors??[]));
  if(!node.shotMeta?.blocking?.control)for(const ref of cast.pins??[]){
    if(ref.image&&!resolved.refImages.slice(0,9).includes(ref.image))errors.push(ref.name+' 的人脸参考未进入生成输入，请减少其他参考图');
    if(ref.voice&&!resolved.refAudios.includes(ref.voice))errors.push(ref.name+' 的声线未进入生成输入');
  }
  if (canvas) errors.push(...gateForGeneration(node, canvas, seriesRoot, context));
  else if (node.shotMeta?.blocking) errors.push('受管镜头需要在当前画布复核');
  const video = node.video;
  const locked = node.shotMeta?.blocking?.keyframePath;
  if (locked && video) {
    if (video.mode === 'I2v' || video.mode === 'Fl2va') {
      if (!video.customWorkflowJson && resolved.refAudios.length)
        errors.push('内置首尾帧工作流不支持声线参考，请移除音频参考或改用 Ref2va');
      if (resolved.firstFrame !== locked) errors.push('首帧连线或手动首帧与审核图不一致，请统一后重试');
    } else if (!resolved.refImages.slice(0, 9).includes(locked))
      errors.push('参考图已满，请为审核图预留一个位置');
  }
  const dialogue = node.shotMeta?.dialogue ?? '';
  const suggestedDurationSec = node.kind === 'Video' ? suggestDurationFromDialogue(dialogue) : null;

  if (node.kind === 'Video' && video) {
    if (video.motion) {
      const action = video.motion.actionGuide,
        ctl = node.shotMeta?.blocking?.control;
      if (action) {
        if (!ctl || video.mode !== 'Ref2va' || resolved.anchorIndex === undefined)
          errors.push('动作完成帧需要已选择主定帧的 Ref2va 控制镜头');
        if (
          !Number.isInteger(action.frame) ||
          action.frame <= (ctl?.first ?? 0) ||
          action.frame >= (ctl?.last ?? video.lengthFrames) ||
          action.frame >= video.lengthFrames
        )
          errors.push('动作完成帧应晚于主定帧并位于回剪区间内');
        if (
          !/\.(?:png|webp|jpe?g)$/i.test(action.path) ||
          action.path === locked ||
          action.path === node.shotMeta?.blocking?.snapshotPath
        )
          errors.push('请单独选择动作完成后的真人定帧');
      }
      if ((video.motion.audioPath || video.motion.anchorFrame!==undefined) && video.mode!=='Ref2va')
        errors.push('预演转绘的对白和定帧需要使用 H3 多参考模式');
      if(video.motion.anchorFrame!==undefined&&video.motion.anchorFrame>=video.lengthFrames)errors.push('引导定帧已超出镜头，请重做拆镜');
      if(video.motion.audioPath&&!/\.(?:wav|m4a|mp3|flac|ogg)$/i.test(video.motion.audioPath))errors.push('对白时间引导需要音频文件');
      if (video.customWorkflowJson || !['Ref2va', 'Fl2va', 'I2v', 'T2v'].includes(video.mode))
        errors.push('控制视频需使用内置 H3 工作流');
      if (video.motion.kind === 'dialogue') {
        if (video.mode !== 'Ref2va' || video.motion.audioPath || video.motion.actionGuide)
          errors.push('独立对白需使用 H3 多参考模式，不能叠加其他对白或动作完成图');
        if (!/\.(?:wav|aac|mp3|m4a|ogg|flac)$/i.test(video.motion.path)) errors.push('请选择有效的对白音频');
      } else if (!/\.(?:mp4|mov|webm)$/i.test(video.motion.path)) errors.push('控制视频需要 MP4、MOV 或 WebM 文件');
      if (video.lengthFrames / video.fps > 15 || video.lengthFrames / video.fps < 5)
        warnings.push('H3 控制视频建议为 5 到 15 秒');
    }
    const connected =
      canvas?.edges.filter(
        (e) =>
          e.toNodeId === node.id &&
          !canvas.nodes.some(
            (other) =>
              other.id === e.fromNodeId &&
              other.kind === 'ColabPlugin' &&
              other.plugin?.mode === 'shared_comfy',
          ),
      ) ?? [];
    if (!video.customWorkflowJson) {
      const ports = getDynamicInputPorts(
        node,
        connected.map((e) => e.toChannel),
      );
      for (const port of ports) {
        if (port.id.startsWith('retained-')) errors.push(port.label);
      }
      const count = connected.filter((e) => e.toChannel === 'Image').length;
      if ((video.mode === 'I2v' && count > 1) || (video.mode === 'Fl2va' && count > 2)) {
        errors.push('当前模式的图片数量超过可用帧数，请调整连线');
      }
      if (
        video.mode === 'Lipsync' &&
        (!resolved.refAudios.length || !(resolved.refImages.length || resolved.refVideos.length))
      ) {
        errors.push('口型同步需要人物图像或源视频，以及驱动音频');
      }
      if (video.mode === 'Extend' && !resolved.refVideos.length) errors.push('视频续写需要源视频');
    }
    const picMatches = [...resolved.effectivePrompt.matchAll(/<Picture\s+(\d+)>/gi)].map((m) => Number(m[1]));
    const maxPic = picMatches.length > 0 ? Math.max(...picMatches) : 0;
    if (maxPic > resolved.refImages.length) {
      errors.push(`提示词引用了 <Picture ${maxPic}>，但当前仅绑定 ${resolved.refImages.length} 张参考图`);
    }

    const audMatches = [...resolved.effectivePrompt.matchAll(/<Audio\s+(\d+)>/gi)].map((m) => Number(m[1]));
    const maxAud = audMatches.length > 0 ? Math.max(...audMatches) : 0;
    if (maxAud > resolved.refAudios.length) {
      errors.push(`提示词引用了 <Audio ${maxAud}>，但当前仅绑定 ${resolved.refAudios.length} 条声线音频`);
    }

    if (
      (video.mode === 'Fl2va' || video.mode === 'I2v') &&
      !resolved.firstFrame &&
      !resolved.refImages.length
    ) {
      errors.push(`${video.mode === 'Fl2va' ? 'FL2VA' : 'I2V'} 模式至少需要绑定 1 张首帧图`);
    }

    if (frameStep > 1 && video.lengthFrames % frameStep !== 0) {
      warnings.push(
        `帧数 ${video.lengthFrames} 未按步长 ${frameStep} 对齐，建议调整为 ${alignLengthFrames(video.lengthFrames / video.fps, video.fps, frameStep)}`,
      );
    }

    const actualSec = video.lengthFrames / (video.fps || 24);
    if (suggestedDurationSec !== null && actualSec > suggestedDurationSec + 2.5) {
      warnings.push(
        `当前时长 ${actualSec.toFixed(1)}s 偏长（按台词建议约 ${suggestedDurationSec}s，缩短可省算力）`,
      );
    }
  }

  const characterReferences=cast.pins?.map(p=>{
    const role=context?.entities.find(a=>a.id===p.id);
    const control=!!node.shotMeta?.blocking?.control;
    const media=(list:string[],path?:string,digest?:string)=>!path?undefined:(list.findIndex(a=>control?!!digest&&a.includes(digest):a===path)+1||undefined);
    return {entityId:p.id,name:p.name,version:p.version!,picture:media(resolved.refImages,p.image,role?.identity?.face?.hash),voice:media(resolved.refAudios,p.voice,role?.identity?.voice?.hash)};
  });
  return {
    ok: errors.length === 0,
    ...(characterReferences?.length?{characterReferences}:{}),
    errors,
    warnings,
    suggestedDurationSec,
  };
}

export interface GroupableJob {
  workflowKind: string;
  unet: string;
  loraName: string;
  steps: number;
}

export function groupQueueJobs<T extends GroupableJob>(jobs: T[]): T[] {
  return [...jobs].sort((a, b) => {
    if (a.workflowKind !== b.workflowKind) return a.workflowKind.localeCompare(b.workflowKind);
    if (a.unet !== b.unet) return a.unet.localeCompare(b.unet);
    if (a.loraName !== b.loraName) return a.loraName.localeCompare(b.loraName);
    return a.steps - b.steps;
  });
}

export function estimateOrderSeconds(steps: number, lengthFrames = 192, historicalAvgMs?: number): number {
  if (historicalAvgMs && historicalAvgMs > 0) {
    return historicalAvgMs / 1000;
  }
  const base192 = steps <= 4 ? 182.6 : 351.0;
  return base192 * Math.max(0.25, lengthFrames / 192);
}

export function estimateOrderCu(
  steps: number,
  lengthFrames = 192,
  cuPerHour = 13.1,
  historicalAvgMs?: number,
): { seconds: number; cu: number } {
  const seconds = estimateOrderSeconds(steps, lengthFrames, historicalAvgMs);
  const cu = Number(((seconds / 3600) * cuPerHour).toFixed(3));
  return { seconds: Math.round(seconds), cu };
}
