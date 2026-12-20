import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentApproval, AgentMessagePhase } from '../../shared/agent-types.ts';
import { requiresSpecializedModel } from '../../shared/account-models.ts';
import type { ModelDescriptor } from '../../shared/types.ts';
import {
  buildLocalCodingAgentImageModelId,
  isLocalCodingAgentIdSupportedForNodeImage,
  LOCAL_CODING_AGENT_PROVIDER_ID,
  localAgentToImageModelDescriptor,
  resolveLocalCodingAgentImageTarget,
} from '../../shared/local-agent-models.ts';
import {
  AcpBootstrapError,
  runAcpAdapter,
  runAgyStreamJsonAdapter,
  runCodexTurnAdapter,
  type ProviderAdapterCallbacks,
} from '../agents/adapters.ts';
import {
  getBuiltinAgentDef,
  resolveAgentIdAlias,
  resolveCliBinary,
  resolveDiscoveredAgentBinary,
} from '../agents/discovery.ts';
import { loopbackFetch } from '../loopback-fetch.ts';

function detectStrictImageMime(buffer: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (buffer.length >= 8 && buffer.toString('hex', 0, 8) === '89504e470d0a1a0a') return 'image/png';
  if (buffer.length >= 3 && buffer.toString('hex', 0, 3) === 'ffd8ff') return 'image/jpeg';
  if (
    buffer.length >= 12 &&
    buffer.toString('latin1', 0, 4) === 'RIFF' &&
    buffer.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

const MAX_REF_IMAGES = 12;
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_REF_BYTES = 96 * 1024 * 1024;
const THREAD_ID_RE = /^[a-zA-Z0-9_-]{6,128}$/;
const IMAGE_RECEIPT_RE = /^\s*(?:OTV_IMAGE|VF_IMAGE)\s*=\s*([^\r\n]+)$/gm;
const NO_IMAGE_TOOL_RE = /\bNO_IMAGE_TOOL\b/;
const SHELL_TOOL_RE = /\b(?:bash|sh|zsh|powershell|cmd|terminal|exec|run_command|shell)\b/i;
const DIRECT_RESULT_NAMES = ['result.png', 'result.jpg', 'result.jpeg', 'result.webp'] as const;

export interface LocalAgentImageOutput {
  buffer: Buffer;
  mimeType: string;
}

export interface LocalAgentImageRequest {
  agentId: string;
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: string;
  resolution?: string;
  referenceImages?: Array<string | Buffer>;
  signal?: AbortSignal;
  onProgress?: (status: string) => void | Promise<void>;
  homeDir?: string;
}

export interface LocalAgentImageResult {
  outputs: LocalAgentImageOutput[];
  modelId: string;
  providerId: string;
  estimatedCostUsd: number;
}

export type LocalAgentImageRunner = (req: LocalAgentImageRequest) => Promise<LocalAgentImageResult>;

let customRunnerForTests: LocalAgentImageRunner | null = null;
let customBinaryResolverForTests: ((agentId: string) => Promise<string | null> | string | null) | null = null;

export function setLocalAgentImageRunnerForTests(runner: LocalAgentImageRunner | null): void {
  customRunnerForTests = runner;
}

export function setLocalAgentImageBinaryResolverForTests(
  resolver: ((agentId: string) => Promise<string | null> | string | null) | null,
): void {
  customBinaryResolverForTests = resolver;
}

function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function extForMime(mime: string): string {
  if (mime === 'image/jpeg') return '.jpg';
  if (mime === 'image/webp') return '.webp';
  return '.png';
}

function mergeReferenceInputs(
  direct?: Array<string | Buffer>,
  locked?: string[],
): Array<string | Buffer> {
  const out: Array<string | Buffer> = [];
  const seenStrings = new Set<string>();
  for (const item of [...(direct ?? []), ...(locked ?? [])]) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (!trimmed || seenStrings.has(trimmed)) continue;
      seenStrings.add(trimmed);
      out.push(trimmed);
    } else if (Buffer.isBuffer(item)) {
      out.push(item);
    }
  }
  return out;
}

async function decodeReferenceInput(input: string | Buffer, signal?: AbortSignal): Promise<{ buffer: Buffer; mime: string }> {
  let buffer: Buffer;
  if (Buffer.isBuffer(input)) {
    buffer = input;
  } else if (input.startsWith('data:')) {
    const match = /^data:([^;,]+);base64,(.+)$/i.exec(input);
    if (!match) {
      throw new Error('Invalid reference image data URL.');
    }
    buffer = Buffer.from(match[2], 'base64');
  } else if (/^http:\/\//i.test(input)) {
    const parsed = new URL(input);
    if (parsed.hostname !== '127.0.0.1') {
      throw new Error('Local Agent image generation only accepts local files, data URLs, Buffers, or loopback 127.0.0.1 images.');
    }
    const res = await loopbackFetch(input, { method: 'GET', signal });
    if (!res.ok) {
      throw new Error(`Failed to read loopback reference image (HTTP ${res.status}).`);
    }
    buffer = Buffer.from(await res.arrayBuffer());
  } else {
    const st = await lstat(input);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_IMAGE_BYTES) {
      throw new Error('Reference image must be a regular local file no larger than 50 MB.');
    }
    buffer = await readFile(input);
  }

  if (buffer.length <= 0 || buffer.length > MAX_IMAGE_BYTES) {
    throw new Error('Reference image must be non-empty and no larger than 50 MB.');
  }
  const mime = detectStrictImageMime(buffer);
  if (!mime) {
    throw new Error('Reference images must be PNG, JPEG, or WebP.');
  }
  return { buffer, mime };
}

async function stageReferenceImages(
  refs: ReadonlyArray<string | Buffer> | undefined,
  sandboxDir: string,
  signal?: AbortSignal,
): Promise<{ stagedNames: string[]; stagedPaths: string[]; inputDigests: Set<string> }> {
  const list = refs ?? [];
  if (list.length > MAX_REF_IMAGES) {
    throw new Error(`At most ${MAX_REF_IMAGES} reference images are supported per request.`);
  }
  const stagedNames: string[] = [];
  const stagedPaths: string[] = [];
  const inputDigests = new Set<string>();
  let totalBytes = 0;

  for (const [idx, ref] of list.entries()) {
    signal?.throwIfAborted();
    const { buffer, mime } = await decodeReferenceInput(ref, signal);
    totalBytes += buffer.length;
    if (totalBytes > MAX_TOTAL_REF_BYTES) {
      throw new Error('Total reference image size must not exceed 96 MB.');
    }
    const fileName = `input-${idx + 1}${extForMime(mime)}`;
    const dest = path.join(sandboxDir, fileName);
    await writeFile(dest, buffer, { flag: 'wx', mode: 0o600 });
    stagedNames.push(fileName);
    stagedPaths.push(dest);
    inputDigests.add(sha256Hex(buffer));
  }

  return { stagedNames, stagedPaths, inputDigests };
}

export function buildLocalAgentImagePrompt(
  req: Pick<LocalAgentImageRequest, 'prompt' | 'negativePrompt' | 'aspectRatio' | 'resolution'>,
  stagedNames: readonly string[],
): { instructions: string; prompt: string } {
  const spec = {
    prompt: req.prompt,
    ...(req.negativePrompt?.trim() ? { negativePrompt: req.negativePrompt.trim() } : {}),
    ...(req.aspectRatio ? { aspectRatio: req.aspectRatio } : {}),
    ...(req.resolution ? { resolution: req.resolution } : {}),
    references: stagedNames,
  };
  const instructions = [
    'You are executing a single isolated image generation node.',
    'Use ONLY your built-in native image generation or image editing tool to create ONE brand-new image matching the JSON spec below.',
    'If reference images are listed, they are attached and also staged in the current directory in the exact listed order.',
    'If your image tool accepts an output path, save the generated image directly to ./result.png in the current working directory.',
    'If your image tool stores output in its own session directory, leave it there and output a single final line: OTV_IMAGE=/absolute/path/to/generated_image.png',
    'Forbidden: shell commands, Python/Node scripts, ffmpeg/ImageMagick compositing, copying any reference input as output, reading files outside the current directory, or accessing MCP/network endpoints.',
    'If you do not have a native image generation tool in this session, reply with NO_IMAGE_TOOL only.',
  ].join('\n');
  return {
    instructions,
    prompt: JSON.stringify(spec, null, 2),
  };
}

function allowedSessionRoots(agentId: string, home: string): string[] {
  if (agentId === 'codex') {
    return [path.join(home, '.codex', 'generated_images')];
  }
  if (agentId === 'agy') {
    return [
      path.join(home, '.gemini', 'antigravity', 'brain'),
      path.join(home, '.gemini', 'antigravity-cli', 'brain'),
    ];
  }
  if (agentId === 'gemini') {
    return [path.join(home, '.gemini', 'tmp'), path.join(home, '.gemini', 'brain')];
  }
  return [];
}

async function readVerifiedImage(
  candidatePath: string,
  expectedBaseDir: string,
  startedAt: number,
  inputDigests: ReadonlySet<string>,
): Promise<LocalAgentImageOutput> {
  const realBase = await realpath(expectedBaseDir);
  const realFile = await realpath(candidatePath);
  if (path.dirname(candidatePath) !== expectedBaseDir || path.dirname(realFile) !== realBase) {
    throw new Error('Generated image escaped its authorized directory.');
  }
  const st = await lstat(candidatePath);
  if (st.isSymbolicLink() || !st.isFile() || st.nlink !== 1) {
    throw new Error('Generated image must be a regular non-symlink file.');
  }
  if (st.size < 1 || st.size > MAX_IMAGE_BYTES || st.mtimeMs < startedAt - 2000) {
    throw new Error('Generated image timestamp or file size is invalid.');
  }
  const handle = await open(candidatePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let buffer: Buffer;
  try {
    const opened = await handle.stat();
    if (opened.ino !== st.ino || opened.dev !== st.dev) {
      throw new Error('Generated image changed while being read.');
    }
    buffer = await handle.readFile();
  } finally {
    await handle.close();
  }
  const mimeType = detectStrictImageMime(buffer);
  if (!mimeType) {
    throw new Error('Generated output is not a valid PNG, JPEG, or WebP image.');
  }
  if (inputDigests.has(sha256Hex(buffer))) {
    throw new Error('Agent echoed a reference image unchanged instead of generating a new image.');
  }
  return { buffer, mimeType };
}

export async function harvestLocalAgentImage(params: {
  sandboxDir: string;
  reply: string;
  threadId: string | null;
  agentId: string;
  startedAt: number;
  inputDigests: ReadonlySet<string>;
  homeDir?: string;
}): Promise<LocalAgentImageOutput> {
  const { sandboxDir, reply, threadId, agentId, startedAt, inputDigests } = params;
  const home = params.homeDir ?? os.homedir();

  for (const name of DIRECT_RESULT_NAMES) {
    const direct = path.join(sandboxDir, name);
    const exists = await lstat(direct).then(
      () => true,
      () => {
        // fail-open: Candidate filename was not written in sandboxDir; check the next candidate or receipt.
        return false;
      },
    );
    if (exists) {
      return readVerifiedImage(direct, sandboxDir, startedAt, inputDigests);
    }
  }

  if (NO_IMAGE_TOOL_RE.test(reply)) {
    throw new Error(`Local Coding Agent "${agentId}" does not expose a native image generation tool in this session.`);
  }

  const reported = Array.from(reply.matchAll(IMAGE_RECEIPT_RE))
    .at(-1)?.[1]
    .trim()
    .replace(/^["'`‘]|["'`’]$/g, '');
  if (!reported) {
    if (threadId && THREAD_ID_RE.test(threadId)) {
      for (const root of allowedSessionRoots(agentId, home)) {
        const rootReal = await realpath(root).catch(() => {
          // fail-open: Session root directory does not exist yet on this host.
          return null;
        });
        if (!rootReal) continue;
        const sessionDir = path.join(root, threadId);
        const sessionStat = await lstat(sessionDir).catch(() => {
          // fail-open: Session directory was not created under this root.
          return null;
        });
        if (!sessionStat) continue;
        if (sessionStat.isSymbolicLink() || !sessionStat.isDirectory()) {
          throw new Error('Agent session image directory is invalid or a symlink.');
        }
        const sessionReal = await realpath(sessionDir);
        if (path.dirname(sessionReal) !== rootReal) {
          throw new Error('Agent session image directory escaped its expected root.');
        }
        const entries = await readdir(sessionDir).catch(() => {
          // fail-open: Session directory became unreadable; fall back to missing-output error below.
          return [];
        });
        const candidates: Array<{ name: string; mtimeMs: number }> = [];
        for (const name of entries) {
          if (name.startsWith('.') || !/\.(?:png|jpe?g|webp)$/i.test(name)) continue;
          const entryStat = await lstat(path.join(sessionDir, name)).catch(() => {
            // fail-open: Entry disappeared between readdir and lstat.
            return null;
          });
          if (!entryStat || entryStat.isSymbolicLink() || !entryStat.isFile() || entryStat.mtimeMs < startedAt - 2000) {
            continue;
          }
          candidates.push({ name, mtimeMs: entryStat.mtimeMs });
        }
        candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
        const best = candidates[0];
        if (best) {
          return readVerifiedImage(path.join(sessionDir, best.name), sessionDir, startedAt, inputDigests);
        }
      }
    }
    throw new Error(`Local Coding Agent "${agentId}" did not return an image output.`);
  }
  if (!threadId || !THREAD_ID_RE.test(threadId)) {
    throw new Error(`Local Coding Agent "${agentId}" returned an image path without a verified session ID.`);
  }
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(reported)) {
    throw new Error('Reported image receipt path contains invalid traversal segments.');
  }
  const resolvedFile = path.resolve(reported.replace(/^~\//, `${home}/`));
  if (!/\.(?:png|jpe?g|webp)$/i.test(resolvedFile) || path.basename(resolvedFile).startsWith('.')) {
    throw new Error('Reported image receipt is not a supported image file.');
  }

  for (const root of allowedSessionRoots(agentId, home)) {
    const sessionDir = path.join(root, threadId);
    if (path.dirname(resolvedFile) !== sessionDir) continue;
    const rootReal = await realpath(root).catch(() => {
      // fail-open: Session root directory does not exist yet on this host.
      return null;
    });
    if (!rootReal) continue;
    const sessionStat = await lstat(sessionDir).catch(() => {
      // fail-open: Session directory was not created under this root.
      return null;
    });
    if (!sessionStat || sessionStat.isSymbolicLink() || !sessionStat.isDirectory()) {
      throw new Error('Agent session image directory is invalid or a symlink.');
    }
    const sessionReal = await realpath(sessionDir);
    if (path.dirname(sessionReal) !== rootReal) {
      throw new Error('Agent session image directory escaped its expected root.');
    }
    return readVerifiedImage(resolvedFile, sessionDir, startedAt, inputDigests);
  }

  throw new Error('Generated image path is outside the current Agent session directory.');
}

function isApprovedForImageSandbox(
  kind: AgentApproval['kind'],
  title: string,
  meta: { target?: string; tool?: string } | undefined,
  sandboxDir: string,
): boolean {
  if (kind === 'command') return false;
  if (kind === 'file') {
    const target = meta?.target?.trim();
    if (!target) return false;
    const resolved = path.resolve(sandboxDir, target);
    const relative = path.relative(sandboxDir, resolved);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  }
  const toolLabel = `${meta?.tool ?? ''} ${title}`;
  return !SHELL_TOOL_RE.test(toolLabel);
}

export async function generateLocalAgentImage(req: LocalAgentImageRequest): Promise<LocalAgentImageResult> {
  if (customRunnerForTests) {
    return customRunnerForTests(req);
  }

  const canonicalAgentId = resolveAgentIdAlias(req.agentId);
  const agentDef = getBuiltinAgentDef(canonicalAgentId);
  if (!agentDef || !isLocalCodingAgentIdSupportedForNodeImage(canonicalAgentId)) {
    throw new Error(`Local Coding Agent "${req.agentId}" does not support native image node execution.`);
  }

  const bin = customBinaryResolverForTests
    ? await customBinaryResolverForTests(canonicalAgentId)
    : await resolveDiscoveredAgentBinary(canonicalAgentId, () => false);
  if (!bin) {
    throw new Error(`Local Coding Agent "${req.agentId}" was not found on PATH.`);
  }

  if (!req.prompt.trim()) {
    throw new Error('Local Coding Agent image request is missing a prompt.');
  }

  const controller = new AbortController();
  const externalSignal = req.signal;
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(externalSignal.reason);
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const messageBuffers = new Map<string, { text: string; phase?: AgentMessagePhase }>();
  const completedMessages: Array<{ id: string; text: string; phase?: AgentMessagePhase }> = [];
  let capturedThreadId: string | null = null;
  const sandboxDir = await mkdtemp(path.join(os.tmpdir(), 'opentv-agent-img-'));

  const callbacks: ProviderAdapterCallbacks = {
    onThreadId: (tid) => {
      if (tid.trim()) capturedThreadId = tid.trim();
    },
    onStatus: (_phase, label) => {
      if (label) void req.onProgress?.(label);
    },
    onReasoningDelta: () => {},
    onReasoningComplete: () => {},
    onMessageDelta: (id, delta, phase) => {
      if (!delta) return;
      const existing = messageBuffers.get(id) ?? { text: '', phase };
      existing.text += delta;
      if (phase) existing.phase = phase;
      messageBuffers.set(id, existing);
    },
    onMessageComplete: (id, text, phase) => {
      const cleaned = text.trim();
      if (cleaned) completedMessages.push({ id, text: cleaned, phase });
    },
    onToolStarted: () => {},
    onToolUpdated: () => {},
    onToolFinished: () => {},
    onPlanUpdate: () => {},
    onUsageUpdate: () => {},
    onApprovalRequest: async (kind, title, _detail, meta) =>
      isApprovedForImageSandbox(kind, title, meta, sandboxDir),
  };

  try {
    const { stagedNames, stagedPaths, inputDigests } = await stageReferenceImages(
      req.referenceImages,
      sandboxDir,
      controller.signal,
    );
    const { instructions, prompt } = buildLocalAgentImagePrompt(req, stagedNames);
    const startedAt = Date.now();
    controller.signal.throwIfAborted();

    if (canonicalAgentId === 'codex') {
      await runCodexTurnAdapter({
        bin,
        cwd: sandboxDir,
        prompt,
        instructions,
        reasoning: 'low',
        mode: 'auto',
        permissionMode: 'on-request',
        ...(stagedPaths.length > 0 ? { localImagePaths: stagedPaths } : {}),
        signal: controller.signal,
        callbacks,
      });
    } else if (agentDef.acpArgs || agentDef.acpBin) {
      try {
        await runAcpAdapter({
          agentDef,
          bin,
          cwd: sandboxDir,
          prompt,
          instructions,
          reasoning: 'low',
          mode: 'auto',
          permissionMode: 'on-request',
          mcpServers: [],
          signal: controller.signal,
          callbacks,
        });
      } catch (err) {
        if (err instanceof AcpBootstrapError && canonicalAgentId === 'agy') {
          await runAgyStreamJsonAdapter({
            bin,
            cwd: sandboxDir,
            prompt,
            instructions,
            mode: 'auto',
            permissionMode: 'on-request',
            signal: controller.signal,
            callbacks,
          });
        } else {
          throw err;
        }
      }
    } else if (canonicalAgentId === 'agy') {
      await runAgyStreamJsonAdapter({
        bin,
        cwd: sandboxDir,
        prompt,
        instructions,
        mode: 'auto',
        permissionMode: 'on-request',
        signal: controller.signal,
        callbacks,
      });
    } else {
      throw new Error(`Local Coding Agent "${req.agentId}" lacks an image adapter.`);
    }

    controller.signal.throwIfAborted();
    const finalNonCommentary = [...completedMessages]
      .reverse()
      .find((m) => m.phase !== 'commentary' && m.text.trim().length > 0);
    const latestCompleted = [...completedMessages].reverse().find((m) => m.text.trim().length > 0);
    const buffered = [...messageBuffers.values()]
      .map((entry) => entry.text.trim())
      .filter(Boolean)
      .join('\n\n');
    const reply = (finalNonCommentary?.text || latestCompleted?.text || buffered).trim();

    const output = await harvestLocalAgentImage({
      sandboxDir,
      reply,
      threadId: capturedThreadId,
      agentId: canonicalAgentId,
      startedAt,
      inputDigests,
      homeDir: req.homeDir,
    });

    return {
      outputs: [output],
      modelId: buildLocalCodingAgentImageModelId(canonicalAgentId),
      providerId: LOCAL_CODING_AGENT_PROVIDER_ID,
      estimatedCostUsd: 0,
    };
  } finally {
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
    await rm(sandboxDir, { recursive: true, force: true });
  }
}

export interface LocalAgentImageDispatchInput {
  model?: string;
  providerId?: string;
  requiredProviderId?: string;
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: string;
  resolution?: string;
  referenceImages?: Array<string | Buffer>;
  consistencyImagePaths?: string[];
  saveToPath?: string;
  beforeDispatch?: () => Promise<void>;
  onProgress?: (status: string) => void | Promise<void>;
  signal?: AbortSignal;
}

const LOCAL_IMAGE_AGENT_IDS = ['codex', 'agy', 'gemini'] as const;

export async function isLocalAgentImageBinaryInstalled(agentId: string): Promise<boolean> {
  const id = resolveAgentIdAlias(agentId);
  if (!isLocalCodingAgentIdSupportedForNodeImage(id)) return false;
  if (customBinaryResolverForTests) {
    return Boolean(await customBinaryResolverForTests(id));
  }
  const def = getBuiltinAgentDef(id);
  if (!def) return false;
  return Boolean(
    await resolveCliBinary(def.bin, def.binAliases).catch(() => null), // fail-open: Treat unreadable binary candidates as uninstalled.
  );
}

export async function listLocalAgentImageModels(preferredAgentId?: string): Promise<ModelDescriptor[]> {
  const preferred = preferredAgentId ? resolveAgentIdAlias(preferredAgentId) : undefined;
  const orderedIds = preferred && LOCAL_IMAGE_AGENT_IDS.includes(preferred as (typeof LOCAL_IMAGE_AGENT_IDS)[number])
    ? [preferred, ...LOCAL_IMAGE_AGENT_IDS.filter((id) => id !== preferred)]
    : [...LOCAL_IMAGE_AGENT_IDS];
  const installedFlags = await Promise.all(orderedIds.map((id) => isLocalAgentImageBinaryInstalled(id)));
  const out: ModelDescriptor[] = [];
  for (let i = 0; i < orderedIds.length; i += 1) {
    if (!installedFlags[i]) continue;
    const id = orderedIds[i];
    const def = getBuiltinAgentDef(id);
    if (!def) continue;
    out.push(
      localAgentToImageModelDescriptor({
        id: def.id,
        label: def.label,
        bin: def.bin,
        description: def.description,
        installed: true,
        supportsMcp: def.supportsMcp,
        models: def.defaultModels,
      }),
    );
  }
  return out;
}

export async function resolveDefaultLocalAgentImageBinding(
  modality: string,
  rawModel: string,
  rawProviderId: string,
  getConfiguredDefaults: () => Promise<{ image?: string } | undefined>,
  mode?: string,
): Promise<{ model: string; providerId: string } | undefined> {
  if (modality !== 'image') return undefined;
  const explicit = resolveLocalCodingAgentImageTarget(rawModel, rawProviderId);
  if (explicit) {
    return {
      model: buildLocalCodingAgentImageModelId(explicit),
      providerId: LOCAL_CODING_AGENT_PROVIDER_ID,
    };
  }
  if (!rawModel && !rawProviderId && !requiresSpecializedModel({ mode })) {
    const configured = await getConfiguredDefaults();
    const preferred = resolveLocalCodingAgentImageTarget(configured?.image, undefined);
    if (preferred && (await isLocalAgentImageBinaryInstalled(preferred))) {
      return {
        model: buildLocalCodingAgentImageModelId(preferred),
        providerId: LOCAL_CODING_AGENT_PROVIDER_ID,
      };
    }
  }
  return undefined;
}

export async function tryDispatchLocalAgentImage<T>(
  req: LocalAgentImageDispatchInput,
  defaultImageModel: string | undefined,
  onResolved: (modelId: string) => void,
  saveOutputs: (outputs: LocalAgentImageOutput[], saveToPath?: string) => Promise<T[]>,
): Promise<{ modelId: string; providerId: string; imageEdited: boolean; estimatedCostUsd: number; outputs: T[] } | null> {
  const providerPin = req.requiredProviderId ?? req.providerId;
  if (providerPin && providerPin !== LOCAL_CODING_AGENT_PROVIDER_ID) return null;
  const requested = req.model || defaultImageModel;
  const agentId = resolveLocalCodingAgentImageTarget(requested, providerPin);
  if (!agentId) return null;

  const modelId = buildLocalCodingAgentImageModelId(agentId);
  onResolved(modelId);
  await req.beforeDispatch?.();
  const mergedRefs = mergeReferenceInputs(req.referenceImages, req.consistencyImagePaths);
  const res = await generateLocalAgentImage({
    agentId,
    prompt: req.prompt,
    negativePrompt: req.negativePrompt,
    aspectRatio: req.aspectRatio,
    resolution: req.resolution,
    referenceImages: mergedRefs,
    onProgress: req.onProgress,
    signal: req.signal,
  });
  const outputs = await saveOutputs(res.outputs, req.saveToPath);
  return {
    modelId: res.modelId,
    providerId: LOCAL_CODING_AGENT_PROVIDER_ID,
    imageEdited: mergedRefs.length > 0,
    estimatedCostUsd: 0,
    outputs,
  };
}
