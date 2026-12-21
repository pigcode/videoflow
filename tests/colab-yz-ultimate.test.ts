import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Hono } from 'hono';
import {
  buildRemoteH3DeployPython,
  selectCustomNodesForPreset,
  selectH3ComponentsForPreset,
  selectWorkflowsForPreset,
} from '../server/colab/colab-deploy.ts';
import { ColabCliRunner } from '../server/colab/colab-runner.ts';
import { downloadComfyOutputWithRetry, pollComfyHistory } from '../server/colab/comfy-transfer.ts';
import { parseWebAssignment } from '../server/colab/colab-web.ts';
import {
  DEFAULT_COMFY_H3_WEIGHTS,
  tryBuildNativeComfyH3Workflow,
} from '../server/colab/h3-comfy-workflow.ts';
import { registerLocalComputeRoutes } from '../server/colab/routes.ts';
import { connectLocalH3Provider } from '../server/providers/h3-connect.ts';
import { listLocalVideoModels } from '../server/providers/local-video.ts';
import { ProviderService } from '../server/providers/store.ts';

function fakeChildProcess(): ChildProcess & EventEmitter {
  const child = new EventEmitter() as ChildProcess & EventEmitter;
  Object.assign(child, {
    pid: 888888,
    exitCode: null,
    signalCode: null,
    kill() {
      Object.assign(child, { exitCode: 0 });
      child.emit('exit', 0, null);
      return true;
    },
  });
  return child;
}

describe('YZ Ultimate Hybrid + SelfLift Colab preset', () => {
  it('selects all 13 verified components, 5 custom nodes, and 2 workflows with mirror rewrite and restart guard', () => {
    const comps = selectH3ComponentsForPreset('yz-ultimate');
    assert.equal(comps.length, 13);
    const names = comps.map((c) => c.filename);
    assert.ok(names.includes(DEFAULT_COMFY_H3_WEIGHTS.hybridUnet));
    assert.ok(names.includes(DEFAULT_COMFY_H3_WEIGHTS.singularityV3Unet));
    assert.ok(names.includes(DEFAULT_COMFY_H3_WEIGHTS.dmadLora));
    assert.ok(names.includes(DEFAULT_COMFY_H3_WEIGHTS.selfLiftUpscaler));
    assert.ok(names.includes('taeh3.safetensors'));
    assert.ok(names.includes('taeh3_full.safetensors'));
    assert.ok(names.includes('motion_speed_slider_mmh3_v1.1.safetensors'));
    assert.ok(names.includes('H3_Combat_V2.safetensors'));
    assert.ok(names.includes('H3_Fight_Flow_V1.safetensors'));
    assert.ok(names.includes('Motion_Repair_V2.safetensors'));
    assert.ok(names.includes(DEFAULT_COMFY_H3_WEIGHTS.clipName));
    assert.ok(names.includes(DEFAULT_COMFY_H3_WEIGHTS.videoVae));
    assert.ok(names.includes(DEFAULT_COMFY_H3_WEIGHTS.audioVae));

    const taeh3Full = comps.find((c) => c.filename === 'taeh3_full.safetensors');
    const motionSlider = comps.find((c) => c.filename === 'motion_speed_slider_mmh3_v1.1.safetensors');
    assert.equal(
      taeh3Full?.url,
      'https://raw.githubusercontent.com/pigcode/videoflow-h3-assets/main/models/vae_approx/taeh3_full.safetensors',
    );
    assert.equal(
      motionSlider?.url,
      'https://raw.githubusercontent.com/pigcode/videoflow-h3-assets/main/models/loras/motion_speed_slider_mmh3_v1.1.safetensors',
    );

    const nodes = selectCustomNodesForPreset('yz-ultimate');
    assert.deepEqual(
      nodes.map((n) => n.dirName),
      ['comfyui-SelfLift', 'ComfyUI-KJNodes', 'ComfyUI-VideoHelperSuite', 'Goohaitools-comfyui', 'ComfyUI_Text_Translation'],
    );
    assert.equal(selectCustomNodesForPreset('recommended').length, 0);

    const workflows = selectWorkflowsForPreset('yz-ultimate');
    assert.deepEqual(
      workflows.map((w) => w.filename),
      ['minimax-h3-yz-ultimate-v2-colab-a100.json', 'minimax-h3-yz-ultimate-v2.json'],
    );
    assert.equal(selectWorkflowsForPreset('recommended').length, 0);

    const cnPy = buildRemoteH3DeployPython({ preset: 'yz-ultimate', mirror: 'cn' });
    assert.ok(cnPy.includes('https://hf-mirror.com/smhfacct/Minimax-H3-fl2va-ref2va-hybrid-models/'));
    assert.ok(cnPy.includes('https://hf-mirror.com/DataifyResearch/Minimax-h3_Singularity_V3/'));
    assert.ok(cnPy.includes('"singularity"'));
    assert.ok(cnPy.includes('https://hf-mirror.com/myangaa/DMAD/'));
    assert.ok(cnPy.includes('https://hf-mirror.com/Alissonerdx/Minimax-H3-ComfyUI/'));
    assert.ok(cnPy.includes('https://raw.githubusercontent.com/pigcode/videoflow-h3-assets/main/models/vae_approx/taeh3_full.safetensors'));
    assert.ok(cnPy.includes('https://raw.githubusercontent.com/pigcode/videoflow-h3-assets/main/models/loras/motion_speed_slider_mmh3_v1.1.safetensors'));
    assert.ok(cnPy.includes('https://raw.githubusercontent.com/pigcode/videoflow-h3-assets/main/workflows/minimax-h3-yz-ultimate-v2-colab-a100.json'));
    assert.ok(cnPy.includes('https://raw.githubusercontent.com/pigcode/videoflow-h3-assets/main/workflows/minimax-h3-yz-ultimate-v2.json'));
    assert.ok(!cnPy.includes('hf-mirror.com/pigcode/'));
    assert.ok(cnPy.includes('"user", "default", "workflows"'));
    assert.ok(cnPy.includes('git", "clone", "--depth", "1"'));
    assert.ok(cnPy.includes('Restarting ComfyUI'));
    assert.ok(cnPy.includes('SelfLiftH3Sampler'));
  });

  it('builds Hybrid + DMAD + BlockSparseAttention + SigmaShift + SelfLiftH3Sampler graph and supports standard opt-out', () => {
    const objectInfo: Record<string, unknown> = {
      MiniMaxH3ImageToVideo: {},
      MiniMaxH3ReferenceToVideo: { input: { required: { ref_image_size: [['match', 'max']] } } },
      MiniMaxH3AddGuide: {},
      BlockSparseAttention: {},
      MiniMaxH3SigmaShift: {},
      ConditioningZeroOut: {},
      SelfLiftH3Sampler: {
        input: { required: { upscaler_model: [['none', DEFAULT_COMFY_H3_WEIGHTS.selfLiftUpscaler]] } },
      },
      LoadAudio: {},
      CreateVideo: {},
      SaveVideo: {},
      UNETLoader: {
        input: {
          required: {
            unet_name: [
              [
                DEFAULT_COMFY_H3_WEIGHTS.fl2vaUnet,
                DEFAULT_COMFY_H3_WEIGHTS.ref2vaUnet,
                DEFAULT_COMFY_H3_WEIGHTS.hybridUnet,
              ],
            ],
          },
        },
      },
      LoraLoaderModelOnly: {
        input: {
          required: {
            lora_name: [
              [
                DEFAULT_COMFY_H3_WEIGHTS.fl2vaLora8Step,
                DEFAULT_COMFY_H3_WEIGHTS.ref2vaLora8Step,
                DEFAULT_COMFY_H3_WEIGHTS.dmadLora,
              ],
            ],
          },
        },
      },
      CLIPLoader: { input: { required: { clip_name: [[DEFAULT_COMFY_H3_WEIGHTS.clipName]] } } },
      VAELoader: {
        input: {
          required: {
            vae_name: [[DEFAULT_COMFY_H3_WEIGHTS.videoVae, DEFAULT_COMFY_H3_WEIGHTS.audioVae]],
          },
        },
      },
    };

    const yzWf = tryBuildNativeComfyH3Workflow(objectInfo, {
      model: 'local/minimax-h3-ref2va',
      prompt: 'Two characters debating in an office',
      width: 720,
      height: 1280,
      frames: 124,
      fps: 24,
      seed: 77,
      refImageNames: ['a.png', 'b.png'],
      refAudioNames: ['voice.wav'],
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;

    assert.equal(yzWf['1']?.inputs.unet_name, DEFAULT_COMFY_H3_WEIGHTS.hybridUnet);
    assert.equal(yzWf['2']?.inputs.lora_name, DEFAULT_COMFY_H3_WEIGHTS.dmadLora);
    assert.equal(yzWf['2']?.inputs.strength_model, 0.8);
    assert.equal(yzWf['6']?.class_type, 'BlockSparseAttention');
    assert.equal(yzWf['6']?.inputs.selection, 'sol-attn');
    assert.equal(yzWf['6']?.inputs['selection.tau'], 1.3);
    assert.equal(yzWf['7']?.class_type, 'MiniMaxH3SigmaShift');
    assert.equal(yzWf['7']?.inputs.shift_video, 12.0);
    assert.equal(yzWf['7']?.inputs.shift_audio, 3.0);
    assert.equal(yzWf['8']?.class_type, 'MiniMaxH3ReferenceToVideo');
    assert.equal(yzWf['8']?.inputs.width, 768);
    assert.equal(yzWf['8']?.inputs.height, 1344);
    assert.equal(yzWf['9']?.class_type, 'ConditioningZeroOut');
    assert.equal(yzWf['11']?.inputs.sampler_name, 'euler');
    assert.equal(yzWf['12']?.inputs.scheduler, 'simple');
    assert.equal(yzWf['12']?.inputs.steps, 12);
    assert.equal(yzWf['13']?.class_type, 'SelfLiftH3Sampler');
    assert.equal(yzWf['13']?.inputs.transition_step, 6);
    assert.equal(yzWf['13']?.inputs.lowres_scale, 0.6);
    assert.equal(yzWf['13']?.inputs.upscaler_model, DEFAULT_COMFY_H3_WEIGHTS.selfLiftUpscaler);
    assert.deepEqual(yzWf['13']?.inputs.model, ['7', 0]);

    const stdWf = tryBuildNativeComfyH3Workflow(objectInfo, {
      model: 'local/minimax-h3-ref2va',
      prompt: 'Standard fallback',
      width: 480,
      height: 864,
      frames: 124,
      fps: 24,
      seed: 12,
      refImageNames: ['a.png'],
      pipeline: 'standard',
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;

    assert.equal(stdWf['1']?.inputs.unet_name, DEFAULT_COMFY_H3_WEIGHTS.ref2vaUnet);
    assert.equal(stdWf['13']?.class_type, 'SamplerCustomAdvanced');
    assert.equal(stdWf['6'], undefined);
  });

  it('accepts preset=yz-ultimate on POST /colab/deploy route', async (t) => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-yz-route-'));
    const mockComfy = createHttpServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/system_stats') {
        res.end(JSON.stringify({ system: { comfyui_version: '0.49.0' }, devices: [{ name: 'NVIDIA A100' }] }));
        return;
      }
      res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
    });
    await new Promise<void>((r) => mockComfy.listen(0, '127.0.0.1', () => r()));
    const port = (mockComfy.address() as { port: number }).port;
    const webLine = '[?] m-s-yz01 | Hardware: A100 | Variant: GPU';
    const parsedWeb = parseWebAssignment(webLine)!;
    let capturedSource = '';
    const runner = new ColabCliRunner({
      findBinaryFn: (name) => (name === 'colab' || name === 'ssh' ? `/mock/bin/${name}` : null),
      execCommandFn: async (_file, args) => {
        if (args[0] === 'version') return { stdout: 'colab 0.8.1\n', stderr: '' };
        if (args[0] === 'sessions') return { stdout: `${webLine}\n`, stderr: '' };
        if (args[0] === 'usage') return { stdout: 'Active assignments: 1\nUsage rate: 13.10 /hr\n', stderr: '' };
        return { stdout: '', stderr: '' };
      },
      execPythonFn: async ({ pythonSource, onLine }) => {
        capturedSource = pythonSource;
        const done = '[OTV_DEPLOY_DONE] {"ok":true,"installedModels":["minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors"],"installedCustomNodes":["comfyui-SelfLift"]}';
        onLine?.(done);
        return { stdout: `${done}\n`, stderr: '' };
      },
      spawnFn: () => fakeChildProcess(),
      waitForEngineFn: async () => ({ engine: 'comfyui', ready: true, version: '0.49.0', device: 'A100', running: 0, pending: 0 }),
    });
    t.after(async () => {
      await runner.disposeAll();
      await new Promise<void>((r) => mockComfy.close(() => r()));
      await rm(tmp, { recursive: true, force: true });
    });

    const origForward = runner.startPortForward.bind(runner);
    runner.startPortForward = (opts) => origForward({ ...opts, localPort: port });

    const providers = new ProviderService(path.join(tmp, 'config.json'));
    const api = new Hono();
    registerLocalComputeRoutes({
      api,
      runner,
      providers,
      repoRoot: path.resolve('.'),
      initialPolicy: undefined,
      h3Enabled: () => true,
      unavailable: (c) => c.json({ error: 'disabled' }, 503),
    });

    const res = await api.request('/colab/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: parsedWeb.name, preset: 'yz-ultimate', mirror: 'default' }),
    });
    assert.ok(res.status === 200 || res.status === 202);
    const done = await runner.deploy.waitForCurrent();
    assert.equal(done.phase, 'ready', done.error ?? '');
    assert.equal(done.preset, 'yz-ultimate');
    assert.ok(capturedSource.includes('comfyui-SelfLift'));
    assert.ok(capturedSource.includes(DEFAULT_COMFY_H3_WEIGHTS.hybridUnet));
  });

  it('exposes unified Hybrid and Singularity V3 only on comfyui and runs all 4 modes on both models', () => {
    const comfyModels = listLocalVideoModels({
      id: 'local-minimax-h3',
      kind: 'local-video',
      name: 'Local MiniMax H3 (Free)',
      enabled: true,
      baseUrl: 'http://127.0.0.1:8188',
      notes: 'engine=comfyui',
    });
    assert.equal(comfyModels[0]?.id, 'local/minimax-h3-hybrid');
    assert.deepEqual(comfyModels[0]?.supportedModes, [
      'text-to-video',
      'image-to-video',
      'first-last-frame',
      'reference-to-video',
    ]);
    assert.equal(comfyModels[0]?.supportsFirstLastFrame, true);
    assert.equal(comfyModels[0]?.supportsReferenceImages, true);
    assert.equal(comfyModels[0]?.capabilities?.maxInputImages, 9);

    assert.equal(comfyModels[1]?.id, 'local/minimax-h3-singularity-v3');
    assert.deepEqual(comfyModels[1]?.supportedModes, [
      'text-to-video',
      'image-to-video',
      'first-last-frame',
      'reference-to-video',
    ]);
    assert.equal(comfyModels[1]?.supportsFirstLastFrame, true);
    assert.equal(comfyModels[1]?.supportsReferenceImages, true);
    assert.equal(comfyModels[1]?.capabilities?.maxInputImages, 9);

    for (const notes of ['engine=freevideo', 'engine=tela', 'engine=h3c']) {
      const otherModels = listLocalVideoModels({
        id: 'local-minimax-h3',
        kind: 'local-video',
        name: 'Local MiniMax H3 (Free)',
        enabled: true,
        baseUrl: notes.includes('h3c') ? 'h3c:///models/h3' : 'http://127.0.0.1:8188',
        notes,
      });
      assert.equal(otherModels.some((m) => m.id === 'local/minimax-h3-hybrid'), false);
      assert.equal(otherModels.some((m) => m.id === 'local/minimax-h3-singularity-v3'), false);
    }

    const hybridOnlyInfo: Record<string, unknown> = {
      MiniMaxH3ImageToVideo: {},
      MiniMaxH3ReferenceToVideo: { input: { required: { ref_image_size: [['match', 'max']] } } },
      MiniMaxH3AddGuide: {},
      BlockSparseAttention: {},
      MiniMaxH3SigmaShift: {},
      ConditioningZeroOut: {},
      SelfLiftH3Sampler: {
        input: { required: { upscaler_model: [['none', DEFAULT_COMFY_H3_WEIGHTS.selfLiftUpscaler]] } },
      },
      LoadAudio: {},
      LoadVideo: {},
      GetVideoComponents: {},
      CreateVideo: {},
      SaveVideo: {},
      UNETLoader: { input: { required: { unet_name: [[DEFAULT_COMFY_H3_WEIGHTS.hybridUnet]] } } },
      LoraLoaderModelOnly: { input: { required: { lora_name: [[DEFAULT_COMFY_H3_WEIGHTS.dmadLora]] } } },
      CLIPLoader: { input: { required: { clip_name: [[DEFAULT_COMFY_H3_WEIGHTS.clipName]] } } },
      VAELoader: { input: { required: { vae_name: [[DEFAULT_COMFY_H3_WEIGHTS.videoVae, DEFAULT_COMFY_H3_WEIGHTS.audioVae]] } } },
    };

    const t2vWf = tryBuildNativeComfyH3Workflow(hybridOnlyInfo, {
      model: 'local/minimax-h3-hybrid',
      mode: 'text-to-video',
      prompt: 'Rainy neon street tracking shot',
      width: 720,
      height: 1280,
      frames: 124,
      fps: 24,
      seed: 1,
      refImageNames: [],
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    assert.equal(t2vWf['1']?.inputs.unet_name, DEFAULT_COMFY_H3_WEIGHTS.hybridUnet);
    assert.equal(t2vWf['2']?.inputs.lora_name, DEFAULT_COMFY_H3_WEIGHTS.dmadLora);
    assert.equal(t2vWf['2']?.inputs.strength_model, 0.8);
    assert.equal(t2vWf['6']?.class_type, 'BlockSparseAttention');
    assert.equal(t2vWf['7']?.class_type, 'MiniMaxH3SigmaShift');
    assert.equal(t2vWf['8']?.class_type, 'MiniMaxH3ImageToVideo');
    assert.equal(t2vWf['12']?.inputs.steps, 12);
    assert.equal(t2vWf['13']?.class_type, 'SelfLiftH3Sampler');

    const flfWf = tryBuildNativeComfyH3Workflow(hybridOnlyInfo, {
      model: 'local/minimax-h3-hybrid',
      mode: 'first-last-frame',
      prompt: 'Smooth transition between two keyframes',
      width: 720,
      height: 1280,
      frames: 124,
      fps: 24,
      seed: 2,
      firstFrameName: 'first.png',
      lastFrameName: 'last.png',
      refImageNames: [],
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    assert.equal(flfWf['8']?.class_type, 'MiniMaxH3ImageToVideo');
    assert.equal(flfWf['8']?.inputs.width, 768);
    assert.equal(flfWf['8']?.inputs.height, 1344);
    assert.ok(flfWf['8']?.inputs.first_frame);
    assert.ok(flfWf['8']?.inputs.last_frame);
    assert.equal(flfWf['12']?.inputs.steps, 12);
    assert.equal(flfWf['13']?.class_type, 'SelfLiftH3Sampler');
    assert.equal(flfWf['17']?.inputs.filename_prefix, 'video/opentv_h3_hybrid');

    const mixedWf = tryBuildNativeComfyH3Workflow(hybridOnlyInfo, {
      model: 'local/minimax-h3-hybrid',
      mode: 'reference-to-video',
      prompt: 'Action shot following reference camera motion',
      width: 480,
      height: 864,
      frames: 124,
      fps: 24,
      seed: 3,
      firstFrameName: 'first.png',
      lastFrameName: 'last.png',
      refImageNames: ['char.png', 'scene.png'],
      refAudioNames: ['voice.wav'],
      refVideoNames: ['cam.mp4'],
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    assert.equal(mixedWf['8']?.class_type, 'MiniMaxH3ReferenceToVideo');
    const mixedPrompt = String(mixedWf['8']?.inputs.prompt ?? '');
    assert.ok(mixedPrompt.includes('<Picture 1>') && mixedPrompt.includes('<Video 1>') && mixedPrompt.includes('<Audio 1>'));
    assert.equal(mixedWf['110']?.class_type, 'MiniMaxH3AddGuide');
    assert.deepEqual(mixedWf['110']?.inputs.positive, ['8', 0]);
    assert.deepEqual(mixedWf['110']?.inputs.latent, ['8', 1]);
    assert.equal(mixedWf['110']?.inputs.frame_idx, 0);
    assert.equal(mixedWf['111']?.class_type, 'MiniMaxH3AddGuide');
    assert.deepEqual(mixedWf['111']?.inputs.positive, ['110', 0]);
    assert.deepEqual(mixedWf['111']?.inputs.latent, ['8', 1]);
    assert.equal(mixedWf['111']?.inputs.frame_idx, -1);
    assert.deepEqual(mixedWf['13']?.inputs.positive, ['111', 0]);
    assert.ok(Object.values(mixedWf).some((n) => n.class_type === 'LoadVideo'));
    assert.ok(Object.values(mixedWf).some((n) => n.class_type === 'GetVideoComponents'));
    assert.ok(mixedWf['8']?.inputs['ref_videos.ref_video_0']);
    assert.ok(mixedWf['8']?.inputs['ref_video_audios.ref_video_audio_0']);
    assert.ok(mixedWf['8']?.inputs['ref_audios.ref_audio_0']);

    const dualInfo: Record<string, unknown> = {
      ...hybridOnlyInfo,
      UNETLoader: {
        input: {
          required: {
            unet_name: [
              [
                DEFAULT_COMFY_H3_WEIGHTS.ref2vaUnet,
                DEFAULT_COMFY_H3_WEIGHTS.hybridUnet,
                DEFAULT_COMFY_H3_WEIGHTS.singularityV3Unet,
              ],
            ],
          },
        },
      },
    };

    const singT2v = tryBuildNativeComfyH3Workflow(dualInfo, {
      model: 'local/minimax-h3-singularity-v3',
      mode: 'text-to-video',
      prompt: 'Wuxia bamboo sword fight',
      width: 720,
      height: 1280,
      frames: 124,
      fps: 24,
      seed: 101,
      refImageNames: [],
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    assert.equal(singT2v['1']?.inputs.unet_name, DEFAULT_COMFY_H3_WEIGHTS.singularityV3Unet);
    assert.equal(singT2v['2']?.inputs.lora_name, DEFAULT_COMFY_H3_WEIGHTS.dmadLora);
    assert.equal(singT2v['2']?.inputs.strength_model, 0.8);
    assert.equal(singT2v['6']?.class_type, 'BlockSparseAttention');
    assert.equal(singT2v['7']?.class_type, 'MiniMaxH3SigmaShift');
    assert.equal(singT2v['8']?.class_type, 'MiniMaxH3ImageToVideo');
    assert.equal(singT2v['12']?.inputs.steps, 12);
    assert.equal(singT2v['13']?.class_type, 'SelfLiftH3Sampler');
    assert.equal(singT2v['17']?.inputs.filename_prefix, 'video/opentv_h3_singularity_v3');

    const singFlf = tryBuildNativeComfyH3Workflow(dualInfo, {
      model: 'local/minimax-h3-singularity-v3',
      mode: 'first-last-frame',
      prompt: 'Camera whip pan across rooftop',
      width: 720,
      height: 1280,
      frames: 124,
      fps: 24,
      seed: 102,
      firstFrameName: 'first.png',
      lastFrameName: 'last.png',
      refImageNames: [],
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    assert.equal(singFlf['1']?.inputs.unet_name, DEFAULT_COMFY_H3_WEIGHTS.singularityV3Unet);
    assert.equal(singFlf['8']?.class_type, 'MiniMaxH3ImageToVideo');
    assert.ok(singFlf['8']?.inputs.first_frame);
    assert.ok(singFlf['8']?.inputs.last_frame);
    assert.equal(singFlf['17']?.inputs.filename_prefix, 'video/opentv_h3_singularity_v3');

    const singRef = tryBuildNativeComfyH3Workflow(dualInfo, {
      model: 'local/minimax-h3-singularity-v3',
      mode: 'reference-to-video',
      prompt: 'Sparks flying between blades',
      width: 480,
      height: 864,
      frames: 124,
      fps: 24,
      seed: 103,
      firstFrameName: 'first.png',
      lastFrameName: 'last.png',
      refImageNames: ['char.png'],
      refAudioNames: ['voice.wav'],
      refVideoNames: ['cam.mp4'],
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    assert.equal(singRef['1']?.inputs.unet_name, DEFAULT_COMFY_H3_WEIGHTS.singularityV3Unet);
    assert.equal(singRef['8']?.class_type, 'MiniMaxH3ReferenceToVideo');
    assert.equal(singRef['110']?.class_type, 'MiniMaxH3AddGuide');
    assert.equal(singRef['111']?.class_type, 'MiniMaxH3AddGuide');
    assert.ok(singRef['8']?.inputs['ref_videos.ref_video_0']);
    assert.ok(singRef['8']?.inputs['ref_audios.ref_audio_0']);
    assert.equal(singRef['17']?.inputs.filename_prefix, 'video/opentv_h3_singularity_v3');

    const hybridStillPicked = tryBuildNativeComfyH3Workflow(dualInfo, {
      model: 'local/minimax-h3-hybrid',
      mode: 'text-to-video',
      prompt: 'Steady dramatic shot',
      width: 720,
      height: 1280,
      frames: 124,
      fps: 24,
      seed: 104,
      refImageNames: [],
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    assert.equal(hybridStillPicked['1']?.inputs.unet_name, DEFAULT_COMFY_H3_WEIGHTS.hybridUnet);
    assert.equal(hybridStillPicked['17']?.inputs.filename_prefix, 'video/opentv_h3_hybrid');

    const stdRefNeverSingularity = tryBuildNativeComfyH3Workflow(dualInfo, {
      model: 'local/minimax-h3-ref2va',
      mode: 'reference-to-video',
      prompt: 'Standard ref2va',
      width: 480,
      height: 864,
      frames: 124,
      fps: 24,
      seed: 105,
      refImageNames: ['char.png'],
      pipeline: 'standard',
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    assert.equal(stdRefNeverSingularity['1']?.inputs.unet_name, DEFAULT_COMFY_H3_WEIGHTS.ref2vaUnet);

    assert.throws(
      () =>
        tryBuildNativeComfyH3Workflow(hybridOnlyInfo, {
          model: 'local/minimax-h3-singularity-v3',
          mode: 'text-to-video',
          prompt: 'Missing weight test',
          width: 480,
          height: 864,
          frames: 124,
          fps: 24,
          seed: 106,
          refImageNames: [],
        }),
      /Singularity V3 model requires missing ComfyUI weight/,
    );
  });

  it('auto-selects local/minimax-h3-hybrid first, falling back to singularity-v3 or fl2va in connectLocalH3Provider', async (t) => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-hybrid-connect-'));
    let unets: string[] = [DEFAULT_COMFY_H3_WEIGHTS.hybridUnet, DEFAULT_COMFY_H3_WEIGHTS.singularityV3Unet];
    const mockComfy = createHttpServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/system_stats') {
        res.end(JSON.stringify({ system: { comfyui_version: '0.49.0' }, devices: [{ name: 'NVIDIA A100' }] }));
        return;
      }
      if (req.url === '/object_info/UNETLoader') {
        res.end(JSON.stringify({ UNETLoader: { input: { required: { unet_name: [unets] } } } }));
        return;
      }
      res.end('{}');
    });
    await new Promise<void>((r) => mockComfy.listen(0, '127.0.0.1', () => r()));
    const port = (mockComfy.address() as { port: number }).port;
    t.after(async () => {
      await new Promise<void>((r) => mockComfy.close(() => r()));
      await rm(tmp, { recursive: true, force: true });
    });

    const providers = new ProviderService(path.join(tmp, 'config.json'));
    const hybridOutcome = await connectLocalH3Provider(
      providers,
      path.resolve('.'),
      { baseUrl: `http://127.0.0.1:${port}`, engine: 'comfyui', verify: true },
      () => true,
    );
    assert.equal(hybridOutcome.ok, true);
    if (hybridOutcome.ok) assert.equal(hybridOutcome.provider.defaultVideoModel, 'local/minimax-h3-hybrid');

    unets = [DEFAULT_COMFY_H3_WEIGHTS.singularityV3Unet];
    const singularityOutcome = await connectLocalH3Provider(
      providers,
      path.resolve('.'),
      { baseUrl: `http://127.0.0.1:${port}`, engine: 'comfyui', verify: true },
      () => true,
    );
    assert.equal(singularityOutcome.ok, true);
    if (singularityOutcome.ok) assert.equal(singularityOutcome.provider.defaultVideoModel, 'local/minimax-h3-singularity-v3');

    unets = [DEFAULT_COMFY_H3_WEIGHTS.fl2vaUnet];
    const fl2vaOutcome = await connectLocalH3Provider(
      providers,
      path.resolve('.'),
      { baseUrl: `http://127.0.0.1:${port}`, engine: 'comfyui', verify: true },
      () => true,
    );
    assert.equal(fl2vaOutcome.ok, true);
    if (fl2vaOutcome.ok) assert.equal(fl2vaOutcome.provider.defaultVideoModel, 'local/minimax-h3-fl2va');
  });

  it('recovers from transient /history poll errors and stalled or truncated /view downloads', async () => {
    let pollCalls = 0;
    const entry = await pollComfyHistory({
      baseUrl: 'http://mock.invalid:8188',
      promptId: 'job-1',
      headers: { Accept: 'application/json' },
      fetcher: async (_url, init) => {
        pollCalls += 1;
        assert.equal(new Headers(init.headers).get('connection'), 'close');
        if (pollCalls <= 2) throw new Error('Transient socket reset');
        return new Response(
          JSON.stringify({ 'job-1': { status: { status_str: 'success', completed: true }, outputs: {} } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
      extractOutputs: () => [],
      initialDelayMs: 5,
      maxDelayMs: 20,
      pollTimeoutMs: 500,
    });
    assert.equal(pollCalls, 3);
    assert.equal((entry.status as { completed?: boolean }).completed, true);

    const payload = Buffer.from('0123456789abcdef');
    let stallAttempts = 0;
    const stallResult = await downloadComfyOutputWithRetry({
      url: 'http://mock.invalid:8188/view?filename=test.mp4',
      headers: {},
      fetcher: async (_url, init) => {
        stallAttempts += 1;
        assert.equal(new Headers(init.headers).get('connection'), 'close');
        if (stallAttempts === 1) {
          const stalled = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(payload.subarray(0, 4));
            },
          });
          return new Response(stalled, {
            status: 200,
            headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(payload.length) },
          });
        }
        return new Response(payload, {
          status: 200,
          headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(payload.length) },
        });
      },
      onResponseError: (status) => new Error(`HTTP ${status}`),
      chunkInactivityMs: 60,
      retryBaseDelayMs: 10,
      maxAttempts: 3,
    });
    assert.equal(stallAttempts, 2);
    assert.deepEqual(stallResult.buffer, payload);

    let truncAttempts = 0;
    const truncResult = await downloadComfyOutputWithRetry({
      url: 'http://mock.invalid:8188/view?filename=trunc.mp4',
      headers: {},
      fetcher: async () => {
        truncAttempts += 1;
        if (truncAttempts === 1) {
          return new Response(payload.subarray(0, 6), {
            status: 200,
            headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(payload.length) },
          });
        }
        return new Response(payload, {
          status: 200,
          headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(payload.length) },
        });
      },
      onResponseError: (status) => new Error(`HTTP ${status}`),
      retryBaseDelayMs: 10,
      maxAttempts: 3,
    });
    assert.equal(truncAttempts, 2);
    assert.deepEqual(truncResult.buffer, payload);

    let notFoundAttempts = 0;
    await assert.rejects(
      () =>
        downloadComfyOutputWithRetry({
          url: 'http://mock.invalid:8188/view?filename=missing.mp4',
          headers: {},
          fetcher: async () => {
            notFoundAttempts += 1;
            return new Response('missing', { status: 404 });
          },
          onResponseError: (status) => new Error(`HTTP ${status}`),
          retryBaseDelayMs: 10,
          maxAttempts: 4,
        }),
      /HTTP 404/,
    );
    assert.equal(notFoundAttempts, 1);

    const aborted = new AbortController();
    aborted.abort(new Error('user cancelled'));
    let abortCalls = 0;
    await assert.rejects(() =>
      downloadComfyOutputWithRetry({
        url: 'http://mock.invalid:8188/view?filename=abort.mp4',
        headers: {},
        signal: aborted.signal,
        fetcher: async () => {
          abortCalls += 1;
          return new Response(payload, { status: 200 });
        },
        onResponseError: (status) => new Error(`HTTP ${status}`),
      }),
    );
    assert.equal(abortCalls, 0);
  });
});
