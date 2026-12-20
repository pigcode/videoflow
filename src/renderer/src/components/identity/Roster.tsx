import { useState, useRef } from 'react';
import {
  AudioLines,
  Plus,
  LockKeyhole,
  FolderInput,
  ImagePlus,
  UserRound,
  Trash2,
  Unlock,
  Search,
  Play,
  Pause,
  ChevronRight,
} from 'lucide-react';
import { createMediaUrl } from '@shared/ids';
import {
  matchCharacters,
  identityMode,
  identityNames,
  lockIssue,
  faceFor,
  voiceFor,
  namesFor,
} from '@shared/identity';
import type { SeriesDetail, StoryEntity, EntityKind } from '@shared/studio-types';
import { ModalShell } from '../SeriesModals';
import { RoleEditor, explain } from './RoleEditor';
import './identity.css';
type Props = {
  detail: SeriesDetail;
  refresh: () => Promise<void>;
  importFolder: () => Promise<void>;
  message: (s: string) => void;
};
const labels = { Character: '角色', Scene: '场景档案', Prop: '道具' };
function Voice({ s, role }: { s: string; role: StoryEntity }) {
  const source = voiceFor(role),
    sample = role.voiceAnchors.find((a) => a.assetPath === source);
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, play] = useState(false),
    [error, fail] = useState(false);
  if (identityMode(role) === 'silent') return <span className="id-no-voice">仅人脸</span>;
  if (!sample || !source)
    return (
      <span className="id-no-voice">
        <AudioLines size={14} /> 未绑定声线
      </span>
    );
  return (
    <div className="id-voice">
      <button
        type="button"
        aria-label={(playing ? '暂停' : '试听') + role.name + '声线'}
        title={sample.label ?? sample.refText ?? '试听声线'}
        onClick={() => {
          if (playing) audio.current?.pause();
          else {
            for (const el of document.querySelectorAll<HTMLAudioElement>('.id-voice audio'))
              if (el !== audio.current) el.pause();
            fail(false);
            void audio.current?.play().catch(() => fail(true));
          }
        }}
      >
        {playing ? <Pause size={13} fill="currentColor" /> : <Play size={13} fill="currentColor" />}
        <span>{error ? '声音不可用' : playing ? '播放中' : sample.label || '默认声线'}</span>
        <small>{sample.durationSec > 0 ? sample.durationSec.toFixed(1) + ' s' : ''}</small>
      </button>
      <audio
        ref={audio}
        preload="none"
        src={createMediaUrl(s, source)}
        onPlay={() => play(true)}
        onPause={() => play(false)}
        onEnded={() => play(false)}
      />
    </div>
  );
}
function CastingCheck({ s, roles, close }: { s: string; roles: StoryEntity[]; close: () => void }) {
  const [text, fill] = useState('');
  const all = matchCharacters(text, roles);
  const pictures = all.filter((r) => !r.voiceOnly && r.entity.identity?.face);
  const voices = all
    .filter((r) => r.spoken && r.entity.identity?.voice)
    .sort((a, b) => (a.speechAt ?? Infinity) - (b.speechAt ?? Infinity));
  const missing = all.filter((r) => !r.entity.identity || (r.spoken && !r.entity.identity.voice));
  return (
    <ModalShell
      title="试配台词"
      subtitle="粘贴一个镜头的描述和对白，检查人脸和声音。仅本机预览，不生成媒体。"
      maxWidthClass="max-w-3xl"
      onClose={close}
    >
      <div className="id-check" data-testid="casting-check">
        <textarea
          autoFocus
          aria-label="试配镜头与台词"
          rows={4}
          maxLength={3600}
          value={text}
          onChange={(e) => fill(e.target.value)}
          placeholder="例如，老师在门口听。小林：「经理刚刚提到小李了。」请用本剧姓名或别名。"
        />
        {text.trim() && !all.length && <p>没有匹配到角色，请检查档案姓名和别名。</p>}
        {missing.length > 0 && (
          <p className="id-error">{missing.map((r) => r.entity.name).join('、')} 缺少本镜需要的锁定参考。</p>
        )}
        <div className="id-columns">
          <div>
            <h4>出镜人脸 · {pictures.length}</h4>
            {pictures.map(({ entity: a }, i) => (
              <div data-cast-face={a.id} key={a.id}>
                <img src={createMediaUrl(s, faceFor(a)!)} alt={a.name + '主图'} />
                <span>图 {i + 1}</span>
                <b>{a.name}</b>
                <small>V{a.identity?.version}</small>
              </div>
            ))}
            {!pictures.length && <p>未选人脸</p>}
          </div>
          <div>
            <h4>发言声线 · {voices.length}</h4>
            {voices.map(({ entity: a, voiceOnly }, i) => (
              <section data-cast-voice={a.id} key={a.id}>
                <div className="id-row">
                  <span>声音 {i + 1}</span>
                  <b>{a.name}</b>
                  <small>{voiceOnly ? '画外音' : '出镜发言'}</small>
                </div>
                <Voice s={s} role={a} />
              </section>
            ))}
            {!voices.length && <p>未匹配到发言人</p>}
          </div>
        </div>
        {voices.length > 3 && <p className="id-error">H3 多参考模式每镜最多三条声线，请按对白拆镜。</p>}
        <div className="id-footer">
          <p className="id-grow">按本镜文字初选。正式拍摄时可在节点属性调整出场方式。</p>
          <button className="id-button id-main" onClick={close}>
            完成
          </button>
        </div>
      </div>
    </ModalShell>
  );
}
export function Roster({ detail, refresh, importFolder, message }: Props) {
  const s = detail.series.id,
    api = window.videoflow;
  const [preview, show] = useState(false);
  const [kind, setKind] = useState<EntityKind>('Character'),
    [query, search] = useState(''),
    [edit, open] = useState<StoryEntity>();
  const [draft, add] = useState<string>(),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [bundle, review] = useState<string[]>();
  const [remove, confirm] = useState<StoryEntity>(),
    [pendingOnly, showPending] = useState(false);
  const roles = detail.entities.filter((e) => e.kind === 'Character'),
    locked = roles.filter((a) => a.identity);
  const ready = roles.filter((a) => !a.identity && !lockIssue(a));
  const shown = detail.entities.filter(
    (a) =>
      a.kind === kind &&
      (!pendingOnly || !a.identity) &&
      [...namesFor(a), a.description, ...a.tags].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  );
  const run = async (task: () => Promise<void>) => {
    if (busy) return;
    fail('');
    wait(true);
    try {
      await task();
    } catch (e) {
      fail(explain(e));
    } finally {
      wait(false);
    }
  };
  function create() {
    if (!draft?.trim()) return;
    void run(async () => {
      const row = (
        await api.mutateEntity(s, { type: 'upsert', entity: { kind, name: draft.trim() } })
      ).entities.at(-1)!;
      await refresh();
      add(undefined);
      search('');
      showPending(false);
      if (kind === 'Character') open(row);
    });
  }
  const portraits = useRef<HTMLInputElement>(null);
  const applyPortraits = (files: File[]) => run(async () => {
    if (!files.length) return;
    const pairs = files.map(file => {
      const name = file.name.replace(/\.(png|jpe?g|webp)$/i, '').normalize('NFC');
      const role = locked.find(e => e.name.normalize('NFC') === name);
      if (!role?.identity?.face) throw Error('请按已锁定的出镜角色姓名命名，如「角色姓名.png」。未匹配 ' + name);
      return { file, role };
    });
    if (new Set(pairs.map(p => p.role.id)).size !== pairs.length) throw Error('每人只可选择一张模型定型图');
    if (!window.confirm('为 ' + pairs.map(p => p.role.name).join('、') + ' 启用新主图？将保留原照和声线，锁定版本会更新。')) return;
    const edits = [];
    for (const { role, file } of pairs) {
      const image = await api.importAssetFile({ seriesId: s, entityId: role.id, target: 'cast', sourcePath: api.getPathForFile(file) });
      edits.push({ id: role.id, updatedAt: role.updatedAt, action: 'replacePortrait' as const, portraitPath: image.assetPath });
    }
    await api.editCharacters(s, edits);
    await refresh();
    message('已更新 ' + edits.length + ' 张定型主图，原照在角色参考中保留');
  });
  const lockMany = () =>
    void run(async () => {
      const choices = ready.filter((a) => bundle?.includes(a.id));
      if (!choices.length || choices.length !== bundle?.length) throw Error('角色状态已改变，请重新选取');
      await api.editCharacters(
        s,
        choices.map((r) => ({ id: r.id, updatedAt: r.updatedAt, action: 'lock' })),
      );
      review(undefined);
      showPending(false);
      message('已为 ' + choices.length + ' 个角色锁定系列参考');
      await refresh();
    });
  const visible = kind === 'Character';
  return (
    <div className="vf-identity" data-testid="character-roster">
      <div className="id-row id-tools">
        <div className="id-mode">
          {(['Character', 'Scene', 'Prop'] as const).map((k) => (
            <button
              key={k}
              aria-pressed={kind === k}
              onClick={() => {
                setKind(k);
                showPending(false);
                search('');
                add(undefined);
                fail('');
              }}
            >
              {labels[k]} <span>{detail.entities.filter((a) => a.kind === k).length}</span>
            </button>
          ))}
        </div>
        {visible && roles.length > 0 && (
          <button
            className="id-progress"
            aria-pressed={pendingOnly}
            onClick={() => showPending(!pendingOnly)}
            title="只看待锁定角色"
          >
            <LockKeyhole size={13} />
            已锁定 {locked.length} / {roles.length}
          </button>
        )}
        <div className="id-grow" />
        {detail.entities.length > 5 && (
          <label className="id-search">
            <Search size={14} />
            <input
              aria-label="搜索角色和别名"
              value={query}
              onChange={(e) => search(e.target.value)}
              placeholder={visible ? '搜索角色或别名' : '搜索名称'}
            />
          </label>
        )}
        {visible && !!roles.length && (
          <button className="id-button" onClick={() => show(true)}>
            <AudioLines size={14} />
            试配台词
          </button>
        )}
        {visible && (
          <button className="id-button" disabled={busy} onClick={() => void run(importFolder)}>
            <FolderInput size={14} />
            导入角色包
          </button>
        )}
        {visible && locked.some(r => r.identity?.face) && (
          <>
            <input ref={portraits} type="file" hidden multiple accept=".jpg,.jpeg,.png,.webp"
              onChange={event => { const selected = Array.from(event.target.files ?? []); event.target.value = ''; void applyPortraits(selected); }} />
            <button type="button" className="id-button" disabled={busy}
              title="选择已去除背景的头肩图，按角色姓名命名。自动保留原图与已锁定声线。"
              onClick={() => portraits.current?.click()}><ImagePlus size={14} />导入去底定型图</button>
          </>
        )}
        {visible && ready.length > 0 && (
          <button
            className="id-button"
            onClick={() => {
              fail('');
              review(ready.map((a) => a.id));
            }}
          >
            <LockKeyhole size={13} />
            批量锁定
          </button>
        )}
        <button
          className="id-button id-main"
          onClick={() => {
            fail('');
            add('');
          }}
        >
          <Plus size={15} />
          新增{visible ? '角色' : kind === 'Scene' ? '场景' : '道具'}
        </button>
      </div>
      {draft !== undefined && (
        <div className="id-row id-new">
          <input
            maxLength={72}
            autoFocus
            aria-label="档案名称"
            placeholder={visible ? '输入正式姓名，下一步绑定人脸和声线' : '输入名称'}
            value={draft}
            onChange={(e) => add(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') create();
              if (e.key === 'Escape') add(undefined);
            }}
          />
          <button className="id-button" onClick={() => add(undefined)}>
            取消
          </button>
          <button className="id-button id-main" disabled={busy || !draft.trim()} onClick={create}>
            {visible ? '创建并绑定' : '创建档案'}
          </button>
        </div>
      )}
      {error && !bundle && (
        <p role="alert" className="id-error">
          {error}
        </p>
      )}
      {!shown.length ? (
        <div className="id-empty">
          {visible ? <UserRound size={33} /> : <ImagePlus size={33} />}
          <b>
            {query
              ? '没有匹配的档案'
              : pendingOnly
                ? '全部角色已锁定'
                : visible
                  ? '给常驻角色建一份全剧共用的档案'
                  : '还没有' + labels[kind]}
          </b>
          {visible && !query && !pendingOnly && (
            <p>新增角色后绑定定妆主图和声音。已有 profile.json 角色目录可直接导入。</p>
          )}
          {pendingOnly && (
            <button className="id-button" onClick={() => showPending(false)}>
              查看全部
            </button>
          )}
        </div>
      ) : (
        <div className="id-grid">
          {shown.map((a) => {
            const mode = identityMode(a),
              img = visible ? faceFor(a) : a.images.find((i) => i.role === 'Primary')?.assetPath;
            const tag = a.identity ? '已锁定 V' + a.identity.version : lockIssue(a) || '待锁定';
            return (
              <article className="id-card" key={a.id} data-role={a.id}>
                {visible ? (
                  <button className="id-photo" onClick={() => open(a)} aria-label={'打开' + a.name + '档案'}>
                    {img ? (
                      <img loading="lazy" src={createMediaUrl(s, img)} alt={a.name + '定妆主图'} />
                    ) : mode === 'voice' ? (
                      <div className="id-mic">
                        <AudioLines size={37} />
                        <span>仅声音</span>
                      </div>
                    ) : (
                      <div>
                        <ImagePlus size={24} />
                        <span>添加定妆照</span>
                      </div>
                    )}
                    <span className="id-state" data-locked={!!a.identity}>
                      {a.identity ? <LockKeyhole size={11} /> : <Unlock size={11} />}
                      {tag}
                    </span>
                  </button>
                ) : img ? (
                  <img className="id-back" src={createMediaUrl(s, img)} alt={a.name} />
                ) : null}
                <div className="id-content">
                  <div className="id-row">
                    <strong>{a.name}</strong>
                    {visible && <span className="id-alt id-truncate">{(a.aliases ?? []).join(' · ')}</span>}
                    <span className="id-grow" />
                    {!visible && (
                      <button className="id-small" aria-label={'删除' + a.name} onClick={() => confirm(a)}>
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                  <p title={a.description}>
                    {a.description || (visible ? '添加定妆照、声音和常用称呼。' : '共享' + labels[kind])}
                  </p>
                  {visible ? (
                    <>
                      <Voice role={a} s={s} />
                      <div className="id-row id-bottom">
                        <span>
                          {mode === 'voice'
                            ? '画外音'
                            : a.images.length
                              ? a.images.length + ' 张参考'
                              : '未绑定人脸'}
                        </span>
                        <span className="id-grow" />
                        <button className="id-small" onClick={() => open(a)}>
                          {a.identity ? '查看档案' : '绑定人脸与声线'}
                          <ChevronRight size={13} />
                        </button>
                      </div>
                    </>
                  ) : (
                    a.images.length > 0 && (
                      <div className="id-shots">
                        {a.images.map((im) => (
                          <img
                            key={im.id}
                            title={im.label || im.role}
                            src={createMediaUrl(s, im.assetPath)}
                            alt={im.label ?? a.name}
                          />
                        ))}
                      </div>
                    )
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
      {preview && <CastingCheck s={s} roles={roles} close={() => show(false)} />}
      {edit && (
        <RoleEditor
          key={edit.id}
          s={s}
          role={edit}
          refresh={refresh}
          close={() => open(undefined)}
          message={message}
        />
      )}
      {remove && (
        <ModalShell title={'删除「' + remove.name + '」'} onClose={() => confirm(undefined)}>
          <p>删除档案会影响已经引用它的镜头。</p>
          <div className="id-footer">
            <button className="id-button" onClick={() => confirm(undefined)}>
              取消
            </button>
            <button
              className="id-button id-danger"
              onClick={() =>
                void run(async () => {
                  await api.mutateEntity(s, { type: 'delete', entityId: remove.id });
                  confirm(undefined);
                  await refresh();
                })
              }
            >
              确认删除
            </button>
          </div>
        </ModalShell>
      )}
      {bundle && (
        <ModalShell
          title="锁定系列角色"
          subtitle="核对定妆主图和默认声线。缺少必要素材的角色暂不列入。"
          maxWidthClass="max-w-2xl"
          onClose={() => {
            if (!busy) review(undefined);
          }}
        >
          {ready.map((a) => (
            <div className="id-review" key={a.id}>
              <label>
                <input
                  type="checkbox"
                  checked={bundle.includes(a.id)}
                  onChange={(e) =>
                    review((v) => (e.target.checked ? [...v!, a.id] : v!.filter((k) => k !== a.id)))
                  }
                />
                {faceFor(a) ? (
                  <img src={createMediaUrl(s, faceFor(a)!)} alt={a.name} />
                ) : (
                  <AudioLines size={20} />
                )}
                <strong>{a.name}</strong>
              </label>
              <span>{identityNames[identityMode(a)]}</span>
              <Voice s={s} role={a} />
            </div>
          ))}
          {error && (
            <div className="id-error" role="alert">
              {error}
            </div>
          )}
          <div className="id-footer">
            <button className="id-button" onClick={() => review(undefined)}>
              取消
            </button>
            <button className="id-button id-main" onClick={lockMany} disabled={busy || !bundle.length}>
              确认锁定 {bundle.length} 人
            </button>
          </div>
        </ModalShell>
      )}
    </div>
  );
}
