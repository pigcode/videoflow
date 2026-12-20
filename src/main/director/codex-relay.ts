import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import type { Readable, Writable } from 'node:stream';
import { CodexApprovalRelay } from './codex-approvals';

const { VF_CODEX_EXECUTABLE: binary, ...env } = process.env;
delete env.VF_ELECTRON_EXECUTABLE;
delete env.VF_CODEX_RELAY;
delete env.ELECTRON_RUN_AS_NODE;
if (!binary) throw new Error('缺少 Codex 程序路径');

const child = spawn(binary, process.argv.slice(2), {
  env,
  stdio: ['pipe', 'pipe', 'inherit'],
  windowsHide: true,
});
const relay = new CodexApprovalRelay();

async function pipeLines(input: Readable, output: Writable, convert: (line: string) => string) {
  const lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (output.destroyed) break;
    if (!output.write(convert(line) + '\n')) await once(output, 'drain');
  }
}

const close = () => {
  if (child.exitCode === null && !child.killed) child.kill('SIGTERM');
};
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(signal, close);
process.stdout.on('error', close);
child.stdin.on('error', close);
child.once('error', (err) => {
  process.stderr.write('Codex 启动失败 ' + err.message + '\n');
  process.exitCode = 1;
  process.stdin.destroy();
});
const reading = pipeLines(child.stdout, process.stdout, (line) => relay.toAgent(line));
void pipeLines(process.stdin, child.stdin, (line) => relay.toCodex(line))
  .then(() => child.stdin.end())
  .catch(close);
child.once('close', (code) => {
  process.stdin.destroy();
  void reading.finally(() => {
    process.exitCode = code ?? 1;
  });
});
void reading.catch(close);
