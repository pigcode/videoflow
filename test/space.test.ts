import { describe, it, expect, afterEach } from 'vitest';
import { join } from 'node:path';
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  utimesSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import {
  calibrate,
  chairAt,
  dressSeats,
  deskId,
  dist,
  fixtureActors,
  photoGround,
  plot,
  roleId,
  seatsOf,
  surveyCamera,
  validateFloor,
} from '../src/shared/space/floor';
import { barriers, clearance, visitRoute, walkRoute } from '../src/shared/space/routes';
import { spaceTake, auditWalk, stageForFloor } from '../src/shared/space/take';
import {
  studioIntent,
  scriptSpace,
  type FrozenFloor,
  type Survey,
  type Visit,
} from '../src/shared/space/types';
import { projectStagePoint, type Vec3 } from '../src/shared/staging';
import { castAt } from '../src/shared/acting/step';
import { validatePerformance } from '../src/shared/acting/score';
import { planShots, lensAt } from '../src/shared/control/plan';
import { readFloor, savePhoto, signature, SpaceLibrary, verifyBinding } from '../src/main/space/library';
import { VideoFlowDb } from '../src/main/db';
import { StudioStore } from '../src/main/studio/store';
import { loadStage3DScene, saveStage3DScene } from '../src/main/stage3d/service';
import { exportSeriesZip } from '../src/main/studio/import-export';
import { unzipSync } from 'fflate';
import type { DirectorRuntime } from '../src/main/director/runtime';
import { imageInputs, returnedImage } from '../src/main/director/focused';
import type { AgentInstanceRecord } from '../src/shared/studio-types';

function floor(): FrozenFloor {
  const survey: Survey = {
    title: '研发办公室',
    length: 15,
    depth: 12,
    height: 3,
    aisle: 2.7,
    deskWidth: 1.5,
    deskDepth: 0.76,
    window: 'left',
    rows: [
      { side: 'window', name: '窗侧', owners: ['', '林可', '唐雪', ''], start: 2.1, pitch: 1.72 },
      { side: 'inside', name: '内侧', owners: ['陆河', '', '', '金晟', ''], start: 2.1, pitch: 1.72 },
    ],
    rooms: [
      { kind: 'meeting', name: '开会', owner: '', weight: 2 },
      { kind: 'manager', name: '办公室', owner: '田浩', weight: 1 },
      { kind: 'lounge', name: '接待', owner: '', weight: 1 },
    ],
    marks: [{ kind: 'board', along: 0.8, side: 'inside' }],
    camera: { vp: [0.5, 0.45], eye: 1.5, fov: 47 },
    evidence: [],
    estimates: ['宽度待复核'],
  };
  const draft = {
    survey,
    seats: seatsOf(survey),
    description: '测试',
    photos: [],
    agent: 'test',
    model: 'fixture',
  };
  return { ...draft, id: 'space-a', version: 1, createdAt: 'v1', signature: signature(draft) };
}
it('同步角色造型保留原始工位、留空位置和未匹配的手工造型', () => {
  const original = floor();
  const before = structuredClone(original);
  const seats = dressSeats(original.seats, [
    {id:'lead',name:'林可',faceAnchor:'短发，细金属无框眼镜',wardrobe:['军绿衬衫，戴工牌'],description:''},
    {id:'visitor',name:'陆河',faceAnchor:'齐肩短发，不戴眼镜',wardrobe:['深蓝圆领衫'],description:''},
  ]);
  expect(seats.map(chairAt)).toEqual(original.seats.map(chairAt));
  expect(seats.find(s=>s.owner==='林可')?.wardrobe).toEqual({
    hair:'short',cloth:'#526047',glasses:true,badge:true,
  });
  expect(seats.find(s=>s.owner==='陆河')?.wardrobe).toMatchObject({
    hair:'long',cloth:'#223a58',glasses:false,
  });
  for(const [index,seat] of seats.entries()) {
    if (!['林可','陆河'].includes(seat.owner)) expect(seat).toEqual(before.seats[index]);
  }
  expect(original).toEqual(before);
});

const visit: Visit = {
  from: 'D01',
  to: 'W02',
  approach: 'near',
  leave: 0.15,
  arrive: 0.54,
  reverse: 0.75,
  speaker: 'D01',
  visitorLine: '去开会吗？',
  hostLine: '好。',
  gesture: 'right',
  note: '停在桌外',
};
const scene = (f = floor(), v = visit) => spaceTake(f, v, '到窗边谈话', 12, 'scene', 'act', '导演', 'model');
const files: string[] = [];
const make = () => {
  const d = mkdtempSync(join(tmpdir(), 'vf-room-'));
  files.push(d);
  return d;
};
afterEach(() => {
  for (const f of files.splice(0)) rmSync(f, { recursive: true, force: true });
});

describe('空间连续性与相机', () => {
  it('用同一房间固定原点，窗墙位置反向时两排同时镜像', () => {
    const a = floor(),
      b = floor();
    b.survey.window = 'right';
    b.seats = seatsOf(b.survey);
    expect(validateFloor(a)).toEqual([]);
    expect(a.seats.length).toBe(10);
    expect(a.seats.filter((s) => s.owner).map((s) => s.id)).toEqual(['W02', 'W03', 'D01', 'D04', 'P01']);
    for (const [i, s] of a.seats.entries()) {
      expect(b.seats[i].x).toBeCloseTo(s.x);
      expect(b.seats[i].z).toBeCloseTo(-s.z);
      expect(chairAt(b.seats[i])[2]).toBeCloseTo(-chairAt(s)[2]);
    }
    const apart = Math.abs(chairAt(a.seats[0])[2] - chairAt(a.seats[4])[2]);
    expect(apart - 0.72).toBeCloseTo(a.survey.aisle);
    expect(validateFloor(b)).toEqual([]);
    b.seats[0].owner = '陆河';
    expect(validateFloor(b).join('')).toContain('多个工位');
    b.seats[0].x = b.seats[1].x;
    expect(validateFloor(b).join('')).toContain('重叠');
  });
  it('在照片上用实测距离定标，用地面点投影校准机位，拒绝地平线上方的点', () => {
    const f = floor();
    f.photos = [{ path: 'left.jpg', name: '图', sha256: '1'.repeat(64), width: 1600, height: 900 }];
    const cam = surveyCamera(f),
      test: Vec3 = [-0.2, 0, plot(f.survey).center];
    const pt = projectStagePoint(cam, test, 1600, 900);
    expect(dist(photoGround(f, [pt.x, pt.y], 16 / 9), test)).toBeLessThan(0.04);
    const a: [number, number] = [0.37, 0.87],
      b: [number, number] = [0.6, 0.86];
    const meters = dist(photoGround(f, a, 16 / 9), photoGround(f, b, 16 / 9)) * 1.1;
    expect(calibrate(f, { a, b, meters }).survey.camera.eye).toBeCloseTo(1.65, 2);
    expect(() => photoGround(f, [0.2, 0.1], 16 / 9)).toThrow('地平线');
  });
  it.each([false, true])('正反向走位不挪桌，双人不穿插，视线可追踪，反向 %s', (back) => {
    const f = floor(),
      v = back ? { ...visit, from: visit.to, to: visit.from } : visit;
    const s = scene(f, v),
      score = s.performance!;
    expect(validatePerformance(s, score)).toEqual([]);
    const audit = auditWalk(s, score)!;
    expect(audit.frame, audit.reason).toBe(-1);
    expect(audit.minMargin).toBeGreaterThan(0);
    expect(audit.maxHostOffset).toBe(0);
    expect(audit.frames).toBe(288);
    expect(audit.meters).toBeGreaterThan(2);
    const set = fixtureActors(f);
    expect(s.actors.filter((a) => a.fixture)).toMatchObject(
      set.map((a) => ({ id: a.id, pos: a.pos, rot: a.rot })),
    );
    expect(s.actors.find((a) => a.id === deskId(v.to))?.seatId).toBe(v.to);
    const source = s.actors[0],
      target = s.actors[1];
    const first = castAt(s, score, source, 0),
      last = castAt(s, score, source, 12),
      stay = castAt(s, score, target, 12);
    expect(first.seat).toBe(1);
    expect(last.seat).toBe(0);
    expect(stay.seat).toBe(1);
    expect(stay.gaze).toBe(source.id);
    expect(last.gaze).toBe(target.id);
    expect(stay.pos).toEqual(target.pos);
    expect(planShots(s, score, '16:9')).toHaveLength(5);
    expect(planShots(s, score, '16:9').every((v) => v.mode === 'depth')).toBe(true);
    expect(planShots(s, score, '16:9', 'pose').every((v) => v.mode === 'pose')).toBe(true);
    expect(lensAt(s, score, 0, '16:9').officeRange).toBeGreaterThan(12);
    expect(lensAt(s, score, 65, '16:9').pos).not.toEqual(lensAt(s, score, 114, '16:9').pos);
    for (const aspect of ['16:9', '9:16', '1:1'] as const) {
      const width = aspect === '16:9' ? 1600 : aspect === '9:16' ? 506.25 : 900;
      for (const t of [0, 7]) {
        const cam = lensAt(s, score, t * 24, aspect);
        for (const a of [source, target]) {
          const center = projectStagePoint(cam, castAt(s, score, a, t).eye, width, 900);
          expect(center.visible).toBe(true);
          expect(center.x).toBeGreaterThan(0.06);
          expect(center.x).toBeLessThan(0.94);
        }
      }
    }
    expect(first.eye[1]).toBeLessThan(last.eye[1] - 0.29);
    expect(last.pos).toEqual(s.space?.route?.at(-1));
    expect(Math.cos(stay.yaw - last.yaw)).toBeCloseTo(-1, 2);
    expect(s.actors.find((n) => n.id === roleId(v.from))?.name).toBe(
      f.seats.find((a) => a.id === v.from)?.owner,
    );
  });
  it('封死目标、移动固定桌椅或让留守人走开会被拦截', () => {
    const f = floor(),
      s = scene(f);
    verifyBinding(s);
    const changed = structuredClone(s);
    changed.actors.find((a) => a.id === 'table-D01')!.pos[0] += 1;
    expect(() => verifyBinding(changed, s)).toThrow('锁定');
    const alternate = structuredClone(s);
    alternate.space!.floor.seats[0].owner = '新角色';
    expect(() => verifyBinding(alternate, s)).toThrow('锁定');
    const altered = structuredClone(s);
    altered.actors[1].name = '走错人';
    expect(() => verifyBinding(altered, s)).toThrow('角色工位');
    expect(() => verifyBinding(altered)).toThrow('角色工位');
    const wrongSeat = structuredClone(s);
    wrongSeat.actors[0].pos[0] += 0.02;
    expect(() => verifyBinding(wrongSeat)).toThrow('角色工位');
    const missing = structuredClone(s);
    missing.actors.splice(1, 1);
    expect(() => verifyBinding(missing)).toThrow('角色工位');
    const swapped = structuredClone(s);
    swapped.space!.visit!.to = visit.from;
    expect(() => verifyBinding(swapped, s)).toThrow('到访关系');
    const ghost = structuredClone(s);
    ghost.actors.push({ ...s.actors[0], id: 'extra', seatId: undefined });
    expect(() => verifyBinding(ghost)).toThrow('角色工位');
    const bad = structuredClone(s);
    bad.performance!.actions.find((a) => a.kind === 'move')!.to = s.actors.find(
      (n) => n.id === deskId('W02'),
    )!.pos;
    expect(() => verifyBinding(bad, s)).toThrow('安全范围');
    const raw = barriers(f);
    expect(clearance(f, raw, s.actors[0].pos).margin).toBeLessThan(0);
    expect(() => walkRoute(f, [0, 0, plot(f.survey).center], s.actors[1].pos)).toThrow('通道');
    expect(() => scene(f, { ...visit, to: 'W01' })).toThrow('已绑定');
    expect(() => stageForFloor(f, 'foo', ['W01'])).toThrow('已绑定');
  });
  it('办公室指令、普通出图和咨询不会互相混淆', () => {
    expect(studioIntent('按照片还原办公室')).toBe('space');
    const f = floor();
    expect(scriptSpace('陆河从座位起身，沿着通道走近林可', [f])).toBe(f);
    expect(scriptSpace('陆河去找林可说话', [f])).toBe(f);
    expect(scriptSpace('窗边的工位空着', [f])).toBe(f);
    expect(scriptSpace('林可和陆河在茶水间签字', [f])).toBeUndefined();
    expect(studioIntent('让小林走到岗亭的工位')).toBe('space');
    expect(studioIntent('请帮我画一张产品图')).toBe('image');
    expect(studioIntent('怎么通过图片还原办公室')).toBeNull();
    expect(studioIntent('不要生成图片')).toBeNull();
    expect(studioIntent('只读检查。请调用 studio_get_context 查看已经锁定的片场')).toBeNull();
  });
  it('独立办公室经门洞通往开放区，留守人不移动', () => {
    const f = floor(),
      target = f.seats.find((a) => a.id === 'P01')!;
    const route = visitRoute(f, f.seats[4], target, 'far');
    expect(route.length).toBeGreaterThan(3);
    const sample = spaceTake(f, { ...visit, to: 'P01' }, '走进房间', 22, 'alpha', 'p', '导演', 'model');
    expect(auditWalk(sample, sample.performance!)?.frame).toBe(-1);
  });
});

describe('跨集存取与真实 Agent 的回执协议', () => {
  it('从照片、校样、锁定、跨集复用到工程导出，旧镜头仍引用原版本', async () => {
    const tmp = make(),
      db = new VideoFlowDb(':memory:'),
      shots: string[][] = [];
    try {
      const store = new StudioStore(db);
      store.setDefaultSeriesRoot(join(tmp, 'projects'));
      const s = (await store.createSeries({ name: '同一层' })).series.id;
      const e = (await store.createEpisode(s, '入职')).episode.id,
        e2 = (await store.createEpisode(s, '回访')).episode.id;
      const scope = { seriesId: s, episodeId: e, canvasId: 'main' },
        root = store.requireSeriesRoot(s);
      const fake = join(tmp, 'room.png');
      writeFileSync(fake, Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(150)]));
      const photo = await savePhoto(root, fake, () => ({ width: 1920, height: 1080 }));
      const director = {
        focused: async (_route: unknown, prompt: string, files: string[]) => {
          shots.push(files);
          return {
            answer: JSON.stringify(files.length ? floor().survey : visit),
            agent: '本机',
            model: '测试',
            prompt,
          };
        },
      } as unknown as DirectorRuntime;
      const svc = new SpaceLibrary(store, director);
      const controller = new AbortController();
      const draft = await svc.survey(
        { ...scope, description: '仅测试', photos: [photo], route: { instanceId: 'one' } },
        controller.signal,
      );
      expect(shots[0][0]).toBe(join(root, photo.path));
      const v1 = await svc.freeze({ ...scope, draft });
      expect((await svc.freeze({ ...scope, draft })).signature).toBe(v1.signature);
      expect(v1.version).toBe(1);
      const request = {
        ...scope,
        script: '陆河到林可的工位',
        seconds: 12,
        route: { instanceId: 'one' },
        floorId: v1.id,
        version: v1.version,
      };
      const shot = await svc.rehearse(request, controller.signal);
      expect(shots[1]).toEqual([]);
      const installed = await svc.install({ ...scope, episodeId: e2 }, v1);
      const old = await loadStage3DScene(join(root, 'episodes', e), shot.sceneId);
      const next = await loadStage3DScene(join(root, 'episodes', e2), installed.sceneId);
      expect(next.actors.filter((n) => n.fixture)).toEqual(old.actors.filter((n) => n.fixture));
      expect(next.space?.floor.signature).toBe(v1.signature);
      const changed = structuredClone(draft);
      changed.seats[0].owner = '黎星';
      const v2 = await svc.freeze({ ...scope, draft: changed, parent: v1 });
      expect(v2.version).toBe(2);
      expect(v2.signature).not.toBe(v1.signature);
      expect((await readFloor(root, v1.id, 1)).seats[0].owner).toBe('');
      const copy = structuredClone(old);
      copy.actors.find((a) => a.fixture === 'worktop')!.pos[0] += 0.1;
      await expect(saveStage3DScene(join(root, 'episodes', e), copy)).rejects.toThrow('锁定');
      expect((await loadStage3DScene(join(root, 'episodes', e), shot.sceneId)).actors).toEqual(old.actors);
      await expect(svc.rehearse({ ...request, from: 'D04' }, controller.signal)).rejects.toThrow('指定到访');
      const path = join(tmp, 'bundle.zip');
      await exportSeriesZip(root, path);
      const all = unzipSync(readFileSync(path));
      expect(all[photo.path]).toBeDefined();
      expect(all['library/spaces/' + v1.id + '-v2.json']).toBeDefined();
      expect(Object.keys(all).filter((p) => /\/stage3d\//.test(p))).toHaveLength(2);
      writeFileSync(join(root, photo.path), 'changed');
      await expect(
        svc.survey(
          { ...scope, description: '图', photos: [photo], route: { instanceId: 'one' } },
          controller.signal,
        ),
      ).rejects.toThrow('发生变化');
    } finally {
      db.close();
    }
  });
  it('按会话匹配 Codex 和 Antigravity 原生目录，排除旧图、软链接与并行任务', async () => {
    const home = make(),
      session = 'account-123',
      started = Date.now(),
      dir = join(home, 'tmp');
    mkdirSync(dir);
    for (const adapterId of ['codex', 'acp']) {
      const base = join(
        home,
        ...(adapterId === 'codex' ? ['.codex', 'generated_images'] : ['.gemini', 'antigravity-cli', 'brain']),
        session,
      );
      const agent = { adapterId, config: {} } as AgentInstanceRecord;
      mkdirSync(base, { recursive: true });
      const file = join(base, 'new.jpg');
      writeFileSync(file, 'new');
      const message = '已生成\nVF_IMAGE=' + file;
      expect((await returnedImage(dir, message, session, agent, started, home)).toString()).toBe('new');
      await expect(returnedImage(dir, message, 'other-999', agent, started, home)).rejects.toThrow('会话');
      await expect(
        returnedImage(dir, 'VF_IMAGE=' + join(home, 'key.jpg'), session, agent, started, home),
      ).rejects.toThrow();
      if (process.platform !== 'win32') {
        symlinkSync(file, join(base, 'link.jpg'));
        await expect(
          returnedImage(dir, 'VF_IMAGE=' + join(base, 'link.jpg'), session, agent, started, home),
        ).rejects.toThrow();
      }
      utimesSync(file, 0, 0);
      await expect(returnedImage(dir, message, session, agent, started, home)).rejects.toThrow('时间');
    }
    const sample = join(dir, 'original.jpg');
    writeFileSync(sample, 'test');
    const pics = await imageInputs([sample]);
    expect(pics[0].meta).toMatchObject({ fileName: 'input-1.jpg', mimeType: 'image/jpeg', sizeBytes: 4 });
    expect(JSON.stringify(pics[0].meta)).not.toContain(home);
    await expect(imageInputs([sample + '.bin'])).rejects.toThrow('JPEG');
  });
});
import { goSession } from '../src/main/director/claude-options';
it('Claude 的 Go 选项只针对已使用相同服务的配置，不转发凭据和任意地址', () => {
  expect(goSession('https://opencode.ai/inference/anthropic', 'selected').env).toMatchObject({
    ANTHROPIC_BASE_URL: 'https://opencode.ai/inference/go/anthropic',
    ANTHROPIC_MODEL: 'selected',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'selected',
  });
  for (const u of [
    undefined,
    'https://api.anthropic.com',
    'https://opencode.ai.anywhere/inference/anthropic',
    'http://localhost:3300',
  ])
    expect(() => goSession(u, 'demo')).toThrow('本机');
});
