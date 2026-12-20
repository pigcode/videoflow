import { useState } from 'react';
import {
  Check,
  FileAudio2,
  ImagePlus,
  LockKeyhole,
  LockKeyholeOpen,
  Trash2,
  UserRound,
  Volume2,
} from 'lucide-react';
import { createMediaUrl } from '@shared/ids';
import type { StoryEntity, EntityImageRole } from '@shared/studio-types';
import { identityMode, identityModes, identityNames, type CharacterEdit } from '@shared/identity';
import { ModalShell } from '../SeriesModals';

export const explain = (e: unknown) =>
  String(e)
    .replace(/^.*?Error: /, '')
    .replace(/^.*?Error: /, '')
    .slice(0, 450);
type Props = {
  s: string;
  role: StoryEntity;
  refresh: () => Promise<void>;
  close: () => void;
  message: (text: string) => void;
};
export const splitNames = (raw: string) => [
  ...new Set(
    raw
      .split(/[,，、;；/\n]/)
      .map((k) => k.trim())
      .filter(Boolean),
  ),
];
export function RoleEditor({ s, role, refresh, close, message }: Props) {
  const api = window.videoflow;
  const [r, update] = useState(role);
  const [aliases, rename] = useState((role.aliases ?? []).join('、'));
  const [bio, describe] = useState(role.description);
  const [look, setLook] = useState(role.faceAnchor ?? '');
  const [voiceStyle, style] = useState(role.voiceTarget ?? '');
  const [costume, dress] = useState((role.wardrobe ?? []).join('\n'));
  const [face, selectFace] = useState(role.images.find((a) => a.role === 'Primary')?.id);
  const [voice, selectVoice] = useState(role.voiceAnchors.find((v) => v.isDefault)?.id);
  const [mode, setMode] = useState(identityMode(role));
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [confirm, ask] = useState<'unlock' | 'delete'>();
  const [view, inspect] = useState(role.images.find((a) => a.id === face)?.id ?? role.images[0]?.id);
  const [matte, setMatte] = useState<{ token: string; preview: string; crop: 'shoulders' | 'tight' }>();
  const locked = r.identity;
  const picture = r.images.find((a) => a.id === view);
  const sample = r.voiceAnchors.find((v) => v.id === voice);
  const media = (file: string) => createMediaUrl(s, file);
  const handle = async (fn: () => Promise<void>) => {
    if (busy) return;
    wait(true);
    fail('');
    try {
      await fn();
    } catch (e) {
      fail(explain(e));
    } finally {
      wait(false);
    }
  };
  function apply(action: CharacterEdit['action']) {
    void handle(async () => {
      const change: CharacterEdit = {
        id: r.id,
        updatedAt: r.updatedAt,
        action,
        aliases: splitNames(aliases),
        mode,
        description: bio.trim(),
        faceAnchor: look.trim(),
        voiceTarget: voiceStyle.trim(),
        wardrobe: costume
          .split('\n')
          .map((a) => a.trim())
          .filter(Boolean),
        faceId: face,
        voiceId: voice,
      };
      const updated = (await api.editCharacters(s, [change])).entities.find((a) => a.id === r.id)!;
      update(updated);
      ask(undefined);
      await refresh();
      if (action !== 'unlock') {
        message(
          r.name + (action === 'lock' ? ' 已锁定 · V' + updated.identity?.version : ' 的角色档案已保存'),
        );
        close();
      }
    });
  }
  async function addPicture(kind: EntityImageRole) {
    const path = await api.openFile({
      title: kind === 'Sheet' ? '添加三视图、服装或表情参考' : '选择清晰的单人定妆照',
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'webp', 'png'] }],
    });
    if (!path) return;
    const ref = await api.importAssetFile({ seriesId: s, target: 'cast', entityId: r.id, sourcePath: path });
    const img = new Image();
    img.src = media(ref.assetPath);
    await img.decode().catch(() => {
      throw Error('图片无法读取，请更换文件');
    });
    const changed = await api.mutateEntity(s, {
      type: 'bindImage',
      entityId: r.id,
      assetPath: ref.assetPath,
      role: kind === 'Sheet' ? 'Sheet' : r.images.some((i) => i.role === 'Primary') ? 'Candidate' : 'Primary',
      label: kind === 'Sheet' ? '造型参考' : '定妆照',
    });
    const next = changed.entities.find((a) => a.id === r.id)!;
    update(next);
    const pic = next.images.find((a) => a.assetPath === ref.assetPath)!;
    inspect(pic.id);
    if (kind !== 'Sheet') selectFace(pic.id);
    await refresh();
  }
  async function addVoice() {
    const path = await api.openFile({
      title: '选择有权使用的单人声音样本',
      filters: [{ name: '声音', extensions: ['wav', 'mp3', 'm4a', 'flac', 'ogg'] }],
    });
    if (!path) return;
    const ref = await api.importAssetFile({ seriesId: s, target: 'voices', sourcePath: path });
    const audio = new Audio();
    const seconds = await new Promise<number>((resolve, reject) => {
      const cancel = setTimeout(() => reject(Error('声音加载超时，请换用 WAV 格式')), 15000);
      audio.onloadedmetadata = () => {
        clearTimeout(cancel);
        resolve(audio.duration);
      };
      audio.onerror = () => {
        clearTimeout(cancel);
        reject(Error('无法播放此声音，请检查格式'));
      };
      audio.preload = 'metadata';
      audio.src = media(ref.assetPath);
    });
    if (!Number.isFinite(seconds) || seconds <= 0) throw Error('声音样本时长无效');
    const changed = await api.mutateEntity(s, {
      type: 'addVoiceAnchor',
      entityId: r.id,
      assetPath: ref.assetPath,
      durationSec: seconds,
      source: 'Recorded',
      isDefault: !r.voiceAnchors.length,
      label: path.split(/[\\/]/).pop()?.slice(0, 65),
    });
    const next = changed.entities.find((a) => a.id === r.id)!;
    update(next);
    selectVoice(next.voiceAnchors.find((a) => a.assetPath === ref.assetPath)!.id);
    await refresh();
  }
  const previewMatte = (crop: 'shoulders' | 'tight') =>
    handle(async () => {
      if (!picture) return;
      ask(undefined);
      const result = await api.previewPortrait(s, {
        id: r.id,
        updatedAt: r.updatedAt,
        image: picture.id,
        crop,
      });
      setMatte({ ...result, crop });
    });
  const discard = () => {
    if (busy || !matte) return;
    void api.choosePortrait(matte.token, false).catch(() => {});
    setMatte(undefined);
    fail('');
  };
  if (matte && picture)
    return (
      <ModalShell
        title={r.name + ' · 去背景定型'}
        subtitle="在本机处理。检查发丝、下巴和眼镜边缘，避免把手持道具带进下一场。"
        maxWidthClass="max-w-4xl"
        onClose={discard}
      >
        <div className="vf-identity vf-role-edit">
          <div className="id-columns">
            <section>
              <div className="id-big">
                <img src={media(picture.assetPath)} alt={r.name + ' 选中的参考图'} />
              </div>
              <p className="pt-2">原照会保留在参考图里</p>
            </section>
            <section>
              <div className="id-big">
                <img src={matte.preview} alt={r.name + ' 去背景预览'} />
              </div>
              <div className="id-row pt-2">
                {(['shoulders', 'tight'] as const).map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={c === matte.crop}
                    className={'id-button' + (c === matte.crop ? ' id-main' : '')}
                    disabled={busy || c === matte.crop}
                    onClick={() => void previewMatte(c)}
                  >
                    {c === 'tight' ? '只留头部' : '保留头肩'}
                  </button>
                ))}
              </div>
            </section>
          </div>
          {error && (
            <p className="id-error" role="alert">
              {error}
            </p>
          )}
          <div className="id-footer">
            <p className="id-grow">
              {locked
                ? '将锁定为 V' + (locked.version + 1) + '，声线和已有镜头保留。'
                : '生成一张新参考图，保存角色档案后启用。'}
            </p>
            <button type="button" className="id-button" onClick={discard} disabled={busy}>
              取消
            </button>
            <button
              type="button"
              className="id-button id-main"
              disabled={busy}
              onClick={() =>
                void handle(async () => {
                  try {
                    const result = await api.choosePortrait(matte.token, true);
                    if (!result) throw Error('请重新生成去背景预览。');
                    const img = result.role.images.find((item) => item.assetPath === result.portraitPath)!;
                    update(result.role);
                    inspect(img.id);
                    selectFace(img.id);
                    await refresh();
                    message(
                      locked ? r.name + ' 已启用去背景主图，保留原照与声线' : '已选为定妆主图，请保存档案',
                    );
                  } finally {
                    setMatte(undefined);
                  }
                })
              }
            >
              {busy ? '正在处理…' : locked ? '启用并锁定新主图' : '使用这张定型图'}
            </button>
          </div>
        </div>
      </ModalShell>
    );
  const ready = (mode === 'voice' || !!face) && (mode === 'silent' || !!voice);
  return (
    <ModalShell
      title={r.name + ' · 角色档案'}
      subtitle={locked ? '全剧共用 · 已锁定 V' + locked.version : '选择本剧使用的角色主图和默认声音'}
      maxWidthClass="max-w-4xl"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="vf-identity vf-role-edit" data-testid="character-editor">
        <div className="id-columns">
          <div>
            <div className="id-big">
              {picture && mode !== 'voice' ? (
                <img src={media(picture.assetPath)} alt={r.name + ' 定妆预览'} />
              ) : mode === 'voice' ? (
                <>
                  <Volume2 size={43} />
                  <b>仅声音 · 不出镜</b>
                </>
              ) : (
                <>
                  <UserRound size={42} />
                  <span>添加一张清晰的单人定妆照</span>
                </>
              )}
            </div>
            {mode !== 'voice' && (
              <>
                <div className="id-shots">
                  {r.images.map((im, i) => (
                    <button
                      key={im.id}
                      type="button"
                      className="id-thumb"
                      title={im.label || '参考图 ' + (i + 1)}
                      aria-label={'查看参考图 ' + (i + 1)}
                      aria-pressed={view === im.id}
                      disabled={busy}
                      onClick={() => inspect(im.id)}
                    >
                      <img src={media(im.assetPath)} alt={im.label || '参考图'} />
                      {face === im.id && <Check size={14} />}
                    </button>
                  ))}
                </div>
                <div className="id-row">
                  {picture && (
                    <span className="id-truncate">
                      {face === picture.id ? '当前主图' : (picture.label ?? '参考图')}
                    </span>
                  )}
                  {picture && picture.role !== 'Sheet' && (
                    <button
                      className="id-small"
                      type="button"
                      disabled={busy}
                      title="在本机分离人像，核对后再启用。需要支持此功能的 macOS 版本。"
                      onClick={() => void previewMatte('shoulders')}
                    >
                      去背景定型
                    </button>
                  )}
                  {picture && !locked && face !== picture.id && (
                    <button className="id-small" disabled={busy} onClick={() => selectFace(picture.id)}>
                      设为定妆主图
                    </button>
                  )}
                </div>
                {!locked && (
                  <div className="id-row">
                    <button
                      className="id-button"
                      disabled={busy}
                      onClick={() => void handle(() => addPicture('Primary'))}
                    >
                      <ImagePlus size={14} />
                      导入定妆照
                    </button>
                    <button
                      className="id-button"
                      disabled={busy}
                      onClick={() => void handle(() => addPicture('Sheet'))}
                    >
                      添加造型参考
                    </button>
                  </div>
                )}
              </>
            )}
            {mode !== 'silent' && (
              <div className="id-sound">
                <div className="id-row">
                  <strong>默认声线</strong>
                  <span className="id-grow" />
                  {!locked && (
                    <button className="id-small" disabled={busy} onClick={() => void handle(addVoice)}>
                      <FileAudio2 size={13} />
                      导入声音
                    </button>
                  )}
                </div>
                {r.voiceAnchors.length > 0 ? (
                  <>
                    <select
                      aria-label="默认声线"
                      value={voice ?? ''}
                      disabled={!!locked || busy}
                      onChange={(e) => selectVoice(e.target.value || undefined)}
                    >
                      <option value="">选择声音样本</option>
                      {r.voiceAnchors.map((v, i) => (
                        <option key={v.id} value={v.id}>
                          {v.label || '声音 ' + (i + 1)} · {v.durationSec.toFixed(1)} 秒
                        </option>
                      ))}
                    </select>
                    {sample && (
                      <>
                        <audio
                          controls
                          preload="metadata"
                          src={media(sample.assetPath)}
                          key={sample.id}
                          aria-label={r.name + '的声音样本'}
                        />
                        {sample.refText && <p>{sample.refText}</p>}
                      </>
                    )}
                  </>
                ) : (
                  <p>用有权使用的干净单人对白，避免配乐和多人混音。</p>
                )}
              </div>
            )}
          </div>
          <div className="id-form">
            <div className="id-mode">
              {identityModes.map((key) => (
                <button
                  disabled={!!locked || busy}
                  key={key}
                  aria-pressed={mode === key}
                  onClick={() => setMode(key)}
                >
                  {identityNames[key]}
                </button>
              ))}
            </div>
            <label>
              角色别名
              <input
                aria-label="角色别名"
                readOnly={!!locked}
                value={aliases}
                placeholder="多个称呼用顿号分开"
                onChange={(e) => rename(e.target.value)}
              />
            </label>
            <label>
              角色设定
              <textarea
                aria-label="角色设定"
                readOnly={!!locked}
                value={bio}
                rows={2}
                placeholder="职业、关系、常驻位置、随身物件"
                onChange={(e) => describe(e.target.value)}
              />
            </label>
            {mode !== 'voice' && (
              <>
                <label>
                  人脸与外观
                  <textarea
                    aria-label="人脸与外观"
                    readOnly={!!locked}
                    rows={2}
                    value={look}
                    placeholder="五官、年龄感、发型和眼镜"
                    onChange={(e) => setLook(e.target.value)}
                  />
                </label>
                <label>
                  常用服装
                  <textarea
                    aria-label="常用服装"
                    readOnly={!!locked}
                    rows={2}
                    value={costume}
                    placeholder="每行一套，首行为默认造型"
                    onChange={(e) => dress(e.target.value)}
                  />
                </label>
              </>
            )}
            {mode !== 'silent' && (
              <label>
                声音与语气
                <textarea
                  aria-label="声音与语气"
                  readOnly={!!locked}
                  rows={2}
                  value={voiceStyle}
                  placeholder="音色、口音、节奏和说话习惯"
                  onChange={(e) => style(e.target.value)}
                />
              </label>
            )}
            {locked ? (
              <div className="id-audit">
                <b>锁定版本 V{locked.version}</b>
                <p>
                  {[
                    locked.face && '人脸 ' + locked.face.hash.slice(0, 10),
                    locked.voice && '声线 ' + locked.voice.hash.slice(0, 10),
                  ]
                    .filter(Boolean)
                    .join('　')}
                </p>
                <p>生成前会核对素材内容。只为入镜角色带主图，只为发言角色带声音。</p>
              </div>
            ) : (
              <p>导入的素材会保留。锁定后各集按角色引用，转绘前仍可调整本集服装。</p>
            )}
          </div>
        </div>
        {error && (
          <div className="id-error" role="alert">
            {error}
          </div>
        )}
        {confirm ? (
          <div className="id-footer">
            <span>
              {confirm === 'unlock'
                ? '解锁后请重新锁定。旧镜头保留，新生成需要核对角色版本。'
                : '删除档案会影响引用它的镜头。'}
            </span>
            <button className="id-button" onClick={() => ask(undefined)}>
              取消
            </button>
            <button
              className="id-button id-danger"
              disabled={busy}
              onClick={() =>
                confirm === 'unlock'
                  ? apply('unlock')
                  : void handle(async () => {
                      await api.mutateEntity(s, { type: 'delete', entityId: r.id });
                      await refresh();
                      close();
                    })
              }
            >
              {confirm === 'unlock' ? '确认解锁' : '确认删除'}
            </button>
          </div>
        ) : (
          <div className="id-footer">
            {locked ? (
              <>
                <button className="id-button" onClick={() => ask('unlock')}>
                  <LockKeyholeOpen size={14} />
                  解锁修改
                </button>
                <span className="id-grow" />
                <button className="id-button id-main" onClick={close}>
                  完成
                </button>
              </>
            ) : (
              <>
                <button
                  className="id-small id-danger"
                  aria-label="删除角色"
                  onClick={() => ask('delete')}
                  disabled={busy}
                >
                  <Trash2 size={15} />
                </button>
                <span className="id-grow" />
                {!ready && <span>{mode !== 'voice' && !face ? '请添加定妆主图' : '请添加声音样本'}</span>}
                <button className="id-button" disabled={busy} onClick={() => apply('save')}>
                  保存档案
                </button>
                <button className="id-button id-main" disabled={!ready || busy} onClick={() => apply('lock')}>
                  <LockKeyhole size={14} />
                  保存并锁定
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </ModalShell>
  );
}
