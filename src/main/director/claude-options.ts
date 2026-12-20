import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentInstanceRecord } from '@shared/studio-types';

// A per-session choice, never rewrite the user's CLI settings or copy tokens.
export function goSession(base: string | undefined, model: string) {
  const url = base && base.replace(/\/+$/, '');
  if (!url || !/^https:\/\/opencode\.ai\/inference\/(?:go\/)?anthropic$/.test(url)) {
    throw Error('仅当本机 Claude Code 已连接 OpenCode 时才能选择 Go。请检查本机服务地址。');
  }
  const name = model.trim();
  if (!name || !/^[A-Za-z0-9._:-]{1,128}$/.test(name)) throw Error('请为 Go 通道选择已支持的模型 ID');
  return {
    env: {
      ANTHROPIC_BASE_URL: 'https://opencode.ai/inference/go/anthropic',
      ANTHROPIC_MODEL: name,
      ANTHROPIC_DEFAULT_OPUS_MODEL: name,
      ANTHROPIC_DEFAULT_SONNET_MODEL: name,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: name,
    },
  };
}

export async function nativeOptions(a: AgentInstanceRecord, model?: string | null) {
  if (!a.config.useOpenCodeGo) return {};
  if (a.adapterId !== 'claude' || a.secretRef)
    throw Error('Go 只使用本机 Claude Code 的 OpenCode 登录。请清除实例内单独保存的密钥或关闭该选项。');
  const dir = a.config.profileDir || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  const setting = await readFile(join(dir, 'settings.json'), 'utf8').catch(() => '{}');
  let url: string | undefined;
  try {
    url = JSON.parse(setting)?.env?.ANTHROPIC_BASE_URL;
  } catch {
    throw Error('Claude Code 本机配置无法解析');
  }
  const name = model || a.config.defaultModelId || 'hy4-flash';
  if (url) goSession(url, name);
  return { claudeSettingsJson: goSession(process.env.ANTHROPIC_BASE_URL || url, name) };
}
