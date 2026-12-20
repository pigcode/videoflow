import { afterEach, describe, it, expect } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { VideoFlowDb } from '../src/main/db';
import { StudioStore } from '../src/main/studio/store';
import { LocalMcpServer } from '../src/main/mcp/server';
import { MemorySecretStore } from '../src/main/secrets';
import { DirectorRuntime, type AgentClientLike } from '../src/main/director/runtime';
import {
  guardRewrite,
  historyPrompt,
  lineParts,
  draftsIn,
  addDraft,
  writingPrompt,
  scriptText,
} from '../src/main/director/writing';
import { prepareStage } from '../src/main/director/flow';
import {
  activeIntent,
  firstMaster,
  targetShot,
  sameRoute,
  defaultRoute,
  threadRoute,
} from '../src/shared/director-choice';
import { loadStage3DScene } from '../src/main/stage3d/service';

const source = '（陆晴向左推表）陆晴：「三点，一千元。」\n（许冬签字，接表放入文件夹）许冬：「下雨也去？」';
const rewrite = '陆晴：「三点见。一千元，一分不少。」\n许冬：「那下雨呢？」';
const keep = { instruction: '对白再简练一点', facts: ['一千元', '三点'], lock: 'actions' as const };
const callbacks: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of callbacks.splice(0).reverse()) await close();
});

async function studio() {
  const root = mkdtempSync(join(tmpdir(), 'vf-write-'));
  callbacks.push(() => rmSync(root, { recursive: true, force: true }));
  const db = new VideoFlowDb(':memory:');
  callbacks.push(() => db.close());
  const store = new StudioStore(db);
  store.setDefaultSeriesRoot(join(root, 'series'));
  const series = await store.createSeries({ name: '雨天' });
  const s = series.series.id,
    e = (await store.createEpisode(s, '车站')).episode.id;
  await store.mutateCanvas(s, e, (await store.getCanvas(s, e)).revision, [
    {
      type: 'addNode',
      node: {
        kind: 'Script',
        id: 'origin',
        title: '雨',
        position: { x: 40, y: 46 },
        textContent: source,
        prompt: source,
      },
    },
  ]);
  const server = new LocalMcpServer();
  callbacks.push(() => server.stop());
  await server.start();
  const requests: Parameters<AgentClientLike['send']>[1][] = [];
  const launches: Parameters<AgentClientLike['createSession']>[1][] = [];
  const outcome = { text: rewrite };
  let resume = () => {};
  const sent = { block: false, started: () => {} };
  const client: AgentClientLike = {
    listAdapters: async () => [],
    listModels: async () => [{ id: 'listed-model', displayName: '目录中的模型' }],
    detect: async () => ({ available: true }) as never,
    createSession: async (_, input) => {
      launches.push(input);
      return { sessionId: 'local' } as never;
    },
    send: async (_, input) => {
      requests.push(input);
      if (sent.block) {
        sent.started();
        await new Promise<void>((resolve) => {
          resume = resolve;
        });
      }
      return { stopReason: 'end_turn', nativeSessionId: 'session-a', finalText: outcome.text } as never;
    },
    dispose: async () => {},
    interrupt: async () => resume(),
    resolveInteraction: async () => true,
  };
  const skillsDir = join(root, 'skills');
  mkdirSync(skillsDir);
  const director = new DirectorRuntime({
    agentClient: client,
    store,
    db,
    skillsDir,
    mcpServer: server,
    secrets: new MemorySecretStore(),
  });
  for (const id of ['one', 'two', 'off'])
    db.upsertAgentInstance({
      instanceId: id,
      adapterId: 'claude',
      label: id,
      enabled: id !== 'off',
      isDefault: id === 'one',
      secretRef: null,
      config: { defaultModelId: id + '-model', defaultEffort: 'high' },
      updatedAt: Date.now(),
    });
  const thread = director.createThread({ episodeId: e, seriesId: s });
  const threadId = thread.threadId;
  const run = (text: string) => director.startRun({ threadId, prompt: text });
  const write = () =>
    director.startRun({ threadId, prompt: keep.instruction, writing: { ...keep, nodeId: 'origin' } });
  return {
    s,
    e,
    root,
    store,
    db,
    requests,
    launches,
    thread,
    director,
    threadId,
    write,
    outcome,
    run,
    sent,
    release: () => resume(),
  };
}

describe('导演对话与编剧', () => {
  it('短剧自动竖屏，手动优先，不改变没有画幅指示的普通创意', () => {
    expect(firstMaster('写短剧')).toEqual({ width: 1080, height: 1920 });
    expect(firstMaster('做 16:9 的短剧')).toEqual({ width: 1920, height: 1080 });
    expect(firstMaster('拍横屏短剧', '1:1')).toEqual({ width: 1080, height: 1080 });
    expect(firstMaster('拍一段')).toBeNull();
  });
  it('智能模式优先识别创作、排演和定帧，对咨询与否定句保持对话', () => {
    for (const q of ['帮我打磨这段剧本', '帮我写一个短剧', '/编剧 雨天的车站', '把台词改得更口语'])
      expect(activeIntent(q), q).toBe('script');
    for (const q of ['按这段排演 16 秒', '把这稿转成白模', '/排演'])
      expect(activeIntent(q), q).toBe('rehearse');
    for (const q of ['准备真人定帧', '做 S03 真人关键帧', '/定帧']) expect(activeIntent(q), q).toBe('stills');
    for (const q of ['怎么生成真人定帧？', '别生成真人定帧', '如何打磨剧本？', '给点建议'])
      expect(activeIntent(q), q).toBe('chat');
    expect(activeIntent('继续按要求改', 'script')).toBe('script');
    expect(activeIntent('排演这版剧本', 'script')).toBe('rehearse');
    expect(activeIntent('先打磨剧本，之后准备真人定帧')).toBe('script');
    expect(activeIntent('先别打磨剧本')).toBe('chat');
    expect(activeIntent('请问怎么把剧本转成白模？')).toBe('chat');
    expect(activeIntent('不要出图，只帮我精简对白')).toBe('script');
    expect(activeIntent('给我把这版剧本排成 3D 白模')).toBe('rehearse');
    expect(targetShot('S3 的真人定帧')).toBe('S03');
    expect(targetShot('第 2 个镜头')).toBe('S02');
  });
  it('说话人、动作和逐字事实能各自锁定，拒绝丢句、倒序和缺词', () => {
    expect(lineParts(source).map((r) => r[1])).toEqual(['陆晴', '许冬']);
    expect(guardRewrite(source, rewrite, keep)).toBe(
      '（陆晴向左推表）陆晴：「三点见。一千元，一分不少。」\n（许冬签字，接表放入文件夹）许冬：「那下雨呢？」',
    );
    const next = '（两人对视）' + rewrite;
    expect(guardRewrite(source, next, { ...keep, lock: 'dialogue' })).toBe(
      '（两人对视）陆晴：「三点，一千元。」\n许冬：「下雨也去？」',
    );
    for (const change of [
      rewrite.split('\n')[1],
      rewrite.split('\n').reverse().join('\n'),
      rewrite.replace('一千元', '十块'),
    ])
      expect(() => guardRewrite(source, change, keep)).toThrow();
    expect(writingPrompt(source, keep.instruction, [], keep)).toContain('一千元');
    expect(historyPrompt([], '现在', 20)).toBe('现在');
  });
  it('真实主进程把回复存为新稿，源稿不被覆盖，能在同画布排演一次', async () => {
    const { s, e, store, db, requests, launches, director, threadId, write } = await studio();
    db.setSetting('colab.mcpEnabled', true);
    const result = await write();
    expect(result.status, result.error).toBe('completed');
    expect(launches[0]).toMatchObject({
      compiledMcp: [],
      resumeNativeSessionId: null,
      policy: { modelId: 'one-model', effort: 'high', planMode: true },
    });
    expect(requests[0].prompt).toContain('下雨也去');
    expect(requests[0].prompt).not.toContain('studio_edit_storyboard');
    const after = await store.getCanvas(s, e);
    const versions = await draftsIn(store, s, e, after);
    expect(versions).toHaveLength(1);
    const revised = versions[0];
    expect(revised).toMatchObject({ id: result.draftId, parent: 'origin', agent: 'one', model: 'one-model' });
    expect(scriptText(after.nodes.find((n) => n.id === 'origin'))).toBe(source);
    expect(revised.body).toContain('（陆晴向左推表）');
    expect(director.listThreads(s, e).find((t) => t.threadId === threadId)?.nativeSessionId).toBeNull();
    const opts = { seriesId: s, episodeId: e, canvasId: 'main', nodeId: revised.id };
    const take = await prepareStage(store, opts);
    const scene = await loadStage3DScene(join(store.requireSeriesRoot(s), 'episodes', e), take.sceneId);
    expect(scene.performance?.script).toBe(revised.body);
    expect(scene.actors.filter((x) => x.kind === 'character').map((x) => x.name)).toEqual(['陆晴', '许冬']);
    expect(
      (await store.getCanvas(s, e)).edges.some(
        (x) => x.fromNodeId === revised.id && x.toNodeId === take.nodeId,
      ),
    ).toBe(true);
    const origin = after.nodes.find((n) => n.id === 'origin')!;
    await expect(addDraft(store, s, e, 'main', origin, source, 'one', 'm', '原文')).rejects.toThrow('实质');
    const stored = join(store.requireSeriesRoot(s), 'episodes', e, 'screenplays', revised.id + '.json');
    expect(existsSync(stored) && JSON.parse(readFileSync(stored, 'utf8')).id).toEqual(revised.id);
  });
  it('锁定词丢失时保留回复，拒绝发布损坏的版本', async () => {
    const { s, e, store, db, threadId, write, outcome, director } = await studio();
    outcome.text = rewrite.replace('一千元', '几十');
    const response = await write();
    expect(response.status).toBe('failed');
    expect(response.error).toContain('一千元');
    expect(db.listDirectorEvents(threadId, 0, 2, 'dialog').at(-1)?.payload).toMatchObject({
      text: outcome.text,
    });
    expect((await store.getCanvas(s, e)).nodes.filter((n) => n.kind === 'Script')).toHaveLength(1);
    const reply = db.listDirectorEvents(threadId, 0, 2, 'dialog').at(-1)!;
    await expect(director.correctDraft(threadId, reply.seq, 'main', outcome.text)).rejects.toThrow('一千元');
    await expect(director.correctDraft(threadId, reply.seq, 'other', rewrite)).rejects.toThrow('原画布');
    const version = await director.correctDraft(threadId, reply.seq, 'main', rewrite);
    expect(version.body).toContain('（陆晴向左推表）');
    expect(version.body).toContain('一千元');
    expect(version.agent).toContain('人工校订');
    expect(db.listDirectorEvents(threadId, 0, 2, 'dialog').at(-1)?.payload).toMatchObject({
      draftId: version.id,
    });
  });
  it('换执行器与模型后仅传最近可见对话，空白接续不会泄漏旧上下文', async () => {
    const { db, director, thread, threadId, run, outcome, launches, requests } = await studio();
    expect(sameRoute(defaultRoute(db.getAgentInstance('one')!), threadRoute(thread))).toBe(true);
    expect(() => director.switchRoute(threadId, { instanceId: 'off' })).toThrow();
    outcome.text = '暗号是银杏叶';
    expect((await run('请起一个暗号')).status).toBe('completed');
    expect(db.getThread(threadId)?.nativeSessionId).toBe('session-a');
    const revision = director.switchRoute(threadId, {
      instanceId: 'two',
      modelId: 'custom',
      effort: 'low',
      handoff: true,
    });
    expect(revision.nativeSessionId).toBeNull();
    outcome.text = '好';
    await run('继续');
    expect(requests[1].prompt).toContain('暗号是银杏叶');
    expect(launches[1].policy).toMatchObject({ modelId: 'custom', effort: 'low' });
    expect(launches[1].resumeNativeSessionId).toBeNull();
    director.switchRoute(threadId, { instanceId: 'two', modelId: 'another', handoff: false });
    await run('重新开始');
    expect(requests[2].prompt).not.toContain('银杏叶');
    director.switchRoute(threadId, { instanceId: 'one', handoff: true });
    await run('下一步');
    expect(requests[3].prompt).not.toContain('银杏叶');
  });
  it('模型选择器被动打开只读缓存，显式刷新后按实例隔离', async () => {
    const { director, db } = await studio();
    const instance = db.getAgentInstance('one')!;
    expect(await director.models(instance)).toEqual([]);
    const listed = await director.models(instance, false);
    expect(listed[0].id).toEqual('listed-model');
    expect(await director.models(instance)).toEqual(listed);
    expect(await director.models(db.getAgentInstance('two')!)).toEqual([]);
  });
  it('只有显式选用时才向编剧附带项目设定摘录', async () => {
    const { director, store, s, requests, threadId } = await studio();
    await store.writeBible(s, '视觉参考是一把竹伞');
    const params = { threadId, prompt: '第一幕', writing: { instruction: '接着写' } };
    await director.startRun(params);
    expect(requests[0].prompt).not.toContain('竹伞');
    await director.startRun({ ...params, writing: { ...params.writing, useBible: true } });
    expect(requests[1].prompt).toContain('一把竹伞');
  });
  it('明确要求根据刚才的讨论创作时带入可见消息，尊重不接续选择', async () => {
    const { director, requests, threadId, outcome, run } = await studio();
    outcome.text = '渡口大雾，摆渡人收起竹篙。';
    await run('提议戏剧性的开场');
    outcome.text = rewrite;
    const params = {
      threadId,
      prompt: '按刚才的建议写成剧本',
      writing: { instruction: '按刚才的建议写成剧本' },
    };
    expect((await director.startRun(params)).status).toBe('completed');
    expect(requests[1].prompt).toContain('渡口大雾');
    director.switchRoute(threadId, { instanceId: 'two', handoff: false });
    await director.startRun(params);
    expect(requests[2].prompt).not.toContain('渡口大雾');
    expect(activeIntent(params.prompt)).toBe('script');
  });
  it('回合仍在进行时拒绝切换，不能把一轮拆给不同服务', async () => {
    const { director, threadId, run, sent, release } = await studio();
    sent.block = true;
    const started = new Promise<void>((r) => {
      sent.started = r;
    });
    const result = run('生成草案');
    await started;
    try {
      expect(() => director.switchRoute(threadId, { instanceId: 'two' })).toThrow('本轮');
    } finally {
      release();
    }
    expect((await result).status).toBe('completed');
  });
});
