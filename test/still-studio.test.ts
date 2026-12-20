import { afterEach, it, expect, describe } from 'vitest';
import { createServer } from 'node:http';
import {
  mkdtempSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  readdirSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { PerspectiveCamera } from 'three';
import { VideoFlowDb } from '../src/main/db';
import { StudioStore, sha256File } from '../src/main/studio/store';
import { MemorySecretStore } from '../src/main/secrets';
import { ProviderRegistry } from '../src/main/providers/registry';
import { deviations } from '../src/main/control/compare';
import { describe as describeShot } from '../src/main/control/describe';
import { releasePath } from '../src/main/control/library';
import { checkFrameImage, FrameService } from '../src/main/keyframes/service';
import { agentStill } from '../src/main/keyframes/agent';
import { type AgentClientLike } from '../src/main/director/runtime';
import { dialogueScene } from '../src/shared/staging';
import { directScript, meetingExample } from '../src/shared/acting/score';
import { tableAt } from '../src/shared/acting/step';
import { type ShotFiles, type TransferRecord } from '../src/shared/control/types';
import { lensAt, planShots } from '../src/shared/control/plan';
import { cameraFor, tracksFor, type ControlFrame } from '../src/shared/control/tracks';
import { frameRecipe, imageSize, includeContinuity, type StillRequest } from '../src/shared/keyframes';

const clean: Array<() => void> = [];
afterEach(() => {
  for (const fn of clean.splice(0).reverse()) fn();
});
const png = (label: string) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(label)]);
const fixture = {
  white: png('render'),
  outfit: png('clothing'),
  face: png('identity'),
  image: png('result'),
};
const inspect = () => ({ width: 864, height: 1536 });
function record() {
  const scene = dialogueScene('room', ['主管', '同事']);
  const score = (scene.performance = directScript(scene, meetingExample));
  const shots = planShots(scene, score, '9:16').map(
    (row) =>
      ({ ...row, still: 'stills/' + row.key + '.png', tracks: 'tracks/' + row.key + '.json' }) as ShotFiles,
  );
  const r = {
    source: scene,
    shots,
    count: shots.length,
    style: { direction: '木桌', cast: [] },
    path: 'episodes/ep/assets/controls/control-f',
    assets: [
      { path: 'library/face.png', kind: 'portrait', actorId: score.stationery!.writer },
      { path: 'library/outfit.png', kind: 'outfit', actorId: score.stationery!.writer },
    ],
    id: 'control-f',
    episodeId: 'ep',
    sceneId: scene.id,
    name: '谈话',
    width: 576,
    height: 1024,
    files: {},
  } as unknown as TransferRecord;
  return r;
}
function control(r: TransferRecord, shot: ShotFiles) {
  const source = r.source,
    score = source.performance!,
    cam = lensAt(source, score, shot.start, '9:16');
  const camera = new PerspectiveCamera();
  cameraFor(camera, cam, r.width, r.height);
  const frame = tracksFor(
    shot.start,
    shot.head,
    cam,
    camera,
    r.width,
    r.height,
    [],
    [],
    tableAt(source, score, shot.start / 24),
  );
  const coordinates = (n: number, visible = true) =>
    Array.from({ length: n }, () => [35, 368, visible ? 1 : 0]).flat();
  frame.people.push({
    id: score.stationery!.writer,
    contacts: [{ side: 'Right', action: 'pen' }],
    eyes: { target: score.stationery!.document },
    hand_left_keypoints_2d: coordinates(21),
    hand_right_keypoints_2d: coordinates(21),
    face_keypoints_2d: coordinates(68, false),
    pose_keypoints_2d: coordinates(18, false),
  } as unknown as ControlFrame['people'][number]);
  return frame;
}

async function sample() {
  const tmp = mkdtempSync(join(tmpdir(), 'vf-stills-'));
  clean.push(() => rmSync(tmp, { recursive: true, force: true }));
  const db = new VideoFlowDb(':memory:');
  clean.push(() => db.close());
  const store = new StudioStore(db);
  store.setDefaultSeriesRoot(join(tmp, 'series'));
  const s = (await store.createSeries({ name: '片场' })).series.id;
  const e = (await store.createEpisode(s, '第一集')).episode.id;
  const root = store.requireSeriesRoot(s);
  const write = (path: string, body: Buffer | string) => {
    const f = join(root, path);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, body);
    return f;
  };
  const r = record(),
    shot = r.shots[2];
  r.episodeId = e;
  r.path = releasePath(e, r.id);
  r.count = 1;
  r.shots = [shot];
  const frame = control(r, shot);
  const slots = Array(shot.head + 1).fill(null);
  slots[shot.head] = frame;
  for (const [name, b] of [
    [shot.tracks, JSON.stringify(slots)],
    [shot.still, fixture.white],
  ] as const)
    r.files[name] = await sha256File(write(r.path + '/' + name, b));
  for (const a of r.assets)
    a.sha256 = await sha256File(write(a.path, a.kind === 'outfit' ? fixture.outfit : fixture.face));
  write(r.path + '/control.json', JSON.stringify(r));
  write('library/performance/versions/' + r.id + '.json', JSON.stringify({ episodeId: e }));
  const providers = new ProviderRegistry(db, new MemorySecretStore());
  const service = new FrameService(store, db, providers, inspect, () => {});
  const scope = { seriesId: s, episodeId: e, canvasId: 'main', release: r.id, sceneId: r.sceneId };
  const request: StillRequest = {
    ...scope,
    key: shot.key,
    route: { providerId: 'svc', modelId: 'test-image' },
  };
  return { r, db, root, service, frame, scope, request, store, write };
}

describe('白模自动定帧', () => {
  it('用回剪点的手和道具，不让画外道具挤入签字特写', () => {
    const r = record(),
      shot = r.shots[2],
      frame = control(r, shot);
    const recipe = frameRecipe(r, shot, frame);
    expect(recipe.anchor).toBe(shot.head);
    expect(recipe.time).toBe(shot.start / 24);
    expect(recipe.refs.map((v) => v.kind)).toEqual(['blocking', 'outfit']);
    expect(recipe.prompt).toContain('签名栏完全空白');
    expect(recipe.prompt).toContain('右手持笔');
    expect(recipe.prompt).toContain('禁止补入');
    expect(recipe.prompt).not.toContain('红头承诺书');
    expect(() => frameRecipe(r, shot, { ...frame, index: 0 })).toThrow('回剪');
    const last = r.shots.at(-1)!;
    expect(frameRecipe(r, last, control(r, last)).prompt).toContain('文件已装入');
    const close = control(r, r.shots[1]);
    close.people[0].face_keypoints_2d = Array.from({ length: 68 }, () => [321, 320, 1]).flat();
    close.people[0].pose_keypoints_2d = [321, 320, 1];
    expect(frameRecipe(r, r.shots[1], close).refs.map((v) => v.kind)).toEqual([
      'blocking',
      'portrait',
      'outfit',
    ]);
  });
  it('俯拍桌面裁掉的头顶不会引入人脸参考，意外多出脸仍需复核', () => {
    const r = record();
    const shot = r.shots[6];
    const frame = control(r, shot);
    const p = frame.people[0];
    p.face_keypoints_2d = Array.from({ length: 70 }, (_, i) =>
      i < 20 ? [640, 205, 0] : [491, 211, 1],
    ).flat();
    p.pose_keypoints_2d = [491, 211, 1];
    p.eyes.projected = [280, 594, 1];
    const settings = { ...r.settings, style: r.style };
    const describeFrame = () =>
      describeShot(r.source, settings, r.assets, shot, Array(shot.length).fill(frame));
    expect(frameRecipe(r, shot, frame).refs.map((a) => a.kind)).not.toContain('portrait');
    expect(describeFrame().refs).not.toContain('face.png');
    expect(describeFrame().prompt).toContain('桌面插入');
    expect(deviations(frame, { faces: [], palms: [] }).expectedFaces).toBe(0);
    const face = { x: 0.83, y: 0.28, w: 0.13, h: 0.24, turn: 0, tone: [], score: 1 };
    expect(deviations(frame, { faces: [face], palms: [] }).flags).toContain('入画人脸数不同');
    // The same coordinates on a level camera are a cropped reaction shot.
    const top = frame.camera;
    frame.camera = control(r, r.shots[1]).camera;
    expect(describeFrame().refs).toContain('face.png');
    expect(deviations(frame, { faces: [face], palms: [] }).expectedFaces).toBe(1);
    frame.camera = top;
    p.face_keypoints_2d = Array.from({ length: 70 }, () => [491, 210, 1]).flat();
    expect(frameRecipe(r, shot, frame).refs.map((a) => a.kind)).toContain('portrait');
    expect(describeFrame().refs).toContain('face.png');
  });
  it('拒绝乱码、小图、错误画幅、白模回显、串场和被换掉的输入', async () => {
    const { r, frame, root, service, scope, request, write } = await sample();
    const recipe = frameRecipe(r, r.shots[0], frame);
    expect(() => checkFrameImage(Buffer.from('html'), inspect, recipe)).toThrow('PNG');
    expect(() => checkFrameImage(fixture.image, () => ({ width: 0, height: 0 }), recipe)).toThrow('解码');
    expect(() => checkFrameImage(fixture.image, () => ({ width: 1000, height: 1000 }), recipe)).toThrow(
      '比例',
    );
    expect(imageSize(576, 1024, 'image-test')).toEqual([864, 1536]);
    expect(imageSize(1152, 480, 'image-test')).toEqual([1696, 704]);
    expect(() => imageSize(576, 1024, 'gpt-image-1')).toThrow('无法保留');
    await expect(service.board({ ...scope, sceneId: 'other' })).rejects.toThrow('对应');
    await expect(
      service.importFile(scope, request.key, join(root, r.path, r.shots[0].still)),
    ).rejects.toThrow('白模');
    await expect(service.importFile(scope, request.key, join(root, r.assets[0].path))).rejects.toThrow(
      '参考',
    );
    write(r.path + '/' + r.shots[0].still, fixture.outfit);
    await expect(service.generate(1, request)).rejects.toThrow('控制文件已变更');
  });
  it('真实 HTTP 多图编辑保留有序二进制输入、出图记录和版本；相同结果幂等', async () => {
    const { service, request, scope, db, root } = await sample();
    const calls: Array<{
      path?: string;
      model: FormDataEntryValue | null;
      size: FormDataEntryValue | null;
      images: Buffer[];
      prompt: string;
    }> = [];
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const data of req) chunks.push(data);
      const values = await new Response(Buffer.concat(chunks), {
        headers: { 'content-type': req.headers['content-type']! },
      }).formData();
      const files = await Promise.all(
        values.getAll('image[]').map(async (f) => Buffer.from(await (f as Blob).arrayBuffer())),
      );
      calls.push({
        path: req.url,
        model: values.get('model'),
        size: values.get('size'),
        images: files,
        prompt: String(values.get('prompt')),
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ b64_json: fixture.image.toString('base64') }] }));
    });
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    clean.push(() => {
      server.closeAllConnections();
      server.close();
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error('HTTP');
    db.upsertProvider({
      providerId: 'svc',
      enabled: true,
      label: '本机测试',
      secretRef: null,
      updatedAt: 1,
      kind: 'openai_compat',
      config: { baseUrl: 'http://127.0.0.1:' + addr.port + '/v1' },
    });
    const q = { ...request, note: '保留裁切' };
    const accepted = await service.generate(5, q);
    expect(calls[0]).toMatchObject({ path: '/v1/images/edits', model: 'test-image', size: '864x1536' });
    expect(calls[0].images).toEqual([fixture.white, fixture.outfit]);
    expect(calls[0].prompt).toContain('保留裁切');
    expect(readFileSync(join(root, accepted.path))).toEqual(fixture.image);
    expect((await service.generate(5, q)).id).toBe(accepted.id);
    const rows = (await service.board(scope)).rows;
    expect(rows[0].versions).toHaveLength(1);
    expect(rows[0].current).toBeUndefined();
    expect(accepted.model).toBe(q.route.modelId);
    const before = rows[0];
    expect(() => includeContinuity(before, accepted)).toThrow('其他镜头');
    const extra = includeContinuity(before, { ...accepted, key: 'S01' });
    expect(extra.refs.at(-1)?.path).toBe(accepted.path);
    expect(extra.prompt).toContain('图 3 只参考同场定帧 S01');
    expect(before.refs.length).toBe(2);
    await expect(
      service.save(scope, extra, fixture.image, { source: 'provider', model: 'test', provider: '本机' }),
    ).rejects.toThrow('原始参考');
    await expect(service.attach(scope, [{ key: q.key, id: accepted.id }])).rejects.toThrow('画布');
  });
  it('原生 Agent 只得到隔离目录中的有序参考，无视频或工作区工具，结束后回收临时图', async () => {
    const { r, root, frame } = await sample();
    const rec = frameRecipe(r, r.shots[0], frame);
    let cwd = '',
      disposed = false;
    const client = {
      createSession: async (_: string, input: { cwd: string; compiledMcp: unknown[] }) => {
        cwd = input.cwd;
        expect(cwd).not.toContain(root);
        expect(input.compiledMcp).toEqual([]);
        return { sessionId: 'mock' };
      },
      send: async (_: string, input: { prompt: string }) => {
        expect(readdirSync(cwd).sort()).toEqual(['input-1.png', 'input-2.png']);
        expect(input.prompt).not.toContain(root);
        expect(input.prompt).toContain('result.png');
        writeFileSync(join(cwd, 'result.png'), fixture.image);
        return { stopReason: 'end_turn' };
      },
      dispose: async () => {
        disposed = true;
      },
    } as unknown as AgentClientLike;
    const result = await agentStill(
      client,
      {
        instanceId: 'agent',
        enabled: true,
        isDefault: false,
        label: '测试',
        adapterId: 'mock',
        config: {},
        secretRef: null,
        updatedAt: 1,
      },
      {} as never,
      null,
      rec,
      rec.refs.map((r) => join(root, r.path)),
      new AbortController().signal,
      () => {},
    );
    expect(result).toEqual(fixture.image);
    expect(disposed).toBe(true);
    expect(existsSync(cwd)).toBe(false);
  });
});
