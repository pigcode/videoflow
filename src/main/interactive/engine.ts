import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { strToU8, zipSync, type Zippable } from 'fflate';

export interface InteractiveChoice {
  id: string;
  label: string;
  targetNodeId: string;
}

export interface InteractiveNode {
  id: string;
  title: string;
  prompt: string;
  videoRelPath?: string | null;
  isEnding: boolean;
  endingLabel?: string | null;
  choices: InteractiveChoice[];
}

export interface InteractiveStory {
  schemaVersion: 1;
  episodeId: string;
  title: string;
  startNodeId: string;
  nodes: InteractiveNode[];
  updatedAt: string;
}

export type InteractiveValidationCode =
  | 'MISSING_START'
  | 'BROKEN_TARGET'
  | 'UNREACHABLE'
  | 'DEAD_END'
  | 'NO_ENDING';

export interface InteractiveValidationIssue {
  severity: 'error' | 'warning';
  code: InteractiveValidationCode;
  nodeId?: string;
  message: string;
}

export interface InteractiveValidationResult {
  valid: boolean;
  issues: InteractiveValidationIssue[];
}

export interface InteractivePlaythroughResult {
  ok: boolean;
  path: string[];
  currentNodeId: string | null;
  ended: boolean;
  endingLabel?: string | null;
  error?: string;
}

const INTERACTIVE_FILENAME = 'interactive.json';

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  const fh = await open(tmpPath, 'w');
  try {
    await fh.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await fh.sync();
  } catch (err) {
    await fh.close().catch(() => {});
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
  await fh.close();
  try {
    await rename(tmpPath, filePath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function normalizeZipMediaKey(rawKey: string): { cleanKey: string; zipPath: string } {
  const normalized = rawKey.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  const segments = normalized.split('/').filter((seg) => seg.length > 0);
  if (segments.length === 0 || segments.some((seg) => seg === '..' || seg === '.')) {
    throw new Error(`非法的媒体文件路径：${rawKey}`);
  }
  const cleanKey = segments.join('/');
  const zipPath = cleanKey.startsWith('media/') ? cleanKey : `media/${cleanKey}`;
  return { cleanKey, zipPath };
}

export function createDefaultInteractiveStory(episodeId: string): InteractiveStory {
  return {
    schemaVersion: 1,
    episodeId,
    title: '未命名互动剧',
    startNodeId: '',
    nodes: [],
    updatedAt: new Date().toISOString(),
  };
}

export function validateInteractiveStory(story: InteractiveStory): InteractiveValidationResult {
  const nodeMap = new Map<string, InteractiveNode>();
  for (const node of story.nodes) {
    nodeMap.set(node.id, node);
  }

  const issues: InteractiveValidationIssue[] = [];
  const hasStart = Boolean(story.startNodeId) && nodeMap.has(story.startNodeId);

  if (!hasStart) {
    issues.push({
      severity: 'error',
      code: 'MISSING_START',
      message: story.startNodeId
        ? `起始节点 "${story.startNodeId}" 不存在`
        : '尚未设置起始节点',
    });
  }

  let hasEnding = false;
  for (const node of story.nodes) {
    if (node.isEnding) {
      hasEnding = true;
    } else if (node.choices.length === 0) {
      issues.push({
        severity: 'error',
        code: 'DEAD_END',
        nodeId: node.id,
        message: `非结局节点 "${node.title || node.id}" 没有任何分支选项`,
      });
    }

    for (const choice of node.choices) {
      if (!choice.targetNodeId || !nodeMap.has(choice.targetNodeId)) {
        issues.push({
          severity: 'error',
          code: 'BROKEN_TARGET',
          nodeId: node.id,
          message: `选项 "${choice.label || choice.id}" 指向不存在的目标节点 "${choice.targetNodeId}"`,
        });
      }
    }
  }

  if (!hasEnding) {
    issues.push({
      severity: 'error',
      code: 'NO_ENDING',
      message: '互动剧至少需要一个结局节点',
    });
  }

  if (hasStart) {
    const reachable = new Set<string>();
    const queue: string[] = [story.startNodeId];
    reachable.add(story.startNodeId);
    while (queue.length > 0) {
      const currentId = queue.shift()!;
      const current = nodeMap.get(currentId);
      if (!current) {
        continue;
      }
      for (const choice of current.choices) {
        if (choice.targetNodeId && nodeMap.has(choice.targetNodeId) && !reachable.has(choice.targetNodeId)) {
          reachable.add(choice.targetNodeId);
          queue.push(choice.targetNodeId);
        }
      }
    }

    for (const node of story.nodes) {
      if (!reachable.has(node.id)) {
        issues.push({
          severity: 'warning',
          code: 'UNREACHABLE',
          nodeId: node.id,
          message: `节点 "${node.title || node.id}" 无法从起始节点到达`,
        });
      }
    }
  }

  return {
    valid: !issues.some((issue) => issue.severity === 'error'),
    issues,
  };
}

export function simulatePlaythrough(
  story: InteractiveStory,
  choiceIds: string[],
): InteractivePlaythroughResult {
  const nodeMap = new Map<string, InteractiveNode>();
  for (const node of story.nodes) {
    nodeMap.set(node.id, node);
  }

  let current = nodeMap.get(story.startNodeId);
  if (!current) {
    return {
      ok: false,
      path: [],
      currentNodeId: null,
      ended: false,
      endingLabel: null,
      error: story.startNodeId
        ? `起始节点 "${story.startNodeId}" 不存在`
        : '尚未设置起始节点',
    };
  }

  const path: string[] = [current.id];

  for (const choiceId of choiceIds) {
    if (current.isEnding) {
      return {
        ok: false,
        path,
        currentNodeId: current.id,
        ended: true,
        endingLabel: current.endingLabel ?? null,
        error: `节点 "${current.id}" 已是结局，无法继续选择 "${choiceId}"`,
      };
    }

    const choice = current.choices.find((item) => item.id === choiceId);
    if (!choice) {
      return {
        ok: false,
        path,
        currentNodeId: current.id,
        ended: false,
        endingLabel: null,
        error: `节点 "${current.id}" 不存在选项 "${choiceId}"`,
      };
    }

    const next = nodeMap.get(choice.targetNodeId);
    if (!next) {
      return {
        ok: false,
        path,
        currentNodeId: current.id,
        ended: false,
        endingLabel: null,
        error: `选项 "${choiceId}" 指向的目标节点 "${choice.targetNodeId}" 不存在`,
      };
    }

    current = next;
    path.push(current.id);
  }

  return {
    ok: true,
    path,
    currentNodeId: current.id,
    ended: Boolean(current.isEnding),
    endingLabel: current.isEnding ? (current.endingLabel ?? null) : null,
  };
}

export function exportInteractiveHtml(
  story: InteractiveStory,
  mediaUrlMap?: Record<string, string>,
): string {
  const safeTitle = escapeHtml(story.title || '互动剧播放器')
    .replace(/\u2028/g, '&#8232;')
    .replace(/\u2029/g, '&#8233;');
  const payloadJson = safeJsonForScript({
    story,
    mediaUrlMap: mediaUrlMap ?? {},
  });

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <style>
    :root {
      color-scheme: dark;
      --bg-shell: #131313;
      --bg-canvas: #191919;
      --bg-surface: #202020;
      --bg-btn: #2b2b2b;
      --bg-btn-hover: #353538;
      --line: #2e2e30;
      --line-strong: #45454a;
      --ink-primary: #f5f5f5;
      --ink-secondary: #a8a8a8;
      --ink-muted: #707070;
      --accent: #5ca8f6;
      --accent-soft: rgba(92, 168, 246, 0.16);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      background: var(--bg-shell);
      color: var(--ink-primary);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
      display: flex;
      justify-content: center;
      padding: 24px 16px 48px;
    }
    .vf-player {
      width: 100%;
      max-width: 820px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .vf-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--line);
    }
    .vf-story-title {
      margin: 0;
      font-size: 18px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .vf-restart-btn {
      background: var(--bg-btn);
      color: var(--ink-primary);
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 7px 14px;
      font-size: 13px;
      cursor: pointer;
    }
    .vf-restart-btn:hover {
      background: var(--bg-btn-hover);
      border-color: var(--line-strong);
    }
    .vf-card {
      background: var(--bg-surface);
      border: 1px solid var(--line);
      border-radius: 14px;
      overflow: hidden;
    }
    .vf-media-wrap {
      background: #0d0d0d;
      border-bottom: 1px solid var(--line);
    }
    .vf-media-wrap[hidden] { display: none; }
    .vf-media-wrap video {
      display: block;
      width: 100%;
      max-height: 460px;
      background: #000000;
    }
    .vf-body {
      padding: 20px 22px 24px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .vf-title-row {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;
    }
    .vf-node-title {
      margin: 0;
      font-size: 20px;
      font-weight: 600;
    }
    .vf-ending-badge {
      display: inline-flex;
      align-items: center;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      color: var(--accent);
      background: var(--accent-soft);
      border: 1px solid rgba(92, 168, 246, 0.4);
    }
    .vf-ending-badge[hidden] { display: none; }
    .vf-node-prompt {
      margin: 0;
      color: var(--ink-secondary);
      font-size: 15px;
      line-height: 1.65;
      white-space: pre-wrap;
    }
    .vf-choices {
      margin-top: 8px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .vf-choice-btn {
      width: 100%;
      text-align: left;
      background: var(--bg-btn);
      color: var(--ink-primary);
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 12px 16px;
      font-size: 14px;
      cursor: pointer;
      transition: background-color 0.15s ease, border-color 0.15s ease;
    }
    .vf-choice-btn:hover {
      background: var(--bg-btn-hover);
      border-color: var(--accent);
    }
    .vf-empty {
      margin: 0;
      color: var(--ink-muted);
      font-size: 13px;
    }
  </style>
</head>
<body>
  <main class="vf-player">
    <header class="vf-header">
      <h1 id="vf-story-title" class="vf-story-title"></h1>
      <button id="vf-restart" type="button" class="vf-restart-btn" data-role="restart">重新开始</button>
    </header>
    <section class="vf-card">
      <div id="vf-media-wrap" class="vf-media-wrap" hidden>
        <video id="vf-video" controls playsinline></video>
      </div>
      <div class="vf-body">
        <div class="vf-title-row">
          <h2 id="vf-node-title" class="vf-node-title"></h2>
          <span id="vf-ending-badge" class="vf-ending-badge" hidden></span>
        </div>
        <p id="vf-node-prompt" class="vf-node-prompt"></p>
        <div id="vf-choices" class="vf-choices"></div>
      </div>
    </section>
  </main>
  <script id="vf-story-data" type="application/json">${payloadJson}</script>
  <script>
    (function () {
      var dataEl = document.getElementById('vf-story-data');
      var payload = JSON.parse(dataEl ? dataEl.textContent || '{}' : '{}');
      var story = payload.story || { title: '', startNodeId: '', nodes: [] };
      var mediaUrlMap = payload.mediaUrlMap || {};
      var nodeMap = Object.create(null);
      var list = Array.isArray(story.nodes) ? story.nodes : [];
      for (var i = 0; i < list.length; i += 1) {
        if (list[i] && list[i].id) {
          nodeMap[list[i].id] = list[i];
        }
      }

      var storyTitleEl = document.getElementById('vf-story-title');
      var mediaWrapEl = document.getElementById('vf-media-wrap');
      var videoEl = document.getElementById('vf-video');
      var nodeTitleEl = document.getElementById('vf-node-title');
      var endingBadgeEl = document.getElementById('vf-ending-badge');
      var nodePromptEl = document.getElementById('vf-node-prompt');
      var choicesEl = document.getElementById('vf-choices');
      var restartBtn = document.getElementById('vf-restart');

      storyTitleEl.textContent = story.title || '未命名互动剧';

      function isSafeUrl(url) {
        return typeof url === 'string' && url.length > 0 && !/^\\s*(javascript:|vbscript:|data:text\\/html)/i.test(url);
      }

      function renderNode(nodeId) {
        choicesEl.textContent = '';
        var node = nodeId ? nodeMap[nodeId] : null;
        if (!node) {
          mediaWrapEl.hidden = true;
          videoEl.pause();
          videoEl.removeAttribute('src');
          endingBadgeEl.hidden = true;
          nodeTitleEl.textContent = '无法加载节点';
          nodePromptEl.textContent = nodeId ? ('未找到节点：' + nodeId) : '当前互动剧未配置起始节点。';
          return;
        }

        var mediaUrl = node.videoRelPath ? mediaUrlMap[node.videoRelPath] : '';
        if (isSafeUrl(mediaUrl)) {
          if (videoEl.getAttribute('src') !== mediaUrl) {
            videoEl.setAttribute('src', mediaUrl);
          }
          mediaWrapEl.hidden = false;
        } else {
          videoEl.pause();
          videoEl.removeAttribute('src');
          mediaWrapEl.hidden = true;
        }

        nodeTitleEl.textContent = node.title || node.id;
        nodePromptEl.textContent = node.prompt || '';

        if (node.isEnding) {
          endingBadgeEl.textContent = node.endingLabel || '结局';
          endingBadgeEl.hidden = false;
          var replayBtn = document.createElement('button');
          replayBtn.type = 'button';
          replayBtn.className = 'vf-choice-btn';
          replayBtn.textContent = '从头再玩一次';
          replayBtn.addEventListener('click', function () {
            renderNode(story.startNodeId);
          });
          choicesEl.appendChild(replayBtn);
          return;
        }

        endingBadgeEl.hidden = true;
        var choices = Array.isArray(node.choices) ? node.choices : [];
        if (choices.length === 0) {
          var empty = document.createElement('p');
          empty.className = 'vf-empty';
          empty.textContent = '此节点暂无后续分支。';
          choicesEl.appendChild(empty);
          return;
        }

        for (var j = 0; j < choices.length; j += 1) {
          (function (choice) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'vf-choice-btn';
            btn.textContent = choice.label || choice.targetNodeId || '继续';
            btn.addEventListener('click', function () {
              renderNode(choice.targetNodeId);
            });
            choicesEl.appendChild(btn);
          })(choices[j]);
        }
      }

      restartBtn.addEventListener('click', function () {
        renderNode(story.startNodeId);
      });

      renderNode(story.startNodeId);
    })();
  </script>
</body>
</html>
`;
}

export function exportInteractiveZip(
  story: InteractiveStory,
  files?: Record<string, Uint8Array>,
): Uint8Array {
  const entries: Zippable = {};
  const mediaUrlMap: Record<string, string> = {};

  for (const [rawKey, data] of Object.entries(files ?? {})) {
    const { cleanKey, zipPath } = normalizeZipMediaKey(rawKey);
    entries[zipPath] = data;
    mediaUrlMap[rawKey] = zipPath;
    mediaUrlMap[cleanKey] = zipPath;
    mediaUrlMap[zipPath] = zipPath;
  }

  const html = exportInteractiveHtml(story, mediaUrlMap);
  entries['index.html'] = strToU8(html);
  entries['story.json'] = strToU8(`${JSON.stringify(story, null, 2)}\n`);

  return zipSync(entries, { level: 6 });
}

export async function loadInteractiveStory(
  episodeDir: string,
  episodeId: string,
): Promise<InteractiveStory> {
  const filePath = join(episodeDir, INTERACTIVE_FILENAME);
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return createDefaultInteractiveStory(episodeId);
    }
    throw err;
  }
  const parsed = JSON.parse(raw) as Partial<InteractiveStory>;
  return {
    schemaVersion: 1,
    episodeId: typeof parsed.episodeId === 'string' && parsed.episodeId ? parsed.episodeId : episodeId,
    title: typeof parsed.title === 'string' ? parsed.title : '未命名互动剧',
    startNodeId: typeof parsed.startNodeId === 'string' ? parsed.startNodeId : '',
    nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
  };
}

export async function saveInteractiveStory(
  episodeDir: string,
  story: InteractiveStory,
): Promise<InteractiveStory> {
  const next: InteractiveStory = {
    schemaVersion: 1,
    episodeId: story.episodeId,
    title: story.title,
    startNodeId: story.startNodeId,
    nodes: Array.isArray(story.nodes) ? story.nodes : [],
    updatedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(join(episodeDir, INTERACTIVE_FILENAME), next);
  return next;
}
