// Offline UI fixture. No credentials, external resources or model calls.
import { createInterface } from 'node:readline';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
const send = (v) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\n');
const survey = {
  title: '道具间',
  length: 14,
  depth: 12,
  height: 3,
  aisle: 2.7,
  deskWidth: 1.5,
  deskDepth: 0.75,
  window: 'left',
  rows: [
    { side: 'window', name: '左排', owners: ['', '小林'], start: 2, pitch: 1.75 },
    { side: 'inside', name: '右排', owners: ['小墨', ''], start: 2, pitch: 1.75 },
  ],
  rooms: [{ kind: 'meeting', name: '会议室', owner: '', weight: 1 }],
  marks: [],
  camera: { vp: [0.5, 0.46], eye: 1.45, fov: 44 },
  evidence: ['主图显示两排'],
  estimates: ['测试估测'],
};
const visiting = {
  from: 'D01',
  to: 'W02',
  approach: 'near',
  leave: 0.18,
  arrive: 0.55,
  reverse: 0.76,
  speaker: 'D01',
  visitorLine: '你有空吗？',
  hostLine: '有。',
  gesture: 'left',
  note: '按工位走动',
};
let wd;
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params } = JSON.parse(line);
  if (id == null) continue;
  if (method === 'initialize')
    send({
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { mcpCapabilities: { http: true }, promptCapabilities: { image: true } },
        authMethods: [],
        agentInfo: { name: 'space-test', version: '1.0' },
      },
    });
  else if (method === 'session/new') {
    wd = params.cwd;
    send({
      id,
      result: {
        sessionId: 'isolated-test',
        models: { currentModelId: 'local', availableModels: [{ modelId: 'local', name: 'local' }] },
      },
    });
  } else if (method === 'session/prompt') {
    const prompt = params.prompt.map((a) => a.text || '').join('');
    let text;
    if (prompt.includes('result.png')) {
      if (!wd.includes('vf-still-')) throw Error('请在测试隔离目录中执行');
      if (prompt.includes('固定角色验收')) {
        if (
          params.prompt.filter((part) => part.type === 'image').length !== 1 ||
          !prompt.includes('梁然的脸只参考第 1 张图') ||
          !prompt.includes('方明只在画外') ||
          params.prompt.some((part) => part.type === 'audio')
        )
          throw Error('人脸参考与画外音分配错误');
      }
      copyFileSync(
        process.argv[prompt.includes('测试回填') || prompt.includes('固定角色验收') ? 3 : 2],
        join(wd, 'result.png'),
      );
      text = '已回传';
    } else if (prompt.includes('场景重建师')) {
      if (!params.prompt.some((a) => a.type === 'image')) throw Error('缺少视觉附件');
      text = JSON.stringify(survey);
    } else if (prompt.includes('情景剧执行导演')) text = JSON.stringify(visiting);
    else if (prompt.includes('隔桌签字'))
      text = JSON.stringify({
        writer: '角色甲',
        receiver: '角色乙',
        document: '登记表',
        sign: 'right',
        pass: 'left',
        receive: 'right',
        file: 'left',
      });
    else text = '导演就绪';
    send({
      method: 'session/update',
      params: {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
      },
    });
    send({ id, result: { stopReason: 'end_turn' } });
  } else send({ id, result: {} });
}
