import {
  Copy,
  Eye,
  EyeOff,
  Focus,
  RotateCcw,
  Save,
  Trash2,
  UserRound,
  Camera,
  Box,
  MousePointer2,
} from 'lucide-react';
import { FREE, LENS, type Vec3, type Stage3DActor } from '@shared/staging';
import {
  aspects,
  articulation,
  clamp,
  jointControls,
  lensAngle,
  lensMm,
  poseLabels,
  poseNames,
  poseOf,
  posePatch,
  splitAction,
  swatches,
} from '@shared/stage-tools';
import { Group, Name, Palette, Range, Triple } from './desk/fields';
import type { Desk } from './desk/useDesk';

function Performance({ d, actor: a }: { d: Desk; actor: Stage3DActor }) {
  const current = poseOf(a),
    joints = a.joints ?? articulation(current);
  return (
    <>
      <Group label="8 种表演姿势预设">
        <div className="desk-grid">
          {poseNames.map((n) => (
            <button
              key={n}
              className="desk-pill"
              aria-pressed={n === current}
              onClick={() => d.patchActor(a.id, posePatch(n))}
            >
              {poseLabels[n]}
            </button>
          ))}
        </div>
      </Group>
      <Group
        label="骨骼关节微调"
        extra={
          <button
            className="desk-inline"
            onClick={() => d.patchActor(a.id, { joints: articulation(current) })}
          >
            <RotateCcw size={12} />
            重置
          </button>
        }
      >
        {jointControls.map(([key, name, low, high]) => (
          <Range
            key={key}
            name={name}
            value={joints[key]}
            low={low}
            high={high}
            onSet={(v) =>
              d.patchActor(
                a.id,
                {
                  joints: { ...joints, [key]: v },
                  ...(key === 'armL' || key === 'elbowL'
                    ? { leftHand: null }
                    : key === 'armR' || key === 'elbowR'
                      ? { rightHand: null }
                      : {}),
                },
                key,
              )
            }
          />
        ))}
      </Group>
    </>
  );
}
function LookAt({ d, actor: a }: { d: Desk; actor: Stage3DActor }) {
  const objects = d.stage.actors
    .filter((n) => n.id !== a.id && n.kind !== 'plane')
    .sort(
      (l, r) =>
        Number(r.kind === 'character') - Number(l.kind === 'character') ||
        Number(!!r.tracked) - Number(!!l.tracked),
    );
  return (
    <details className="desk-more" open={!!a.leftHand || !!a.rightHand}>
      <summary>视线与手部接触</summary>
      {(['gazeAt', 'leftHand', 'rightHand'] as const).map((key, i) => (
        <label key={key} className="desk-field">
          <span>{['视线目标', '左手接触', '右手接触'][i]}</span>
          <select
            aria-label={['视线目标', '左手接触', '右手接触'][i]}
            value={a[key] ?? (i === 0 ? FREE : '')}
            onChange={(e) => d.patchActor(a.id, { [key]: e.target.value || null })}
          >
            {i === 0 ? (
              <>
                <option value={FREE}>随身体</option>
                <option value={LENS}>看镜头</option>
              </>
            ) : (
              <option value="">自然放松</option>
            )}
            {objects.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
      ))}
    </details>
  );
}
function ObjectFields({ d, actor: a }: { d: Desk; actor: Stage3DActor }) {
  const role = a.kind === 'character';
  const patch = (v: Partial<Stage3DActor>, key?: string) => d.patchActor(a.id, v, key);
  const available = d.opts.entities?.filter((n) => (role ? n.kind === 'Character'&&(n.identity?.mode??n.castMode)!=='voice' : n.kind !== 'Character'));
  return (
    <>
      <Name label={role ? '名称' : '道具名称'} value={a.name} onSave={(name) => patch({ name })} />
      <Triple label="位置 Position (m)" value={a.pos} onSet={(pos) => patch({ pos }, 'pos')} />
      {role ? (
        <>
          <Range
            name="朝向旋转 Yaw"
            value={(a.rot[1] * 180) / Math.PI}
            low={-180}
            high={180}
            onSet={(v) => patch({ rot: [a.rot[0], (v * Math.PI) / 180, a.rot[2]] }, 'rot')}
          />
          <Range
            name="等比缩放 Scale"
            value={a.scale[0]}
            low={0.3}
            high={3}
            step={0.01}
            unit="x"
            onSet={(v) => patch({ scale: [v, v, v] }, 'scale')}
          />
        </>
      ) : (
        <>
          <Triple
            label="旋转 Rotation (°)"
            step={1}
            value={a.rot.map((v) => (v * 180) / Math.PI) as Vec3}
            onSet={(values) => patch({ rot: values.map((v) => (v * Math.PI) / 180) as Vec3 }, 'rot')}
          />
          <Triple
            label="缩放 Scale"
            step={0.05}
            value={a.scale}
            onSet={(values) => patch({ scale: values.map((v) => clamp(v, 0.005, 100)) as Vec3 }, 'scale')}
          />
        </>
      )}
      <Palette
        label={role ? '标识颜色' : '白模材质色'}
        value={a.color}
        colors={
          role
            ? swatches.slice(0, 6)
            : ['#94a3bd', '#72839b', '#d4dee7', '#55483d', '#d7ae79', '#f57055', '#638075', '#ffffff']
        }
        onSet={(color) => patch({ color }, 'color')}
      />
      <div className="desk-grid">
        {role ? (
          <button className="desk-btn" onClick={() => patch({ hidden: !a.hidden })}>
            {a.hidden ? <Eye size={13} /> : <EyeOff size={13} />}
            {a.hidden ? '显示角色' : '隐藏角色'}
          </button>
        ) : (
          <button className="desk-btn" onClick={() => d.addProp('box', a)}>
            <Copy size={13} />
            复制道具
          </button>
        )}
        <button className="desk-btn negative" onClick={() => d.drop(a.id)}>
          <Trash2 size={13} />
          {role ? '删除角色' : '删除道具'}
        </button>
      </div>
      {role ? (
        <LookAt d={d} actor={a} />
      ) : (
        a.kind === 'prop' && (
          <>
            <label className="desk-check">
              <input
                type="checkbox"
                checked={!!a.tracked}
                onChange={(e) => patch({ tracked: e.target.checked })}
              />
              纳入跨镜道具检查
            </label>
            {a.tracked && (
              <label className="desk-field">
                <span>当前状态</span>
                <input
                  value={a.state ?? ''}
                  aria-label="道具状态"
                  placeholder="位置、持有人、签字状态"
                  maxLength={240}
                  onChange={(e) => patch({ state: e.target.value }, 'state')}
                />
              </label>
            )}
          </>
        )
      )}
      {!!available?.length && (
        <label className="desk-field">
          <span>关联剧集设定</span>
          <select
            value={a.entityId ?? ''}
            onChange={(e) => {
              const item = available.find((v) => v.id === e.target.value);
              patch({ entityId: item?.id ?? null, ...(item ? { name: item.name } : {}) });
            }}
          >
            <option value="">不关联</option>
            {available.map((o) => (
              <option value={o.id} key={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}
function CameraFields({ d }: { d: Desk }) {
  const pin = d.camera,
    move = splitAction(d.stage);
  return (
    <>
      <Name label="机位名称" value={pin.name} onSave={(name) => d.changeCam(pin.id, { name })} />
      <Group label="画幅遮罩比例">
        <div className="desk-grid">
          {aspects.map((a) => (
            <button
              key={a}
              aria-pressed={a === (pin.aspect ?? d.aspect)}
              className="desk-pill"
              onClick={() => d.changeCam(pin.id, { aspect: a })}
            >
              {a}
            </button>
          ))}
        </div>
      </Group>
      <Range
        name="等效焦距 (mm)"
        value={lensMm(pin.fov)}
        low={10}
        high={135}
        unit="mm"
        onSet={(n) => d.changeCam(pin.id, { fov: lensAngle(n) }, 'lens')}
      />
      <Triple label="相机位置 XYZ" value={pin.pos} onSet={(pos) => d.changeCam(pin.id, { pos }, 'pos')} />
      <Triple
        label="焦点目标 Target"
        value={pin.target}
        onSet={(target) => d.changeCam(pin.id, { target }, 'look')}
      />
      <div className="desk-grid">
        <button className="desk-btn primary" onClick={() => d.selectCameraView(pin.id)}>
          <Focus size={13} />
          进入机位视角
        </button>
        <button
          className="desk-btn"
          title="用当前导演视角的位置与焦段替换所选机位"
          onClick={() => d.storeView(false)}
        >
          <Save size={13} />
          覆盖当前视角
        </button>
        <button
          className="desk-pill"
          aria-pressed={move.a.id === pin.id}
          onClick={() => d.moveEnd('first', pin.id)}
        >
          设为起点 A
        </button>
        <button
          className="desk-pill"
          aria-pressed={move.b.id === pin.id}
          onClick={() => d.moveEnd('last', pin.id)}
        >
          设为终点 B
        </button>
      </div>
      <button
        className="desk-btn negative full"
        disabled={d.cams.length < 2}
        onClick={() => d.removeCam(pin.id)}
      >
        <Trash2 size={14} />
        删除此机位
      </button>
    </>
  );
}
export function Inspector({ d }: { d: Desk }) {
  const a = d.selected,
    pin = d.focus?.kind === 'camera';
  const role = a?.kind === 'character';
  const Icon = role ? UserRound : pin ? Camera : Box;
  const title = pin ? d.camera.name : (a?.name ?? '属性检查器');
  return (
    <aside className="desk-inspector desk-panel" aria-label="属性检查器">
      <div className="desk-heading">
        <b>{title}</b>
        {(pin || a) && (
          <span className="desk-type">
            <Icon size={12} />
            {role ? '角色' : pin ? '机位' : '道具'}
          </span>
        )}
      </div>
      <div className="desk-fields" key={d.focus?.id + '-' + d.inspector}>
        {role && (
          <div className="desk-switch">
            {(['props', 'pose'] as const).map((k, i) => (
              <button key={k} aria-pressed={d.inspector === k} onClick={() => d.inspect(k)}>
                {i ? '姿势' : '属性'}
              </button>
            ))}
          </div>
        )}
        {pin ? (
          <CameraFields d={d} />
        ) : a ? (
          role && d.inspector === 'pose' ? (
            <Performance d={d} actor={a} />
          ) : (
            <ObjectFields d={d} actor={a} />
          )
        ) : (
          <div className="desk-empty">
            <MousePointer2 size={26} />
            <b>选择角色、道具或机位</b>
            <p>在视口中单击物体，或在场景层级树中选择对象。</p>
          </div>
        )}
      </div>
    </aside>
  );
}
