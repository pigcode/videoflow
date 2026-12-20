import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PortChannel } from '@shared/studio-types';
import {
  CURATED_MODEL_CATEGORIES,
  CURATED_MODELS,
  getCuratedModelsByModality,
  getCuratedModelsByProvider,
  searchCuratedModels,
  type CatalogModality,
  type CatalogProviderKind,
} from '../src/main/providers/catalog';
import {
  WAVESPEED_DEFAULT_BASE_URL,
  WaveSpeedClient,
  WaveSpeedProvider,
} from '../src/main/providers/wavespeed';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const SKILLS_DIR = join(REPO_ROOT, 'resources', 'skills');
const TEMPLATES_DIR = join(REPO_ROOT, 'resources', 'templates');
const WORKFLOW_TEMPLATES_DIR = join(TEMPLATES_DIR, 'workflows');

const EXISTING_SKILLS = [
  'studio-flow-casting',
  'studio-short-drama',
  'studio-sitcom-director',
];

const NEW_SKILLS = [
  'action-choreography',
  'anime-keyframe-motion',
  'canvas-wiring-auditor',
  'character-casting-turnaround',
  'cinematic-shot-designer',
  'commerce-ugc-ad',
  'game-pv-trailer',
  'music-mv-beat',
  'stage3d-blocking',
  'director-general',
  'drama-adaptation',
  'product-hero-commercial',
  'prompt-diagnose-reframe',
  'hook-rewriter',
  'storyboard-breakdown',
];

const ALL_EXPECTED_SKILLS = [...EXISTING_SKILLS, ...NEW_SKILLS].sort();

const VALID_SKILL_CATEGORIES = new Set([
  '短剧漫剧',
  '专业影视',
  '商业广告',
  '动漫游戏',
  '音乐MV',
  '通用技能',
]);

const FORBIDDEN_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'legacy-tv', regex: new RegExp(`open${'tv'}`, 'i') },
  { label: 'legacy-design', regex: new RegExp(`open${'design'}`, 'i') },
  { label: 'legacy-cli', regex: new RegExp(`vela-${'cli'}`, 'i') },
  { label: 'legacy-telemetry', regex: new RegExp(`tra${'cert'}`, 'i') },
  { label: 'private-ws', regex: new RegExp(`videoflow-${'workspace'}`, 'i') },
  { label: 'private-srv', regex: new RegExp(`videoflow-${'server'}`, 'i') },
  { label: 'mirror', regex: new RegExp(`npm${'mirror'}`, 'i') },
  { label: 'abs-home', regex: new RegExp(`/${'Users'}/`) },
];

const ALLOWED_CHANNELS_BY_KIND: Record<string, { out: PortChannel[]; in: PortChannel[] }> = {
  Text: { out: ['Text'], in: ['Text'] },
  Script: { out: ['Text'], in: ['Text'] },
  Image: { out: ['Image'], in: ['Text', 'Image'] },
  Video: { out: ['Video'], in: ['Text', 'Image', 'Audio', 'Video'] },
  Audio: { out: ['Audio'], in: ['Text', 'Audio'] },
  Editor: { out: ['Video'], in: ['Video', 'Audio', 'Image', 'Text'] },
  ColabPlugin: { out: ['Text', 'Image', 'Video', 'Audio'], in: ['Text', 'Image', 'Video', 'Audio'] },
  Frame: { out: [], in: [] },
};

const VALID_CHANNELS = new Set<PortChannel>(['Text', 'Image', 'Video', 'Audio']);

function assertNoForbiddenStrings(content: string, source: string): void {
  for (const { label, regex } of FORBIDDEN_PATTERNS) {
    expect(regex.test(content), `${source} matched forbidden pattern (${label})`).toBe(false);
  }
}

function hasCycle(edges: Array<{ fromNodeId: string; toNodeId: string }>): boolean {
  const adj = new Map<string, string[]>();
  for (const edge of edges) {
    const list = adj.get(edge.fromNodeId) ?? [];
    list.push(edge.toNodeId);
    adj.set(edge.fromNodeId, list);
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const dfs = (nodeId: string): boolean => {
    if (visiting.has(nodeId)) return true;
    if (visited.has(nodeId)) return false;
    visiting.add(nodeId);
    for (const next of adj.get(nodeId) ?? []) {
      if (dfs(next)) return true;
    }
    visiting.delete(nodeId);
    visited.add(nodeId);
    return false;
  };
  for (const nodeId of adj.keys()) {
    if (dfs(nodeId)) return true;
  }
  return false;
}

describe('18 MIT SKILL.md library', () => {
  it('contains exactly 18 skill folders with SKILL.md matching expected slugs', () => {
    const dirs = readdirSync(SKILLS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();

    expect(dirs).toHaveLength(18);
    expect(dirs).toEqual(ALL_EXPECTED_SKILLS);
    for (const slug of dirs) {
      expect(existsSync(join(SKILLS_DIR, slug, 'SKILL.md'))).toBe(true);
    }
  });

  it('has valid runtime.ts-compatible frontmatter, category, MIT license, non-empty body, and clean-room text', () => {
    const seenCategories = new Set<string>();
    for (const slug of ALL_EXPECTED_SKILLS) {
      const filePath = join(SKILLS_DIR, slug, 'SKILL.md');
      const content = readFileSync(filePath, 'utf8');
      assertNoForbiddenStrings(content, slug);

      const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(content);
      expect(fmMatch, `${slug} missing YAML frontmatter`).not.toBeNull();
      const frontmatter = fmMatch![1];
      const body = fmMatch![2].trim();

      const nameMatch = /^name:\s*(.+)$/m.exec(frontmatter);
      const descMatch = /^description:\s*(.+)$/m.exec(frontmatter);
      const categoryMatch = /^category:\s*(.+)$/m.exec(frontmatter);
      const licenseMatch = /^license:\s*(.+)$/m.exec(frontmatter);

      expect(nameMatch?.[1]?.trim(), `${slug} name`).toBe(slug);
      expect(descMatch?.[1]?.trim().length ?? 0, `${slug} description`).toBeGreaterThan(8);
      expect(descMatch?.[1]?.trim(), `${slug} unquoted description`).not.toMatch(/^['"]|['"]$/);

      const category = categoryMatch?.[1]?.trim() ?? '';
      expect(VALID_SKILL_CATEGORIES.has(category), `${slug} invalid category: ${category}`).toBe(true);
      seenCategories.add(category);

      expect(licenseMatch?.[1]?.trim(), `${slug} license`).toBe('MIT');

      // Ensure runtime.ts whole-file regexes only see frontmatter name/description
      expect(/^name:\s*/m.test(body), `${slug} body must not start line with name:`).toBe(false);
      expect(/^description:\s*/m.test(body), `${slug} body must not start line with description:`).toBe(false);

      expect(body.length, `${slug} body length`).toBeGreaterThan(200);
      expect(body.startsWith('# '), `${slug} body starts with H1`).toBe(true);
      expect(/[\u4e00-\u9fff]/.test(body), `${slug} body should be written in Chinese`).toBe(true);
    }

    expect(seenCategories).toEqual(VALID_SKILL_CATEGORIES);
  });
});

interface WorkflowTemplateJson {
  id: string;
  name: string;
  description: string;
  category: string;
  aspectRatio: '16:9' | '9:16' | '1:1';
  nodes: Array<{
    id: string;
    kind: string;
    title: string;
    position: { x: number; y: number };
    prompt?: string;
    textContent?: string;
    video?: { mode?: string; [k: string]: unknown };
    frame?: { width: number; height: number; color?: string };
    abBranchLabel?: string;
  }>;
  edges: Array<{
    fromNodeId: string;
    fromChannel: PortChannel;
    toNodeId: string;
    toChannel: PortChannel;
  }>;
}

describe('4 built-in workflow template JSONs', () => {
  const expectedFiles = [
    'ab-model-compare.json',
    'comic-drama-16x9.json',
    'digital-human-lipsync.json',
    'short-drama-9x16.json',
  ];

  it('keeps existing notebook intact and contains exactly 4 valid acyclic workflow JSONs', () => {
    expect(existsSync(join(TEMPLATES_DIR, 'colab_minimax_h3_batch.ipynb'))).toBe(true);
    expect(existsSync(WORKFLOW_TEMPLATES_DIR)).toBe(true);

    const files = readdirSync(WORKFLOW_TEMPLATES_DIR)
      .filter((f) => f.endsWith('.json'))
      .sort();
    expect(files).toEqual(expectedFiles);

    for (const file of files) {
      const raw = readFileSync(join(WORKFLOW_TEMPLATES_DIR, file), 'utf8');
      assertNoForbiddenStrings(raw, file);
      const tpl = JSON.parse(raw) as WorkflowTemplateJson;

      expect(tpl.id).toBe(file.replace(/\.json$/, ''));
      expect(tpl.name.length).toBeGreaterThan(2);
      expect(tpl.description.length).toBeGreaterThan(8);
      expect(tpl.category.length).toBeGreaterThan(1);
      expect(['16:9', '9:16', '1:1']).toContain(tpl.aspectRatio);
      expect(Array.isArray(tpl.nodes)).toBe(true);
      expect(Array.isArray(tpl.edges)).toBe(true);

      const nodeMap = new Map<string, WorkflowTemplateJson['nodes'][number]>();
      for (const node of tpl.nodes) {
        expect(node.id.length).toBeGreaterThan(0);
        expect(nodeMap.has(node.id), `${file} duplicate node ${node.id}`).toBe(false);
        expect(ALLOWED_CHANNELS_BY_KIND[node.kind], `${file} unknown kind ${node.kind}`).toBeDefined();
        expect(node.title.length).toBeGreaterThan(0);
        expect(typeof node.position?.x).toBe('number');
        expect(typeof node.position?.y).toBe('number');
        expect(typeof node.prompt).toBe('string');
        nodeMap.set(node.id, node);
      }

      for (const edge of tpl.edges) {
        const from = nodeMap.get(edge.fromNodeId);
        const to = nodeMap.get(edge.toNodeId);
        expect(from, `${file} missing fromNodeId ${edge.fromNodeId}`).toBeDefined();
        expect(to, `${file} missing toNodeId ${edge.toNodeId}`).toBeDefined();
        expect(edge.fromNodeId).not.toBe(edge.toNodeId);
        expect(VALID_CHANNELS.has(edge.fromChannel)).toBe(true);
        expect(VALID_CHANNELS.has(edge.toChannel)).toBe(true);
        expect(edge.fromChannel).toBe(edge.toChannel);
        expect(ALLOWED_CHANNELS_BY_KIND[from!.kind].out).toContain(edge.fromChannel);
        expect(ALLOWED_CHANNELS_BY_KIND[to!.kind].in).toContain(edge.toChannel);
      }

      expect(hasCycle(tpl.edges), `${file} has cycle`).toBe(false);
    }
  });

  it('matches required topology for each of the 4 workflow templates', () => {
    const load = (name: string): WorkflowTemplateJson =>
      JSON.parse(readFileSync(join(WORKFLOW_TEMPLATES_DIR, name), 'utf8')) as WorkflowTemplateJson;

    const shortDrama = load('short-drama-9x16.json');
    expect(shortDrama.aspectRatio).toBe('9:16');
    expect(shortDrama.nodes.length).toBeGreaterThanOrEqual(7);
    expect(shortDrama.nodes.length).toBeLessThanOrEqual(8);
    expect(shortDrama.nodes.filter((n) => n.kind === 'Frame')).toHaveLength(3);
    for (const kind of ['Script', 'Image', 'Audio', 'Video', 'Editor']) {
      expect(shortDrama.nodes.some((n) => n.kind === kind)).toBe(true);
    }

    const comic = load('comic-drama-16x9.json');
    expect(comic.aspectRatio).toBe('16:9');
    expect(comic.nodes.filter((n) => n.kind === 'Script')).toHaveLength(1);
    expect(comic.nodes.filter((n) => n.kind === 'Image')).toHaveLength(2);
    expect(comic.nodes.filter((n) => n.kind === 'Video')).toHaveLength(2);
    expect(comic.nodes.filter((n) => n.kind === 'Editor')).toHaveLength(1);

    const lipsync = load('digital-human-lipsync.json');
    expect(lipsync.aspectRatio).toBe('9:16');
    const lipsyncVideo = lipsync.nodes.find((n) => n.kind === 'Video');
    expect(lipsyncVideo?.video?.mode).toBe('Lipsync');
    for (const kind of ['Script', 'Audio', 'Image', 'Video', 'Editor']) {
      expect(lipsync.nodes.some((n) => n.kind === kind)).toBe(true);
    }

    const ab = load('ab-model-compare.json');
    expect(ab.aspectRatio).toBe('16:9');
    expect(ab.nodes.some((n) => n.kind === 'Text')).toBe(true);
    expect(ab.nodes.some((n) => n.kind === 'Image')).toBe(true);
    const videos = ab.nodes.filter((n) => n.kind === 'Video');
    expect(videos).toHaveLength(2);
    expect(videos.map((v) => v.abBranchLabel).sort()).toEqual(['A', 'B']);
  });
});

describe('54+ curated BYOK model catalog', () => {
  const allProviders: CatalogProviderKind[] = [
    'comfyui',
    'minimax',
    'gemini',
    'atlascloud',
    'fal',
    'openai_compat',
    'wavespeed',
  ];
  const allModalities: CatalogModality[] = ['image', 'video', 'audio', 'text'];

  it('has at least 54 models, covers all 7 providers and 4 modalities, and has unique IDs per provider', () => {
    expect(CURATED_MODELS.length).toBeGreaterThanOrEqual(54);

    const providerCounts = new Map<CatalogProviderKind, number>();
    const modalityCounts = new Map<CatalogModality, number>();
    const categoryIds = new Set(CURATED_MODEL_CATEGORIES.map((c) => c.id));
    const seenPairs = new Set<string>();

    for (const model of CURATED_MODELS) {
      expect(model.id.trim().length).toBeGreaterThan(0);
      expect(model.name.trim().length).toBeGreaterThan(0);
      expect(allProviders).toContain(model.providerKind);
      expect(allModalities).toContain(model.modality);
      expect(categoryIds.has(model.category), `unknown category ${model.category}`).toBe(true);
      expect(Array.isArray(model.tags) && model.tags.length > 0).toBe(true);

      const pair = `${model.providerKind}::${model.id}`;
      expect(seenPairs.has(pair), `duplicate model ${pair}`).toBe(false);
      seenPairs.add(pair);

      providerCounts.set(model.providerKind, (providerCounts.get(model.providerKind) ?? 0) + 1);
      modalityCounts.set(model.modality, (modalityCounts.get(model.modality) ?? 0) + 1);
    }

    for (const p of allProviders) {
      expect(providerCounts.get(p) ?? 0, `provider ${p} count`).toBeGreaterThan(0);
    }
    for (const m of allModalities) {
      expect(modalityCounts.get(m) ?? 0, `modality ${m} count`).toBeGreaterThan(0);
      expect(CURATED_MODEL_CATEGORIES.some((c) => c.modality === m)).toBe(true);
    }

    // Core repo-existing model IDs must stay represented
    for (const [provider, id] of [
      ['comfyui', 'minimax_h3_ref2va'],
      ['comfyui', 'minimax_h3_fl2va'],
      ['minimax', 'MiniMax-Hailuo-02'],
      ['gemini', 'gemini-2.5-flash-image'],
      ['atlascloud', 'minimax/h3-video'],
      ['fal', 'fal-ai/flux/dev'],
      ['openai_compat', 'gpt-image-1'],
      ['openai_compat', 'tts-1'],
    ]) {
      expect(seenPairs.has(`${provider}::${id}`), `missing core model ${provider}::${id}`).toBe(true);
    }
  });

  it('filters by modality/provider and searches case-insensitively', () => {
    const sum = allModalities.reduce(
      (acc, mod) => acc + getCuratedModelsByModality(mod).length,
      0,
    );
    expect(sum).toBe(CURATED_MODELS.length);
    expect(getCuratedModelsByModality('video').every((m) => m.modality === 'video')).toBe(true);
    expect(getCuratedModelsByProvider('wavespeed').length).toBeGreaterThan(0);

    expect(searchCuratedModels('   ')).toHaveLength(CURATED_MODELS.length);
    const kling = searchCuratedModels('KLING');
    expect(kling.length).toBeGreaterThan(0);
    expect(kling.every((m) => `${m.id} ${m.name} ${m.tags.join(' ')}`.toLowerCase().includes('kling'))).toBe(true);

    const lipsync = searchCuratedModels('lipsync');
    expect(lipsync.length).toBeGreaterThan(0);
    expect(searchCuratedModels('zzzz-nonexistent-model-xyz')).toEqual([]);
  });
});

describe('WaveSpeedClient & WaveSpeedProvider', () => {
  it('exposes default v3 base URL and kind wavespeed', () => {
    const client = new WaveSpeedClient();
    expect(client.kind).toBe('wavespeed');
    expect(WAVESPEED_DEFAULT_BASE_URL).toBe('https://api.wavespeed.ai/api/v3');
    expect(new WaveSpeedProvider().kind).toBe('wavespeed');
  });

  it('probes connectivity and handles missing key, 200, 401, 500, and network failure', async () => {
    const missing = await new WaveSpeedClient().probe('   ');
    expect(missing.ok).toBe(false);

    const okClient = new WaveSpeedClient({
      fetchImpl: async () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
    });
    expect((await okClient.probe('ws-key')).ok).toBe(true);

    const unauthClient = new WaveSpeedClient({
      fetchImpl: async () => new Response('unauthorized', { status: 401 }),
    });
    const unauth = await unauthClient.probe('bad-key');
    expect(unauth.ok).toBe(false);
    expect(unauth.message).toContain('401');

    const errClient = new WaveSpeedClient({
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    const errRes = await errClient.probe('ws-key');
    expect(errRes.ok).toBe(false);
    expect(errRes.message).toContain('ECONNREFUSED');
  });

  it('lists remote models and falls back to curated WaveSpeed models on error', async () => {
    const remoteClient = new WaveSpeedClient({
      fetchImpl: async (url, init) => {
        expect(String(url)).toBe(`${WAVESPEED_DEFAULT_BASE_URL}/models`);
        expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer ws-123');
        return new Response(
          JSON.stringify({
            data: [
              { id: 'wavespeed-ai/custom-t2v', name: 'Custom T2V', type: 'text-to-video' },
              { id: 'wavespeed-ai/custom-i2v', name: 'Custom I2V', type: 'image-to-video' },
              { id: 'wavespeed-ai/custom-img', name: 'Custom IMG', type: 'text-to-image' },
              { id: 'wavespeed-ai/custom-tts', name: 'Custom TTS', type: 'text-to-speech' },
            ],
          }),
          { status: 200 },
        );
      },
    });
    const remote = await remoteClient.listModels('ws-123');
    expect(remote).toHaveLength(4);
    expect(remote[0]).toMatchObject({ id: 'wavespeed-ai/custom-t2v', modality: 'video' });
    expect(remote[1]).toMatchObject({ id: 'wavespeed-ai/custom-i2v', modality: 'video' });
    expect(remote[2]).toMatchObject({ id: 'wavespeed-ai/custom-img', modality: 'image' });
    expect(remote[3]).toMatchObject({ id: 'wavespeed-ai/custom-tts', modality: 'audio' });

    const fallbackClient = new WaveSpeedClient({
      fetchImpl: async () => new Response('down', { status: 503 }),
    });
    const fallback = await fallbackClient.listModels('ws-123');
    expect(fallback.length).toBe(getCuratedModelsByProvider('wavespeed').length);
  });

  it('submits a task and polls pending, succeeded, failed, and HTTP error responses', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const responses = [
      new Response(
        JSON.stringify({
          code: 200,
          data: { id: 'pred-001', status: 'created', urls: { get: 'https://api.wavespeed.ai/api/v3/predictions/pred-001/result' } },
        }),
        { status: 200 },
      ),
      new Response(JSON.stringify({ code: 200, data: { id: 'pred-001', status: 'processing', progress: 0.4 } }), { status: 200 }),
      new Response(
        JSON.stringify({
          code: 200,
          data: { id: 'pred-001', status: 'completed', outputs: ['https://cdn.example.com/out.mp4'] },
        }),
        { status: 200 },
      ),
      new Response(
        JSON.stringify({
          code: 200,
          data: { id: 'pred-002', status: 'failed', error: 'invalid prompt' },
        }),
        { status: 200 },
      ),
      new Response('not found', { status: 404 }),
    ];

    const client = new WaveSpeedClient({
      fetchImpl: async (url, init) => {
        calls.push({
          url: String(url),
          method: init?.method ?? 'GET',
          body: typeof init?.body === 'string' ? init.body : undefined,
        });
        return responses.shift()!;
      },
    });

    const submitted = await client.submitTask('ws-key', 'wavespeed-ai/flux-dev', { prompt: 'a cat' });
    expect(submitted.taskId).toBe('pred-001');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe(`${WAVESPEED_DEFAULT_BASE_URL}/wavespeed-ai/flux-dev`);
    expect(JSON.parse(calls[0].body!)).toEqual({ prompt: 'a cat' });

    const p1 = await client.pollTask('ws-key', 'pred-001');
    expect(p1).toMatchObject({ status: 'pending', progress: 0.4 });
    expect(calls[1].url).toBe(`${WAVESPEED_DEFAULT_BASE_URL}/predictions/pred-001/result`);

    const p2 = await client.pollTask('ws-key', 'pred-001');
    expect(p2).toEqual({ status: 'succeeded', outputs: ['https://cdn.example.com/out.mp4'] });

    const p3 = await client.pollTask('ws-key', 'pred-002');
    expect(p3).toEqual({ status: 'failed', error: 'invalid prompt' });

    const p4 = await client.pollTask('ws-key', 'pred-404');
    expect(p4.status).toBe('not_found');
  });

  it('rejects invalid submit input, HTTP submit error, and enforces timeout', async () => {
    const client = new WaveSpeedClient({
      timeoutMs: 30,
      fetchImpl: async (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    });

    await expect(client.submitTask('', 'wavespeed-ai/flux-dev', { prompt: 'x' })).rejects.toThrow();
    await expect(client.submitTask('ws-key', '', { prompt: 'x' })).rejects.toThrow();
    await expect(client.submitTask('ws-key', 'wavespeed-ai/flux-dev', { prompt: 'x' })).rejects.toThrow(/超时/);

    const errClient = new WaveSpeedClient({
      fetchImpl: async () => new Response('bad request', { status: 400 }),
    });
    await expect(errClient.submitTask('ws-key', 'wavespeed-ai/flux-dev', { prompt: 'x' })).rejects.toThrow(/400/);
  });

  it('adapts WaveSpeedClient via WaveSpeedProvider', async () => {
    const replies = [
      new Response(JSON.stringify({ data: { id: 'p-99', status: 'created' } }), { status: 200 }),
      new Response(
        JSON.stringify({ data: { id: 'p-99', status: 'completed', outputs: ['https://cdn.example.com/shot.mp4'] } }),
        { status: 200 },
      ),
    ];
    const provider = new WaveSpeedProvider({
      fetchImpl: async () => replies.shift()!,
    });
    const ctx = {
      config: {
        providerId: 'prov-ws',
        kind: 'wavespeed' as const,
        label: 'WaveSpeed',
        enabled: true,
        config: {},
        secretRef: null,
        updatedAt: Date.now(),
      },
      secret: 'ws-key',
    };
    const submitted = await provider.submit(ctx, {
      modality: 'video',
      modelId: 'wavespeed-ai/wan-2.2/t2v-720p',
      prompt: 'rainy neon street',
      durationSec: 5,
    });
    expect(submitted).toMatchObject({ kind: 'queued', remoteTaskId: 'p-99' });

    const polled = await provider.poll(ctx, 'p-99');
    expect(polled).toEqual({
      status: 'succeeded',
      downloads: [
        {
          url: 'https://cdn.example.com/shot.mp4',
          suggestedExt: '.mp4',
          kind: 'video',
        },
      ],
    });
  });
});

describe('Static hygiene of new provider files', () => {
  it('contains zero electron imports and zero forbidden strings', () => {
    for (const rel of ['src/main/providers/catalog.ts', 'src/main/providers/wavespeed.ts']) {
      const content = readFileSync(join(REPO_ROOT, rel), 'utf8');
      assertNoForbiddenStrings(content, rel);
      expect(/from\s+['"]electron['"]/.test(content), `${rel} must not import electron`).toBe(false);
    }
  });
});

it('Colab 模板不收集位置、不默认公开端口、没有持久化结果时不自动停机', () => {
  const notebook = JSON.parse(readFileSync(join(TEMPLATES_DIR, 'colab_minimax_h3_batch.ipynb'), 'utf8'));
  const sources = notebook.cells.map((cell: {source:string[]}) => cell.source.join(''));
  expect(sources.join('')).not.toMatch(/ipinfo\.io|\bpkill\b/);
  expect(sources[3]).not.toContain('a.pinggy.io');
  expect(sources[3]).toContain('T4');
  expect(sources[3]).toContain('--use-pytorch-cross-attention');
  expect(sources[4]).toContain('180 * 60');
  expect(sources[4]).toContain("item.get('type', 'output') != 'output'");
  expect(sources[4]).toContain('os.path.ismount');
  expect(sources[4]).toContain('workflows');
  expect(sources[4]).not.toContain('while True:');
});
