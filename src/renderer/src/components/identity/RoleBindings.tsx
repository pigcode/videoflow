import { LockKeyhole, UserRound, Volume2, X } from 'lucide-react';
import { createMediaUrl } from '@shared/ids';
import type { StoryEntity, CanvasNode } from '@shared/studio-types';
import { faceFor, identityMode, type CharacterUse } from '@shared/identity';
import './identity.css';

const captions = { both: '出镜并说话', face: '仅出镜', voice: '仅声音' };
export function RoleBindings({
  seriesId,
  entities,
  value,
  manual,
  kind,
  change,
  staged = false,
}: {
  seriesId: string;
  entities: StoryEntity[];
  value: CharacterUse[];
  manual: boolean;
  kind: CanvasNode['kind'];
  change: (v: CharacterUse[] | null) => void;
  staged?: boolean;
}) {
  const roles = entities.filter((e) => e.kind === 'Character' && e.identity);
  const allowed = roles.filter(
    (e) =>
      !value.some((t) => t.entityId === e.id) &&
      (kind !== 'Image' || identityMode(e) !== 'voice') &&
      (kind !== 'Audio' || identityMode(e) !== 'silent'),
  );
  if (!roles.length && !value.length) return null;
  return (
    <section className="vf-castuse" data-testid="shot-roles">
      <div className="id-row">
        <LockKeyhole size={13} />
        <b>{kind === 'Image' ? '固定人脸' : kind === 'Audio' ? '固定声线' : '本镜角色'}</b>
        <span className="id-grow" />
        {manual && !staged ? (
          <button className="id-small" onClick={() => change(null)}>
            恢复自动匹配
          </button>
        ) : (
          <small>{staged ? '按机位与对白' : '按姓名和别名'}</small>
        )}
      </div>
      {value.map(({ entityId, use }) => {
        const role = roles.find((a) => a.id === entityId),
          src = role && use !== 'voice' && faceFor(role);
        return (
          <div key={entityId} className="id-row vf-use" data-cast-id={entityId}>
            {src ? (
              <img src={createMediaUrl(seriesId, src)} alt={role!.name + '主图'} />
            ) : use === 'voice' ? (
              <Volume2 size={18} />
            ) : (
              <UserRound size={18} />
            )}
            <div className="id-grow">
              <strong>{role?.name || entities.find((a) => a.id === entityId)?.name || '档案缺失'}</strong>
              <small>{role ? 'V' + role.identity!.version : '未锁定'}</small>
            </div>
            {kind === 'Video' && !staged && role && identityMode(role) === 'actor' ? (
              <select
                aria-label={role.name + '出场方式'}
                value={use}
                onChange={(e) =>
                  change(
                    value.map((q) =>
                      q.entityId === entityId ? { entityId, use: e.target.value as CharacterUse['use'] } : q,
                    ),
                  )
                }
              >
                <option value="both">出镜并说话</option>
                <option value="face">仅出镜</option>
                <option value="voice">仅声音</option>
              </select>
            ) : (
              <span>{captions[use]}</span>
            )}
            {!staged && (
              <button
                aria-label={'从本镜移除' + (role?.name || '档案')}
                className="id-small"
                onClick={() => change(value.filter((v) => v.entityId !== entityId))}
              >
                <X size={13} />
              </button>
            )}
          </div>
        );
      })}
      {!staged && allowed.length > 0 && (
        <select
          aria-label="添加固定角色"
          value=""
          onChange={(ev) => {
            const role = allowed.find((e) => e.id === ev.target.value);
            if (!role) return;
            change([
              ...value,
              {
                entityId: role.id,
                use:
                  kind === 'Image' || identityMode(role) === 'silent'
                    ? 'face'
                    : kind === 'Audio' || identityMode(role) === 'voice'
                      ? 'voice'
                      : 'both',
              },
            ]);
          }}
        >
          <option value="">＋ 添加固定角色</option>
          {allowed.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
              {a.aliases?.length ? ' · ' + a.aliases.join(' / ') : ''}
            </option>
          ))}
        </select>
      )}
      {!value.length && (
        <p>
          {staged
            ? '本镜未使用已锁定的人脸或声线。'
            : manual
              ? '本镜未选固定角色。'
              : '在描述里写角色名，或在这里指定。'}
        </p>
      )}
    </section>
  );
}
