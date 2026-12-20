import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProviderConfigRecord } from '@shared/studio-types';
import { VideoFlowDb } from '../src/main/db';
import {
  AtlasCloudProvider,
  FalProvider,
  GeminiProvider,
  MiniMaxProvider,
  OpenAiCompatProvider,
} from '../src/main/providers/cloud';
import { buildMinimaxH3Fl2vaWorkflow, ComfyUiProvider } from '../src/main/providers/comfyui';
import { isWavBuffer, streamDownloadToFile } from '../src/main/providers/types';

const servers: Server[] = [];
const tempDirs: string[] = [];
const openDbs: VideoFlowDb[] = [];

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
): Promise<{ url: string }> {
  const srv = createServer((req, res) => {
    void handler(req, res);
  });
  servers.push(srv);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.address();
  if (!addr || typeof addr === 'string') throw new Error('bind failed');
  return { url: `http://127.0.0.1:${addr.port}` };
}

function makeConfig(
  providerId: string,
  kind: ProviderConfigRecord['kind'],
  baseUrl: string,
  extra: Partial<ProviderConfigRecord['config']> = {},
): ProviderConfigRecord {
  return {
    providerId,
    kind,
    label: providerId,
    enabled: true,
    secretRef: null,
    hasSecret: true,
    config: { baseUrl, allowLanHttp: true, ...extra },
    updatedAt: Date.now(),
  };
}

afterEach(async () => {
  while (openDbs.length > 0) openDbs.pop()!.close();
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('6 BYOK media providers', () => {
  it('首尾帧默认采用与精简 H3 匹配的 8 步权重，在线与 Colab 离线模板一致', () => {
    const params = {
      prompt: '跟随同一只纸船',
      width: 1344,
      height: 768,
      length: 56,
      steps: 8,
      seed: 101,
      firstFrame: 'out.png',
      lastFrame: 'in.png',
    };
    const workflow = buildMinimaxH3Fl2vaWorkflow(params);
    expect(workflow['1'].inputs.unet_name).toBe('minimax_h3_fl2va_pruned_int8_convrot.safetensors');
    const adapter = 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors';
    expect(workflow['2'].inputs.lora_name).toBe(adapter);
    expect(workflow['7'].inputs).toMatchObject({ first_frame: ['6', 0], last_frame: ['20', 0], length: 56 });
    expect(workflow['11'].inputs.steps).toBe(8);
    const notebook = readFileSync(
      join(process.cwd(), 'resources/templates/colab_minimax_h3_batch.ipynb'),
      'utf8',
    );
    expect(notebook).toContain('loras/' + adapter);
    expect(notebook).not.toContain('fl2v_turbo_8step_v1.2');
    const custom = buildMinimaxH3Fl2vaWorkflow({
      ...params,
      weightOverrides: {
        fl2vaUnet: 'other.safetensors',
        fl2vaLora8Step: 'other-lora.safetensors',
      },
    });
    expect(custom['2'].inputs.lora_name).toBe('other-lora.safetensors');
  });

  it('ComfyUiProvider: upload cache, dynamic ref_image_0..N & ref_audio_0..N, 4/8-step LoRA, FL2VA, NotFound, pending cancel vs interrupt', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vf-prov-comfy-'));
    tempDirs.push(dir);
    const imgPath = join(dir, 'face.png');
    const audPath = join(dir, 'voice.wav');
    writeFileSync(imgPath, 'face-bytes');
    writeFileSync(audPath, 'RIFF0000WAVEfmt ');
    const db = new VideoFlowDb(join(dir, 'db.sqlite'));
    openDbs.push(db);

    let uploads = 0;
    let lastSubmittedPrompt: Record<string, unknown> = {};
    let cancelAction = '';
    let poseReady = false;
    const srv = await startServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname.startsWith('/object_info/')) {
        const type = url.pathname.split('/').at(-1)!;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify(
            type === 'SDPoseKeypointExtractor' && !poseReady
              ? {}
              : {
                  [type]: {
                    input: {
                      required: {
                        name: [['minimax_h3_fun_controlnet_union_pruned_int8_convrot.safetensors']],
                        ckpt_name: [['sdpose_wholebody_fp16.safetensors']],
                        unet_name: [['rt_detr_v4-x-hgnet_fp16.safetensors']],
                      },
                    },
                  },
                },
          ),
        );
        return;
      }
      if (req.method === 'POST' && url.pathname === '/upload/image') {
        uploads += 1;
        for await (const _chunk of req) {
          // drain
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ name: `up_${uploads}.bin`, subfolder: '' }));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/prompt') {
        let body = '';
        for await (const chunk of req) body += chunk.toString();
        lastSubmittedPrompt = (JSON.parse(body) as { prompt: Record<string, unknown> }).prompt;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ prompt_id: 'p-123' }));
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/history/')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({}));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/queue') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ queue_running: [[1, 'running-99']], queue_pending: [[0, 'pending-1']] }));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/queue') {
        let body = '';
        for await (const chunk of req) body += chunk.toString();
        cancelAction = `queue:${body}`;
        res.writeHead(200);
        res.end('{}');
        return;
      }
      if (req.method === 'POST' && url.pathname === '/interrupt') {
        let body = '';
        for await (const chunk of req) body += chunk.toString();
        cancelAction = 'interrupt:' + body;
        res.writeHead(200);
        res.end('{}');
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const p = new ComfyUiProvider(db);
    const ctx = {
      config: makeConfig('comfy-1', 'comfyui', srv.url, {
        endpoints: [
          {
            id: 'e1',
            label: 'A100',
            baseUrl: srv.url,
            enabled: true,
            cuPerHour: 13.1,
            allowLanHttp: true,
            authHeaderSecretRef: null,
            lastProbe: null,
          },
        ],
      }),
      secret: null,
      endpoint: {
        id: 'e1',
        label: 'A100',
        baseUrl: srv.url,
        enabled: true,
        cuPerHour: 13.1,
        allowLanHttp: true,
        authHeaderSecretRef: null,
        lastProbe: null,
      },
    };

    // Ref2VA 4-step
    const r1 = await p.submit(ctx, {
      modality: 'video',
      modelId: 'minimax_h3_ref2va',
      prompt: '<Picture 1> speaks <Audio 1>',
      mode: 'Ref2va',
      steps: 4,
      seed: 11,
      refImagePaths: [imgPath, imgPath],
      refAudioPaths: [audPath],
    });
    expect(r1.kind).toBe('queued');
    expect(uploads).toBe(2); // img cached on 2nd ref!
    const serialized4 = JSON.stringify(lastSubmittedPrompt);
    expect(serialized4).toContain('ref_image_0');
    expect(serialized4).toContain('ref_image_1');
    expect(serialized4).toContain('ref_audio_0');
    expect(serialized4).toContain('4step');

    // FL2VA
    await p.submit(ctx, {
      modality: 'video',
      modelId: 'minimax_h3_fl2va',
      prompt: 'first to last',
      mode: 'Fl2va',
      steps: 8,
      firstFramePath: imgPath,
    });
    expect(JSON.stringify(lastSubmittedPrompt).toLowerCase()).toContain('fl2va');

    const guide = join(dir, 'rehearsal.mp4');
    writeFileSync(guide, 'silent rehearsal');
    const rehearse = () =>
      p.submit(ctx, {
        modality: 'video',
        modelId: 'minimax_h3_ref2va',
        prompt: '对话',
        mode: 'Ref2va',
        refImagePaths: [imgPath],
        motion: { kind: 'rehearsal', path: guide, strength: 0.7 },
      });
    const count = uploads;
    await expect(rehearse()).rejects.toThrow('SDPoseKeypointExtractor');
    expect(uploads).toBe(count);
    poseReady = true;
    expect((await rehearse()).kind).toBe('queued');
    expect(uploads).toBe(count + 1);
    expect(JSON.stringify(lastSubmittedPrompt)).toContain('SDPoseDrawKeypoints');

    // NotFound when missing in history and queue
    const pollRes = await p.poll(ctx, 'missing-pid');
    expect(pollRes.status).toBe('not_found');

    // Pending cancels via queue delete; running cancels via /interrupt
    const c1 = await p.cancel(ctx, 'pending-1');
    expect(c1.method).toBe('queue_delete');
    expect(cancelAction).toContain('pending-1');

    expect((await p.cancel(ctx, 'someone-else')).canceled).toBe(false);
    expect(cancelAction).toContain('pending-1');
    const c2 = await p.cancel(ctx, 'running-99');
    expect(c2.method).toBe('interrupt');
    expect(cancelAction).toBe('interrupt:{"prompt_id":"running-99"}');
  });

  it('MiniMaxProvider: submit -> poll success -> retrieve download_url', async () => {
    const srv = await startServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/v1/video_generation') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ task_id: 'mm-task-1' }));
        return;
      }
      if (url.pathname === '/v1/query/video_generation') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'Success', file_id: 'mm-file-9' }));
        return;
      }
      if (url.pathname === '/v1/files/retrieve') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ file: { download_url: 'https://cdn.example/out.mp4' } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const p = new MiniMaxProvider();
    const ctx = { config: makeConfig('mm', 'minimax', srv.url), secret: 'sk-test' };
    const sub = await p.submit(ctx, { modality: 'video', modelId: 'MiniMax-Hailuo-02', prompt: 'hello' });
    expect(sub).toEqual({ kind: 'queued', remoteTaskId: 'mm-task-1' });
    const polled = await p.poll(ctx, 'mm-task-1');
    expect(polled.status).toBe('succeeded');
    if (polled.status === 'succeeded') {
      expect(polled.downloads[0].url).toBe('https://cdn.example/out.mp4');
    }
  });

  it('GeminiProvider: Nano Banana image, TTS PCM16 -> WAV RIFF header, and Lyria v1beta/interactions', async () => {
    const srv = await startServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname.includes('gemini-2.5-flash-image')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { inlineData: { mimeType: 'image/png', data: Buffer.from('PNGDATA').toString('base64') } },
                  ],
                },
              },
            ],
          }),
        );
        return;
      }
      if (url.pathname.includes('tts')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: 'audio/L16;rate=24000',
                        data: Buffer.alloc(4800, 0).toString('base64'),
                      },
                    },
                  ],
                },
              },
            ],
          }),
        );
        return;
      }
      if (url.pathname === '/v1beta/interactions') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            outputs: [{ mime_type: 'audio/pcm;rate=44100', data: Buffer.alloc(1000, 0).toString('base64') }],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const p = new GeminiProvider();
    const ctx = { config: makeConfig('gem', 'gemini', srv.url), secret: 'g-key' };

    const imgRes = await p.submit(ctx, { modality: 'image', modelId: 'gemini-2.5-flash-image', prompt: 'hero' });
    expect(imgRes.kind === 'immediate' && imgRes.outputs[0].kind === 'image').toBe(true);

    const ttsRes = await p.submit(ctx, { modality: 'audio', modelId: 'gemini-3.8-flash-tts', prompt: '你好', voice: 'Kore' });
    expect(ttsRes.kind === 'immediate' && isWavBuffer(ttsRes.outputs[0].data)).toBe(true);

    const lyriaRes = await p.submit(ctx, { modality: 'audio', modelId: 'lyria-4', prompt: 'upbeat sitcom' });
    expect(lyriaRes.kind === 'immediate' && isWavBuffer(lyriaRes.outputs[0].data)).toBe(true);
  });

  it('AtlasCloudProvider, FalProvider, and OpenAiCompatProvider (+ arkCompat)', async () => {
    let sawWatermarkFalse = false;
    const srv = await startServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/api/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'atlas/v1', name: 'Atlas V1', type: 'video' }] }));
        return;
      }
      if (url.pathname === '/api/v1/model/generateVideo') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: { id: 'atlas-job-1' } }));
        return;
      }
      if (url.pathname === '/api/v1/model/prediction/atlas-job-1') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: { status: 'succeeded', outputs: ['https://cdn.example/a.mp4'] } }));
        return;
      }
      if (url.pathname === '/fal-ai/flux/dev') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ request_id: 'fal-1' }));
        return;
      }
      if (url.pathname === '/fal-ai/flux/dev/requests/fal-1/status') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'COMPLETED' }));
        return;
      }
      if (url.pathname === '/fal-ai/flux/dev/requests/fal-1') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ images: [{ url: 'https://cdn.example/fal.png' }] }));
        return;
      }
      if (url.pathname === '/v1/audio/speech') {
        res.writeHead(200, { 'content-type': 'audio/wav' });
        res.end(Buffer.from('RIFF0000WAVEfmt '));
        return;
      }
      if (url.pathname === '/v1/images/generations') {
        let body = '';
        for await (const chunk of req) body += chunk.toString();
        if (JSON.parse(body).watermark === false) sawWatermarkFalse = true;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ b64_json: Buffer.from('IMG').toString('base64') }] }));
        return;
      }
      if (url.pathname === '/api/v3/contents/generations/tasks') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'ark-v1' }));
        return;
      }
      if (url.pathname === '/api/v3/contents/generations/tasks/ark-v1') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'succeeded', content: { video_url: 'https://cdn.example/ark.mp4' } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const atlas = new AtlasCloudProvider();
    const aCtx = { config: makeConfig('atlas', 'atlascloud', srv.url), secret: 'k' };
    expect((await atlas.listModels(aCtx))[0].id).toBe('atlas/v1');
    const aSub = await atlas.submit(aCtx, { modality: 'video', modelId: 'atlas/v1', prompt: 'hi' });
    expect(aSub).toEqual({ kind: 'queued', remoteTaskId: 'atlas-job-1' });
    const aPoll = await atlas.poll(aCtx, 'atlas-job-1');
    expect(aPoll.status).toBe('succeeded');

    const fal = new FalProvider();
    const fCtx = { config: makeConfig('fal', 'fal', srv.url), secret: 'k' };
    const fSub = await fal.submit(fCtx, { modality: 'image', modelId: 'fal-ai/flux/dev', prompt: 'hi' });
    expect(fSub.kind).toBe('queued');
    const fPoll = await fal.poll(fCtx, 'fal-1', { modelId: 'fal-ai/flux/dev' });
    expect(fPoll.status).toBe('succeeded');

    const oa = new OpenAiCompatProvider();
    const oCtx = { config: makeConfig('oa', 'openai_compat', srv.url, { arkCompat: true }), secret: 'k' };
    const tts = await oa.submit(oCtx, { modality: 'audio', modelId: 'tts-1', prompt: 'hello' });
    expect(tts.kind === 'immediate' && tts.outputs[0].kind === 'audio').toBe(true);
    const img = await oa.submit(oCtx, { modality: 'image', modelId: 'doubao-seedream', prompt: 'hi' });
    expect(img.kind === 'immediate' && sawWatermarkFalse).toBe(true);
    const arkVid = await oa.submit(oCtx, { modality: 'video', modelId: 'seedance', prompt: 'hi' });
    expect(arkVid.kind).toBe('queued');
    const arkPoll = await oa.poll(oCtx, 'ark-v1', { arkCompat: true });
    expect(arkPoll.status).toBe('succeeded');
  });
});

it('MiniMax 图片和语音使用各自接口，二进制结果不经过视频轮询', async () => {
  const bodies: Record<string, Record<string, unknown>> = {};
  const srv = await startServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk.toString();
    bodies[req.url!] = JSON.parse(text);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: { audio: '494433', image_base64: ['UE5H'] }, base_resp: {status_code:0} }));
  });
  const p = new MiniMaxProvider();
  const ctx = { config: makeConfig('mm','minimax',srv.url), secret:'fixture' };
  const image = await p.submit(ctx, { modality:'image', modelId:'image-01', prompt:'日出', width:720, height:1280 });
  const speech = await p.submit(ctx, { modality:'audio', modelId:'speech-02-hd', prompt:'旁白',voice:'test-voice' });
  expect(bodies['/v1/image_generation']).toMatchObject({ prompt:'日出', response_format:'base64', aspect_ratio:'9:16' });
  expect(bodies['/v1/t2a_v2']).toMatchObject({ text:'旁白', stream:false, voice_setting:{voice_id:'test-voice'} });
  expect(image.kind === 'immediate' && image.outputs[0].data.toString()).toBe('PNG');
  expect(speech.kind === 'immediate' && speech.outputs[0].data.toString()).toBe('ID3');
});

it('Gemini 交互接口视频读取 model_output，Fal 口型同步转发上下游文件，AtlasCloud 音频不投视频接口', async () => {
  const requests: Record<string, Record<string, unknown>> = {};
  const dir = mkdtempSync(join(tmpdir(), 'vf-modalities-'));
  tempDirs.push(dir);
  const video = join(dir,'v.mp4'), audio = join(dir,'a.wav');
  writeFileSync(video, 'clip');
  writeFileSync(audio, 'voice');
  const srv = await startServer(async (req, res) => {
    let data='';
    for await (const chunk of req) data += chunk;
    requests[req.url!] = JSON.parse(data);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({request_id:'fal-id', data:{id:'audio-id'}, steps:[
      {type:'user_input',content:[{type:'video',data:'aW4='}]},
      {type:'model_output',content:[{type:'video',mime_type:'video/mp4',data:'b3V0'}]},
    ]}));
  });
  const result = await new GeminiProvider().submit({config:makeConfig('g','gemini',srv.url),secret:'key'}, {
    modality:'video',prompt:'春风',modelId:'gemini-omni-1.2-flash',durationSec:6,width:720,height:1280,
  });
  expect(result.kind === 'immediate' && result.outputs[0]?.data.toString()).toBe('out');
  expect(requests['/v1beta/interactions']).toMatchObject({response_format:{type:'video',duration:'6s',aspect_ratio:'9:16'}});
  await new FalProvider().submit({config:makeConfig('f','fal',srv.url),secret:'key'}, {
    modality:'video',mode:'Lipsync',modelId:'fal-ai/sync-lipsync/v2',prompt:'唱歌',refAudioPaths:[audio],refVideoPaths:[video],
  });
  expect(requests['/fal-ai/sync-lipsync/v2']).toMatchObject({
    video_url:'data:video/mp4;base64,Y2xpcA==', audio_url:'data:audio/wav;base64,dm9pY2U=',
  });
  await new AtlasCloudProvider().submit({config:makeConfig('at','atlascloud',srv.url),secret:'key'}, {
    modality:'audio',modelId:'google/gemini-2.5-flash-tts',prompt:'早上好',
  });
  expect(requests['/api/v1/model/generateAudio']).toMatchObject({text:'早上好'});
});

it('同一工作流同时输出视频、音频和图像时，保留全部媒体类型', async () => {
  const srv = await startServer((_req, res) => {
    res.end(
      JSON.stringify({
        pid: {
          status: { completed: true },
          outputs: {
            a: { videos: [{ filename: 'clip.mp4' }] },
            b: { audio: [{ filename: 'sound.flac', subfolder: 'voice' }] },
            c: { images: [{ filename: 'frame.png' }] },
          },
        },
      }),
    );
  });
  const db = new VideoFlowDb(':memory:');
  openDbs.push(db);
  const endpoint = { id: 'e', label: 'GPU', baseUrl: srv.url, enabled: true, cuPerHour: 12 };
  const result = await new ComfyUiProvider(db).poll(
    { config: makeConfig('p', 'comfyui', srv.url), secret: null, endpoint },
    'pid',
  );
  expect(result.status).toBe('succeeded');
  if (result.status !== 'succeeded') return;
  expect(result.downloads.map((spec) => spec.kind)).toEqual(['video', 'audio', 'image']);
  expect(result.downloads[1].url).toContain('subfolder=voice');
});

it('ComfyUI 0.49 的 LoadVideo 预览不能作为生成回片，空结果也不回退到控制视频', async () => {
  const input = { filename: 'shot_depth.mp4', type: 'input', metadata: { kind: 'video' } };
  const temp = { filename: 'preview.mp4', type: 'temp' };
  const output = { filename: 'take.mp4', subfolder: 'video', type: 'output' };
  const srv = await startServer((_req, res) => {
    res.end(
      JSON.stringify({
        live: {
          status: { completed: true },
          outputs: {
            '7': { images: [input, temp] },
            '17': { images: [output] },
            '101': { images: [input], animated: [true] },
            '111': { audio: [{ filename: 'guide.wav', type: 'input' }] },
          },
        },
        empty: { status: { completed: true }, outputs: { '101': { images: [input, temp] } } },
      }),
    );
  });
  const db = new VideoFlowDb(':memory:');
  openDbs.push(db);
  const ctx = {
    config: makeConfig('p', 'comfyui', srv.url),
    secret: null,
    endpoint: { id: 'web', label: 'web', baseUrl: srv.url, enabled: true, cuPerHour: 13.1 },
  };
  const provider = new ComfyUiProvider(db);
  const result = await provider.poll(ctx, 'live');
  expect(result.status).toBe('succeeded');
  if (result.status !== 'succeeded') return;
  expect(result.downloads).toHaveLength(1);
  expect(result.downloads[0]).toMatchObject({ kind: 'video', suggestedExt: '.mp4' });
  expect(new URL(result.downloads[0].url).searchParams.get('filename')).toBe('take.mp4');
  expect((await provider.poll(ctx, 'empty')).status).toBe('failed');
});

it('下载不接受空文件、超限或卡住的响应体，并清理临时文件', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vf-prov-stream-'));
  tempDirs.push(dir);
  const srv = await startServer((req, res) => {
    if (req.url === '/slow') {
      res.write('start');
      setTimeout(() => res.end('end'), 400);
    } else res.end(req.url === '/large' ? '12345' : '');
  });
  for (const path of ['/empty', '/large', '/slow']) {
    await expect(
      streamDownloadToFile(srv.url + path, {}, join(dir, 'output'), false, path === '/large' ? 4 : 32, 150),
    ).rejects.toThrow();
    expect(readdirSync(dir)).toEqual([]);
  }
});

it('ComfyUI 同名不同内容的素材在服务端互不覆盖，重启后不会复用失效上传记录', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vf-inputs-'));
  tempDirs.push(dir);
  const db = new VideoFlowDb(':memory:');
  openDbs.push(db);
  const received: string[] = [];
  const srv = await startServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const name = /filename="([^"]+)"/.exec(body)?.[1] ?? '';
    received.push(name);
    res.end(JSON.stringify({ name }));
  });
  const ctx = {
    config: makeConfig('p', 'comfyui', srv.url),
    secret: null,
    endpoint: { id: 'e', label: 'E', enabled: true, baseUrl: srv.url, cuPerHour: 1 },
  };
  const provider = new ComfyUiProvider(db);
  const path = join(dir, 'face.png');
  writeFileSync(path, 'A');
  const a = await provider.uploadFileCached(ctx, path);
  writeFileSync(path, 'B');
  const b = await provider.uploadFileCached(ctx, path);
  expect(a).not.toBe(b);
  writeFileSync(path, 'A');
  expect(await provider.uploadFileCached(ctx, path)).toBe(a);
  expect(received).toHaveLength(2);
  db.recoverInterruptedWork();
  await provider.uploadFileCached(ctx, path);
  expect(received).toHaveLength(3);
});
