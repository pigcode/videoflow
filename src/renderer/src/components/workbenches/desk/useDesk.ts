import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { TransformControlsMode } from 'three/addons/controls/TransformControls.js';
import type { StoryEntity } from '@shared/studio-types';
import {
  cameraList,
  currentCamera,
  selectCamera,
  addCamera,
  removeCamera,
  restoreStagePose,
  updateLiveCamera,
  type Stage3DActor,
  type Stage3DScene,
  type Stage3DSnapshot,
  type CameraPreset,
  type StageEnvironment,
  dialogueScene,
} from '@shared/staging';
import {
  baseDirector,
  baseEnvironment,
  appendActor,
  dropObject,
  makeProp,
  nearestRatio,
  setPin,
  splitAction,
  starterStage,
  stageFromText,
  uid,
  withFormation,
  type Formation,
  installSet,
  type SetTemplate,
  type propTypes,
} from '@shared/stage-tools';
import { useSaveOnLeave } from '../useSaveOnLeave';
import type { Viewport, Focus, DeskMode } from './viewport';
import { editScene } from '@shared/stage-history';

export type Rail = 'scene' | 'actors' | 'cameras' | 'models' | 'lights' | 'gallery';
export interface StageProps {
  seriesId: string;
  episodeId: string;
  sceneId?: string;
  canvasId?: string;
  initialCameraId?: string;
  frameWidth?: number;
  frameHeight?: number;
  onSwitchScene?: (id: string) => void;
  onArrange?: (id?: string) => void;
  onReview?: (nodeId:string)=>void;
  onSpace?:(floorId?:string,version?:number,script?:string,seconds?:number)=>void;
  entities?: StoryEntity[];
  onClose?: () => void;
  onNotify?: (msg: string) => void;
  onSnapshotSaved?: (path: string) => void;
  onPublished?: (id: string) => void;
  command?: 'model' | 'sync' | 'actor' | 'perform' | 'references';
  incoming?: string;
  inboundPictures?: string[];
}
const roleFocus = (scene: Stage3DScene): Focus => {
  const entity = scene.actors.find((a) => !a.hidden && a.kind === 'character') ?? scene.actors[0];
  return entity ? { kind: 'object', id: entity.id } : null;
};
export function useDesk(opts: StageProps) {
  const { seriesId: s, episodeId: e } = opts;
  const [history, dispatch] = useReducer(editScene, null, () => ({
    scene: starterStage('default'),
    past: [],
    future: [],
    changedAt: 0,
  }));
  const stage = history.scene;
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [scenes, setScenes] = useState<{ id: string; title: string }[]>([]);
  const [open, setOpen] = useState(true),
    [rail, setRail] = useState<Rail>('scene');
  const [focus, setFocus] = useState<Focus>(null);
  const [tool, setTool] = useState<TransformControlsMode>('translate');
  const [mode, setMode] = useState<DeskMode>(opts.initialCameraId ? 'camera' : 'director');
  const [inspector, inspect] = useState<'props' | 'pose'>('props');
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState('');
  const [command, setCommand] = useState('');
  const [coding, setCoding] = useState(opts.command === 'model');
  const [casting, setCasting] = useState<string[] | null>(null);
  const viewport = useRef<Viewport | null>(null);
  const lastMessage = useRef<number | undefined>(undefined);
  const characters = opts.entities?.filter((a) => a.kind === 'Character') ?? [];
  const camera = currentCamera(stage);
  const cams = cameraList(stage);
  const selected = focus?.kind === 'object' ? stage.actors.find((a) => a.id === focus.id) : undefined;
  const env = stage.environment ?? baseEnvironment;
  const aspect = nearestRatio(opts.frameWidth, opts.frameHeight);
  const note = useCallback((text: string) => {
    clearTimeout(lastMessage.current);
    setMessage(text);
    lastMessage.current = window.setTimeout(() => setMessage(''), 4500);
  }, []);
  const report = useCallback(
    (err: unknown) => note((err instanceof Error ? err.message : String(err)).replace(/^.*?Error: /, '')),
    [note],
  );
  useEffect(() => () => clearTimeout(lastMessage.current), []);
  const source = useRef(opts);
  source.current = opts;
  useEffect(() => {
    let live = true;
    if (!window.videoflow) return;
    setReady(false);
    void (async () => {
      const api = window.videoflow;
      const choices = await api.listStage3DScenes(s, e);
      const id = opts.sceneId ?? choices.find((r) => r.id === 'default')?.id ?? choices[0]?.id ?? 'default';
      const config = source.current;
      const exists = choices.some((c) => c.id === id);
      let scene = exists
        ? await api.loadStage3DScene(s, e, id)
        : starterStage(
            id,
            aspect,
            config.entities?.filter((x) => x.kind === 'Character'),
          );
      if (!exists && config.incoming)
        scene = stageFromText(
          scene,
          config.incoming,
          config.entities?.filter((x) => x.kind === 'Character'),
        );
      if (config.initialCameraId && cameraList(scene).some((c) => c.id === config.initialCameraId))
        scene = selectCamera(scene, config.initialCameraId);
      if (!live) return;
      setScenes(choices);
      setCommand(config.incoming || scene.description || '');
      dispatch({ type: 'loaded', scene });
      setDirty(!exists && !!config.incoming);
      setFocus(config.initialCameraId ? { kind: 'camera', id: currentCamera(scene).id } : roleFocus(scene));
      setReady(true);
    })().catch((err) => {
      if (live) setLoadError(err instanceof Error ? err.message : String(err));
    });
    return () => {
      live = false;
    };
  }, [s, e, opts.sceneId, aspect]);
  const change = useCallback((next: Stage3DScene, key?: string) => {
    const prev=latest.current;
    if(prev.space){
      for(const a of prev.actors.filter(a=>a.fixture||a.seatId)){
        const actual=next.actors.find(b=>b.id===a.id);
        if(!next.space||!actual||JSON.stringify([a.pos,a.rot,a.scale,a.seatId,a.hidden,a.name,a.entityId,a.pose,a.fixture,a.color])!==JSON.stringify([actual.pos,actual.rot,actual.scale,actual.seatId,actual.hidden,actual.name,actual.entityId,actual.pose,actual.fixture,actual.color])){
          note('工位和家具已经锁定，请用表演动作走位，或从「空间与工位」编辑副本。');return;
        }
      }
    }
    dispatch({ type: 'edit', scene: next, key, time: Date.now() });
    setDirty(true);
  }, []);
  const setScene = (patch: Partial<Stage3DScene>, key?: string) => change({ ...stage, ...patch }, key);
  const changeEnv = (patch: Partial<StageEnvironment>, key?: string) =>
    setScene({ environment: { ...env, ...patch } }, key);
  const saveFile = useCallback(
    (doc: Stage3DScene) => window.videoflow.saveStage3DScene(s, e, { ...doc, snapshots: [] }),
    [s, e],
  );
  useSaveOnLeave(stage, dirty && ready, saveFile, opts.onNotify);
  const latest = useRef(stage);
  latest.current = stage;
  async function save(show = false) {
    const current = latest.current;
    const stored = await saveFile(current);
    if (latest.current === current) setDirty(false);
    setScenes((list) => [...list.filter((v) => v.id !== stored.id), { id: stored.id, title: stored.title }]);
    if (show) note('已保存「' + stored.title + '」');
    return stored;
  }
  useEffect(() => {
    if (!dirty || !ready) return;
    const timer = setTimeout(() => void save().catch(report), 820);
    return () => clearTimeout(timer);
  }, [stage, dirty, ready, report]);
  function captured(next: Stage3DScene) {
    dispatch({ type: 'captured', scene: next });
    setDirty(false);
  }
  function undo(back = true) {
    if (back ? !history.past.length : !history.future.length) return;
    dispatch({ type: back ? 'undo' : 'redo' });
    setDirty(true);
    const dest = (back ? history.past : history.future).at(-1)!;
    if (focus && ![...dest.actors, ...cameraList(dest)].some((a) => a.id === focus.id))
      setFocus(roleFocus(dest));
  }
  function show(tab: Rail) {
    setOpen(true);
    setRail(tab);
  }
  function select(f: Focus) {
    setFocus(f);
    inspect('props');
    if (f?.kind === 'camera' && f.id !== camera.id) change(selectCamera(stage, f.id));
  }
  function selectCameraView(id: string) {
    select({ kind: 'camera', id });
    setMode('camera');
  }
  function patchActor(id: string, patch: Partial<Stage3DActor>, key?: string) {
    setScene({ actors: stage.actors.map((a) => (a.id === id ? { ...a, ...patch } : a)) }, key && id + key);
  }
  function drop(id: string) {
    change(dropObject(stage, id));
    if (id === focus?.id) setFocus(null);
  }
  function addProp(kind: (typeof propTypes)[number], source?: Stage3DActor) {
    const actor = source
      ? {
          ...source,
          id: uid('prop'),
          pos: [source.pos[0] + 0.48, source.pos[1], source.pos[2] + 0.38] as Stage3DActor['pos'],
          hidden: false,
          name: source.name + ' 副本',
        }
      : makeProp(kind, { pos: [0, 0, 1] });
    setScene({ actors: [...stage.actors, actor] });
    setFocus({ kind: 'object', id: actor.id });
    inspect('props');
    setMode('director');
  }
  function addPerson() {
    try {
      const uncast = characters.find((c) => !stage.actors.some((a) => a.entityId === c.id));
      const next = appendActor(stage, uncast);
      change(next);
      setFocus({ kind: 'object', id: next.actors.at(-1)!.id });
      inspect('props');
      setMode('director');
    } catch (err) {
      report(err);
    }
  }
  function changeCam(id: string, patch: Partial<CameraPreset>, key?: string) {
    change(setPin(stage, id, patch), key && id + key);
  }
  function removeCam(id: string) {
    if (cams.length <= 1) {
      note('至少保留一个机位');
      return;
    }
    const next = removeCamera(stage, id);
    const { a, b, seconds } = splitAction(next);
    next.move = { first: a.id, last: b.id, seconds };
    change(next);
    if (focus?.id === id) setFocus({ kind: 'camera', id: currentCamera(next).id });
  }
  function storeView(fresh: boolean) {
    let next = fresh ? addCamera(stage, 'Cam ' + (cams.length + 1) + ' 机位') : stage;
    const id = currentCamera(next).id;
    const pose = viewport.current?.pose() ?? stage.camera;
    next = updateLiveCamera(next, pose);
    change(next);
    setFocus({ kind: 'camera', id });
    note(fresh ? '已保存当前视角为新机位' : '已用视口构图更新机位');
  }
  function moveEnd(side: 'first' | 'last', id: string) {
    const { a, b, seconds } = splitAction(stage);
    const first = side === 'first' ? id : id === a.id ? b.id : a.id;
    const last = side === 'last' ? id : id === b.id ? a.id : b.id;
    setScene({ move: { first, last, seconds } });
  }
  function restore(snap: Stage3DSnapshot) {
    const next = restoreStagePose(stage, snap);
    change(next);
    setMode('camera');
    setFocus({ kind: 'camera', id: currentCamera(next).id });
    note('已恢复拍摄时的布置，可撤销');
  }
  function changeSet(kind: SetTemplate) {
    const next = installSet(stage, kind);
    change(next);
    setMode('director');
    setFocus(roleFocus(next));
    show('scene');
    note('已装入离线布景。撤销可还原原有布置');
  }
  function form(id: Formation) {
    const next = withFormation(stage, id);
    change(next);
    setMode('director');
    setFocus(roleFocus(next));
    inspect('props');
  }
  function build() {
    try {
      const next = stageFromText(stage, command, characters);
      change(next);
      setMode('director');
      setFocus(roleFocus(next));
      inspect('props');
      show('scene');
      note('已根据描述搭景，可调整道具、姿势与机位');
    } catch (error) {
      report(error);
    }
  }
  async function newScene(pair?: string[], empty = false) {
    if (!opts.onSwitchScene) return;
    if (!empty && !pair && characters.length > 2) {
      setCasting(characters.slice(0, 2).map((r) => r.id));
      return;
    }
    const cast = pair ? pair.map((id) => characters.find((c) => c.id === id)!) : characters.slice(0, 2);
    const room = empty
      ? starterStage(uid('set'), aspect, cast)
      : dialogueScene(
          uid('dialogue'),
          [cast[0]?.name ?? '角色甲', cast[1]?.name ?? '角色乙'],
          cast.map((c) => c.id),
        );
    room.title = (empty ? '虚拟片场 ' : '隔桌对谈 ') + (scenes.length + 1);
    if (!empty) room.director = { ...baseDirector, pos: [1.12, 2.19, 4.59] };
    try {
      await saveFile(room);
      setCasting(null);
      opts.onSwitchScene(room.id);
    } catch (err) {
      report(err);
    }
  }
  return {
    s,
    e,
    opts,
    stage,
    env,
    aspect,
    camera,
    cams,
    selected,
    characters,
    dirty,
    ready,
    scenes,
    focus,
    mode,
    tool,
    rail,
    open,
    command,
    inspector,
    message,
    loadError,
    coding,
    casting,
    viewport,
    setOpen,
    show,
    select,
    setMode,
    setTool,
    setCommand,
    inspect,
    setCoding,
    setCasting,
    note,
    report,
    save,
    change,
    changeCam,
    setScene,
    changeEnv,
    canUndo: !!history.past.length,
    canRedo: !!history.future.length,
    undo,
    patchActor,
    drop,
    addProp,
    addPerson,
    removeCam,
    storeView,
    moveEnd,
    restore,
    selectCameraView,
    form,
    changeSet,
    build,
    newScene,
    captured,
  };
}
export type Desk = ReturnType<typeof useDesk>;
