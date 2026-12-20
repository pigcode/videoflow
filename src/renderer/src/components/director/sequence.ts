import { scriptSpace, type SpaceLaunch } from '@shared/space/types';
import type { FrameScope } from '@shared/keyframes';
import type { SeriesDetail } from '@shared/studio-types';
import { nearestRatio, uid } from '@shared/stage-tools';
import { planShots } from '@shared/control/plan';
import { actors, inheritStyle, transferMatches } from '@shared/control/reuse';
import { renderControls } from '../workbenches/desk/control/render';

export interface SceneFlow {
  seriesId: string;
  episodeId: string;
  canvasId: string;
}
export async function openSequence(
  q: SceneFlow,
  detail: SeriesDetail,
  requested: string | undefined,
  intent: 'rehearse' | 'stills',
  note: (s: string) => void,
  stopped: () => boolean,
  seconds?: number,
  route?:import('@shared/director-choice').Route,
  studio?: (launch:SpaceLaunch)=>void,
) {
  const api = window.videoflow;
  const { seriesId: s, episodeId: e, canvasId: c } = q;
  const doc = await api.getCanvas(s, e, c);
  const picked = requested ? doc.nodes.find((a) => a.id === requested) : undefined;
  if (requested && !picked) throw new Error('当前画布没有选中的节点');
  const fromScript = !!picked && ['Script', 'Text'].includes(picked.kind);
  const prior = picked?.shotMeta?.blocking?.control;
  if (intent === 'stills' && prior) {
    const sceneId = picked!.shotMeta!.blocking!.view.sceneId;
    return {
      scope: { ...q, sceneId, release: prior.release } as FrameScope,
      nodeId: requested!,
      sceneId,
      key: prior.shot,
    };
  }
  const scenes = doc.nodes.filter((x) => x.kind === 'Stage3D' && x.stage3d?.sceneId && !x.stage3d.snapshotId);
  const linked = scenes
    .slice()
    .reverse()
    .find((a) => doc.edges.some((x) => x.fromNodeId === requested && x.toNodeId === a.id));
  const previous = fromScript ? linked : (scenes.find((n) => n.id === requested) ?? scenes.at(-1));
  let sceneId = previous?.stage3d?.sceneId;
  let nodeId = previous?.id;
  let scene = sceneId ? await api.loadStage3DScene(s, e, sceneId) : undefined;
  const input = fromScript
    ? picked
    : !scene?.performance
      ? doc.nodes.filter((n) => n.kind === 'Script').at(-1)
      : undefined;
  if (
    input &&
    (!scene?.performance ||
      scene.performance.script.trim() !== (input.textContent || input.prompt || '').trim() ||
      (seconds !== undefined && seconds !== scene.performance.seconds))
  ) {
    if(studio){
      const floor=scene?.space?.floor??scriptSpace(input.textContent||input.prompt||'',await api.spaceLibrary(s));
      if(floor){
        if(stopped())throw Error('已停止排演');
        studio({mode:'space',route,scriptId:input.id,floorId:floor.id,version:floor.version,seconds:seconds??scene?.performance?.seconds});
        return;
      }
    }
    note('正在由剧本创建排演版本');
    const created = await api.prepareStage({ ...q, nodeId: input.id, seconds,route });
    nodeId = created.nodeId;
    sceneId = created.sceneId;
    scene = await api.loadStage3DScene(s, e, sceneId);
  }
  if (!scene || !nodeId || !sceneId || !scene.performance) throw new Error('请先选中剧本或已经排演的片场');
  if (intent === 'rehearse') {
    if(scene.space&&studio&&fromScript){
      const f=scene.space.floor;
      studio({mode:'space',route,scriptId:picked?.id,floorId:f.id,version:f.version,seconds:seconds??scene.performance.seconds});
      return;
    }
    return { nodeId, sceneId };
  }
  if (stopped()) throw new Error('已停止排演');
  const ep = await api.getEpisode(s, e);
  const aspect = nearestRatio(ep.master.width, ep.master.height);
  const { history, sceneSignature } = await api.controlLibrary(s, { episodeId: e, sceneId });
  const expected = planShots(scene, scene.performance, aspect).length;
  // Opening an old video node deliberately keeps its frozen version. Preparing a scene
  // requires a complete match with the current camera, pose, cut list and aspect.
  const priorRelease = history.find(
    (x) =>
      x.episodeId === e &&
      x.sceneId === sceneId &&
      x.performanceId === scene!.performance!.id &&
      x.signature === sceneSignature &&
      transferMatches(scene!,detail.entities,x)&&
      x.count === expected &&
      nearestRatio(x.width, x.height) === aspect,
  );
  const sceneScope = { ...q, sceneId };
  let release = priorRelease?.id;
  if (!release) {
    const roles = actors(scene);
    const compatible =
      history.find((h) => h.episodeId === e && h.sceneId === sceneId) ??
      history.find((h) => h.assets.some((a) => a.entityId && roles.some((r) => a.entityId === r.entityId)));
    const settings = {
      style: inheritStyle(scene, detail.entities, compatible),
      aspect,
      density: 'preview' as const,
      steps: 8 as const,
      seed: 100000 + parseInt(uid('frame').slice(-4), 16),
      sound: !!scene.performance.dialogue,
      mode: 'auto' as const,
      strength: 1,
    };
    const result = await renderControls(
      { ...sceneScope, performanceId: scene.performance.id, settings },
      scene,
      (label, v) => note(label + ' · ' + Math.floor(v * 100) + '%'),
      stopped,
    );
    release = result.info.id;
  }
  if (stopped()) throw Error('已取消准备');
  const scope = { ...sceneScope, release };
  const result = await api.draftControl(scope);
  return { nodeId: result.nodes[0] || nodeId, sceneId, scope };
}
