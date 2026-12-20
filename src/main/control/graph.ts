import { buildMinimaxH3Ref2vaWorkflow } from '../providers/comfyui';
import type { H3Workflow, ShotFiles } from '@shared/control/types';
import type { TransferSettings } from '@shared/control/plan';
import { renderSize } from '@shared/control/plan';

type Link = [string, number];
function video(w: H3Workflow, id: number, file: string): Link {
  w[id] = { class_type: 'LoadVideo', inputs: { file } };
  w[id + 1] = { class_type: 'GetVideoComponents', inputs: { video: [String(id), 0] } };
  return [String(id + 1), 0];
}
function save(w: H3Workflow, images: Link, prefix: string, audio?: Link) {
  w['80'] = { class_type: 'CreateVideo', inputs: { images, fps: 24, ...(audio ? { audio } : {}) } };
  w['81'] = {
    class_type: 'SaveVideo',
    inputs: { video: ['80', 0], filename_prefix: 'video/' + prefix, format: 'auto', codec: 'auto' },
  };
}

// No sampler or checkpoint. Run this API graph on a CPU instance to verify
// Comfy's own loader, frame selection, decoder and MP4 writer end to end.
export function checkGraph(shot: ShotFiles, kind: 'depth' | 'pose' | 'clay' | 'matte' = shot.mode) {
  const w: H3Workflow = {};
  const image = video(w, 40, shot.clips[kind]);
  w['42'] = {
    class_type: 'ImageFromBatch',
    inputs: { image, batch_index: shot.head, length: shot.end - shot.start },
  };
  save(w, ['42', 0], 'proof_' + shot.key + '_' + kind);
  return w;
}
export type Repair = 'hands' | 'face' | 'paper';
export function jobGraph(shot: ShotFiles, settings: TransferSettings, repair?: Repair, anchor?: string) {
  const [width, height] = renderSize(settings.aspect, settings.density);
  const { key, mode, clips, voices, prompt, refs, seed, sound, length } = shot;
  const target = repair === 'face' ? 'pose' : repair ? 'depth' : mode;
  if (anchor && refs.length >= 9) throw new Error('请给构图定帧预留一个参考图位置');
  const graph = buildMinimaxH3Ref2vaWorkflow({
    width,
    height,
    seed,
    length,
    steps: settings.steps,
    refImages: anchor ? [...refs, anchor] : refs,
    refAudios: voices,
    prompt,
    ...(anchor ? { anchorIndex: refs.length } : {}),
    motion: {
      kind: target,
      path: clips[target],
      strength: settings.strength,
      ...(sound ? { audioPath: sound } : {}),
      anchorFrame: shot.head,
    },
  });
  graph['17'].inputs.filename_prefix = 'video/' + key + (repair ? '_fix_' + repair : '_live');
  if (repair) {
    const original = video(graph, 130, key + '_candidate.mp4');
    const matte = video(graph, 132, clips.matte);
    graph['134'] = {
      class_type: 'ImageToMask',
      inputs: { image: matte, channel: repair === 'face' ? 'blue' : repair === 'paper' ? 'green' : 'red' },
    };
    graph['135'] = {
      class_type: 'GrowMask',
      inputs: {
        mask: ['134', 0],
        expand: repair === 'paper' ? 0 : Math.round(width * 0.012),
        tapered_corners: true,
      },
    };
    const control = graph['104'].inputs;
    control.source_video = original;
    control.mask = ['135', 0];
    // Guarantee all pixels outside the selected region come from the
    // candidate in the uncompressed composite, independent of model drift.
    graph['136'] = {
      class_type: 'ImageCompositeMasked',
      inputs: {
        destination: original,
        source: ['14', 0],
        x: 0,
        y: 0,
        resize_source: false,
        mask: ['135', 0],
      },
    };
    graph['16'].inputs.images = ['136', 0];
  }
  return graph;
}

// Two independent model patches chained through the MODEL socket. This is an
// opt-in experiment, not a replacement for the single-control baseline.
export function dualControl(shot: ShotFiles, settings: TransferSettings, edges = false) {
  const g = jobGraph(shot, settings);
  const signal = video(
    g,
    150,
    edges ? shot.clips.clay : shot.mode === 'depth' ? shot.clips.pose : shot.clips.depth,
  );
  if (edges)
    g['152'] = { class_type: 'Canny', inputs: { image: signal, low_threshold: 0.11, high_threshold: 0.25 } };
  g['153'] = {
    class_type: 'MiniMaxH3FunControlNetApply',
    inputs: {
      model: ['104', 0],
      vae: ['4', 0],
      model_patch: ['103', 0],
      strength: 0.38,
      start_percent: 0,
      end_percent: 0.84,
      control_video: edges ? ['152', 0] : signal,
    },
  };
  g['9'].inputs.model = ['153', 0];
  g['12'].inputs.model = ['153', 0];
  g['17'].inputs.filename_prefix = 'video/' + shot.key + (edges ? '_edges' : '_dual');
  return g;
}

// Once a live candidate matches the approved paper corners, the signed
// surface can be replaced in screen space. The matte excludes fingers, lid
// and pen. No diffusion, optical-flow assumption or text regeneration.
export function documentComposite(shot: ShotFiles) {
  const g: H3Workflow = {};
  const original = video(g, 130, shot.key + '_candidate.mp4');
  const matte = video(g, 132, shot.clips.matte);
  const plate = video(g, 140, shot.clips.clay);
  g['134'] = { class_type: 'ImageToMask', inputs: { image: matte, channel: 'green' } };
  g['135'] = { class_type: 'GrowMask', inputs: { mask: ['134', 0], expand: -1, tapered_corners: true } };
  g['136'] = {
    class_type: 'ImageCompositeMasked',
    inputs: { destination: original, source: plate, x: 0, y: 0, resize_source: false, mask: ['135', 0] },
  };
  if (shot.sound) g['145'] = { class_type: 'LoadAudio', inputs: { audio: shot.sound } };
  save(g, ['136', 0], shot.key + '_plate', shot.sound ? ['145', 0] : undefined);
  return g;
}
