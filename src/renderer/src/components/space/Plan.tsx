import { useEffect, useRef, useState } from 'react';
import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { chairAt, fixtures, plot, roomsOf, roundM } from '@shared/space/floor';
import type { FloorDraft, Seat } from '@shared/space/types';
import { stageForFloor } from '@shared/space/take';
import { visitRoute } from '@shared/space/routes';
import { DeskWorld } from '../workbenches/desk/scene';
import { makeRenderer } from '../workbenches/desk/acting/theater';
import { cameraFor } from '@shared/control/tracks';

type Props = {
  draft: FloorDraft;
  seat: string;
  select: (n: string) => void;
  from: string;
  to: string;
  edit?: (n: Seat) => void;
};
export function Plan({ draft: d, seat, select, from, to, edit }: Props) {
  const { survey: s, seats } = d,
    g = plot(s);
  const L = s.length,
    D = s.depth,
    x = -L / 2,
    z = -D / 2;
  const visitor = seats.find((a) => a.id === from),
    host = seats.find((a) => a.id === to);
  const drag = useRef<{ s: Seat; x: number; y: number; pointer: number } | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  let path: number[][] = [],
    err = '';
  if (visitor && host && visitor !== host)
    try {
      path = visitRoute(d, visitor, host, 'near');
    } catch (e) {
      err = (e as Error).message;
    }
  const coord = (ev: React.PointerEvent) => {
    const m = ref.current!.getScreenCTM()!;
    return new DOMPoint(ev.clientX, ev.clientY).matrixTransform(m.inverse());
  };
  const angle = (a: Seat) => (-a.yaw * 180) / Math.PI;
  const occupied = seats.filter((a) => a.owner).length;
  return (
    <div className="vf-plan">
      <div className="sp-line sp-legend">
        <b>
          {L} × {D} m
        </b>
        <span>{roundM(L * D)} ㎡</span>
        <i />
        <span>
          <u />
          {occupied} 已分配
        </span>
        <span>
          <u />
          {seats.length - occupied} 空席
        </span>
      </div>
      <svg
        ref={ref}
        className="sp-floor"
        viewBox={[x - 0.59, z - 0.65, L + 1.18, D + 1.3].join(' ')}
        role="group"
        aria-label="工位平面图"
        onPointerMove={(ev) => {
          if (!drag.current || !edit) return;
          const { s, x, y } = drag.current,
            c = coord(ev);
          const meter = (v: number) => Math.round(v * 20) / 20;
          edit({ ...s, x: meter(s.x + c.x - x), z: meter(s.z + c.y - y) });
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <defs>
          <pattern id="floor-grid" width=".5" height=".5" patternUnits="userSpaceOnUse">
            <path d="M.5 0H0V.5" stroke="#385052" opacity=".32" fill="none" strokeWidth=".012" />
          </pattern>
          <marker id="walk-end" markerWidth="4" markerHeight="4" refX="3.5" refY="2" orient="auto">
            <path fill="#ffca7d" d="M0,0 L4,2 L0,4 Z" />
          </marker>
        </defs>
        <rect x={x} y={z} width={L} height={D} fill="#152529" stroke="#668083" strokeWidth=".05" />
        <rect x={x} y={z} width={L} height={D} fill="url(#floor-grid)" />
        <line x1={x} x2={-x} y1={g.z(0)} y2={g.z(0)} stroke="#78b9e7" strokeWidth=".105" />
        <text x={0} y={g.z(-0.28)} className="plan-note">
          落地窗 · 自然光
        </text>
        <rect x={x} y={g.center - s.aisle / 2} width={L} height={s.aisle} fill="#85c5c2" opacity=".057" />
        <line
          x1={x + 0.08}
          x2={-x - 0.08}
          y1={g.center}
          y2={g.center}
          stroke="#79aaac"
          strokeWidth=".03"
          opacity=".64"
          strokeDasharray=".16 .15"
        />
        <text x={1.3} y={g.center - 0.34} className="plan-note">
          通道净宽 {s.aisle} m
        </text>
        <text
          x={x - 0.28}
          y={g.center}
          className="plan-note"
          transform={'rotate(-90 ' + (x - 0.28) + ' ' + g.center + ')'}
        >
          主机位 →
        </text>
        {roomsOf(s).map((r) => (
          <g key={r.id}>
            <rect
              x={r.left}
              y={r.z - r.d / 2}
              width={r.w}
              height={r.d}
              fill="#203236"
              stroke="#657d80"
              strokeWidth=".041"
            />
            <rect x={r.door - 0.52} y={g.division - 0.055} width={1.04} height={0.11} fill="#152529" />
            <text x={r.x} y={r.z + (r.owner ? g.sign * (-r.d / 2 + 0.46) : 0)} className="plan-note">
              {r.name.slice(0, 9)}
            </text>
          </g>
        ))}
        {fixtures(d)
          .filter((b) => ['column', 'board', 'plant'].includes(b.kind))
          .map((b) => (
            <g key={b.key} transform={'translate(' + b.pos[0] + ' ' + b.pos[2] + ')'}>
              {b.kind === 'plant' ? (
                <circle r=".18" fill="#6aa47a" />
              ) : (
                <rect
                  x="-.12"
                  y={b.kind === 'board' ? -0.56 : -0.15}
                  width=".24"
                  height={b.kind === 'board' ? 1.12 : 0.3}
                  fill="#aac0be"
                />
              )}
              {b.kind === 'board' && (
                <text x=".82" y="0" className="plan-note">
                  白板
                </text>
              )}
            </g>
          ))}
        {path.length > 1 && (
          <polyline
            points={path.map((s) => s[0] + ',' + s[2]).join(' ')}
            stroke="#ffca7d"
            fill="none"
            strokeWidth=".073"
            strokeDasharray=".133 .104"
            markerEnd="url(#walk-end)"
          />
        )}
        {seats.map((a) => {
          const p = chairAt(a),
            focus = seat === a.id;
          const active = focus || a.id === from || a.id === to;
          return (
            <g
              key={a.id}
              data-seat={a.id}
              role="button"
              aria-label={a.id + ' ' + (a.owner || '空位')}
              tabIndex={0}
              style={{ cursor: edit ? 'grab' : 'pointer' }}
              onKeyDown={(e) => {
                if (['Enter', ' '].includes(e.key)) select(a.id);
              }}
              onPointerDown={(e) => {
                select(a.id);
                if (edit) {
                  const c = coord(e);
                  drag.current = { s: a, x: c.x, y: c.y, pointer: e.pointerId };
                  e.currentTarget.setPointerCapture(e.pointerId);
                }
              }}
            >
              <title>
                {a.id} · {a.owner || '空席'} · {a.name}
              </title>
              <rect
                x={a.x - a.w / 2 + 0.027}
                y={a.z - a.d / 2}
                width={a.w - 0.054}
                height={a.d}
                rx=".07"
                fill={active ? '#31655d' : a.owner ? '#264343' : '#203136'}
                stroke={focus ? '#fbc679' : a.owner ? '#7fc7b3' : '#527070'}
                strokeWidth={focus ? 0.065 : 0.03}
              />
              <text x={a.x} y={a.z - 0.117} className="plan-id">
                {a.id}
              </text>
              <text x={a.x} y={a.z + 0.14} className="plan-name" fill={a.owner ? '#f6ffff' : '#92a6a7'}>
                {a.owner.slice(0, 5) || '空位'}
              </text>
              <g transform={'translate(' + p[0] + ' ' + p[2] + ') rotate(' + angle(a) + ')'}>
                <circle r=".255" fill={a.id === from ? '#ffca7d' : a.id === to ? '#99e1c5' : '#3d5657'} />
                <path
                  d="M-.1 .04 L0 .17 L.1 .04"
                  stroke={active ? '#163539' : '#b5cdcb'}
                  strokeWidth=".05"
                  fill="none"
                />
              </g>
            </g>
          );
        })}
      </svg>
      <div className="sp-line sp-footnote">
        {err ||
          [visitor?.owner && visitor.id + ' ' + visitor.owner, host?.owner && host.id + ' ' + host.owner]
            .filter(Boolean)
            .join(' → ') ||
          '选中工位设置归属'}
        <i />
        {edit ? '按住拖动 · 5 cm 步进' : '已锁定 · 仅查看'}
      </div>
    </div>
  );
}

export function BuiltView({
  data,
  series,
  referenceOnly = false,
}: {
  data: FloorDraft;
  series: string;
  referenceOnly?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [view, look] = useState(referenceOnly ? 'reference' : 'roof');
  const [error, fail] = useState('');
  useEffect(() => {
    const target = host.current;
    if (!target) return;
    const stage = stageForFloor(
      { ...data, id: 'draft', version: 1, createdAt: 'preview', signature: '0'.repeat(64) },
      'preview',
      [],
    );
    const camera = stage.cameras!.find((a) => a.id === view) ?? stage.cameras![0];
    const world = new DeskWorld(series, () => {}, fail);
    const renderer = makeRenderer();
    renderer.domElement.className = 'sp-render';
    target.appendChild(renderer.domElement);
    world.update(stage, true);
    const eye = new T.PerspectiveCamera(),
      ctrl = new OrbitControls(eye, renderer.domElement);
    ctrl.minDistance = 0.2;
    ctrl.maxDistance = 140;
    const redraw = () => {
      world.cutaway(eye);
      renderer.render(world.scene, eye);
    };
    const resize = () => {
      const w = Math.floor(target.clientWidth),
        h = Math.floor(target.clientHeight);
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      cameraFor(eye, camera, w, h);
      ctrl.target.set(...camera.target);
      ctrl.update();
      redraw();
    };
    ctrl.addEventListener('change', redraw);
    const ob = new ResizeObserver(resize);
    ob.observe(target);
    resize();
    return () => {
      ob.disconnect();
      ctrl.dispose();
      renderer.domElement.remove();
      renderer.dispose();
      world.destroy();
    };
  }, [data, series, view]);
  return (
    <div className="sp-viewer">
      <div className="sp-viewbox" ref={host} />
      {!referenceOnly && (
        <div className="sp-viewbar">
          {[
            ['roof', '俯视'],
            ['reference', '主图机位'],
            ['counter', '回望'],
            ['window-row', '窗侧'],
            ['inside-row', '内侧'],
          ].map(([k, label]) => (
            <button key={k} aria-pressed={view === k} onClick={() => look(k)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {error && <div className="sp-error">{error}</div>}
    </div>
  );
}
