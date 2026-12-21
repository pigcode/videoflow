#!/usr/bin/env node
import path from 'node:path';
import type { ColabDeployMirror, ColabDeployPreset } from '../../shared/colab-types.ts';
import { ColabCliRunner } from '../../server/colab/colab-runner.ts';
import { connectLocalH3Provider } from '../../server/providers/h3-connect.ts';
import { ProviderService } from '../../server/providers/store.ts';

interface CliArgs {
  session?: string;
  preset: ColabDeployPreset;
  mirror: ColabDeployMirror;
  autoConnect: boolean;
  keepAlive: boolean;
  forceSsh: boolean;
  configPath?: string;
}

function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = {
    preset: 'yz-ultimate',
    mirror: 'default',
    autoConnect: true,
    keepAlive: false,
    forceSsh: true,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--session' && argv[i + 1]) {
      out.session = argv[++i];
    } else if (arg === '--preset' && argv[i + 1]) {
      const val = argv[++i];
      if (
        val === 'recommended' ||
        val === 'yz-ultimate' ||
        val === 'image-dual' ||
        val === 'all-in-one' ||
        val === 'fl2va' ||
        val === 'ref2va'
      ) {
        out.preset = val;
      } else {
        throw new Error(
          `Invalid --preset value: ${val} (expected recommended, yz-ultimate, image-dual, all-in-one, fl2va, or ref2va)`,
        );
      }
    } else if (arg === '--mirror' && argv[i + 1]) {
      const val = argv[++i];
      if (val === 'default' || val === 'cn') {
        out.mirror = val;
      } else {
        throw new Error(`Invalid --mirror value: ${val} (expected default or cn)`);
      }
    } else if (arg === '--no-connect') {
      out.autoConnect = false;
    } else if (arg === '--keep-alive') {
      out.keepAlive = true;
    } else if (arg === '--no-force-ssh') {
      out.forceSsh = false;
    } else if (arg === '--config' && argv[i + 1]) {
      out.configPath = path.resolve(argv[++i]);
    } else if (arg === '-h' || arg === '--help') {
      process.stdout.write(
        'Usage: node --experimental-strip-types scripts/colab/deploy-h3.ts [--session <name>] [--preset recommended|yz-ultimate|image-dual|all-in-one|fl2va|ref2va] [--mirror default|cn] [--no-connect] [--keep-alive] [--no-force-ssh] [--config <path>]\n',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const repoRoot = path.resolve(import.meta.dirname, '..', '..');
  const runner = new ColabCliRunner();
  const providers = new ProviderService(args.configPath);

  const onSignal = () => {
    runner.deploy.cancelDeploy();
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  await runner.deploy.startDeploy(
    {
      name: args.session,
      preset: args.preset,
      mirror: args.mirror,
      autoConnect: args.autoConnect,
      forceSsh: args.forceSsh,
    },
    {
      onLine: (line, phase) => {
        process.stdout.write(`[${phase}] ${line}\n`);
      },
      connectProvider: async (forwardedUrl) => {
        const outcome = await connectLocalH3Provider(
          providers,
          repoRoot,
          {
            baseUrl: forwardedUrl,
            engine: 'comfyui',
            verify: true,
            ...(args.preset === 'yz-ultimate' || args.preset === 'all-in-one'
              ? { defaultVideoModel: 'local/minimax-h3-hybrid' }
              : {}),
            ...(args.preset === 'image-dual' || args.preset === 'all-in-one'
              ? { defaultImageModel: 'local/qwen-image-2.1' }
              : {}),
          },
          () => true,
        );
        if (!outcome.ok) {
          return { ok: false, error: outcome.unavailable ? 'Temporarily disabled' : outcome.error };
        }
        return { ok: true };
      },
    },
  );

  const finalStatus = await runner.deploy.waitForCurrent();
  process.stdout.write(`\n${JSON.stringify(finalStatus, null, 2)}\n`);

  if (!args.keepAlive) {
    await runner.disposeAll();
  }
  if (finalStatus.phase !== 'ready') {
    process.exitCode = 1;
  }
}

await main();
