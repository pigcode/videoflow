import { request as httpRequest } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { VideoFlowDb } from '../src/main/db';
import { DirectorRuntime, type AgentClientLike } from '../src/main/director/runtime';
import { LocalMcpServer, MAX_MCP_TOOLS, MAX_MCP_TOOLS_BYTES } from '../src/main/mcp/server';
import { registerStudioTools } from '../src/main/mcp/studio-tools';
import { OrderManager } from '../src/main/orders/manager';
import { ProviderRegistry } from '../src/main/providers/registry';
import { MemorySecretStore } from '../src/main/secrets';
import { stageView } from '../src/shared/staging';
import { loadStage3DScene } from '../src/main/stage3d/service';
import { StudioStore } from '../src/main/studio/store';

const tempDirs: string[] = [];
const servers: LocalMcpServer[] = [];
const openDbs: VideoFlowDb[] = [];
const managers: OrderManager[] = [];

function postMcp(port: number, token: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const text = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: `/mcp/${token}`,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(text, 'utf8')),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode ?? 0, json: raw ? JSON.parse(raw) : {} });
        });
      },
    );
    req.on('error', reject);
    req.write(text);
    req.end();
  });
}

afterEach(async () => {
  while (managers.length > 0) managers.pop()!.shutdown();
  while (servers.length > 0) await servers.pop()!.stop();
  while (openDbs.length > 0) openDbs.pop()!.close();
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('10 Studio MCP tools & DirectorRuntime', () => {
  it('registers exactly 10 tools within 8192 bytes and enforces TurnGuard scope, revoked tokens, and budget', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vf-mcp-dir-'));
    tempDirs.push(root);
    const db = new VideoFlowDb(join(root, 'db.sqlite'));
    openDbs.push(db);
    const store = new StudioStore(db);
    store.setDefaultSeriesRoot(join(root, 'series'));
    const secrets = new MemorySecretStore();
    const providers = new ProviderRegistry(db, secrets);
    const orders = new OrderManager(db, store, providers);
    managers.push(orders);
    const server = new LocalMcpServer();
    servers.push(server);

    const s1 = await store.createSeries({ name: '剧集1' });
    const ep1 = await store.createEpisode(s1.series.id, 'EP01');
    const ep2 = await store.createEpisode(s1.series.id, 'EP02');

    registerStudioTools(server, {
      db,
      store,
      providers,
      orders,
      getFfmpegStatus: async () => ({
        source: 'missing',
        ffmpegPath: null,
        ffprobePath: null,
        version: null,
        hasLibass: false,
        preferredEncoder: null,
        encoders: [],
        managedAvailable: false,
      }),
      getAdaptersCount: async () => 7,
      getSubtitleRenderer: () => undefined,
      requestSpendApproval: async () => ({ approved: false, reason: 'budget denied' }),
      getTurnSpend: () => ({ cu: 10, usd: 5 }),
      addTurnSpend: () => {},
    });

    const status = server.getStatus();
    expect(status.toolCount).toBe(MAX_MCP_TOOLS);
    expect(status.toolCount).toBe(10);
    expect(status.toolsSchemaBytes).toBeLessThanOrEqual(MAX_MCP_TOOLS_BYTES);

    const { port } = await server.start();
    const { token } = server.registerRun({
      seriesId: s1.series.id,
      episodeId: ep1.episode.id,
      canvasId: 'main',
      selectedNodeIds: [],
      autoApproveSpend: false,
      maxCuPerTurn: 1,
      maxUsdPerTurn: 0.5,
    });

    // Verify all 10 expected tool names
    const listResp = await postMcp(port, token, {
      jsonrpc: '2.0',
      id: 0,
      method: 'tools/list',
    });
    const toolNames = (
      (listResp.json.result as { tools: Array<{ name: string }> }).tools
    )
      .map((t) => t.name)
      .sort();
    expect(toolNames).toEqual([
      'studio_doctor',
      'studio_edit_storyboard',
      'studio_export',
      'studio_get_context',
      'studio_get_node',
      'studio_import_asset',
      'studio_job_status',
      'studio_list_models',
      'studio_mutate_entity',
      'studio_run',
    ]);

    // Cross-episode rejection
    const crossEp = await postMcp(port, token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'studio_get_context', arguments: { episodeId: ep2.episode.id } },
    });
    const crossRes = crossEp.json.result as { isError: boolean; content: Array<{ text: string }> };
    expect(crossRes.isError).toBe(true);
    expect(crossRes.content[0].text).toContain('TurnGuard');

    // Cross-series rejection
    const crossSeries = await postMcp(port, token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'studio_get_context', arguments: { seriesId: 'other-series' } },
    });
    const crossSeriesRes = crossSeries.json.result as { isError: boolean; content: Array<{ text: string }> };
    expect(crossSeriesRes.isError).toBe(true);

    // Budget denial on studio_run (spend already 10 CU > maxCuPerTurn 1)
    const addRes = await postMcp(port, token, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'studio_edit_storyboard',
        arguments: {
          expectedRevision: ep1.canvas.revision,
          ops: [{ type: 'addNode', node: { kind: 'Video', title: '镜1', prompt: 'hello' } }],
        },
      },
    });
    const addResult = addRes.json.result as { isError: boolean; content: Array<{ text: string }> };
    expect(addResult.isError).toBe(false);
    const updatedCanvas = await store.getCanvas(s1.series.id, ep1.episode.id);
    const nodeId = updatedCanvas.nodes[0].id;

    const overBudget = await postMcp(port, token, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'studio_run',
        arguments: { nodeIds: [nodeId] },
      },
    });
    const obRes = overBudget.json.result as { isError: boolean; content: Array<{ text: string }> };
    expect(obRes.isError).toBe(true);
    expect(obRes.content[0].text).toMatch(/budget|审批|拒绝|预算|上限/i);

    // Revoked token -> 401
    server.revokeRun(token);
    const revoked = await postMcp(port, token, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'studio_doctor', arguments: {} },
    });
    expect(revoked.status).toBe(401);
  });

  it('handles sessionNotFound handoff retry and keeps remote VideoOrder untouched on director interrupt', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vf-director-'));
    tempDirs.push(root);
    const db = new VideoFlowDb(join(root, 'db.sqlite'));
    openDbs.push(db);
    const store = new StudioStore(db);
    store.setDefaultSeriesRoot(join(root, 'series'));
    const secrets = new MemorySecretStore();
    const server = new LocalMcpServer();
    servers.push(server);
    await server.start();

    const s = await store.createSeries({ name: '导演测试' });
    const ep = await store.createEpisode(s.series.id, 'EP01');

    // Insert an active remote VideoOrder to verify interrupt does NOT touch it
    db.insertOrder({
      orderId: 'ord-keep-alive',
      seriesId: s.series.id,
      episodeId: ep.episode.id,
      nodeId: 'n1',
      providerId: 'comfy-1',
      endpointId: 'ep-1',
      modelId: 'minimax_h3_ref2va',
      remoteTaskId: 'pid-alive',
      inputFingerprint: 'fp-1',
      status: 'Polling',
      steps: 4,
      seed: 1,
      estimatedCu: 0.66,
      estimatedUsd: 0,
      actualUsd: null,
      errorMessage: null,
      payload: {},
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    let sendAttempts = 0;
    let interrupted = false;
    let blockNextSend = false;
    let releaseBlockedSend: (() => void) | null = null;
    let notifySendStarted: (() => void) | null = null;
    const promptsReceived: string[] = [];

    const mockClient: AgentClientLike = {
      listAdapters: async () => [
        { id: 'claude', displayName: 'Claude', protocol: 'cli', supportsMcp: true, supportsModelList: true } as never,
      ],
      detect: async () => ({ available: true, version: 'mock' } as never),
      listModels: async () => [],
      createSession: async (_adapterId, _input) => ({
        sessionId: `sess-${sendAttempts + 1}`,
        adapterId: 'claude',
        createdAt: Date.now(),
      } as never),
      send: async (_sessionId, input, onEvent) => {
        sendAttempts += 1;
        promptsReceived.push(input.prompt);
        if (blockNextSend) {
          notifySendStarted?.();
          await new Promise<void>((resolve) => {
            releaseBlockedSend = resolve;
          });
          return { stopReason: 'cancelled', finalText: '' } as never;
        }
        if (sendAttempts === 1) {
          throw Object.assign(new Error('session not found: expired'), { sessionNotFound: true });
        }
        onEvent({
          type: 'message-assistant',
          text: '已通过交接恢复',
        } as never);
        return { stopReason: 'end_turn', finalText: '已通过交接恢复' } as never;
      },
      interrupt: async () => {
        interrupted = true;
        releaseBlockedSend?.();
      },
      dispose: async () => {},
      resolveInteraction: async () => true,
    };

    mkdirSync(join(root, 'skills', 'test-shot'), { recursive: true });
    writeFileSync(join(root, 'skills', 'test-shot', 'SKILL.md'), '# 演示镜头\n标记：保持镜头方向');
    const runtime = new DirectorRuntime({
      db,
      store,
      secrets,
      mcpServer: server,
      agentClient: mockClient,
      skillsDir: join(root, 'skills'),
    });

    db.upsertAgentInstance({
      instanceId: 'inst-mock',
      adapterId: 'claude',
      label: 'Mock Claude',
      enabled: true,
      isDefault: true,
      config: {},
      secretRef: null,
      updatedAt: Date.now(),
    });

    const thread = runtime.createThread({
      seriesId: s.series.id,
      episodeId: ep.episode.id,
      title: '测试线程',
      instanceId: 'inst-mock',
    });
    db.insertRun({runId:'previous',threadId:thread.threadId,status:'completed',
      promptText:'拆分',startedAt:1,finishedAt:2,turnBinding:{},usage:null,errorMessage:null});
    for (let i=0; i<696; i++) {
      db.appendDirectorEvent({threadId:thread.threadId,runId:'previous',kind:'delta',payload:{delta:'x'}});
    }
    db.appendDirectorEvent({threadId:thread.threadId,runId:'previous',kind:'assistant-message',payload:{text:'纸船已过石桥'}});
    expect(db.listDirectorEvents(thread.threadId,0,500,'panel').at(-1)?.payload).toEqual({text:'纸船已过石桥'});
    // Pre-populate stale native sessionId to trigger sessionNotFound handoff
    db.upsertThread({ ...thread, nativeSessionId: 'stale-native-sess' });

    const runRes = await runtime.startRun({
      threadId: thread.threadId,
      prompt: '/test-shot 继续拆镜',
      autoApproveSpend: false,
      maxCuPerTurn: 5,
      maxUsdPerTurn: 1,
    });
    expect(runRes.status).toBe('completed');
    expect(sendAttempts).toBe(2);
    expect(promptsReceived[0]).toContain('保持镜头方向');
    expect(promptsReceived[1]).toContain('自动会话交接摘要');
    expect(promptsReceived[1]).toContain('纸船已过石桥');

    // Verify active cancel separation: interrupting running director turn leaves remote VideoOrder untouched
    blockNextSend = true;
    const sendStarted = new Promise<void>((resolve) => {
      notifySendStarted = resolve;
    });
    const runPromise = runtime.startRun({
      threadId: thread.threadId,
      prompt: '长时间生成指令',
      autoApproveSpend: false,
      maxCuPerTurn: 5,
      maxUsdPerTurn: 1,
    });
    await sendStarted;
    expect(await runtime.interruptRun(thread.threadId)).toBe(true);
    const interruptedRes = await runPromise;
    expect(interrupted).toBe(true);
    expect(interruptedRes.status).toBe('interrupted');
    expect(db.getOrder('ord-keep-alive')?.status).toBe('Polling');

    db.upsertAgentInstance({ ...db.getAgentInstance('inst-mock')!, secretRef: 'locked' });
    secrets.get = () => { throw new Error('凭据不可用'); };
    const failed = await runtime.startRun({threadId: thread.threadId, prompt:'启动错误'});
    expect(failed.status).toBe('failed');
    expect(server.getStatus().activeRunCount).toBe(0);
    expect(db.hasRunningDirectorRunForEpisode(s.series.id, ep.episode.id)).toBe(false);
  });
});

it('导演仅能看到绑定画布，所有模态的订单按实际入队预估先校验美元上限', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vf-turn-cost-'));
  tempDirs.push(root);
  const db = new VideoFlowDb(join(root, 'db.sqlite'));
  openDbs.push(db);
  const store = new StudioStore(db);
  store.setDefaultSeriesRoot(join(root, 'series'));
  const providers = new ProviderRegistry(db, new MemorySecretStore());
  const orders = new OrderManager(db, store, providers);
  managers.push(orders);
  const server = new LocalMcpServer();
  servers.push(server);
  const {
    series: { id: seriesId },
  } = await store.createSeries({ name: '分镜' });
  const {
    episode: { id: episodeId },
    canvas: main,
  } = await store.createEpisode(seriesId, 'EP01');
  const { canvas: sub } = await store.createCanvas(seriesId, episodeId, '草稿');
  for (const canvas of [main, sub]) {
    await store.mutateCanvas(
      seriesId,
      episodeId,
      canvas.revision,
      [
        { type: 'addNode', node: { kind: 'Image', title: '参考图', id: 'img', prompt: canvas.id } },
        { type: 'addNode', node: { kind: 'Audio', title: '声线', id: 'audio', prompt: canvas.id } },
      ],
      canvas.id,
    );
  }
  db.upsertProvider({
    providerId: 'local',
    kind: 'openai_compat',
    label: '模拟提供方',
    enabled: true,
    config: { baseUrl: 'http://127.0.0.1:1' },
    secretRef: null,
    updatedAt: Date.now(),
  });
  let approvals = 0;
  let total = 0;
  let onApproval = async () => ({ approved: false });
  const imageOffers:unknown[]=[];
  db.upsertAgentInstance({instanceId:'native-camera',adapterId:'codex',label:'画师',enabled:true,isDefault:false,
    secretRef:null,config:{defaultModelId:'example'},updatedAt:Date.now()});
  registerStudioTools(server, {
    db,
    store,
    providers,
    orders,
    getFfmpegStatus: async () => {
      throw new Error('unused');
    },
    getAdaptersCount: async () => 7,
    getSubtitleRenderer: () => undefined,
    offerImage:(_binding,data)=>imageOffers.push(data),
    requestSpendApproval: async () => {
      approvals++;
      return onApproval();
    },
    getTurnSpend: () => ({ cu: 0, usd: total }),
    addTurnSpend: (_key, _cu, usd) => {
      total += usd;
    },
  });
  const { port } = await server.start();
  const { token } = server.registerRun({
    seriesId,
    episodeId,
    canvasId: sub.id,
    selectedNodeIds: [],
    autoApproveSpend: false,
    maxCuPerTurn: 10,
    maxUsdPerTurn: 0.05,
  });
  const invoke = async (name: string, args: Record<string, unknown>) => {
    const res = await postMcp(port, token, {
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    return (res.json.result as { content: { text: string }[] }).content[0].text;
  };
  const original = await store.getCanvas(seriesId, episodeId, sub.id);
  const edit = (ops: unknown[]) => invoke('studio_edit_storyboard', { expectedRevision: original.revision, ops });
  expect(await edit([{ op:'addShot', title:'镜头' }])).toContain('addNode');
  expect(await edit([{ type:'addNode', node:{kind:'Video',title:'坏镜头',video:{mode:'cinema'}} }])).toContain('mode');
  expect((await store.getCanvas(seriesId,episodeId,sub.id)).revision).toBe(original.revision);
  expect(JSON.stringify(server.getDescriptors().find(t=>t.name==='studio_edit_storyboard'))).toContain('lengthFrames');
  expect(JSON.stringify(server.getDescriptors().find(t=>t.name==='studio_edit_storyboard'))).toContain('bridgeShots');
  expect(await edit([{ type:'bridgeShots', nodeId:'img', lengthFrames:24 }])).toContain('lengthFrames');
  expect(await edit([{ type:'bridgeShots', nodeId:'img' }, {type:'deleteNode',nodeId:'img'}])).toContain('单独');
  expect((await store.getCanvas(seriesId,episodeId,sub.id)).revision).toBe(original.revision);
  const imageRequest={nodeIds:['img'],providerId:'agent:native-camera'};
  expect(await invoke('studio_get_context',{})).toContain('agent:native-camera');
  expect(await invoke('studio_run',{...imageRequest,count:2})).toContain('逐张确认');
  expect(imageOffers).toHaveLength(0);
  expect(JSON.parse(await invoke('studio_run',imageRequest))).toMatchObject({status:'awaiting_user_confirmation',nodeId:'img'});
  expect(imageOffers).toEqual([{nodeId:'img',agent:'画师',route:{instanceId:'native-camera',modelId:'example'},sources:[]}]);
  expect(approvals).toBe(0);
  expect(db.listOrders()).toHaveLength(0);
  // Two gpt-image-1 calls at 0.04 each exceed 0.05, a single one requires approval.
  expect(await invoke('studio_run', { all: true, count: 2 })).toContain('预算');
  expect(approvals).toBe(0);
  expect(db.listOrders()).toHaveLength(0);
  expect(await invoke('studio_get_context', {})).toContain(
    (await store.getCanvas(seriesId, episodeId, sub.id)).revision,
  );
  expect(await invoke('studio_run', { nodeIds: ['img'] })).toContain('拒绝');
  expect(approvals).toBe(1);
  expect(total).toBe(0);
  db.insertOrder({
    orderId: 'other',
    seriesId,
    episodeId,
    nodeId: 'img',
    providerId: 'local',
    endpointId: null,
    modelId: 'img',
    remoteTaskId: null,
    inputFingerprint: 'other',
    status: 'Prepared',
    steps: null,
    seed: null,
    estimatedCu: 0,
    estimatedUsd: 0.35,
    actualUsd: null,
    errorMessage: null,
    payload: { canvasId: 'main' },
    createdAt: 1,
    updatedAt: 1,
  });
  expect(await invoke('studio_job_status', { orderId: 'other', action: 'cancel' })).toContain('TurnGuard');
  expect(db.getOrder('other')?.status).toBe('Prepared');

  // The director may prepare a room, use a captured view and propose beats.
  // Confirmation belongs to the scene supervisor, even in an auto-spend turn.
  const draft=await edit([{type:'dialogueStage',title:'谈话间',names:['经理','助理']}]);
  const after=await store.getCanvas(seriesId,episodeId,sub.id);
  const placeholder=after.nodes.find(n=>n.kind==='Stage3D');
  expect(draft).toContain('sceneId');
  expect(placeholder?.title).toBe('谈话间');
  const room=await loadStage3DScene(join(store.requireSeriesRoot(seriesId),'episodes',episodeId),placeholder!.stage3d!.sceneId);
  expect(room.cameras).toHaveLength(5);
  expect(room.actors.find(a=>a.id==='actor-b')?.name).toBe('助理');
  expect((await store.getCanvas(seriesId,episodeId,main.id)).nodes.some(n=>n.kind==='Stage3D')).toBe(false);
  const direction=await invoke('studio_get_node',{nodeId:placeholder!.id});
  expect(direction).toContain('actor-b');
  expect(direction).toContain('paper');
  const playOp={type:'directPerformance',stageNodeId:placeholder!.id,script:'经理签字，递给助理，助理收表入夹。'};
  expect(await invoke('studio_edit_storyboard',{expectedRevision:after.revision,ops:[playOp]})).toContain('performanceId');
  const show=await store.getCanvas(seriesId,episodeId,sub.id);
  const playNode=show.nodes.find(n=>n.kind==='Stage3D'&&n.id!==placeholder!.id)!;
  expect(playNode.stage3d?.sceneId).not.toBe(room.id);
  const play=await loadStage3DScene(join(store.requireSeriesRoot(seriesId),'episodes',episodeId),playNode.stage3d!.sceneId);
  expect(play.performance?.actions.map(a=>a.kind)).toEqual(expect.arrayContaining(['sign','receive','file']));
  expect((await loadStage3DScene(join(store.requireSeriesRoot(seriesId),'episodes',episodeId),room.id)).performance).toBeUndefined();
  expect(await invoke('studio_get_node',{nodeId:playNode.id})).toContain('receive');
  expect(await invoke('studio_edit_storyboard',{expectedRevision:show.revision,ops:[{...playOp,actions:[{actorId:'助理',kind:'gaze',start:0,duration:.5,targetId:'陌生人'}]}]})).toContain('找不到动作目标');
  expect((await store.getCanvas(seriesId,episodeId,sub.id)).revision).toBe(show.revision);
  const staged=await store.mutateCanvas(seriesId,episodeId,show.revision,[{
    type:'updateNode',nodeId:placeholder!.id,patch:{stage3d:{sceneId:room.id,snapshotId:'snap',snapshotPath:'view.png',view:stageView(room,720,1280)}}
  }],sub.id);
  const stageOp={type:'stageShot',stageNodeId:placeholder!.id,title:'经理递笔',prompt:'停顿后说话',
    beats:[{startSec:0,speakerId:'actor-a',looks:{'actor-a':'actor-b'},action:'伸手拿笔'}]};
  expect(await invoke('studio_edit_storyboard',{expectedRevision:staged.canvas.revision,ops:[stageOp]})).toContain('shotNodeId');
  const arranged=await store.getCanvas(seriesId,episodeId,sub.id);
  const shot=arranged.nodes.find(n=>n.kind==='Video')!;
  expect(shot.shotMeta?.blocking?.beats[0].action).toBe('伸手拿笔');
  expect(shot.title).toBe('经理递笔');
  expect(await invoke('studio_get_context',{})).toContain('actor-b');
  expect(await invoke('studio_get_node',{nodeId:shot.id})).toContain('未指定写实关键帧');
  expect(await invoke('studio_edit_storyboard',{expectedRevision:arranged.revision,ops:[{
    type:'updateNode',nodeId:shot.id,patch:{shotMeta:{blocking:null}}
  }]})).toContain('场记');
  expect(await invoke('studio_run',{nodeIds:[shot.id]})).toContain('关键帧审核');
  expect(approvals).toBe(1);
  const cleanup=await invoke('studio_edit_storyboard',{expectedRevision:arranged.revision,ops:[{type:'deleteNode',nodeId:shot.id}]});
  expect(cleanup).toContain('revision');

  // Hold the series lock across approval. A canceled turn must not start a new POST
  // while waiting for another editor to finish writing.
  let unlock!: () => void;
  let ready!: () => void;
  const held = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    ready = resolve;
  });
  onApproval = async () => {
    void store.withSeriesLock(seriesId, async () => {
      ready();
      await held;
    });
    return { approved: true };
  };
  const first = invoke('studio_run', { nodeIds: ['img'] });
  await waiting;
  expect(await invoke('studio_run', { nodeIds: ['img'] })).toContain('预算');
  server.revokeRun(token);
  unlock();
  expect(await first).toContain('TurnGuard');
  expect(db.listOrders({ canvasId: sub.id })).toHaveLength(0);
});

it('导演在子画布挂载镜头素材，短任务 wait 返回已保存结果且保留原订单号', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vf-shot-wait-'));
  tempDirs.push(root);
  const db = new VideoFlowDb(join(root, 'db.sqlite'));
  openDbs.push(db);
  const store = new StudioStore(db);
  store.setDefaultSeriesRoot(join(root, 'series'));
  const providers = new ProviderRegistry(db, new MemorySecretStore());
  const orders = new OrderManager(db, store, providers);
  managers.push(orders);
  const server = new LocalMcpServer();
  servers.push(server);
  const {
    series: { id: seriesId },
  } = await store.createSeries({ name: '导入素材' });
  const {
    episode: { id: episodeId },
  } = await store.createEpisode(seriesId, 'EP01');
  const { canvas } = await store.createCanvas(seriesId, episodeId, '版本二');
  await store.mutateCanvas(
    seriesId,
    episodeId,
    canvas.revision,
    [
      { type: 'addNode', node: { kind: 'Video', title: '镜头', id: 'shot', prompt: '清晨' } },
      { type: 'addNode', node: { kind: 'Image', title: '概念图', id: 'art', prompt: '雨' } },
    ],
    canvas.id,
  );
  db.upsertProvider({
    providerId: 'image-local',
    label: '测试',
    kind: 'openai_compat',
    enabled: true,
    secretRef: null,
    config: { baseUrl: 'http://127.0.0.1:1' },
    updatedAt: Date.now(),
  });
  providers.getProvider('openai_compat').submit = async () => {
    await new Promise((resolve) => setTimeout(resolve, 90));
    return {
      kind: 'immediate',
      outputs: [{ kind: 'image', mimeType: 'image/png', suggestedExt: '.png', data: Buffer.from('picture') }],
    };
  };
  registerStudioTools(server, {
    db,
    store,
    providers,
    orders,
    getFfmpegStatus: async () => {
      throw Error('unused');
    },
    getAdaptersCount: async () => 7,
    getSubtitleRenderer: () => undefined,
    requestSpendApproval: async () => ({ approved: true }),
    getTurnSpend: () => ({ cu: 0, usd: 0 }),
    addTurnSpend: () => {},
  });
  const { port } = await server.start();
  const { token } = server.registerRun({
    seriesId,
    episodeId,
    canvasId: canvas.id,
    selectedNodeIds: [],
    autoApproveSpend: true,
    maxCuPerTurn: 1,
    maxUsdPerTurn: 1,
  });
  const invoke = async (name: string, args: Record<string, unknown>) => {
    const { json } = await postMcp(port, token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    const output = json.result as { content: { text: string }[] };
    return output.content[0].text;
  };
  const run = JSON.parse(await invoke('studio_run', { nodeIds: ['art'], wait: true }));
  expect(run.jobs).toMatchObject([{ orderId: run.orderIds[0], status: 'Saved' }]);
  const image = join(root, 'photo.png');
  writeFileSync(image, 'image-data');
  const asset = JSON.parse(
    await invoke('studio_import_asset', { sourcePath: image, target: 'shot', nodeId: 'shot' }),
  );
  const updated = await store.getCanvas(seriesId, episodeId, canvas.id);
  expect(asset.assetPath).toMatch(/keyframes\/photo/);
  expect(updated.nodes[0].video?.refImages).toEqual([asset.assetPath]);
  expect((await store.getCanvas(seriesId, episodeId)).nodes).toHaveLength(0);
  expect(
    await invoke('studio_import_asset', {
      sourcePath: image,
      target: 'shot',
      nodeId: 'shot',
      canvasId: 'main',
    }),
  ).toContain('TurnGuard');
});
