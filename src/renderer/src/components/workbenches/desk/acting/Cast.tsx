import { useEffect, useState } from 'react';
import { AgentPicker } from '../../../director/AgentPicker';
import { defaultRoute, writerOnly, type Route } from '@shared/director-choice';
import type { AgentInstanceRecord } from '@shared/studio-types';
import {
  Bone,
  FileAudio2,
  FolderOpen,
  Link2,
  LoaderCircle,
  Play,
  RefreshCcw,
  Sparkles,
  Trash2,
  UserRound,
} from 'lucide-react';
import { directScript, meetingExample } from '@shared/acting/score';
import type { RigBinding, Score } from '@shared/acting/types';
import type { Stage3DActor } from '@shared/staging';
import { loadMesh, disposeMeshes } from '../sets';
import { Performer } from '@shared/acting/body';
import { bindCostume } from '@shared/acting/bind';
import type { Desk } from '../useDesk';
import { Numeric, who } from './Cues';

export function draftText(d: Desk) {
  const players = who(d.stage);
  const a = players[0]?.name ?? '甲',
    b = players[1]?.name ?? '乙';
  return d.stage.actors.some((o) => o.id === 'desk')
    ? meetingExample.replace(/[甲乙]/g, (s) => (s === '甲' ? a : b))
    : a + '向右走 1 米，看向' + b + '，右手指向' + b + '，收回右手。' + b + '点头。';
}
export type RunJob = (title: string, fn: () => Promise<void>) => void;
interface ScriptProps {
  d: Desk;
  engine: string | null;
  setEngine: (name: string | null) => void;
  apply: (score: Score) => void;
  run: RunJob;
  script: string;
  setScript: (s: string) => void;
  seconds: number;
  length: (seconds: number) => void;
  notice: (s: string) => void;
  busy: boolean;
}
export function ScriptPanel({
  d,
  engine,
  setEngine,
  apply,
  run,
  script,
  setScript,
  seconds,
  length,
  notice,
  busy,
}: ScriptProps) {
  const last = d.stage.performance?.proposal;
  const api = window.videoflow;
  const previous = d.stage.performance;
  const incoming = d.opts.incoming?.trim();
  const space = d.stage.space;
  const [agents, setAgents] = useState<AgentInstanceRecord[]>([]);
  const [route, setRoute] = useState<Route>();
  useEffect(() => {
    if (space) return;
    let live = true;
    void api
      .listAgentInstances()
      .then((rows) => {
        if (!live) return;
        const choices = rows.filter((a) => a.enabled && !writerOnly(a.adapterId));
        setAgents(choices);
        const first = choices.find((a) => a.isDefault) ?? choices[0];
        if (first) setRoute(defaultRoute(first));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [api, space]);
  const direct = () =>
    run('Agent 正在排演', async () => {
      if (!route) throw Error('请先在设置里启用 Agent');
      const score = await api.directAgentPlay({
        route,
        scene: { ...d.stage, snapshots: [] },
        script,
        seconds,
      });
      apply(score);
      notice([score.proposal?.model, score.actions.length + ' 个动作'].join(' · '));
    });
  const setup = async () => {
    const selected = await api.localDirector(true);
    if (selected) {
      setEngine(selected);
      notice('已选择本机模型 ' + selected);
    }
    return selected;
  };
  const infer = () =>
    run('本机模型正在阅读剧本', async () => {
      if (!engine && !(await setup())) return;
      const result = await api.directPlay({ scene: { ...d.stage, snapshots: [] }, script, seconds });
      apply(result.score);
      notice(['本机模型生成 ' + result.score.actions.length + ' 个动作', ...result.notes].join(' · '));
    });
  const rules = () =>
    run('正在编排动作', async () => {
      apply(directScript(d.stage, script, { seconds }));
      notice('已按规则编排，可在右侧逐条调整');
    });
  return (
    <>
      <div className="act-label">
        <span>剧本</span>
        <span className="act-grow" />
        {incoming && (
          <button className="act-mini" onClick={() => setScript(incoming)}>
            <Link2 size={13} />
            上游
          </button>
        )}
        {!space && (
          <button className="act-mini" onClick={() => setScript(draftText(d))}>
            <RefreshCcw size={12} />
            示例
          </button>
        )}
      </div>
      <div className="act-pad">
        <textarea
          aria-label="排演剧本"
          rows={6}
          maxLength={18000}
          placeholder="写出由谁走到哪里、看谁、如何交接道具"
          value={script}
          onChange={(e) => setScript(e.target.value)}
        />
        <div className="act-row">
          <Numeric label="片长（秒）" min={1} max={120} step={0.25} value={seconds} set={length} />
          {!space && (
            <button
              className="act-mini"
              onClick={() =>
                run('选择本机导演', async () => {
                  await setup();
                })
              }
              title={engine ?? '选择包含 GGUF 和 engine/llama-completion 的目录'}
            >
              <FolderOpen size={14} />
              {engine ? '更换模型' : '选择模型'}
            </button>
          )}
        </div>
        {space ? (
          <>
            <p className="act-note">
              {space.floor.survey.title} · V{space.floor.version}
              {space.visit && ' · ' + space.visit.from + ' → ' + space.visit.to}
            </p>
            {space.director && (
              <p className="act-note">
                {space.director} · {space.model}
              </p>
            )}
            <button
              className="act-btn act-primary"
              disabled={busy || !d.opts.onSpace}
              onClick={() => d.opts.onSpace?.(space.floor.id, space.floor.version, script, seconds)}
            >
              <Sparkles size={14} />
              按固定工位重新排演
            </button>
            <p className="act-note">新排演会保留原片场和旧版动作。</p>
          </>
        ) : (
          <>
            {route && (
              <>
                <AgentPicker
                  agents={agents}
                  current={route}
                  onApply={async (choice) => setRoute(choice)}
                  disabled={busy}
                />
                <button className="act-btn act-primary" disabled={!script.trim() || busy} onClick={direct}>
                  <Sparkles size={14} />
                  用所选 Agent 排演
                </button>
                <p className="act-note">向所选 Agent 发送剧本、演员、道具和机位信息。</p>
              </>
            )}
            <div className="act-row">
              <button className="act-btn act-grow" disabled={!script.trim() || busy} onClick={infer}>
                {busy ? <LoaderCircle size={14} /> : <Sparkles size={14} />}本机 AI 排演
              </button>
              <button
                className="act-btn"
                disabled={!script.trim() || busy}
                title="无需模型，根据常用动词生成动作"
                onClick={rules}
              >
                <Play size={13} />
                规则草稿
              </button>
            </div>
            {engine ? (
              <p className="act-note act-ellip" title={engine}>
                CPU · {engine.replace(/\.gguf$/i, '')}
              </p>
            ) : (
              <p className="act-note">本地 GGUF 未连接，可选用规则草稿。</p>
            )}
          </>
        )}
        {last && (
          <details className="act-note">
            <summary>查看模型原始提案</summary>
            <div>{last.model}</div>
            {last.notes.map((n) => (
              <div key={n}>{n}</div>
            ))}
            <pre>{last.raw}</pre>
          </details>
        )}
        {previous && script.trim() !== previous.script.trim() && (
          <p className="act-alert">剧本有修改，请重新排演后导出。</p>
        )}
      </div>
    </>
  );
}
interface CastProps {
  d: Desk;
  score?: Score;
  run: RunJob;
  notice: (s: string) => void;
  audio: (path?: string) => void;
}
export function CastPanel({ d, score, run, notice, audio }: CastProps) {
  const [expanded, open] = useState('');
  const [mode, change] = useState<RigBinding['mode']>('humanoid');
  const [facing, orient] = useState<RigBinding['facing']>('forward');
  const api = window.videoflow;
  const players = who(d.stage);
  function choose(actor: Stage3DActor) {
    run('正在检查人形模型', async () => {
      const asset = await api.importSetModel(d.s, d.e);
      if (!asset) return;
      const rig: RigBinding = { mode, facing, path: asset.path };
      const source = await loadMesh(d.s, rig.path);
      const temp = new Performer(actor, 0);
      try {
        const info = bindCostume(temp, source, rig);
        d.patchActor(actor.id, { rig });
        notice(
          actor.name + ' · 已绑定 ' + info.bones + ' 根骨骼及 ' + info.vertices.toLocaleString() + ' 个顶点',
        );
      } finally {
        disposeMeshes(source);
        disposeMeshes(temp.root);
        temp.dispose();
      }
    });
  }
  function voice() {
    run('导入排演对白', async () => {
      const file = await api.openFile({
        title: '选择对白或节拍音轨',
        filters: [{ name: '音频', extensions: ['wav', 'mp3', 'm4a', 'flac', 'ogg', 'aac'] }],
      });
      if (!file) return;
      const { assetPath } = await api.importAssetFile({
        seriesId: d.s,
        episodeId: d.e,
        sourcePath: file,
        target: 'episode_audio',
      });
      audio(assetPath);
    });
  }
  return (
    <>
      <div className="act-label">
        <span>演员与骨架</span>
        <em>{players.length}</em>
      </div>
      <div className="act-pad">
        {players.map((a, i) => (
          <div className="act-person" key={a.id}>
            <button
              aria-expanded={expanded === a.id}
              onClick={() => {
                open(expanded === a.id ? '' : a.id);
                change(a.rig?.mode ?? 'humanoid');
                orient(a.rig?.facing ?? 'forward');
              }}
            >
              <span className="act-avatar" data-warm={i % 2 === 1}>
                <UserRound size={16} />
              </span>
              <span className="act-person-info">
                <b>{a.name}</b>
                <small>
                  {a.pose === 'seated' ? '坐姿' : '站姿'} ·{' '}
                  {a.rig ? (a.rig.mode === 'auto' ? '自动蒙皮' : '人形映射') : '内置白模'} · 54 骨
                </small>
              </span>
              <span className="act-mini">
                <Bone size={14} />
                绑定
              </span>
            </button>
            {expanded === a.id && (
              <div className="act-binding">
                <select
                  aria-label="绑定方式"
                  value={mode}
                  onChange={(e) => change(e.target.value as RigBinding['mode'])}
                >
                  <option value="humanoid">人形骨架映射 · GLB</option>
                  <option value="auto">自动蒙皮 · 静态网格</option>
                </select>
                <select
                  aria-label="原模型朝向"
                  value={facing}
                  onChange={(e) => orient(e.target.value as RigBinding['facing'])}
                >
                  <option value="forward">正面朝 +Z</option>
                  <option value="backward">正面朝 −Z</option>
                </select>
                <p className="act-note">
                  单人 T 姿，Y 轴向上。
                  {mode === 'auto'
                    ? '自动估计蒙皮，须检查手指和关节。'
                    : '支持标准英文人形命名和 Mixamo 骨名。'}
                </p>
                <div className="act-row">
                  <button className="act-btn" onClick={() => choose(a)}>
                    选择角色模型
                  </button>
                  {a.rig && (
                    <button className="act-mini" onClick={() => d.patchActor(a.id, { rig: undefined })}>
                      还原白模
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="act-label">
        <span>对白音轨</span>
      </div>
      <div className="act-pad">
        <div className="act-row">
          <button
            className="act-btn act-file"
            title={score?.dialogue ?? '先排演，再导入对白'}
            disabled={!score}
            onClick={voice}
          >
            <FileAudio2 size={15} />
            <span>{score?.dialogue?.split('/').at(-1) ?? '导入本地音频'}</span>
          </button>
          {score?.dialogue && (
            <button title="移除音轨" onClick={() => audio()}>
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </div>
    </>
  );
}
