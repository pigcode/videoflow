import { nativeOptions } from './claude-options';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { uuidv7 } from '@shared/ids';
import type {
  InteractionRequestEnvelope,
  LaunchConfigInput,
  TurnImageAttachment,
} from '@pigcode/agent-native';
import type { AgentInstanceRecord } from '@shared/studio-types';
import type { AgentClientLike } from './runtime';

const maxBytes = 50 * 1024 * 1024;
export function friendlyAgentError(message: string) {
  const line = message.trim().replace(/^.*?Error: /, '');
  if (/\b402\b|balance is empty|insufficient.credit/i.test(line))
    return '当前模型的服务端余额不足或套餐不覆盖该模型，请在设置里换模型或 Agent。';
  if (/\b429\b|usage limit|rate.limit|quota exceeded/i.test(line))
    return '当前模型的额度或请求频率已达上限，本次没有自动切换或重试。';
  if (/\b401\b|sign.in required|not logged in|login required/i.test(line))
    return '请先登录所选 Agent 的本机客户端，再测试连接。';
  return line.replace(/(?:https?:\/\/[^\s]+|(?:sk-|Bearer\s+)[\w.-]{12,})/gi, '[已隐藏]').slice(0, 480);
}

export async function imageInputs(files: string[], folder?: string): Promise<TurnImageAttachment[]> {
  if (files.length > 12) throw Error('一次最多带 12 张参考图');
  const result: TurnImageAttachment[] = [];
  let sum = 0;
  for (const [i, file] of files.entries()) {
    const ext = extname(file).toLowerCase();
    if (!/^\.(?:jpg|jpeg|png|webp)$/.test(ext)) throw Error('请使用 JPEG、PNG 或 WebP 图片');
    const info = await lstat(file);
    sum += info.size;
    if (!info.isFile() || info.size <= 0 || info.size > maxBytes || sum > 96 * 1024 * 1024)
      throw Error('参考图须为本地普通文件，单张不超过 50 MB，合计不超过 96 MB。');
    const name = 'input-' + (i + 1) + ext;
    const path = folder ? join(folder, name) : file;
    if (folder) await copyFile(file, path, constants.COPYFILE_EXCL);
    result.push({
      path,
      meta: {
        id: uuidv7(),
        fileName: name,
        mimeType: ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg',
        sizeBytes: info.size,
      },
    });
  }
  return result;
}

// Native image tools write to their own conversation directory. Never search for
// the most recent image: it might be a different user's or a parallel job's.
export async function returnedImage(
  folder: string,
  reply: string,
  session: string | null | undefined,
  instance: AgentInstanceRecord,
  started: number,
  home = homedir(),
) {
  const read = async (file: string, base: string) => {
    if (dirname(file) !== base || dirname(await realpath(file)) !== (await realpath(base)))
      throw Error('新图不在本次会话目录内');
    const st = await lstat(file);
    if (!st.isFile() || st.nlink !== 1 || st.size < 1 || st.size > maxBytes || st.mtimeMs < started - 2000)
      throw Error('图片时间、文件类型或大小无效');
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const got = await handle.stat();
      if (got.ino !== st.ino || got.dev !== st.dev) throw Error('输出文件已变化');
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  };
  const direct = join(folder, 'result.png');
  if (
    await lstat(direct).then(
      () => true,
      () => false,
    )
  )
    return read(direct, folder);
  const reported = Array.from(reply.matchAll(/^\s*VF_IMAGE\s*=\s*([^\r\n]+)$/gm))
    .at(-1)?.[1]
    .trim()
    .replace(/^["‘\x60']|["’\x60']$/g, '');
  if (!reported || !session || !/^[a-zA-Z0-9_-]{6,128}$/.test(session))
    throw Error('Agent 没有交付图片。请检查其原生出图能力、权限和本次所选模型。');
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(reported)) throw Error('图片回执路径无效');
  const file = resolve(reported.replace(/^~\//, home + '/'));
  if (!/\.(?:png|jpe?g|webp)$/i.test(file)) throw Error('Agent 回执不是图片');
  const roots =
    instance.adapterId === 'codex'
      ? [
          join(home, '.codex', 'generated_images'),
          ...(instance.config.profileDir
            ? [join(resolve(instance.config.profileDir), 'generated_images')]
            : []),
        ]
      : instance.adapterId === 'acp'
        ? [join(home, '.gemini', 'antigravity-cli', 'brain'), join(home, '.gemini', 'antigravity', 'brain')]
        : [];
  for (const root of roots) {
    const base = join(root, session);
    if (dirname(file) !== base) continue;
    if ((await lstat(base)).isSymbolicLink() || dirname(await realpath(base)) !== (await realpath(root)))
      break;
    if (basename(file).startsWith('.')) break;
    return read(file, base);
  }
  throw Error('未找到属于本次 Agent 会话的新图，未读取其他会话的文件。');
}

type FocusedRequest = {
  client: AgentClientLike;
  instance: AgentInstanceRecord;
  launchConfig: LaunchConfigInput;
  model: string | null;
  effort?: string | null;
  signal: AbortSignal;
  files: string[];
  interact: (request: InteractionRequestEnvelope) => void;
  prompt: (names: string[]) => string;
  picture?: boolean;
};
export async function focusedTurn<T>(
  q: FocusedRequest,
  receive: (reply: string, dir: string, session: string | null | undefined, started: number) => Promise<T>,
) {
  const { client, instance, signal } = q;
  signal.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), q.picture ? 'vf-still-' : 'vf-direct-'));
  const threadId = uuidv7(),
    runId = uuidv7();
  let sessionId = '';
  const stop = () => {
    if (sessionId) void client.interrupt(sessionId, runId).catch(() => {});
  };
  try {
    const attachments = await imageInputs(q.files, dir);
    const prompt = q.prompt(attachments.map((a) => a.meta.fileName));
    const policy = {
      permissionMode: 'approval-required' as const,
      enforceHostApprovalHooks: true,
      planMode: !q.picture,
      modelId: q.model,
      effort: q.effort ?? instance.config.defaultEffort ?? null,
    };
    signal.throwIfAborted();
    const native = await nativeOptions(instance, q.model);
    const started = Date.now();
    const session = await client.createSession(
      instance.adapterId,
      { ...native, threadId, cwd: dir, policy, launchConfig: q.launchConfig, compiledMcp: [] },
      q.interact,
    );
    sessionId = session.sessionId;
    signal.addEventListener('abort', stop, { once: true });
    signal.throwIfAborted();
    let final = '',
      delta = '';
    const outcome = await client.send(
      sessionId,
      { ...native, threadId, runId, prompt, policy, compiledMcp: [], attachments },
      (e) => {
        if (e.type === 'message-assistant') final = e.text;
        if (e.type === 'delta' && e.kind === 'text') delta += e.delta;
      },
    );
    signal.throwIfAborted();
    if (outcome.stopReason === 'cancelled') throw Error('Agent 已取消本次任务');
    const reply = outcome.finalText?.trim() || final.trim() || delta.trim();
    return await receive(reply, dir, outcome.nativeSessionId || session.nativeSessionId, started);
  } catch (e) {
    signal.throwIfAborted();
    throw Error(friendlyAgentError(e instanceof Error ? e.message : String(e)), { cause: e });
  } finally {
    signal.removeEventListener('abort', stop);
    if (sessionId) await client.dispose(sessionId).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
}
