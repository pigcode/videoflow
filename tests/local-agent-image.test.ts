import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { resolveModelBrandId } from '../shared/brand-icons.ts';
import {
  buildLocalCodingAgentImageModelId,
  buildLocalCodingAgentModelsForModality,
  isAnyLocalCodingAgentModel,
  isLocalCodingAgentImageModel,
  LOCAL_CODING_AGENT_PROVIDER_ID,
  parseLocalCodingAgentId,
  parseLocalCodingAgentImageId,
} from '../shared/local-agent-models.ts';
import { getModelPresentation } from '../shared/model-presentation.ts';
import type { CanvasNode, LocalAgentInfo, ProviderConfig } from '../shared/types.ts';
import { createServer } from '../server/index.ts';
import {
  generateLocalAgentImage,
  harvestLocalAgentImage,
  setLocalAgentImageBinaryResolverForTests,
  setLocalAgentImageRunnerForTests,
} from '../server/providers/local-agent-image.ts';
import { ProviderService } from '../server/providers/store.ts';
import { rankAgentModels } from '../server/agents/model-catalog.ts';
import { callOpenTvMcpTool } from '../server/mcp/tools.ts';
import { selectMediaModel } from '../shared/model-capabilities.ts';
import { defaultModelChoices } from '../web/src/platform/models.ts';
import { evaluateCanvasNodeAvailability } from '../web/src/components/canvas/nodeModelAvailability.ts';
import { isLocalOnlyNode, needsProviderSetupForNode } from '../web/src/utils/providerReadiness.ts';

// Minimal valid 1x1 PNG buffers with distinct payloads so echo checks can tell them apart.
const PNG_A = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const PNG_B = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const MOCK_AGENTS: LocalAgentInfo[] = [
  {
    id: 'codex',
    label: 'Codex',
    bin: 'codex',
    installed: true,
    models: ['gpt-5.4'],
    description: 'OpenAI Codex CLI',
    supportsMcp: true,
  },
  {
    id: 'agy',
    label: 'Antigravity',
    bin: 'agy',
    installed: false,
    models: [],
    description: 'Google Antigravity CLI',
    supportsMcp: true,
  },
  {
    id: 'claude',
    label: 'Claude Code',
    bin: 'claude',
    installed: true,
    models: ['sonnet'],
    description: 'Claude Code CLI',
    supportsMcp: true,
  },
];

describe('Local Coding Agent image generation (local-agent-image)', () => {
  after(() => {
    setLocalAgentImageRunnerForTests(null);
    setLocalAgentImageBinaryResolverForTests(null);
  });

  it('registers image descriptors without colliding with text local-agent IDs', () => {
    assert.equal(buildLocalCodingAgentImageModelId('codex'), 'local-agent-image/codex');
    assert.equal(parseLocalCodingAgentImageId('local-agent-image/codex', LOCAL_CODING_AGENT_PROVIDER_ID), 'codex');
    assert.equal(parseLocalCodingAgentId('local-agent-image/codex', LOCAL_CODING_AGENT_PROVIDER_ID), undefined);
    assert.equal(isLocalCodingAgentImageModel('local-agent-image/agy'), true);
    assert.equal(isAnyLocalCodingAgentModel('local-agent-image/gemini'), true);

    const imageModels = buildLocalCodingAgentModelsForModality('image', MOCK_AGENTS);
    assert.deepEqual(imageModels.map((m) => m.id), ['local-agent-image/codex']);
    assert.equal(imageModels[0].modality, 'image');
    assert.equal(imageModels[0].supportsReferenceImages, true);
    assert.equal(imageModels[0].capabilities?.maxInputImages, 12);
    assert.equal(imageModels[0].priceLabel, '$0');

    assert.equal(resolveModelBrandId('local-agent-image/codex'), 'codex');
    assert.equal(resolveModelBrandId('local-agent-image/agy'), 'antigravity');
    assert.equal(resolveModelBrandId('local-agent-image/gemini'), 'gemini');

    const meta = getModelPresentation({ ...imageModels[0], description: undefined });
    assert.equal(meta.tags[0]?.id, 'local-agent');
    assert.ok(meta.summaryEn.includes('image'));

    const imageNode: CanvasNode = {
      id: 'img-1',
      type: 'image',
      position: { x: 0, y: 0 },
      data: {
        nodeType: 'image',
        status: 'idle',
        label: 'Hero Frame',
        prompt: 'A red paper boat in morning mist',
        model: 'local-agent-image/codex',
        providerId: LOCAL_CODING_AGENT_PROVIDER_ID,
      },
    };
    const signedOut = { signedIn: false, accountScope: 'local' } as never;
    const unconfiguredProviders: ProviderConfig[] = [
      { id: 'opendesign-account', kind: 'opendesign-account', name: 'OpenDesign', enabled: true, hasApiKey: false },
    ];
    assert.equal(isLocalOnlyNode(imageNode), true);
    assert.equal(needsProviderSetupForNode(imageNode, signedOut, unconfiguredProviders, true, []), false);

    const readyCheck = evaluateCanvasNodeAvailability({
      forExecution: true,
      node: imageNode,
      models: [],
      textModels: [],
      localAgents: MOCK_AGENTS,
      providers: unconfiguredProviders,
      accountStatus: signedOut,
      modelsLoaded: true,
      modelsStatus: 'ready',
      modelWarnings: [],
      isZh: false,
    });
    assert.equal(readyCheck.ready, true);

    const missingCheck = evaluateCanvasNodeAvailability({
      forExecution: true,
      node: { ...imageNode, data: { ...imageNode.data, model: 'local-agent-image/agy' } },
      models: [],
      textModels: [],
      localAgents: MOCK_AGENTS,
      providers: unconfiguredProviders,
      accountStatus: signedOut,
      modelsLoaded: true,
      modelsStatus: 'ready',
      modelWarnings: [],
      isZh: false,
    });
    assert.equal(missingCheck.ready, false);
    assert.equal(missingCheck.kind, 'model_disabled');

    const unsupportedCheck = evaluateCanvasNodeAvailability({
      forExecution: true,
      node: { ...imageNode, data: { ...imageNode.data, model: 'local-agent-image/claude' } },
      models: [],
      textModels: [],
      localAgents: MOCK_AGENTS,
      providers: unconfiguredProviders,
      accountStatus: signedOut,
      modelsLoaded: true,
      modelsStatus: 'ready',
      modelWarnings: [],
      isZh: true,
    });
    assert.equal(unsupportedCheck.ready, false);
    assert.equal(unsupportedCheck.kind, 'model_disabled');
  });

  it('harvests direct result.png and session-scoped receipts while rejecting unsafe outputs', async (t) => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-img-harvest-'));
    const fakeHome = path.join(tmp, 'home');
    const sandbox = path.join(tmp, 'sandbox');
    await mkdir(sandbox, { recursive: true });
    t.after(() => rm(tmp, { recursive: true, force: true }));

    const startedAt = Date.now();
    const outPath = path.join(sandbox, 'result.png');
    await writeFile(outPath, PNG_B);

    const direct = await harvestLocalAgentImage({
      sandboxDir: sandbox,
      reply: '',
      threadId: null,
      agentId: 'codex',
      startedAt,
      inputDigests: new Set(),
      homeDir: fakeHome,
    });
    assert.equal(direct.mimeType, 'image/png');
    assert.deepEqual(direct.buffer, PNG_B);

    // Reject echoing reference image bytes unchanged
    const crypto = await import('node:crypto');
    const digestB = crypto.createHash('sha256').update(PNG_B).digest('hex');
    await assert.rejects(
      () =>
        harvestLocalAgentImage({
          sandboxDir: sandbox,
          reply: '',
          threadId: null,
          agentId: 'codex',
          startedAt,
          inputDigests: new Set([digestB]),
          homeDir: fakeHome,
        }),
      /echoed a reference image/,
    );

    // Reject invalid magic bytes
    await writeFile(outPath, Buffer.from('not-an-image'));
    await assert.rejects(
      () =>
        harvestLocalAgentImage({
          sandboxDir: sandbox,
          reply: '',
          threadId: null,
          agentId: 'codex',
          startedAt,
          inputDigests: new Set(),
          homeDir: fakeHome,
        }),
      /not a valid PNG, JPEG, or WebP/,
    );

    // Reject symlink result.png
    const outside = path.join(tmp, 'outside.png');
    await writeFile(outside, PNG_B);
    await rm(outPath);
    await symlink(outside, outPath);
    await assert.rejects(
      () =>
        harvestLocalAgentImage({
          sandboxDir: sandbox,
          reply: '',
          threadId: null,
          agentId: 'codex',
          startedAt,
          inputDigests: new Set(),
          homeDir: fakeHome,
        }),
      /escaped|symlink/i,
    );
    await rm(outPath);

    // Reject NO_IMAGE_TOOL
    await assert.rejects(
      () =>
        harvestLocalAgentImage({
          sandboxDir: sandbox,
          reply: 'NO_IMAGE_TOOL',
          threadId: 'thread-123456',
          agentId: 'codex',
          startedAt,
          inputDigests: new Set(),
          homeDir: fakeHome,
        }),
      /native image generation tool/,
    );

    // Codex session-scoped OTV_IMAGE= receipt
    const codexSession = path.join(fakeHome, '.codex', 'generated_images', 'thread-123456');
    await mkdir(codexSession, { recursive: true });
    const codexImg = path.join(codexSession, 'out.png');
    await writeFile(codexImg, PNG_B);
    const codexRes = await harvestLocalAgentImage({
      sandboxDir: sandbox,
      reply: `Done\nOTV_IMAGE=${codexImg}`,
      threadId: 'thread-123456',
      agentId: 'codex',
      startedAt,
      inputDigests: new Set(),
      homeDir: fakeHome,
    });
    assert.deepEqual(codexRes.buffer, PNG_B);

    // Codex session-directory fallback scan when assistant prose omits OTV_IMAGE=
    const codexFallbackSession = path.join(fakeHome, '.codex', 'generated_images', 'thread-fallback-01');
    await mkdir(codexFallbackSession, { recursive: true });
    const execUuidImg = path.join(codexFallbackSession, 'exec-00000000-0000-4000-8000-000000000001.png');
    await writeFile(execUuidImg, PNG_B);
    const fallbackRes = await harvestLocalAgentImage({
      sandboxDir: sandbox,
      reply: 'I generated the requested image and displayed it above.',
      threadId: 'thread-fallback-01',
      agentId: 'codex',
      startedAt,
      inputDigests: new Set(),
      homeDir: fakeHome,
    });
    assert.equal(fallbackRes.mimeType, 'image/png');
    assert.deepEqual(fallbackRes.buffer, PNG_B);

    // Reject cross-session receipt
    const otherSession = path.join(fakeHome, '.codex', 'generated_images', 'other-999999');
    await mkdir(otherSession, { recursive: true });
    const otherImg = path.join(otherSession, 'other.png');
    await writeFile(otherImg, PNG_B);
    await assert.rejects(
      () =>
        harvestLocalAgentImage({
          sandboxDir: sandbox,
          reply: `OTV_IMAGE=${otherImg}`,
          threadId: 'thread-123456',
          agentId: 'codex',
          startedAt,
          inputDigests: new Set(),
          homeDir: fakeHome,
        }),
      /outside the current Agent session directory/,
    );

    // Antigravity session-scoped receipt
    const agySession = path.join(fakeHome, '.gemini', 'antigravity', 'brain', 'agy-session-01');
    await mkdir(agySession, { recursive: true });
    const agyImg = path.join(agySession, 'frame.png');
    await writeFile(agyImg, PNG_B);
    const agyRes = await harvestLocalAgentImage({
      sandboxDir: sandbox,
      reply: `OTV_IMAGE=${agyImg}`,
      threadId: 'agy-session-01',
      agentId: 'agy',
      startedAt,
      inputDigests: new Set(),
      homeDir: fakeHome,
    });
    assert.deepEqual(agyRes.buffer, PNG_B);
  });

  it('stages reference images inside an isolated temp dir via fake ACP binary', async (t) => {
    if (process.platform === 'win32') return t.skip('Fake POSIX script requires non-Windows runner');
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-img-acp-'));
    const refPath = path.join(tmp, 'ref.png');
    await writeFile(refPath, PNG_A);
    const binPath = path.join(tmp, 'fake-gemini');
    const script = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const rl = require('node:readline').createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } }) + '\\n');
  } else if (msg.method === 'session/new') {
    if (msg.params.mcpServers.length !== 0) process.exit(2);
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'gem-sess-12345' } }) + '\\n');
  } else if (msg.method === 'session/prompt') {
    const cwd = process.cwd();
    const hasInput = fs.existsSync(path.join(cwd, 'input-1.png'));
    if (!hasInput) process.exit(3);
    fs.writeFileSync(path.join(cwd, 'result.png'), Buffer.from('${PNG_B.toString('base64')}', 'base64'));
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\\n');
  }
});
`;
    await writeFile(binPath, script);
    await chmod(binPath, 0o755);

    t.after(async () => {
      setLocalAgentImageBinaryResolverForTests(null);
      await rm(tmp, { recursive: true, force: true });
    });

    setLocalAgentImageBinaryResolverForTests(() => binPath);
    const res = await generateLocalAgentImage({
      agentId: 'gemini',
      prompt: 'Turn this paper boat into a sunlit dawn scene',
      aspectRatio: '16:9',
      referenceImages: [refPath],
    });
    assert.equal(res.modelId, 'local-agent-image/gemini');
    assert.equal(res.providerId, LOCAL_CODING_AGENT_PROVIDER_ID);
    assert.equal(res.estimatedCostUsd, 0);
    assert.deepEqual(res.outputs[0]?.buffer, PNG_B);
  });

  it('routes ProviderService.generateImage and workflow executor end-to-end without cloud credentials', async (t) => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-img-e2e-'));
    const refA = path.join(tmp, 'ref-a.png');
    await writeFile(refA, PNG_A);
    const seen: Array<{ agentId: string; refs: Array<string | Buffer> }> = [];
    setLocalAgentImageRunnerForTests(async (req) => {
      seen.push({ agentId: req.agentId, refs: req.referenceImages ?? [] });
      return {
        outputs: [{ buffer: PNG_B, mimeType: 'image/png' }],
        modelId: 'local-agent-image/codex',
        providerId: LOCAL_CODING_AGENT_PROVIDER_ID,
        estimatedCostUsd: 0,
      };
    });

    const store = new ProviderService(path.join(tmp, 'config.json'));
    const directRes = await store.generateImage({
      model: 'local-agent-image/codex',
      providerId: LOCAL_CODING_AGENT_PROVIDER_ID,
      prompt: 'Morning river',
      referenceImages: [refA, refA],
      consistencyImagePaths: [refA],
    });
    assert.equal(directRes.modelId, 'local-agent-image/codex');
    assert.equal(directRes.estimatedCostUsd, 0);
    assert.equal(directRes.imageEdited, true);
    assert.equal(seen[0]?.refs.length, 1);

    const binding = await store.resolveNodeModelBinding({
      nodeType: 'image',
      model: 'local-agent-image/codex',
    });
    assert.deepEqual(binding, {
      model: 'local-agent-image/codex',
      providerId: LOCAL_CODING_AGENT_PROVIDER_ID,
    });

    const serverHandle = await createServer({
      projectsDir: path.join(tmp, 'projects'),
      configPath: path.join(tmp, 'server-config.json'),
      templatesPath: path.join(tmp, 'templates.json'),
      enableWatcher: false,
      writeRuntimeState: false,
    });
    t.after(async () => {
      setLocalAgentImageRunnerForTests(null);
      await serverHandle.close();
      await rm(tmp, { recursive: true, force: true });
    });

    const { project, canvas } = await serverHandle.store.createProject({ name: 'Local Agent Image Test' });
    await serverHandle.store.updateCanvas(project.id, canvas.id, {
      nodes: [
        {
          id: 'img-node',
          type: 'image',
          position: { x: 100, y: 100 },
          data: {
            nodeType: 'image',
            status: 'idle',
            label: 'Shot 1 Frame',
            prompt: 'Red paper boat drifting under stone bridge',
            model: 'local-agent-image/codex',
            providerId: LOCAL_CODING_AGENT_PROVIDER_ID,
            aspectRatio: '16:9',
          },
        },
      ],
      edges: [],
    });

    const runRes = await serverHandle.executor.runNode(project.id, canvas.id, 'img-node');
    assert.equal(runRes.job.status, 'completed');
    const updated = await serverHandle.store.getCanvas(project.id, canvas.id);
    const outNode = updated.nodes.find((n) => n.id === 'img-node');
    assert.equal(outNode?.data.status, 'completed');
    assert.ok((outNode?.data.outputAssets?.length ?? 0) >= 1);
    assert.equal(outNode?.data.takeHistory?.[0]?.modelId, 'local-agent-image/codex');
  });

  it('exposes installed codex/agy/gemini image models in catalog, MCP, settings, and bindings', async (t) => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-img-catalog-'));
    setLocalAgentImageBinaryResolverForTests((agentId) =>
      agentId === 'codex' || agentId === 'agy' || agentId === 'gemini' ? `/fake/bin/${agentId}` : null,
    );
    const serverHandle = await createServer({
      projectsDir: path.join(tmp, 'projects'),
      configPath: path.join(tmp, 'config.json'),
      templatesPath: path.join(tmp, 'templates.json'),
      enableWatcher: false,
      writeRuntimeState: false,
    });
    const { url } = await serverHandle.listen(0, '127.0.0.1');
    t.after(async () => {
      setLocalAgentImageBinaryResolverForTests(null);
      await serverHandle.close();
      await rm(tmp, { recursive: true, force: true });
    });

    await serverHandle.providers.updateUserSettings({ defaultAgent: { agentId: 'agy' } });

    const allImageModels = await serverHandle.providers.listModels({ modality: 'image' });
    const localImgs = allImageModels.filter((m) => m.providerId === LOCAL_CODING_AGENT_PROVIDER_ID);
    assert.deepEqual(
      localImgs.map((m) => m.id),
      ['local-agent-image/agy', 'local-agent-image/codex', 'local-agent-image/gemini'],
    );
    assert.ok(localImgs.every((m) => m.available === true && m.modality === 'image' && m.priceUsd === 0));

    const choices = defaultModelChoices(allImageModels);
    assert.ok(choices.image.some((m) => m.id === 'local-agent-image/agy' && m.available === true));

    const mcpDeps = { projectStore: serverHandle.store, providers: serverHandle.providers, executor: serverHandle.executor };
    for (const q of ['antigravity', 'codex', 'gemini']) {
      const mcpRes = await callOpenTvMcpTool('opentv_list_models', { modality: 'image', query: q }, mcpDeps);
      const models = (mcpRes.structuredContent?.models ?? []) as Array<{ id: string; available: boolean }>;
      assert.ok(models.some((m) => m.available && m.id.startsWith('local-agent-image/')), `expected ${q} match`);
    }

    const byProvider = await callOpenTvMcpTool(
      'opentv_list_models',
      { providerId: LOCAL_CODING_AGENT_PROVIDER_ID, modality: 'image' },
      mcpDeps,
    );
    assert.deepEqual(
      ((byProvider.structuredContent?.models ?? []) as Array<{ id: string }>).map((m) => m.id),
      ['local-agent-image/agy', 'local-agent-image/codex', 'local-agent-image/gemini'],
    );

    // Save default image model via PATCH /api/settings
    const patchRes = await fetch(`${url}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultModels: { image: 'local-agent-image/agy' } }),
    });
    assert.equal(patchRes.status, 200);

    const rankedRes = await callOpenTvMcpTool('opentv_list_models', { modality: 'image' }, mcpDeps);
    const rankedModels = (rankedRes.structuredContent?.models ?? []) as Array<{ id: string; isUserDefault?: boolean }>;
    assert.equal(rankedModels[0]?.id, 'local-agent-image/agy');
    assert.equal(rankedModels[0]?.isUserDefault, true);

    // Verify selectMediaModel honors explicit local-agent-image/* preference even when signed into OpenDesign
    const odImage = {
      id: 'opendesign:nano-banana-3',
      name: 'Nano Banana 3',
      displayName: 'Nano Banana 3',
      providerId: 'opendesign-account',
      providerKind: 'opendesign-account' as const,
      modality: 'image' as const,
      categories: ['TEXT-TO-IMAGE'],
      supportedModes: ['text-to-image'],
      costTier: 'standard' as const,
      available: true,
    };
    const picked = selectMediaModel(
      [odImage, ...localImgs],
      [{ id: 'opendesign-account', kind: 'opendesign-account', enabled: true, hasApiKey: false }],
      true,
      'image',
      'local-agent-image/agy',
      'text-to-image',
    );
    assert.equal(picked?.id, 'local-agent-image/agy');

    // Verify omitted-model image nodes bind to saved default local-agent-image/agy without blockedNodes
    const omittedBinding = await serverHandle.providers.resolveNodeModelBinding({ nodeType: 'image', mode: 'text-to-image' });
    assert.deepEqual(omittedBinding, {
      model: 'local-agent-image/agy',
      providerId: LOCAL_CODING_AGENT_PROVIDER_ID,
    });

    // Verify alias normalization
    assert.deepEqual(
      await serverHandle.providers.resolveNodeModelBinding({ nodeType: 'image', model: 'local-agent-image/antigravity' }),
      { model: 'local-agent-image/agy', providerId: LOCAL_CODING_AGENT_PROVIDER_ID },
    );
    assert.deepEqual(
      await serverHandle.providers.resolveNodeModelBinding({
        nodeType: 'image',
        providerId: LOCAL_CODING_AGENT_PROVIDER_ID,
        model: 'antigravity',
      }),
      { model: 'local-agent-image/agy', providerId: LOCAL_CODING_AGENT_PROVIDER_ID },
    );

    // Unfiltered opentv_list_models must rank local $0 models ahead of 70+ cloud catalog entries
    const cloudModels = Array.from({ length: 75 }, (_, i) => ({
      ...odImage,
      id: `opendesign:cloud-model-${i}`,
      name: `Cloud ${i}`,
      displayName: `Cloud ${i}`,
    }));
    const rankedWithCloud = rankAgentModels([...cloudModels, ...localImgs], { image: 'local-agent-image/agy' });
    assert.equal(rankedWithCloud[0]?.id, 'local-agent-image/agy');
    assert.equal(rankedWithCloud[0]?.isUserDefault, true);
    assert.deepEqual(
      rankedWithCloud.slice(0, 3).map((m) => m.id),
      ['local-agent-image/agy', 'local-agent-image/codex', 'local-agent-image/gemini'],
    );
    const unfilteredMcp = await callOpenTvMcpTool('opentv_list_models', {}, mcpDeps);
    const unfilteredIds = ((unfilteredMcp.structuredContent?.models ?? []) as Array<{ id: string }>).map((m) => m.id);
    assert.ok(unfilteredIds.includes('local-agent-image/agy'));
    assert.ok(unfilteredIds.includes('local-agent-image/codex'));
    assert.ok(unfilteredIds.includes('local-agent-image/gemini'));

    // Specialized image modes must not misbind local-agent-image default
    const upscaleBinding = await serverHandle.providers.resolveNodeModelBinding({ nodeType: 'image', mode: 'upscale' });
    assert.notEqual(upscaleBinding.providerId, LOCAL_CODING_AGENT_PROVIDER_ID);

    const { project } = await serverHandle.store.createProject({ name: 'Default Local Agent Image' });
    const batchRes = await callOpenTvMcpTool(
      'opentv_batch_build_workflow',
      {
        projectId: project.id,
        nodes: [
          { type: 'image', label: 'Omitted' },
          { type: 'image', label: 'Alias', model: 'local-agent-image/antigravity' },
        ],
      },
      mcpDeps,
    );
    const batch = (batchRes.structuredContent ?? {}) as {
      addedNodes?: Array<{ data: { model?: string; providerId?: string } }>;
      blockedNodes?: unknown[];
    };
    assert.equal(batch.blockedNodes, undefined);
    assert.deepEqual(
      (batch.addedNodes ?? []).map((n) => ({ model: n.data.model, providerId: n.data.providerId })),
      [
        { model: 'local-agent-image/agy', providerId: LOCAL_CODING_AGENT_PROVIDER_ID },
        { model: 'local-agent-image/agy', providerId: LOCAL_CODING_AGENT_PROVIDER_ID },
      ],
    );
  });
});
