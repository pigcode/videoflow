import type { FrameRow } from '@shared/keyframes';
export function SpatialMarks({ row }: { row: FrameRow }) {
  const p = row.projection;
  if (!p) return null;
  const { width: w, height: h } = row,
    scale = Math.max(w, h) / 980;
  return (
    <svg
      className="kf-projection"
      viewBox={'0 0 ' + w + ' ' + h}
      aria-label="三维预演投影"
      preserveAspectRatio="xMidYMid meet"
    >
      {p.markers.map((m, i) => {
        const x = m.x * w,
          y = m.y * h,
          c = m.kind === 'head' ? '#ffe180' : m.kind === 'board' ? '#faab80' : '#66ffdd';
        const dx = Math.min(w - 127 * scale, Math.max(0, x + 15 * scale)),
          dy = Math.max(21 * scale, y - 11 * scale);
        return (
          <g key={i}>
            {m.line && (
              <polygon
                points={m.line.map(([x, y]) => x * w + ',' + y * h).join(' ')}
                fill="#57be9f29"
                stroke={c}
                strokeWidth={2 * scale}
              />
            )}
            <g
              transform={'translate(' + x + ' ' + y + ') scale(' + scale + ')'}
              stroke={c}
              strokeWidth={2.5}
              fill="none"
            >
              <circle r={9} />
              <path d="M-15,0H15 M0,-15V15" />
            </g>
            <g transform={'translate(' + dx + ' ' + dy + ') scale(' + scale + ')'}>
              <rect y="-20" width={24 + m.name.length * 17} height={28} fill="#152427dd" rx={5} />
              <text x={8} y={0} fill={c} fontSize={17} fontWeight={600}>
                {m.name}
              </text>
            </g>
          </g>
        );
      })}
    </svg>
  );
}
