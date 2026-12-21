import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildRemoteH3DeployPython,
  selectCustomNodesForPreset,
  selectH3ComponentsForPreset,
  selectWorkflowsForPreset,
} from '../server/colab/colab-deploy.ts';
import {
  clearComfyImageObjectInfoCacheForTests,
  computeComfyImageDimensions,
  DEFAULT_COMFY_IMAGE_WEIGHTS,
  tryBuildNativeComfyImageWorkflow,
} from '../server/colab/image-comfy-workflow.ts';
import { connectLocalH3Provider } from '../server/providers/h3-connect.ts';
import { buildLocalVideoModels, resolveDefaultLocalVideoBinding } from '../server/providers/local-video-models.ts';
import { generateLocalImage } from '../server/providers/local-video.ts';
import { ProviderService } from '../server/providers/store.ts';
import type { ProviderConfig } from '../shared/types.ts';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);

const FULL_IMAGE_OBJECT_INFO: Record<string, unknown> = {
  UNETLoader: {
    input: {
      required: {
        unet_name: [
          [
            'minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors',
            DEFAULT_COMFY_IMAGE_WEIGHTS.qwenUnet,
            DEFAULT_COMFY_IMAGE_WEIGHTS.mossUnet,
            DEFAULT_COMFY_IMAGE_WEIGHTS.seedvr2Unet,
          ],
        ],
      },
    },
  },
  CLIPLoader: {
    input: {
      required: {
        clip_name: [
          [
            'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
            DEFAULT_COMFY_IMAGE_WEIGHTS.qwenClip,
            DEFAULT_COMFY_IMAGE_WEIGHTS.mossClip,
          ],
        ],
      },
    },
  },
  VAELoader: {
    input: {
      required: {
        vae_name: [
          [
            'minimax_h3_video_vae_int8_convrot.safetensors',
            DEFAULT_COMFY_IMAGE_WEIGHTS.qwenVae,
            DEFAULT_COMFY_IMAGE_WEIGHTS.mossVae,
            DEFAULT_COMFY_IMAGE_WEIGHTS.seedvr2Vae,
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
            DEFAULT_COMFY_IMAGE_WEIGHTS.mossSftLora,
            DEFAULT_COMFY_IMAGE_WEIGHTS.qwenConsistencyLora,
          ],
        ],
      },
    },
  },
  TextEncodeQwenImage21: { input: { required: {} } },
  TextEncodeQwenImage21GH: {
    input: {
      required: {
        mode: [['crop_mode', 'pad_mode'], { default: 'pad_mode' }],
        ref_image_size: [['auto_size', '1024'], { default: 'auto_size' }],
      },
    },
  },
  QwenImage21Cache: { input: { required: {} } },
  EmptyFlux2LatentImage: { input: { required: {} } },
  SkipLayerGuidanceDiTSimple: { input: { required: {} } },
  SeedVR2Preprocess: { input: { required: {} } },
  SeedVR2Conditioning: { input: { required: {} } },
  SeedVR2PostProcessing: { input: { required: {} } },
  ResizeImageMaskNode: { input: { required: {} } },
};

const COMFY_PROVIDER: ProviderConfig = {
  id: 'local-minimax-h3',
  kind: 'local-video',
  name: 'Local MiniMax H3 (Free)',
  enabled: true,
  hasApiKey: false,
  baseUrl: 'http://127.0.0.1:8188',
  notes: 'engine=comfyui',
};

type WorkflowNode = { class_type: string; inputs: Record<string, unknown> };

function nodesOfType(wf: Record<string, unknown>, classType: string): Array<[string, WorkflowNode]> {
  return Object.entries(wf).filter(
    (entry): entry is [string, WorkflowNode] => (entry[1] as WorkflowNode)?.class_type === classType,
  );
}

describe('MOSS-Image & Qwen-Image-2.1 Colab integration', () => {
  it('selects and deduplicates manifest assets for image-dual and all-in-one presets', () => {
    const dualComponents = selectH3ComponentsForPreset('image-dual');
    const dualNodes = selectCustomNodesForPreset('image-dual');
    const dualWorkflows = selectWorkflowsForPreset('image-dual');
    assert.equal(dualComponents.length, 10);
    assert.equal(dualNodes.length, 2);
    assert.deepEqual(
      dualWorkflows.map((w) => w.filename),
      ['moss-image-colab-a100.json', 'qwen-image-2.1-colab-a100.json'],
    );
    assert.ok(dualComponents.every((c) => /^[\x20-\x7e]+$/.test(c.filename)));
    assert.ok(dualComponents.every((c) => /^https:\/\/[\x20-\x7e]+$/.test(c.url)));

    const allComponents = selectH3ComponentsForPreset('all-in-one');
    const allNodes = selectCustomNodesForPreset('all-in-one');
    const allWorkflows = selectWorkflowsForPreset('all-in-one');
    assert.equal(allComponents.length, new Set(allComponents.map((c) => c.filename)).size);
    assert.equal(allNodes.length, new Set(allNodes.map((n) => n.dirName)).size);
    assert.equal(allWorkflows.length, new Set(allWorkflows.map((w) => w.filename)).size);
    assert.ok(allComponents.some((c) => c.filename === 'minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors'));
    assert.ok(allComponents.some((c) => c.filename === 'Minimax-h3_Singularity_ref2va_v3_pruned_int8.safetensors'));
    assert.ok(allComponents.some((c) => c.filename === DEFAULT_COMFY_IMAGE_WEIGHTS.qwenUnet));
    assert.ok(allComponents.some((c) => c.filename === DEFAULT_COMFY_IMAGE_WEIGHTS.mossUnet));
    assert.ok(allComponents.some((c) => c.filename === DEFAULT_COMFY_IMAGE_WEIGHTS.seedvr2Unet));

    const py = buildRemoteH3DeployPython({ preset: 'image-dual', mirror: 'default' });
    assert.ok(py.includes('TextEncodeQwenImage21GH'));
    assert.ok(py.includes('EmptyFlux2LatentImage'));
    assert.ok(py.includes('seedvr2'));
  });

  it('exposes Qwen-Image-2.1 and MOSS-Image only on comfyui while keeping hybrid first', () => {
    const comfyModels = buildLocalVideoModels(COMFY_PROVIDER, 'comfyui');
    assert.equal(comfyModels[0]?.id, 'local/minimax-h3-hybrid');
    const qwen = comfyModels.find((m) => m.id === 'local/qwen-image-2.1');
    const moss = comfyModels.find((m) => m.id === 'local/moss-image');
    assert.ok(qwen);
    assert.equal(qwen?.supportsReferenceImages, true);
    assert.equal(qwen?.capabilities?.maxInputImages, 10);
    assert.deepEqual(qwen?.capabilities?.resolutions, ['1K', '2K', '4K']);
    assert.ok(moss);
    assert.equal(moss?.supportsReferenceImages, false);
    assert.deepEqual(moss?.supportedModes, ['text-to-image', 'upscale']);

    for (const engine of ['freevideo', 'sglang', 'tela', 'h3c', 'h3-ncnn'] as const) {
      const others = buildLocalVideoModels(COMFY_PROVIDER, engine);
      assert.equal(others.some((m) => m.id === 'local/qwen-image-2.1'), false);
      assert.equal(others.some((m) => m.id === 'local/moss-image'), false);
    }
  });

  it('allows Qwen-Image-2.1 and MOSS-Image default binding on comfyui while blocking legacy h3-image', async () => {
    const qwenBind = await resolveDefaultLocalVideoBinding(
      [COMFY_PROVIDER],
      'image',
      '',
      '',
      undefined,
      async () => ({ image: 'local/qwen-image-2.1' }),
    );
    assert.deepEqual(qwenBind, { model: 'local/qwen-image-2.1', providerId: 'local-minimax-h3' });

    const mossBind = await resolveDefaultLocalVideoBinding(
      [COMFY_PROVIDER],
      'image',
      '',
      '',
      undefined,
      async () => ({ image: 'local/moss-image' }),
    );
    assert.deepEqual(mossBind, { model: 'local/moss-image', providerId: 'local-minimax-h3' });

    const legacyBind = await resolveDefaultLocalVideoBinding(
      [COMFY_PROVIDER],
      'image',
      '',
      '',
      undefined,
      async () => ({ image: 'local/minimax-h3-image' }),
    );
    assert.equal(legacyBind, undefined);
  });

  it('auto-binds defaultImageModel in connectLocalH3Provider based on UNETLoader options', async (t) => {
    let unets: string[] = [];
    const server = http.createServer((req, res) => {
      if (req.url === '/system_stats') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ system: { comfyui_version: '0.49.0' }, devices: [{ name: 'Mock GPU' }] }));
        return;
      }
      if (req.url === '/object_info/UNETLoader') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ UNETLoader: { input: { required: { unet_name: [unets] } } } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const dir = await mkdtemp(path.join(os.tmpdir(), 'otv-img-connect-'));
    t.after(async () => {
      server.close();
      await rm(dir, { recursive: true, force: true });
    });

    const providers = new ProviderService(path.join(dir, 'config.json'));

    unets = ['minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors', DEFAULT_COMFY_IMAGE_WEIGHTS.qwenUnet];
    const qwenOut = await connectLocalH3Provider(providers, process.cwd(), { baseUrl, engine: 'comfyui', verify: true }, () => true);
    assert.equal(qwenOut.ok, true);
    if (qwenOut.ok) {
      assert.equal(qwenOut.provider.defaultVideoModel, 'local/minimax-h3-hybrid');
      assert.equal(qwenOut.provider.defaultImageModel, 'local/qwen-image-2.1');
    }

    unets = [DEFAULT_COMFY_IMAGE_WEIGHTS.mossUnet];
    const mossOut = await connectLocalH3Provider(providers, process.cwd(), { baseUrl, engine: 'comfyui', verify: true }, () => true);
    assert.equal(mossOut.ok, true);
    if (mossOut.ok) assert.equal(mossOut.provider.defaultImageModel, 'local/moss-image');

    unets = ['minimax_h3_fl2va_pruned_int8_convrot.safetensors'];
    const h3OnlyOut = await connectLocalH3Provider(providers, process.cwd(), { baseUrl, engine: 'comfyui', verify: true }, () => true);
    assert.equal(h3OnlyOut.ok, true);
    if (h3OnlyOut.ok) assert.equal(h3OnlyOut.provider.defaultImageModel, '');
  });

  it('computes multiples-of-32 dimensions for 1K, 2K, and 4K upscale presets', () => {
    assert.deepEqual(computeComfyImageDimensions('1:1', '1K'), { width: 1024, height: 1024, wantsUpscale4k: false });
    assert.deepEqual(computeComfyImageDimensions('16:9', '1K'), { width: 1344, height: 768, wantsUpscale4k: false });
    assert.deepEqual(computeComfyImageDimensions('9:16', '1K'), { width: 768, height: 1344, wantsUpscale4k: false });
    assert.deepEqual(computeComfyImageDimensions('4:3', '1K'), { width: 1184, height: 896, wantsUpscale4k: false });
    assert.deepEqual(computeComfyImageDimensions('3:4', '1K'), { width: 896, height: 1184, wantsUpscale4k: false });
    assert.deepEqual(computeComfyImageDimensions('16:9', '2K'), { width: 1920, height: 1088, wantsUpscale4k: false });
    assert.deepEqual(computeComfyImageDimensions('9:16', '4K'), { width: 768, height: 1344, wantsUpscale4k: true });
    for (const ratio of ['1:1', '16:9', '9:16', '4:3', '3:4']) {
      for (const res of ['1K', '1.5K', '2K', '4K']) {
        const dims = computeComfyImageDimensions(ratio, res);
        assert.equal(dims.width % 32, 0);
        assert.equal(dims.height % 32, 0);
      }
    }
  });

  it('builds MOSS-Image, Qwen-Image-2.1 T2I/I2I, and SeedVR2 upscale workflows accurately', () => {
    // MOSS-Image T2I + 4K SeedVR2 chain
    const mossWf = tryBuildNativeComfyImageWorkflow(FULL_IMAGE_OBJECT_INFO, {
      model: 'local/moss-image',
      prompt: 'cinematic portrait',
      aspectRatio: '9:16',
      resolution: '4K',
      seed: 42,
      refImageNames: [],
    })!;
    assert.equal(nodesOfType(mossWf, 'UNETLoader')[0]?.[1].inputs.unet_name, DEFAULT_COMFY_IMAGE_WEIGHTS.mossUnet);
    assert.equal(nodesOfType(mossWf, 'LoraLoaderModelOnly')[0]?.[1].inputs.lora_name, DEFAULT_COMFY_IMAGE_WEIGHTS.mossSftLora);
    assert.equal(nodesOfType(mossWf, 'LoraLoaderModelOnly')[0]?.[1].inputs.strength_model, 0.9);
    assert.equal(nodesOfType(mossWf, 'SkipLayerGuidanceDiTSimple').length, 1);
    assert.equal(nodesOfType(mossWf, 'CLIPLoader')[0]?.[1].inputs.clip_name, DEFAULT_COMFY_IMAGE_WEIGHTS.mossClip);
    assert.equal(nodesOfType(mossWf, 'CLIPLoader')[0]?.[1].inputs.type, 'moss_image');
    assert.equal(nodesOfType(mossWf, 'EmptyFlux2LatentImage')[0]?.[1].inputs.width, 768);
    assert.equal(nodesOfType(mossWf, 'EmptyFlux2LatentImage')[0]?.[1].inputs.height, 1344);
    assert.equal(nodesOfType(mossWf, 'KSampler')[0]?.[1].inputs.sampler_name, 'er_sde');
    assert.equal(nodesOfType(mossWf, 'KSampler')[0]?.[1].inputs.cfg, 3.5);
    assert.equal(nodesOfType(mossWf, 'SeedVR2PostProcessing').length, 1);

    // Qwen-Image-2.1 T2I (native TextEncodeQwenImage21 + 8-step turbo sigmas)
    const qwenT2i = tryBuildNativeComfyImageWorkflow(FULL_IMAGE_OBJECT_INFO, {
      model: 'local/qwen-image-2.1',
      prompt: 'cyberpunk cafe',
      aspectRatio: '16:9',
      resolution: '1K',
      seed: 7,
      refImageNames: [],
    })!;
    assert.equal(nodesOfType(qwenT2i, 'CLIPLoader')[0]?.[1].inputs.clip_name, DEFAULT_COMFY_IMAGE_WEIGHTS.qwenClip);
    assert.equal(nodesOfType(qwenT2i, 'QwenImage21Cache').length, 1);
    assert.equal(nodesOfType(qwenT2i, 'TextEncodeQwenImage21').length, 1);
    assert.equal(nodesOfType(qwenT2i, 'EmptyLatentImage')[0]?.[1].inputs.width, 1344);
    assert.equal(nodesOfType(qwenT2i, 'KSamplerSelect')[0]?.[1].inputs.sampler_name, 'euler');
    assert.equal(nodesOfType(qwenT2i, 'ManualSigmas')[0]?.[1].inputs.sigmas, DEFAULT_COMFY_IMAGE_WEIGHTS.qwenT2iSigmas);
    assert.equal(nodesOfType(qwenT2i, 'LoraLoaderModelOnly').length, 0);

    // Qwen-Image-2.1 multi-ref I2I via TextEncodeQwenImage21GH (dynamic defaults, 0 CJK)
    const qwenI2iGh = tryBuildNativeComfyImageWorkflow(FULL_IMAGE_OBJECT_INFO, {
      model: 'local/qwen-image-2.1',
      prompt: 'keep character identity',
      aspectRatio: '9:16',
      resolution: '1K',
      seed: 9,
      refImageNames: ['a.png', 'b.png'],
    })!;
    assert.equal(nodesOfType(qwenI2iGh, 'LoraLoaderModelOnly')[0]?.[1].inputs.lora_name, DEFAULT_COMFY_IMAGE_WEIGHTS.qwenConsistencyLora);
    assert.equal(nodesOfType(qwenI2iGh, 'LoraLoaderModelOnly')[0]?.[1].inputs.strength_model, 0.5);
    const ghNode = nodesOfType(qwenI2iGh, 'TextEncodeQwenImage21GH')[0]?.[1];
    assert.ok(ghNode);
    assert.equal(ghNode.inputs.mode, 'pad_mode');
    assert.equal(ghNode.inputs.ref_image_size, 'auto_size');
    assert.ok(Array.isArray(ghNode.inputs.image_01));
    assert.ok(Array.isArray(ghNode.inputs.image_02));
    assert.equal(nodesOfType(qwenI2iGh, 'KSamplerSelect')[0]?.[1].inputs.sampler_name, 'euler_ancestral');
    assert.equal(nodesOfType(qwenI2iGh, 'ManualSigmas')[0]?.[1].inputs.sigmas, DEFAULT_COMFY_IMAGE_WEIGHTS.qwenI2iSigmas);

    // Native TextEncodeQwenImage21 fallback when Goohai node is absent
    const nativeOnlyInfo = { ...FULL_IMAGE_OBJECT_INFO };
    delete nativeOnlyInfo.TextEncodeQwenImage21GH;
    const qwenI2iNative = tryBuildNativeComfyImageWorkflow(nativeOnlyInfo, {
      model: 'local/qwen-image-2.1',
      prompt: 'swap outfit',
      aspectRatio: '1:1',
      resolution: '1K',
      seed: 10,
      refImageNames: ['a.png', 'b.png'],
    })!;
    const natNode = nodesOfType(qwenI2iNative, 'TextEncodeQwenImage21')[0]?.[1];
    assert.ok(natNode);
    assert.ok(Array.isArray(natNode.inputs['images.image_1']));
    assert.ok(Array.isArray(natNode.inputs['images.image_2']));
    assert.equal(natNode.inputs.resolution, 1024);

    // Standalone SeedVR2 upscale
    const upscaleWf = tryBuildNativeComfyImageWorkflow(FULL_IMAGE_OBJECT_INFO, {
      model: 'local/qwen-image-2.1',
      prompt: '',
      mode: 'upscale',
      seed: 1,
      refImageNames: ['input.png'],
    })!;
    assert.equal(nodesOfType(upscaleWf, 'ResizeImageMaskNode')[0]?.[1].inputs.resize_type, 'scale by multiplier');
    assert.equal(nodesOfType(upscaleWf, 'ResizeImageMaskNode')[0]?.[1].inputs['resize_type.multiplier'], 2.0);
    assert.equal(nodesOfType(upscaleWf, 'SaveImage')[0]?.[1].inputs.filename_prefix, 'opentv_seedvr2_upscale');

    // Missing weights error for explicit MOSS / Qwen
    assert.throws(
      () =>
        tryBuildNativeComfyImageWorkflow(
          { UNETLoader: { input: { required: { unet_name: [[]] } } }, CLIPLoader: { input: { required: { clip_name: [['qwen3vl_32b_minimax_h3_int8_convrot.safetensors']] } } }, VAELoader: { input: { required: { vae_name: [[]] } } } },
          { model: 'local/qwen-image-2.1', prompt: 'hi', seed: 1, refImageNames: [] },
        ),
      /Qwen-Image-2\.1 requires missing/,
    );
    assert.throws(
      () =>
        tryBuildNativeComfyImageWorkflow(
          { UNETLoader: { input: { required: { unet_name: [[]] } } }, CLIPLoader: { input: { required: { clip_name: [[]] } } }, VAELoader: { input: { required: { vae_name: [[]] } } } },
          { model: 'local/moss-image', prompt: 'hi', seed: 1, refImageNames: [] },
        ),
      /MOSS-Image requires missing/,
    );
  });

  it('executes generateLocalImage against a mock ComfyUI server and uploads multiple references', async (t) => {
    clearComfyImageObjectInfoCacheForTests();
    let uploadedCount = 0;
    let submittedPrompt: Record<string, unknown> | null = null;
    const server = http.createServer(async (req, res) => {
      if (req.url?.startsWith('/object_info/')) {
        const nodeName = req.url.slice('/object_info/'.length);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(FULL_IMAGE_OBJECT_INFO[nodeName] ? { [nodeName]: FULL_IMAGE_OBJECT_INFO[nodeName] } : {}));
        return;
      }
      if (req.url === '/upload/image' && req.method === 'POST') {
        uploadedCount += 1;
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ name: `uploaded_${uploadedCount}.png` }));
        });
        return;
      }
      if (req.url === '/prompt' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        submittedPrompt = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { prompt: Record<string, unknown> }).prompt;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ prompt_id: 'img-job-1' }));
        return;
      }
      if (req.url === '/history/img-job-1') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          'img-job-1': {
            status: { completed: true, status_str: 'success' },
            outputs: { '99': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } },
          },
        }));
        return;
      }
      if (req.url?.startsWith('/view?')) {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(TINY_PNG.length) });
        res.end(TINY_PNG);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    t.after(() => {
      server.close();
      clearComfyImageObjectInfoCacheForTests();
    });

    const result = await generateLocalImage({
      baseUrl: `http://127.0.0.1:${addr.port}`,
      notes: 'engine=comfyui',
      model: 'local/qwen-image-2.1',
      prompt: 'test multi ref',
      aspectRatio: '9:16',
      resolution: '1K',
      referenceImages: [TINY_PNG, TINY_PNG],
      seed: 123,
    });
    assert.equal(uploadedCount, 2);
    assert.ok(submittedPrompt);
    assert.equal(nodesOfType(submittedPrompt, 'TextEncodeQwenImage21GH').length, 1);
    assert.equal(result.outputs.length, 1);
    assert.equal(result.outputs[0]?.mimeType, 'image/png');
    assert.deepEqual(result.outputs[0]?.buffer, TINY_PNG);
  });

  it('enforces image_reference_model_conflict on MOSS-Image while allowing Qwen-Image-2.1 multi-ref', async (t) => {
    clearComfyImageObjectInfoCacheForTests();
    const server = http.createServer((req, res) => {
      if (req.url?.startsWith('/object_info/')) {
        const nodeName = req.url.slice('/object_info/'.length);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(FULL_IMAGE_OBJECT_INFO[nodeName] ? { [nodeName]: FULL_IMAGE_OBJECT_INFO[nodeName] } : {}));
        return;
      }
      if (req.url === '/upload/image') {
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ name: 'ref.png' }));
        });
        return;
      }
      if (req.url === '/prompt') {
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ prompt_id: 'ok-1' }));
        });
        return;
      }
      if (req.url === '/history/ok-1') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          'ok-1': {
            status: { completed: true, status_str: 'success' },
            outputs: { '99': { images: [{ filename: 'ok.png', subfolder: '', type: 'output' }] } },
          },
        }));
        return;
      }
      if (req.url?.startsWith('/view?')) {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(TINY_PNG.length) });
        res.end(TINY_PNG);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const dir = await mkdtemp(path.join(os.tmpdir(), 'otv-img-store-'));
    t.after(async () => {
      server.close();
      clearComfyImageObjectInfoCacheForTests();
      await rm(dir, { recursive: true, force: true });
    });

    const service = new ProviderService(path.join(dir, 'config.json'));
    await service.upsertProvider({
      id: 'local-minimax-h3',
      kind: 'local-video',
      name: 'Local ComfyUI',
      enabled: true,
      baseUrl: `http://127.0.0.1:${addr.port}`,
      notes: 'engine=comfyui',
    });

    await assert.rejects(
      () =>
        service.generateImage({
          model: 'local/moss-image',
          providerId: 'local-minimax-h3',
          prompt: 'edit with ref',
          referenceImages: [TINY_PNG],
        }),
      (err: { code?: string }) => err.code === 'image_reference_model_conflict',
    );

    const ok = await service.generateImage({
      model: 'local/qwen-image-2.1',
      providerId: 'local-minimax-h3',
      prompt: 'edit with refs',
      referenceImages: [TINY_PNG, TINY_PNG],
    });
    assert.equal(ok.outputs.length, 1);
    assert.equal(ok.modelId, 'local/qwen-image-2.1');
  });
});
