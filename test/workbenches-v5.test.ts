import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildRemakeShots,
  compileRemakeToCanvasNodes,
  loadRemakeDocument,
  saveRemakeDocument,
  type RemakeDocument,
} from '../src/main/remake/engine';
import {
  exportInteractiveHtml,
  exportInteractiveZip,
  loadInteractiveStory,
  saveInteractiveStory,
  simulatePlaythrough,
  validateInteractiveStory,
  type InteractiveStory,
} from '../src/main/interactive/engine';
import {
  buildScultaArgs,
  createDefaultStage3DScene,
  loadStage3DScene,
  probeSculta,
  saveStage3DScene,
  saveStage3DSnapshot,
} from '../src/main/stage3d/service';

const ONE_BY_ONE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('remake/engine', () => {
  it('returns empty list for non-positive or invalid total duration', () => {
    expect(buildRemakeShots([1, 2], 0)).toEqual([]);
    expect(buildRemakeShots([1, 2], -5)).toEqual([]);
    expect(buildRemakeShots([1, 2], Number.NaN)).toEqual([]);
  });

  it('builds single shot when no valid cuts exist or duration is below minShotSec', () => {
    const single = buildRemakeShots([], 4.25);
    expect(single).toHaveLength(1);
    expect(single[0]).toMatchObject({
      index: 1,
      startSec: 0,
      endSec: 4.25,
      durationSec: 4.25,
      keyframeRelPath: null,
      notes: '',
      promptDraft: '',
      status: 'pending',
    });

    const tiny = buildRemakeShots([0.1], 0.3, 0.5);
    expect(tiny).toHaveLength(1);
    expect(tiny[0].startSec).toBe(0);
    expect(tiny[0].endSec).toBe(0.3);
  });

  it('filters out-of-range/duplicate cuts and merges short segments into neighbors', () => {
    const shots = buildRemakeShots([-3, 0, 9.8, 2.5, 2.7, 2.5, 6, 10, 42, Number.NaN, 0.2], 10, 0.5);
    expect(shots.length).toBe(3);
    expect(shots.map((s) => s.index)).toEqual([1, 2, 3]);
    expect(shots[0].startSec).toBe(0);
    expect(shots[shots.length - 1].endSec).toBe(10);
    for (let i = 0; i < shots.length; i += 1) {
      expect(shots[i].durationSec).toBeGreaterThanOrEqual(0.5);
      expect(shots[i].durationSec).toBeCloseTo(shots[i].endSec - shots[i].startSec, 3);
      if (i > 0) {
        expect(shots[i].startSec).toBe(shots[i - 1].endSec);
      }
    }
    expect(shots.map((s) => [s.startSec, s.endSec])).toEqual([
      [0, 2.7],
      [2.7, 6],
      [6, 10],
    ]);
  });

  it('returns empty canvas compilation when no shots are approved', () => {
    const doc: RemakeDocument = {
      schemaVersion: 1,
      episodeId: 'ep-1',
      sourceVideoRelPath: 'episodes/ep-1/assets/clips/ref.mp4',
      threshold: 0.35,
      shots: [
        { id: 's1', index: 1, startSec: 0, endSec: 2, durationSec: 2, notes: '', promptDraft: 'a', status: 'pending' },
        { id: 's2', index: 2, startSec: 2, endSec: 4, durationSec: 2, notes: '', promptDraft: 'b', status: 'skip' },
      ],
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    expect(compileRemakeToCanvasNodes(doc)).toEqual({ nodes: [], edges: [] });
  });

  it('compiles only approved shots with Frame, trailing Editor, edges, and clamped lengthFrames', () => {
    const doc: RemakeDocument = {
      schemaVersion: 1,
      episodeId: 'ep-1',
      sourceVideoRelPath: 'episodes/ep-1/assets/clips/ref.mp4',
      threshold: 0.35,
      shots: [
        {
          id: 's1',
          index: 1,
          startSec: 0,
          endSec: 0.3,
          durationSec: 0.3,
          keyframeRelPath: 'episodes/ep-1/assets/keyframes/k1.png',
          notes: 'open',
          promptDraft: 'wide city dusk',
          status: 'approved',
        },
        {
          id: 's2',
          index: 2,
          startSec: 0.3,
          endSec: 2.3,
          durationSec: 2.0,
          notes: 'skip me',
          promptDraft: 'ignored',
          status: 'skip',
        },
        {
          id: 's3',
          index: 3,
          startSec: 2.3,
          endSec: 4.8,
          durationSec: 2.5,
          keyframeRelPath: null,
          notes: 'close',
          promptDraft: 'hero closeup',
          status: 'approved',
        },
      ],
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const compiled = compileRemakeToCanvasNodes(doc, 24);
    const frameNodes = compiled.nodes.filter((n) => n.kind === 'Frame');
    const videoNodes = compiled.nodes.filter((n) => n.kind === 'Video');
    const editorNodes = compiled.nodes.filter((n) => n.kind === 'Editor');

    expect(frameNodes).toHaveLength(1);
    expect(videoNodes).toHaveLength(2);
    expect(editorNodes).toHaveLength(1);

    const firstVideo = videoNodes[0].video as Record<string, unknown>;
    const secondVideo = videoNodes[1].video as Record<string, unknown>;
    expect(firstVideo.lengthFrames).toBe(12); // max(12, round(0.3 * 24)) = 12
    expect(firstVideo.mode).toBe('I2v');
    expect(firstVideo.firstFrame).toBe('episodes/ep-1/assets/keyframes/k1.png');
    expect(secondVideo.lengthFrames).toBe(60); // round(2.5 * 24) = 60
    expect(secondVideo.mode).toBe('T2v');
    // The new take starts at zero, even if the shot was 2.3s into the reference video.
    expect(secondVideo.trimStartSec ?? 0).toBe(0);

    const editorId = editorNodes[0].id as string;
    expect(compiled.edges).toEqual([
      { fromNodeId: videoNodes[0].id, fromChannel: 'Video', toNodeId: editorId, toChannel: 'Video' },
      { fromNodeId: videoNodes[1].id, fromChannel: 'Video', toNodeId: editorId, toChannel: 'Video' },
    ]);

    const compiled30 = compileRemakeToCanvasNodes(doc, 30);
    const videos30 = compiled30.nodes.filter((n) => n.kind === 'Video');
    expect((videos30[1].video as Record<string, unknown>).lengthFrames).toBe(75);
  });

  it('loads default document and persists atomically without temp leftovers', async () => {
    const epDir = join(makeTempDir('vf-remake-'), 'ep-01');
    const initial = await loadRemakeDocument(epDir, 'ep-01');
    expect(initial.schemaVersion).toBe(1);
    expect(initial.episodeId).toBe('ep-01');
    expect(initial.sourceVideoRelPath).toBeNull();
    expect(initial.shots).toEqual([]);

    const saved = await saveRemakeDocument(epDir, {
      ...initial,
      sourceVideoRelPath: 'episodes/ep-01/assets/clips/src.mp4',
      shots: buildRemakeShots([2], 5),
    });
    expect(saved.shots).toHaveLength(2);
    expect(readdirSync(epDir)).toEqual(['remake.json']);

    const reloaded = await loadRemakeDocument(epDir, 'ep-01');
    expect(reloaded.sourceVideoRelPath).toBe('episodes/ep-01/assets/clips/src.mp4');
    expect(reloaded.shots).toHaveLength(2);
    expect(reloaded.updatedAt).toBe(saved.updatedAt);
  });
});

describe('interactive/engine', () => {
  function makeValidStory(): InteractiveStory {
    return {
      schemaVersion: 1,
      episodeId: 'ep-1',
      title: 'Midnight Crossroads',
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          title: 'Arrival',
          prompt: 'Rain pours at the station.',
          videoRelPath: 'clips/arrival.mp4',
          isEnding: false,
          choices: [
            { id: 'c-left', label: 'Take left tunnel', targetNodeId: 'n2' },
            { id: 'c-right', label: 'Board train', targetNodeId: 'n3' },
          ],
        },
        {
          id: 'n2',
          title: 'Shelter',
          prompt: 'You find an old lantern.',
          isEnding: false,
          choices: [{ id: 'c-back', label: 'Return to station', targetNodeId: 'n1' }],
        },
        {
          id: 'n3',
          title: 'Dawn Escape',
          prompt: 'The express departs into sunrise.',
          isEnding: true,
          endingLabel: 'True Ending',
          choices: [],
        },
      ],
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
  }

  it('validates a cyclic valid story and reports all 5 issue codes with proper severities', () => {
    const valid = validateInteractiveStory(makeValidStory());
    expect(valid).toEqual({ valid: true, issues: [] });

    const withUnreachable = makeValidStory();
    withUnreachable.nodes.push({
      id: 'n-orphan',
      title: 'Secret',
      prompt: 'Hidden room',
      isEnding: true,
      endingLabel: 'Hidden',
      choices: [],
    });
    const warnRes = validateInteractiveStory(withUnreachable);
    expect(warnRes.valid).toBe(true);
    expect(warnRes.issues).toEqual([
      expect.objectContaining({ severity: 'warning', code: 'UNREACHABLE', nodeId: 'n-orphan' }),
    ]);

    const broken: InteractiveStory = {
      schemaVersion: 1,
      episodeId: 'ep-1',
      title: 'Broken',
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          title: 'Start',
          prompt: 'Go',
          isEnding: false,
          choices: [{ id: 'c1', label: 'Ghost', targetNodeId: 'missing' }],
        },
        {
          id: 'n2',
          title: 'Trap',
          prompt: 'Stuck',
          isEnding: false,
          choices: [],
        },
      ],
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const brokenRes = validateInteractiveStory(broken);
    expect(brokenRes.valid).toBe(false);
    expect(brokenRes.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['BROKEN_TARGET', 'DEAD_END', 'NO_ENDING', 'UNREACHABLE']),
    );
    expect(brokenRes.issues.find((i) => i.code === 'BROKEN_TARGET')?.severity).toBe('error');
    expect(brokenRes.issues.find((i) => i.code === 'DEAD_END')?.severity).toBe('error');
    expect(brokenRes.issues.find((i) => i.code === 'NO_ENDING')?.severity).toBe('error');

    const missingStart = validateInteractiveStory({ ...makeValidStory(), startNodeId: 'nope' });
    expect(missingStart.valid).toBe(false);
    expect(missingStart.issues).toContainEqual(
      expect.objectContaining({ severity: 'error', code: 'MISSING_START' }),
    );
  });

  it('simulates playthroughs across loops, endings, partial runs, and invalid choices', () => {
    const story = makeValidStory();
    expect(simulatePlaythrough(story, [])).toEqual({
      ok: true,
      path: ['n1'],
      currentNodeId: 'n1',
      ended: false,
      endingLabel: null,
    });

    expect(simulatePlaythrough(story, ['c-left', 'c-back', 'c-right'])).toEqual({
      ok: true,
      path: ['n1', 'n2', 'n1', 'n3'],
      currentNodeId: 'n3',
      ended: true,
      endingLabel: 'True Ending',
    });

    const badChoice = simulatePlaythrough(story, ['unknown']);
    expect(badChoice.ok).toBe(false);
    expect(badChoice.currentNodeId).toBe('n1');
    expect(badChoice.error).toBeTruthy();

    const pastEnd = simulatePlaythrough(story, ['c-right', 'extra']);
    expect(pastEnd.ok).toBe(false);
    expect(pastEnd.ended).toBe(true);

    const noStart = simulatePlaythrough({ ...story, startNodeId: 'missing' }, []);
    expect(noStart.ok).toBe(false);
    expect(noStart.path).toEqual([]);
    expect(noStart.currentNodeId).toBeNull();

    const brokenTarget = makeValidStory();
    brokenTarget.nodes[0].choices[0].targetNodeId = 'ghost';
    const brokenRun = simulatePlaythrough(brokenTarget, ['c-left']);
    expect(brokenRun.ok).toBe(false);
    expect(brokenRun.currentNodeId).toBe('n1');
  });

  it('exports self-contained offline HTML5 player with XSS-safe JSON serialization', () => {
    const story = makeValidStory();
    const xssPayload = '</script><script>alert("x")</script> & \u2028 \u2029';
    story.title = xssPayload;
    story.nodes[0].prompt = xssPayload;

    const html = exportInteractiveHtml(story, { 'clips/arrival.mp4': 'media/clips/arrival.mp4' });
    expect(html.toLowerCase()).toContain('<!doctype html>');
    expect(html).toMatch(/<video[^>]*controls/);
    expect(html).toContain('media/clips/arrival.mp4');
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toContain('</script><script>alert');
    expect(html).not.toContain('\u2028');
    expect(html).not.toContain('\u2029');
    expect(html).toContain('\\u003c/script\\u003e');
    expect(html).toContain('\\u0026');
    expect(html).toContain('\\u2028');
    expect(html).toContain('\\u2029');
    expect(html).toContain('vf-restart');
    expect(html).toContain('vf-ending-badge');

    const scripts = Array.from(html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g), (m) => m[1]);
    expect(scripts).toHaveLength(2);
    const parsedPayload = JSON.parse(scripts[0]) as { story: InteractiveStory };
    expect(parsedPayload.story.title).toBe(xssPayload);
    expect(() => new Function(scripts[1])).not.toThrow();
  });

  it('exports ZIP archive containing index.html, story.json, and media/* files', () => {
    const story = makeValidStory();
    const videoBytes = strToU8('fake-mp4-bytes');
    const posterBytes = strToU8('fake-png-bytes');
    const zipBytes = exportInteractiveZip(story, {
      'clips/arrival.mp4': videoBytes,
      'media/poster.png': posterBytes,
    });

    const unzipped = unzipSync(zipBytes);
    expect(Object.keys(unzipped).sort()).toEqual([
      'index.html',
      'media/clips/arrival.mp4',
      'media/poster.png',
      'story.json',
    ]);
    expect(strFromU8(unzipped['index.html'])).toContain('media/clips/arrival.mp4');
    expect(JSON.parse(strFromU8(unzipped['story.json']))).toEqual(story);
    expect(strFromU8(unzipped['media/clips/arrival.mp4'])).toBe('fake-mp4-bytes');

    expect(() => exportInteractiveZip(story, { '../escape.txt': strToU8('nope') })).toThrow();
  });

  it('loads default story and saves atomically to interactive.json', async () => {
    const epDir = join(makeTempDir('vf-interactive-'), 'ep-02');
    const initial = await loadInteractiveStory(epDir, 'ep-02');
    expect(initial.schemaVersion).toBe(1);
    expect(initial.episodeId).toBe('ep-02');
    expect(initial.nodes).toEqual([]);

    const saved = await saveInteractiveStory(epDir, { ...makeValidStory(), episodeId: 'ep-02' });
    expect(readdirSync(epDir)).toEqual(['interactive.json']);
    const reloaded = await loadInteractiveStory(epDir, 'ep-02');
    expect(reloaded.title).toBe('Midnight Crossroads');
    expect(reloaded.nodes).toHaveLength(3);
    expect(reloaded.updatedAt).toBe(saved.updatedAt);
  });
});

describe('stage3d/service', () => {
  it('creates default 3D scene with camera, 3-point lights, ground plane, and 1 character', () => {
    const scene = createDefaultStage3DScene('scene_01', 'Alley Blocking');
    expect(scene.schemaVersion).toBe(1);
    expect(scene.id).toBe('scene_01');
    expect(scene.title).toBe('Alley Blocking');
    expect(scene.camera.fov).toBeGreaterThan(0);
    expect(scene.lights.map((l) => l.kind).sort()).toEqual(['fill', 'key', 'rim']);
    expect(scene.actors.filter((a) => a.kind === 'plane')).toHaveLength(1);
    expect(scene.actors.filter((a) => a.kind === 'character')).toHaveLength(1);
    expect(scene.snapshots).toEqual([]);

    expect(() => createDefaultStage3DScene('../bad')).toThrow();
  });

  it('validates sceneId and persists scenes atomically', async () => {
    const epDir = join(makeTempDir('vf-stage3d-'), 'ep-01');
    for (const badId of ['', '../escape', 'a/b', 'bad space', 'a'.repeat(65)]) {
      await expect(loadStage3DScene(epDir, badId)).rejects.toThrow();
    }

    const loaded = await loadStage3DScene(epDir, 'main-stage_1');
    expect(loaded.id).toBe('main-stage_1');

    const saved = await saveStage3DScene(epDir, { ...loaded, title: 'Updated Stage' });
    expect(readdirSync(join(epDir, 'stage3d'))).toEqual(['main-stage_1.json']);

    const reloaded = await loadStage3DScene(epDir, 'main-stage_1');
    expect(reloaded.title).toBe('Updated Stage');
    expect(reloaded.updatedAt).toBe(saved.updatedAt);
  });

  it('不同机位独立持久化，重存旧编辑副本不得抹掉快照历史', async () => {
    const { dialogueScene, selectCamera, restoreStagePose } = await import('../src/shared/staging');
    const root = makeTempDir('vf-views-');
    const ep = join(root, 'episodes', 'ep');
    const first = await saveStage3DScene(ep, dialogueScene('meeting', ['甲', '乙']));
    const capture = () =>
      saveStage3DSnapshot({
        seriesRoot: root,
        episodeId: 'ep',
        sceneId: 'meeting',
        label: '单镜',
        pngDataUrl: 'data:image/png;base64,' + ONE_BY_ONE_PNG_BASE64,
      });
    const a = await capture();
    const switched = await saveStage3DScene(ep, selectCamera(first, 'close-b'));
    const b = await capture();
    expect(switched.cameras).toHaveLength(5);
    expect(switched.camera).toEqual(expect.objectContaining({ fov: 30 }));
    expect(a.view?.camera.id).toBe('main');
    const altered = structuredClone(switched);
    altered.actors.find((a) => a.id === 'desk')!.pos[0] = 4;
    altered.lights[0].pos[1] = 0;
    const recovered = restoreStagePose(altered, a);
    expect(recovered.camera).toEqual(first.camera);
    expect(recovered.actors).toEqual(first.actors);
    expect(recovered.lights).toEqual(first.lights);
    expect(recovered.snapshots).toEqual(altered.snapshots);
    expect(altered.actors.find((a) => a.id === 'desk')!.pos[0]).toBe(4);
    expect(b.view?.camera.id).toBe('close-b');
    expect((await loadStage3DScene(ep, 'meeting')).snapshots.map((x) => x.id)).toEqual([a.id, b.id]);
  });

  it('validates PNG data URL, writes snapshot file, and appends to scene JSON', async () => {
    const seriesRoot = makeTempDir('vf-series-');
    await expect(
      saveStage3DSnapshot({
        seriesRoot,
        episodeId: 'ep-1',
        sceneId: 's1',
        label: 'bad',
        pngDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
      }),
    ).rejects.toThrow();

    await expect(
      saveStage3DSnapshot({
        seriesRoot,
        episodeId: 'ep-1',
        sceneId: 's1',
        label: 'empty',
        pngDataUrl: 'data:image/png;base64,',
      }),
    ).rejects.toThrow();

    await expect(
      saveStage3DSnapshot({
        seriesRoot,
        episodeId: 'ep-1',
        sceneId: '../evil',
        label: 'bad-id',
        pngDataUrl: `data:image/png;base64,${ONE_BY_ONE_PNG_BASE64}`,
      }),
    ).rejects.toThrow();

    const snap1 = await saveStage3DSnapshot({
      seriesRoot,
      episodeId: 'ep-1',
      sceneId: 'hero_cam',
      label: 'Establishing',
      pngDataUrl: `data:image/png;base64,${ONE_BY_ONE_PNG_BASE64}`,
    });
    expect(snap1.label).toBe('Establishing');
    expect(snap1.assetRelPath).toMatch(/^episodes\/ep-1\/assets\/keyframes\/stage3d-hero_cam-\d+\.png$/);
    const abs1 = join(seriesRoot, snap1.assetRelPath);
    expect(existsSync(abs1)).toBe(true);
    expect(readFileSync(abs1).equals(Buffer.from(ONE_BY_ONE_PNG_BASE64, 'base64'))).toBe(true);

    const snap2 = await saveStage3DSnapshot({
      seriesRoot,
      episodeId: 'ep-1',
      sceneId: 'hero_cam',
      label: 'Close',
      pngDataUrl: `data:image/png;base64,${ONE_BY_ONE_PNG_BASE64}`,
    });
    expect(snap2.assetRelPath).not.toBe(snap1.assetRelPath);

    const scene = await loadStage3DScene(join(seriesRoot, 'episodes', 'ep-1'), 'hero_cam');
    expect(scene.snapshots).toHaveLength(2);
    expect(scene.snapshots.map((s) => s.id)).toEqual([snap1.id, snap2.id]);
  });

  it('builds sculta args and probes executable in PATH and home bin directories', async () => {
    expect(buildScultaArgs({ inputImage: 'ref.png', outDir: 'out' })).toEqual([
      '--input',
      'ref.png',
      '--output',
      'out',
    ]);
    expect(buildScultaArgs({ inputImage: 'ref.png', outDir: 'out', views: 8 })).toEqual([
      '--input',
      'ref.png',
      '--output',
      'out',
      '--views',
      '8',
    ]);

    const sandbox = makeTempDir('vf-sculta-');
    const fakePathDir = join(sandbox, 'bin');
    const fakeHome = join(sandbox, 'home');
    mkdirSync(fakePathDir, { recursive: true });
    mkdirSync(join(fakeHome, '.local', 'bin'), { recursive: true });
    mkdirSync(join(fakeHome, '.cargo', 'bin'), { recursive: true });

    expect(await probeSculta({ pathEnv: fakePathDir, homeDir: fakeHome })).toEqual({
      available: false,
      command: null,
    });

    const cargoBin = join(fakeHome, '.cargo', 'bin', 'sculta');
    writeFileSync(cargoBin, '#!/bin/sh\necho ok\n');
    chmodSync(cargoBin, 0o644);
    if (process.platform !== 'win32') {
      expect(await probeSculta({ pathEnv: fakePathDir, homeDir: fakeHome })).toEqual({
        available: false,
        command: null,
      });
      chmodSync(cargoBin, 0o755);
    }
    expect(await probeSculta({ pathEnv: fakePathDir, homeDir: fakeHome })).toEqual({
      available: true,
      command: cargoBin,
    });

    const localBin = join(fakeHome, '.local', 'bin', 'sculta');
    writeFileSync(localBin, '#!/bin/sh\necho ok\n');
    if (process.platform !== 'win32') chmodSync(localBin, 0o755);
    expect(await probeSculta({ pathEnv: fakePathDir, homeDir: fakeHome })).toEqual({
      available: true,
      command: localBin,
    });

    const pathBin = join(fakePathDir, 'sculta');
    writeFileSync(pathBin, '#!/bin/sh\necho ok\n');
    if (process.platform !== 'win32') chmodSync(pathBin, 0o755);
    expect(await probeSculta({ pathEnv: fakePathDir, homeDir: fakeHome })).toEqual({
      available: true,
      command: pathBin,
    });
  });
});
