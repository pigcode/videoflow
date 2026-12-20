import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Box,
  Check,
  ChevronRight,
  Download,
  FolderPlus,
  ImagePlus,
  Lock,
  Pin,
  ScanLine,
  Square,
  UserRound,
  Waypoints,
  X,
} from 'lucide-react';
import { RoleBindings } from '../identity/RoleBindings';
import { imageRoles, imageCastKey, identityMode, matchCharacters, type CharacterUse } from '@shared/identity';
import type { AgentInstanceRecord, CanvasNode, StoryEntity } from '@shared/studio-types';
import { createMediaUrl } from '@shared/ids';
import { defaultRoute, type Route, writerOnly } from '@shared/director-choice';
import {
  type FloorDraft,
  type FrozenFloor,
  type Seat,
  type SpaceScope,
  type SpaceLaunch,
  type SpacePhoto,
  type Survey,
  type SpaceResult,
  floorKey,
  normalizeSpaceError,
  seatLabel,
} from '@shared/space/types';
import { surveySchema } from '@shared/space/types';
import { calibrate, costume, dressSeats, photoGround, roundM, seatsOf, validateFloor } from '@shared/space/floor';
import { AgentPicker } from '../director/AgentPicker';
import { DirectorInteraction } from '../DirectorInteraction';
import type { InteractionRequestEnvelope } from '@pigcode/agent-native';
import { Plan, BuiltView } from './Plan';
import './space.css';

type Props = {
  scope: SpaceScope;
  options: SpaceLaunch;
  nodes: CanvasNode[];
  characters: StoryEntity[];
  width: number;
  height: number;
  close: () => void;
  settings: () => void;
  opened: (res: SpaceResult, play: boolean) => void;
  picture: (id: string) => void;
};
type View = 'photo' | 'map' | '3d' | 'compare';
type Point = [number, number];
const secondsFor = (s: string) =>
  Math.max(7, Math.min(Number(s.match(/(\d+(?:\.\d+)?)\s*秒/)?.[1]) || 12, 90));
const numeric = {
  length: '沿通道长',
  depth: '整层进深',
  height: '层高',
  aisle: '通道净宽',
  deskWidth: '桌面宽',
  deskDepth: '桌面深',
};
const cleanText = (s: string) => s.replace(/^\/(?:空间|工位|还原|建场|生图|出图|图片)\s*/, '');
export function SpaceLab({
  scope: q,
  options: o,
  nodes,
  characters,
  width,
  height,
  close,
  settings,
  opened,
  picture,
}: Props) {
  const api = window.videoflow,
    img = o.mode === 'image';
  const visibleCast = characters.filter((a) => identityMode(a) !== 'voice');
  const roles = visibleCast.map((a) => a.name);
  const scripts = nodes.filter((a) => a.kind === 'Script' || a.kind === 'Text'),
    chosenScript = scripts.find((a) => a.id === o.scriptId);
  const sources = nodes.filter(
    (a) => (a.kind === 'Image' && a.outputPath) || (a.kind === 'Video' && a.shotMeta?.blocking?.snapshotPath),
  );
  const target = nodes.find((n) => n.id === o.targetId && n.kind === 'Image' && !n.stage3d);
  const [replaceTarget, chooseTarget] = useState(!!target);
  const [source, pickSource] = useState((o.sources || []).filter((id) => sources.some((a) => a.id === id)));
  const [agents, configure] = useState<AgentInstanceRecord[]>([]);
  const [route, choose] = useState<Route>();
  const [photos, replace] = useState<SpacePhoto[]>([]);
  const [ref, preview] = useState(0);
  const [description, describe] = useState(img ? cleanText(o.prompt ?? '') : '');
  const [use, assign] = useState<CharacterUse[] | null | undefined>();
  const picks = img ? imageRoles(description, characters, target, use) : [];
  const audioOnly = img
    ? matchCharacters(
        description,
        characters.filter((a) => !!a.identity),
      )
        .filter((r) => r.voiceOnly)
        .map((r) => r.entity.name)
    : [];
  const references = new Map<string, { name: string; kind: string }>();
  if (img) {
    for (const id of source) {
      const a = sources.find((n) => n.id === id);
      const path =
        a?.kind === 'Video'
          ? (a.shotMeta?.blocking?.keyframePath ?? a?.shotMeta?.blocking?.snapshotPath)
          : a?.outputPath;
      if (path) references.set(path, { name: a!.title, kind: '画布参考' });
    }
    for (const x of photos) references.set(x.path, { name: x.name, kind: '本地图片' });
    for (const pick of picks) {
      const role = characters.find((r) => r.id === pick.entityId);
      if (role?.identity?.face)
        references.set(role.identity.face.path, {
          name: role.name,
          kind: '固定人脸 · V' + role.identity.version,
        });
    }
  }
  const [shelf, catalog] = useState<FrozenFloor[]>([]);
  const [draft, show] = useState<FloorDraft>();
  const [locked, seal] = useState<FrozenFloor>();
  const [parent, remember] = useState<{ id: string; version: number }>();
  const [view, tab] = useState<View>('photo');
  const [script, write] = useState(
    o.script ??
      (chosenScript?.textContent || chosenScript?.prompt || (!img ? cleanText(o.prompt ?? '') : '')),
  );
  const [sourceId, sourceText] = useState(chosenScript?.id);
  const [seconds, duration] = useState(o.seconds ?? secondsFor(o.prompt || ''));
  const [from, visit] = useState(''),
    [to, meet] = useState(''),
    [focus, select] = useState('');
  const [meters, setMeters] = useState(2);
  const [points, mark] = useState<Point[]>([]);
  const [guide, mode] = useState<'measure' | 'seat' | 'vp'>();
  const [error, fail] = useState(''),
    [notice, tell] = useState(''),
    [busy, wait] = useState('');
  const [approvals, request] = useState<InteractionRequestEnvelope[]>([]);
  const [aspect, format] = useState<'16:9' | '9:16' | '1:1'>(
    /竖屏|竖版|9[:：]16/.test(o.prompt ?? '')
      ? '9:16'
      : /横屏|横版|16[:：]9/.test(o.prompt ?? '')
        ? '16:9'
        : /方形|1[:：]1/.test(o.prompt ?? '')
          ? '1:1'
          : width < height
            ? '9:16'
            : width === height
              ? '1:1'
              : '16:9',
  );
  const running = useRef(false);
  const [imageSource, attach] = useState('');
  const [finished, setFinished] = useState(false);
  const photo = photos[ref] ?? photos[0];
  const url = (rel: string) => createMediaUrl(q.seriesId, rel);
  const seat = draft?.seats.find((a) => a.id === focus) ?? draft?.seats[0];
  const issues = draft ? validateFloor(draft) : [];
  const bad = !!issues.length;
  const occupied = draft?.seats.filter((a) => a.owner) ?? [];
  const ready = agents.some((r) => r.instanceId === route?.instanceId);
  const task = async (title: string, fn: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    wait(title);
    fail('');
    tell('');
    try {
      await fn();
    } catch (e) {
      fail(normalizeSpaceError(e));
    } finally {
      wait('');
      running.current = false;
      request([]);
    }
  };
  function namedSeats(text: string, seats: Seat[]) {
    const keys = matchCharacters(text, characters)
      .filter((m) => !m.voiceOnly)
      .map((m) => m.entity);
    const cast = keys
      .map((e) => seats.find((s) => s.entityId === e.id || s.owner === e.name))
      .filter((s): s is Seat => !!s);
    return [
      ...new Set([
        ...cast,
        ...seats
          .filter((s) => s.owner && !characters.some((e) => e.name === s.owner) && text.includes(s.owner))
          .sort((a, b) => text.indexOf(a.owner) - text.indexOf(b.owner)),
      ]),
    ];
  }
  function scriptRoles(text: string) {
    write(text);
    const list = namedSeats(text, occupied);
    if (list.length === 2) {
      visit(list[0].id);
      meet(list[1].id);
    }
  }
  function load(f: FloorDraft, frozen?: FrozenFloor) {
    replace(f.photos);
    preview(0);
    describe(f.description);
    show(f);
    seal(frozen);
    // Replacing a layout inside an editable copy keeps its parent floor.
    if (frozen) remember({ id: frozen.id, version: frozen.version });
    const active = f.seats.filter((a) => a.owner);
    const first = namedSeats(script, active);
    const a = first[0] ?? active.find((a) => a.side === 'inside') ?? active[0];
    const b =
      first[1] ??
      active.find((r) => r.id !== a?.id && r.side === 'window') ??
      active.find((r) => r.id !== a?.id);
    visit(a?.id || '');
    meet(b?.id || '');
    select(a?.id || f.seats[0]?.id || '');
    tab('map');
    mark([]);
    mode(undefined);
    fail('');
  }
  useEffect(() => {
    let active = true;
    void Promise.all([
      api.listAgentInstances(),
      api.spaceLibrary(q.seriesId),
      api.getSetting<{ providerId: string; modelId: string }>('media.default.Image'),
    ])
      .then(([list, items, config]) => {
        if (!active) return;
        const available = list.filter((a) => a.enabled && !writerOnly(a.adapterId));
        configure(available);
        const preferred =
          img && config?.providerId.startsWith('agent:')
            ? available.find((a) => a.instanceId === config.providerId.slice(6))
            : null;
        const current = available.find((a) => a.instanceId === o.route?.instanceId);
        if (o.route?.instanceId && !current) fail('原先的 Agent 已停用或不支持此任务，请重新选择。');
        const base =
          preferred ??
          available.find((a) => a.isDefault) ??
          available.find((a) => a.adapterId === 'codex') ??
          available[0];
        choose(
          current
            ? o.route
            : o.route?.instanceId
              ? { instanceId: '' }
              : preferred
                ? {
                    ...defaultRoute(preferred),
                    modelId:
                      config?.modelId === '@default' || !config?.modelId
                        ? preferred.config.defaultModelId
                        : config.modelId,
                  }
                : defaultRoute(base),
        );
        catalog(items);
        const existing = o.floorId
          ? items.find((f) => f.id === o.floorId && (!o.version || o.version === f.version))
          : items[0];
        if (o.floorId && !existing) throw Error('原片场版本不存在，请检查系列目录再排演。');
        if (!img) {
          const newSpace =
            !o.floorId &&
            (/(?:建模|还原|重建|新空间|新场景|新片场)/.test(o.prompt || '') || !!o.sources?.length);
          if (existing && !newSpace) load(existing, existing);
          else if (o.prompt) {
            describe(cleanText(o.prompt));
            if (!chosenScript) write('');
          }
        }
        if (!img && source.length)
          void task('正在载入画布参考', async () => {
            const p = await api.spacePhotos(q, source);
            if (active) replace(p);
          });
      })
      .catch((e) => {
        if (active) fail(normalizeSpaceError(e));
      });
    const off = api.onInteraction((e) => {
      if (img && e.threadId === 'still-generation' && active)
        request((prev) => [...prev.filter((r) => r.requestId !== e.envelope.requestId), e.envelope]);
    });
    return () => {
      active = false;
      off();
      if (running.current) void api.stopSpace();
    };
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.vf-pick')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!running.current) close();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [close]);
  function reset(newSpace = false) {
    show(undefined);
    seal(undefined);
    if (newSpace) remember(undefined);
    mark([]);
    mode(undefined);
    tab('photo');
    select('');
    tell('');
    fail('');
    setFinished(false);
  }
  function addPictures(ids?: string[]) {
    void task('正在校验图片', async () => {
      const list = await api.spacePhotos(q, ids);
      if (!list.length) return;
      const next = [...new Map([...photos, ...list].map((i) => [i.sha256, i])).values()];
      if (next.length > (img ? 8 : 12)) throw Error('参考图过多，请减少照片。');
      if (!img) reset();
      replace(next);
      preview(0);
    });
  }
  const planInput = useRef<HTMLInputElement>(null);
  function usePlan(file: File) {
    void task('核对工位与通道', async () => {
      if (!photos.length || locked) throw Error('请先添加空间参考照片');
      if (file.size > 180000) throw Error('平面参数超过 180 KB');
      const result = surveySchema.safeParse(JSON.parse(await file.text()));
      if (!result.success) throw Error('平面参数有误 · ' + result.error.issues[0].path.join('.'));
      const survey = result.data;
      const source = {
        photos, description: description.trim() || survey.title, agent: '本地平面参数', model: '手动标定',
        seats: dressSeats(seatsOf(survey), visibleCast), survey,
      };
      const problems = validateFloor(source);
      if (problems.length) throw Error(problems.join('，'));
      load(source);
      tell('已按平面参数重建，请在三维视图复核工位归属和机位。');
    });
  }
  function changeSeat(changed: Seat) {
    if (!draft || locked) return;
    show({ ...draft, seats: draft.seats.map((n) => (n.id === changed.id ? changed : n)) });
  }
  function patchSurvey(fields: Partial<Survey>, reposition = false) {
    if (!draft || locked) return;
    const survey = { ...draft.survey, ...fields };
    const adjusted = reposition
      ? seatsOf(survey).map((a) => {
          const prev = draft.seats.find((p) => p.id === a.id);
          return prev ? { ...a, owner: prev.owner, wardrobe: prev.wardrobe, entityId: prev.entityId } : a;
        })
      : draft.seats;
    show({ ...draft, survey, seats: adjusted, calibration: fields.camera ? undefined : draft.calibration });
  }
  function pickPoint(ev: React.MouseEvent<HTMLImageElement>) {
    if (!guide || !draft || locked) return;
    const b = ev.currentTarget.getBoundingClientRect();
    const pt: Point = [roundM((ev.clientX - b.left) / b.width), roundM((ev.clientY - b.top) / b.height)];
    try {
      if (guide === 'vp') {
        patchSurvey({ camera: { ...draft.survey.camera, vp: pt } });
        mode(undefined);
        return;
      }
      if (guide === 'seat' && seat) {
        const [x] = photoGround(draft, pt, photo.width / photo.height);
        if (Math.abs(x) + seat.w / 2 > draft.survey.length / 2)
          throw Error('落点在楼层外，请先复核消失点和已知距离。');
        changeSeat({ ...seat, x });
        mode(undefined);
        tell('已沿桌排投影 ' + seat.id + ' 的落点，核对桌面中心与地面对齐后再锁定。');
        return;
      }
      mark((v) => (v.length === 1 ? [v[0], pt] : [pt]));
    } catch (e) {
      fail(normalizeSpaceError(e));
    }
  }
  async function record(text: string, result: string, node: string) {
    if (o.thread) await api.logDirectorAction(o.thread, text, result, node).catch(() => {});
  }
  const survey = () =>
    void task('导演正在核对照片中的通道和工位', async () => {
      if (!route || !photos.length) return;
      const proposal = await api.spaceSurvey({ ...q, photos, description, route });
      load(proposal);
      tell('已生成估测布局。先核对窗墙、工位归属和米制尺寸，再锁定。');
    });
  const freeze = () =>
    void task('正在锁定工位和参考图', async () => {
      if (!draft || bad) return;
      const f = await api.spaceFreeze({ ...q, draft, parent });
      catalog(await api.spaceLibrary(q.seriesId));
      seal(f);
      show(f);
      remember({ id: f.id, version: f.version });
      mark([]);
      mode(undefined);
      tab('map');
      tell('已保存系列空间 V' + f.version + '。可在其他单集直接复用。');
    });
  const produce = (play: boolean) =>
    void task(play ? '导演正在编排走位、视线与机位' : '正在创建三维片场', async () => {
      if (!locked || (!route && play)) return;
      const target = { ...q, floorId: locked.id, version: locked.version };
      const result = play
        ? await api.spaceRehearse({
            ...target,
            script,
            seconds,
            scriptNodeId: sourceId,
            route: route!,
            from: from || undefined,
            to: to || undefined,
          })
        : await api.spaceSet(target);
      await record(
        script || '打开系列片场',
        locked.survey.title + ' · V' + locked.version + (play ? ' 已排演，工位保持锁定。' : ' 已放入画布。'),
        result.nodeId,
      );
      opened(result, play);
    });
  const image = () =>
    void task('已提交给所选 Agent，等待新图片', async () => {
      if (!route) return;
      const result = await api.agentPicture({
        ...q,
        route,
        photos,
        prompt: description,
        sources: source,
        aspect,
        targetId: replaceTarget ? target?.id : undefined,
        characterCast: picks,
        expectedCast: imageCastKey(picks, characters),
      });
      if (result.notice) tell(result.notice);
      await record(
        description,
        result.agent + ' 已生成 ' + result.width + ' × ' + result.height + ' 的图片。',
        result.nodeId,
      );
      attach(result.nodeId);
      setFinished(true);
      picture(result.nodeId);
    });
  const title = img ? 'Agent 生图' : '空间与工位';
  return createPortal(
    <div className="space-lab" role="dialog" aria-label={title} data-testid="space-lab">
      <section className="sp-shell" inert={!!busy}>
        <header className="sp-line titlebar-drag">
          <button onClick={close}>
            <ArrowLeft size={15} />
            返回
          </button>
          <b>{title}</b>
          <span className="sp-title">{img ? '画布创作' : draft?.survey.title || '从照片创建片场'}</span>
          <i />
          {!img && (
            <>
              <button
                onClick={() => {
                  reset(true);
                  replace([]);
                  describe('');
                  preview(0);
                }}
              >
                新建空间
              </button>
              <select
                aria-label="系列片场"
                value={locked ? floorKey(locked) : ''}
                onChange={(e) => {
                  const f = shelf.find((i) => floorKey(i) === e.target.value);
                  if (f) load(f, f);
                }}
              >
                <option value="" disabled>
                  {!shelf.length ? '还没有已保存的片场' : '切换已存片场'}
                </option>
                {shelf.map((f) => (
                  <option key={floorKey(f)} value={floorKey(f)}>
                    {f.survey.title} · V{f.version}
                  </option>
                ))}
              </select>
            </>
          )}
          <AgentPicker
            agents={agents}
            current={route ?? { instanceId: '' }}
            onApply={async (a) => choose(a)}
            settings={settings}
          />
          <button onClick={settings}>设置</button>
        </header>
        {(error || notice) && (
          <div className={'sp-line sp-notice ' + (error ? 'bad' : '')} role="status">
            {error || notice}
            <i />
            <button
              onClick={() => {
                fail('');
                tell('');
              }}
            >
              <X size={14} />
            </button>
          </div>
        )}
        <div className="sp-cols">
          <aside>
            <div className="sp-line">
              <h3>{img ? '图片参考' : '空间参考'}</h3>
              <i />
              <small>
                {img ? references.size : photos.length} / {img ? 8 : 12}
              </small>
            </div>
            <button className="sp-btn" disabled={!!locked} onClick={() => addPictures()}>
              <FolderPlus size={15} />
              选择照片
            </button>
            {!!sources.length && !locked && (
              <div className="sp-line">
                <select
                  value=""
                  aria-label="添加画布参考"
                  onChange={(e) => {
                    if (img) pickSource((v) => Array.from(new Set([...v, e.target.value])));
                    else addPictures([e.target.value]);
                  }}
                >
                  <option value="">从画布添加参考…</option>
                  {sources.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.title}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {img &&
              source.map((id) => (
                <div className="sp-line sp-source" key={id}>
                  <span>{sources.find((n) => n.id === id)?.title}</span>
                  <i />
                  <button onClick={() => pickSource((v) => v.filter((x) => x !== id))}>
                    <X size={13} />
                  </button>
                </div>
              ))}
            {!photos.length && !img && (
              <p>第一张选能看清走道的全景。再补各排、反向和玻璃房内景。多角度照片会合并成同一层。</p>
            )}
            {photos.length > 0 && (
              <div className="sp-thumbs">
                {photos.map((v, i) => (
                  <div key={v.sha256} data-current={i === ref}>
                    <button
                      onClick={() => {
                        preview(i);
                        tab('photo');
                        mode(undefined);
                      }}
                      title={v.name}
                    >
                      <img src={url(v.path)} alt={v.name} />
                      <small>{i === 0 && !img ? '主图' : i + 1}</small>
                    </button>
                    {!locked && (
                      <button
                        aria-label={'移除参考 ' + (i + 1)}
                        onClick={() => {
                          if (!img) reset();
                          replace(photos.filter((a) => a !== v));
                          preview(0);
                        }}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            {!locked && !img && photo && ref > 0 && (
              <button
                onClick={() => {
                  reset();
                  replace([photo, ...photos.filter((x) => x !== photo)]);
                  preview(0);
                }}
              >
                设为主图
              </button>
            )}
            {!img && (
              <>
                <h3>已知条件</h3>
                <textarea
                  aria-label="已知空间条件"
                  placeholder="写明已知面积、通道宽度、哪边是窗、每排从近到远坐谁。空位也写出来。"
                  disabled={!!locked}
                  rows={6}
                  maxLength={6000}
                  value={description}
                  onChange={(e) => describe(e.target.value)}
                />
                {!locked && (
                  <>
                    <input ref={planInput} hidden type="file" accept=".json" onChange={e=>{
                      const f = e.target.files?.[0]; e.target.value = ''; if (f) usePlan(f);
                    }}/>
                    <button className="sp-secondary" disabled={!photos.length} onClick={()=>planInput.current?.click()}>
                      导入平面参数
                    </button>
                    <button className="sp-primary" disabled={!photos.length || !ready} onClick={survey}>
                      <ScanLine size={16} />
                      {draft ? '重新分析照片' : '让导演分析空间'}
                    </button>
                    <p>
                      分析会把上方照片与条件发送给所选 Agent，可能消耗该账号额度。仅锁定后写入系列片场库。
                    </p>
                  </>
                )}
                {draft && (
                  <>
                    <h3>读图结果 · {draft.agent}</h3>
                    {draft.survey.evidence.map((v, i) => (
                      <p key={i}>{v}</p>
                    ))}
                    <h3>估测与冲突</h3>
                    {draft.survey.estimates.map((v, i) => (
                      <p key={i}>{v}</p>
                    ))}
                  </>
                )}
              </>
            )}
          </aside>

          <main>
            {!img && (
              <div className="sp-line sp-tabs">
                {(
                  [
                    ['photo', '参考照片'],
                    ['map', '工位平面图'],
                    ['3d', '三维校对'],
                    ['compare', '同机位对照'],
                  ] as const
                ).map(([v, l]) => (
                  <button
                    key={v}
                    disabled={!draft && v !== 'photo'}
                    aria-pressed={v === view}
                    onClick={() => {
                      tab(v);
                      mode(undefined);
                      if (v === 'compare') preview(0);
                    }}
                  >
                    {l}
                  </button>
                ))}
                <i />
                <small>{locked ? '固定 V' + locked.version : draft ? '未锁定' : '待分析'}</small>
              </div>
            )}
            {img && finished ? (
              <div className="sp-empty">
                <Check size={36} />
                <b>新图已保存到画布</b>
                <button
                  onClick={() => {
                    close();
                    picture(imageSource);
                  }}
                >
                  查看画布
                </button>
              </div>
            ) : img && references.size ? (
              <section className="sp-input-preview" data-testid="image-attachment-preview">
                <div className="sp-line">
                  <h3>本次发送的参考图</h3>
                  <i />
                  <small>
                    {references.size} 张 · {aspect}
                  </small>
                </div>
                <div className="sp-figures" data-many={references.size > 2}>
                  {Array.from(references.entries()).map(([file, meta], i) => (
                    <figure key={file}>
                      <img src={url(file)} alt={meta.name + ' · ' + meta.kind} />
                      <figcaption>
                        <span>{String(i + 1).padStart(2, '0')}</span>
                        <b>{meta.name}</b>
                        <i />
                        {meta.kind}
                      </figcaption>
                    </figure>
                  ))}
                </div>
                <p>
                  {references.size > 8
                    ? '参考图超过 8 张，请减少图片或拆分角色。'
                    : picks.length
                      ? '人脸参考跟随共享库。只发送主图，声音样本留在本机。'
                      : '请核对图片顺序，第一张用于确认主要构图。'}
                </p>
              </section>
            ) : view === 'map' && draft ? (
              <Plan
                draft={draft}
                seat={focus}
                select={select}
                from={from}
                to={to}
                edit={locked ? undefined : changeSeat}
              />
            ) : view === '3d' && draft && !bad ? (
              <BuiltView data={draft} series={q.seriesId} />
            ) : view === 'compare' && draft && !bad && photos.length ? (
              <div className="sp-compare">
                <div>
                  <img src={url(photos[0].path)} alt="主参考" />
                  <small>主参考 · 拍摄视角</small>
                </div>
                <div>
                  <div style={{ aspectRatio: photos[0].width + '/' + photos[0].height }}>
                    <BuiltView series={q.seriesId} data={draft} referenceOnly />
                  </div>
                  <small>重建机位 · 可旋转</small>
                </div>
              </div>
            ) : (view === '3d' || view === 'compare') && bad ? (
              <div className="sp-empty">
                <b>{issues[0]}</b>
                <button onClick={() => tab('map')}>返回平面图调整</button>
              </div>
            ) : photo ? (
              <div className="sp-picture">
                <div
                  className="sp-photo"
                  style={{
                    aspectRatio: photo.width + '/' + photo.height,
                    width: 'min(100cqw,' + (100 * photo.width) / photo.height + 'cqh)',
                  }}
                >
                  <img
                    alt="主预览"
                    src={url(photo.path)}
                    onClick={pickPoint}
                    style={{ cursor: guide ? 'crosshair' : 'default' }}
                  />
                  {ref === 0 && draft && (
                    <svg viewBox="0 0 1000 1000" preserveAspectRatio="none">
                      <path
                        d={'M0 ' + draft.survey.camera.vp[1] * 1000 + ' H1000'}
                        stroke="#ffda87"
                        strokeWidth={2}
                        strokeDasharray="6 7"
                      />
                      <circle
                        cx={1000 * draft.survey.camera.vp[0]}
                        cy={1000 * draft.survey.camera.vp[1]}
                        r={9}
                        fill="#ffcd72"
                        stroke="black"
                      />
                      {points.length === 2 && (
                        <line
                          x1={points[0][0] * 1000}
                          y1={points[0][1] * 1000}
                          x2={points[1][0] * 1000}
                          y2={points[1][1] * 1000}
                          stroke="#86ffdb"
                          strokeWidth={4}
                        />
                      )}
                      {points.map((p, i) => (
                        <circle
                          key={i}
                          cx={p[0] * 1000}
                          cy={p[1] * 1000}
                          r={10}
                          fill="#88ffed"
                          stroke="black"
                        />
                      ))}
                    </svg>
                  )}
                </div>
              </div>
            ) : (
              <div className="sp-empty">
                {img ? <ImagePlus size={43} /> : <Box size={46} />}
                <b>{img ? '从提示词或参考图开始' : '先选一张办公室全景'}</b>
                <p>
                  {img
                    ? '右侧输入描述，生成结果会成为独立图片节点。'
                    : '保留窗、玻璃隔断、通道尽头和桌椅的相互关系。'}
                </p>
                <button onClick={() => addPictures()}>
                  <ImagePlus size={15} />
                  导入参考
                </button>
              </div>
            )}
            {!img && view === 'photo' && draft && ref === 0 && !locked && (
              <div className="sp-measure">
                <div className="sp-line">
                  <button aria-pressed={guide === 'vp'} onClick={() => mode('vp')}>
                    设消失点
                  </button>
                  <button
                    aria-pressed={guide === 'measure'}
                    onClick={() => {
                      mark([]);
                      mode('measure');
                    }}
                  >
                    地面两点
                  </button>
                  <input
                    aria-label="两点实际距离"
                    type="number"
                    min={0.1}
                    max={80}
                    step={0.1}
                    value={meters}
                    onChange={(e) => setMeters(+e.target.value)}
                  />
                  <small>米</small>
                  <button
                    disabled={points.length !== 2 || !meters}
                    onClick={() => {
                      try {
                        show(calibrate(draft, { a: points[0], b: points[1], meters }));
                        mode(undefined);
                        fail('');
                        tell('已用已知距离校准镜头高度。');
                      } catch (e) {
                        fail(normalizeSpaceError(e));
                      }
                    }}
                  >
                    定标
                  </button>
                  <button aria-pressed={guide === 'seat'} disabled={!seat} onClick={() => mode('seat')}>
                    校准 {seat?.id} 落点
                  </button>
                </div>
                <p>
                  {guide === 'vp'
                    ? '点走道平行线的交会处。'
                    : guide === 'seat'
                      ? '请点该桌中心在地面上的垂直投影，仅校准沿通道位置。'
                      : guide === 'measure'
                        ? '点地面上相距已知的两个端点，填写实测间距。'
                        : '黄点是主消失点。已知距离定标依赖水平地面与估测视角。'}
                </p>
              </div>
            )}
            {!img && draft && (
              <div className="sp-line sp-summary">
                <span>{draft.seats.length} 席</span>
                <span>{draft.survey.rooms.length} 间</span>
                <i />
                <small>{locked ? '工位变动请另存新版本' : '尺寸为估算值，请核对'}</small>
              </div>
            )}
          </main>
          <aside>
            {img ? (
              <>
                <h3>画面描述</h3>
                <textarea
                  aria-label="Agent 生图要求"
                  rows={10}
                  maxLength={6000}
                  value={description}
                  onChange={(e) => describe(e.target.value)}
                  placeholder="写下构图、人物、固定家具和不得改变的细节。"
                />
                <label>
                  画幅
                  <select
                    aria-label="出图画幅"
                    value={aspect}
                    onChange={(e) => format(e.target.value as typeof aspect)}
                  >
                    {['16:9', '9:16', '1:1'].map((x) => (
                      <option value={x} key={x}>
                        {x}
                      </option>
                    ))}
                  </select>
                </label>
                <RoleBindings
                  seriesId={q.seriesId}
                  kind="Image"
                  entities={characters}
                  value={picks}
                  manual={use != null || (use === undefined && target?.characterCast != null)}
                  change={assign}
                />
                {!!audioOnly.length && <p>{audioOnly.join('、')} 为画外音，本次不发送人脸或声音。</p>}
                {target && (
                  <label>
                    <input
                      type="checkbox"
                      checked={replaceTarget}
                      onChange={(e) => chooseTarget(e.target.checked)}
                    />{' '}
                    回填「{target.title}」并保留历史版本
                  </label>
                )}
                <p>
                  {target && replaceTarget
                    ? '新版本会沿用现有连线，下游镜头需重新核对。'
                    : '生成后保存为独立图片节点。'}
                </p>
                <p>
                  使用所选 Agent
                  的原生生图工具。会发送描述、选中的参考图和上方固定人脸，可能消耗服务额度。不会提交视频。
                </p>
                <button
                  className="sp-primary"
                  disabled={!ready || !description.trim() || references.size > 8}
                  onClick={image}
                >
                  确认生成 1 张图片
                </button>
              </>
            ) : !draft ? (
              <>
                <h3>同一片场，多次拍摄</h3>
                <div className="sp-steps">
                  <ScanLine />
                  照片与测量<p>上传同一层楼的多个角度，按实际平面图补充归属。</p>
                  <Lock />
                  固定家具与工位<p>核对桌数、窗墙方向、房间和尺寸，再锁定版本。</p>
                  <Waypoints />
                  按剧本排演<p>角色可以离开自己的工位，桌子和座位保留原始坐标。</p>
                </div>
                {!!shelf.length && (
                  <button onClick={() => load(shelf[0], shelf[0])}>
                    打开最近片场
                    <ChevronRight size={15} />
                  </button>
                )}
              </>
            ) : locked ? (
              <>
                <div className="sp-line">
                  <Lock size={15} />
                  <h3>已锁定 V{locked.version}</h3>
                  <i />
                  <button
                    onClick={() => {
                      seal(undefined);
                      tab('map');
                      tell('正在编辑副本，保存后不会覆盖已拍镜头。');
                    }}
                  >
                    编辑副本
                  </button>
                </div>
                <p>
                  {locked.survey.title} · {locked.signature.slice(0, 12)}
                </p>
                <div className="sp-list">
                  {locked.seats.map((s) => (
                    <button key={s.id} aria-pressed={s.id === focus} onClick={() => select(s.id)}>
                      {seatLabel(s)}
                    </button>
                  ))}
                </div>
                <button onClick={() => produce(false)}>
                  <Box size={15} />
                  放入 3D 导演台
                </button>
                <button
                  title="导出按工位编号分组的空场模型，不含角色名、照片或剧本"
                  onClick={() =>
                    void task('正在导出固定片场', async () => {
                      const { exportFloor } = await import('../workbenches/desk/acting/glb');
                      const file = await api.exportFloorGlb(
                        { ...q, floorId: locked.id, version: locked.version },
                        await exportFloor(locked),
                      );
                      if (file) tell('空场模型已导出，桌椅按工位号分组。');
                    })
                  }
                >
                  <Download size={15} />
                  导出空场 GLB
                </button>
                <hr />
                <h3>工位对话排演</h3>
                <label>
                  剧本来源
                  <select
                    aria-label="空间剧本"
                    value={sourceId ?? ''}
                    onChange={(e) => {
                      const n = scripts.find((x) => x.id === e.target.value);
                      sourceText(n?.id);
                      if (n) scriptRoles(n.textContent || n.prompt || '');
                    }}
                  >
                    <option value="">临时剧本 · 新增节点</option>
                    {scripts.map((n) => (
                      <option value={n.id} key={n.id}>
                        {n.title}
                      </option>
                    ))}
                  </select>
                </label>
                <textarea
                  rows={6}
                  maxLength={16000}
                  aria-label="工位对话剧本"
                  value={script}
                  onChange={(e) => {
                    scriptRoles(e.target.value);
                    sourceText(undefined);
                  }}
                  placeholder="谁到谁的工位，说什么？到访人会起身，留守人原位转身。"
                />
                <div className="sp-dual">
                  {(['到访人', '留守人'] as const).map((label, i) => (
                    <label key={label}>
                      {label}
                      <select
                        aria-label={label}
                        value={i ? to : from}
                        onChange={(e) => {
                          if (i) meet(e.target.value);
                          else visit(e.target.value);
                        }}
                      >
                        <option value="">由导演选</option>
                        {occupied.map((s) => (
                          <option key={s.id} value={s.id}>
                            {seatLabel(s)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
                <label className="sp-line">
                  时长（秒）
                  <i />
                  <input
                    aria-label="排演时长"
                    type="number"
                    value={seconds}
                    min={7}
                    max={90}
                    onChange={(e) => duration(+e.target.value)}
                  />
                </label>
                <p>只向当前 Agent 发送剧本文字和席位名册。按既有坐标计算绕行，实拍前请复核表演。</p>
                <button
                  className="sp-primary"
                  disabled={
                    !ready ||
                    !script.trim() ||
                    seconds < 7 ||
                    seconds > 90 ||
                    occupied.length < 2 ||
                    (!!from && from === to)
                  }
                  onClick={() => produce(true)}
                >
                  <Waypoints size={15} />
                  让导演排演
                </button>
              </>
            ) : (
              <>
                <h3>校准尺寸 · 米</h3>
                <input
                  aria-label="空间名称"
                  value={draft.survey.title}
                  onChange={(e) => patchSurvey({ title: e.target.value })}
                  placeholder="给空间命名"
                />
                <div className="sp-dual">
                  {(Object.keys(numeric) as (keyof typeof numeric)[]).map((k) => (
                    <label key={k}>
                      {numeric[k]}
                      <input
                        type="number"
                        aria-label={numeric[k]}
                        value={draft.survey[k]}
                        min={0.1}
                        max={80}
                        step={0.05}
                        onChange={(e) => {
                          if (+e.target.value > 0) patchSurvey({ [k]: +e.target.value }, k !== 'height');
                        }}
                      />
                    </label>
                  ))}
                  <label>
                    外窗位置
                    <select
                      aria-label="外窗位置"
                      value={draft.survey.window}
                      onChange={(e) => patchSurvey({ window: e.target.value as 'left' | 'right' }, true)}
                    >
                      <option value="left">画面左侧</option>
                      <option value="right">画面右侧</option>
                    </select>
                  </label>
                  <label>
                    垂直视角 °
                    <input
                      type="number"
                      aria-label="主机位视角"
                      value={draft.survey.camera.fov}
                      step={1}
                      min={18}
                      max={95}
                      onChange={(e) =>
                        patchSurvey({ camera: { ...draft.survey.camera, fov: +e.target.value } })
                      }
                    />
                  </label>
                </div>
                <p>
                  调整排布尺寸会重新计算桌排。镜头离地 {draft.survey.camera.eye} m，
                  {draft.calibration ? '已做地面定标' : '可到参考照片中定标'}。
                </p>
                <details>
                  <summary>排数与房间比例</summary>
                  {draft.survey.rows.map((r, i) => (
                    <div key={r.side}>
                      <h4>{r.name}</h4>
                      <div className="sp-dual">
                        <label>
                          工位数
                          <input
                            type="number"
                            aria-label={r.side + '工位数'}
                            value={r.owners.length}
                            min={1}
                            max={28}
                            onChange={(e) => {
                              const n = +e.target.value;
                              if (n < 1 || n > 28 || !Number.isInteger(n)) return;
                              patchSurvey(
                                {
                                  rows: draft.survey.rows.map((old, j) =>
                                    i === j
                                      ? {
                                          ...old,
                                          owners: Array.from({ length: n }, (_, m) => old.owners[m] || ''),
                                        }
                                      : old,
                                  ),
                                },
                                true,
                              );
                            }}
                          />
                        </label>
                        <label>
                          中心间距
                          <input
                            type="number"
                            min={draft.survey.deskWidth}
                            max={5}
                            step={0.05}
                            value={r.pitch}
                            onChange={(e) => {
                              if (+e.target.value > 0)
                                patchSurvey(
                                  {
                                    rows: draft.survey.rows.map((old, j) =>
                                      i === j ? { ...old, pitch: +e.target.value } : old,
                                    ),
                                  },
                                  true,
                                );
                            }}
                          />
                        </label>
                      </div>
                    </div>
                  ))}
                  {draft.survey.rooms.map((r, i) => (
                    <label className="sp-line" key={i}>
                      {r.name}
                      <i />
                      <input
                        type="number"
                        min={0.01}
                        max={100}
                        step={0.01}
                        value={r.weight}
                        onChange={(e) => {
                          if (+e.target.value > 0)
                            patchSurvey(
                              {
                                rooms: draft.survey.rooms.map((old, j) =>
                                  i === j ? { ...old, weight: +e.target.value } : old,
                                ),
                              },
                              true,
                            );
                        }}
                      />
                    </label>
                  ))}
                </details>
                <hr />
                {seat && (
                  <>
                    <div className="sp-line">
                      <Pin size={14} />
                      <h3>工位 {seat.id}</h3>
                      <i />
                      <small>{seat.name}</small>
                    </div>
                    <label>
                      固定归属
                      <input
                        aria-label="工位归属"
                        list="sp-cast"
                        placeholder="空席"
                        value={seat.owner}
                        onChange={(e) =>
                          changeSeat({
                            ...seat,
                            owner: e.target.value,
                            entityId: undefined,
                            wardrobe: undefined,
                          })
                        }
                      />
                    </label>
                    <datalist id="sp-cast">
                      {roles.map((r) => (
                        <option key={r} value={r} />
                      ))}
                    </datalist>
                    <div className="sp-dual">
                      {(['x', 'z'] as const).map((k) => (
                        <label key={k}>
                          {k.toUpperCase()} 坐标
                          <input
                            type="number"
                            aria-label={'工位' + k}
                            step={0.05}
                            value={seat[k]}
                            onChange={(e) => changeSeat({ ...seat, [k]: +e.target.value })}
                          />
                        </label>
                      ))}
                    </div>
                    {seat.owner && (
                      <details>
                        <summary>演员造型</summary>
                        <div className="sp-line">
                          <UserRound size={15} />
                          <select
                            aria-label="发型"
                            value={(seat.wardrobe ?? costume(seat)).hair}
                            onChange={(e) =>
                              changeSeat({
                                ...seat,
                                wardrobe: {
                                  ...(seat.wardrobe ?? costume(seat)),
                                  hair: e.target.value as 'long' | 'short',
                                },
                              })
                            }
                          >
                            <option value="short">短发</option>
                            <option value="long">长发</option>
                          </select>
                          <input
                            type="color"
                            aria-label="上衣颜色"
                            value={(seat.wardrobe ?? costume(seat)).cloth}
                            onChange={(e) =>
                              changeSeat({
                                ...seat,
                                wardrobe: { ...(seat.wardrobe ?? costume(seat)), cloth: e.target.value },
                              })
                            }
                          />
                        </div>
                        <div className="sp-line">
                          {(['glasses', 'badge'] as const).map((k, i) => (
                            <label key={k}>
                              <input
                                type="checkbox"
                                checked={(seat.wardrobe ?? costume(seat))[k]}
                                onChange={(e) =>
                                  changeSeat({
                                    ...seat,
                                    wardrobe: { ...(seat.wardrobe ?? costume(seat)), [k]: e.target.checked },
                                  })
                                }
                              />{' '}
                              {i ? '工牌' : '眼镜'}
                            </label>
                          ))}
                        </div>
                      </details>
                    )}
                  </>
                )}
                {visibleCast.length > 0 && (
                  <button type="button" className="sp-secondary"
                    title="按共享库更新白模的发型、衣色、眼镜和工牌。保留手动标定的桌椅与工位。"
                    onClick={() => {
                      const seats = dressSeats(draft.seats, visibleCast);
                      const count = seats.filter((item, index) => item !== draft.seats[index]).length;
                      if (count) show({ ...draft, seats });
                      tell(count ? '已按共享库更新 ' + count + ' 位角色的白模造型，工位不变。' : '没有找到对应的出镜角色。');
                    }}>
                    同步角色造型
                  </button>
                )}
                {bad && <p className="sp-error">{issues.join('，')}</p>}
                <button className="sp-primary" disabled={bad || !draft.survey.title.trim()} onClick={freeze}>
                  <Lock size={14} />
                  {parent ? '保存并锁定新版' : '锁定系列片场'}
                </button>
              </>
            )}
          </aside>
        </div>
      </section>
      {busy && (
        <div className="sp-overlay">
          <div>
            <div className="sp-line">
              <span className="sp-loading" />
              <b>{busy}</b>
            </div>
            {approvals.map((a) => (
              <DirectorInteraction
                key={a.requestId}
                request={a}
                onDone={() => request((v) => v.filter((i) => i.requestId !== a.requestId))}
              />
            ))}
            {busy.includes('导演') || busy.includes('Agent') ? (
              <button onClick={() => void api.stopSpace()}>
                <Square size={12} />
                停止
              </button>
            ) : null}
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
