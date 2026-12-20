import { memo, type CSSProperties } from 'react';
import { BaseEdge, getBezierPath, type EdgeProps } from '@xyflow/react';

export const AnimatedGlowEdge = memo(function AnimatedGlowEdge({
  id,
  sourceX,
  sourceY,
  sourcePosition,
  targetX,
  targetY,
  targetPosition,
  selected,
  animated,
  style,
  markerStart,
  markerEnd,
  interactionWidth,
  label,
  labelStyle,
  labelShowBg,
  labelBgStyle,
  labelBgPadding,
  labelBgBorderRadius,
}: EdgeProps) {
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const isActive = Boolean(selected || animated);
  const baseStroke = isActive ? 'var(--accent-edge)' : (style?.stroke ?? 'var(--line-strong)');
  const baseWidth = selected ? 2.2 : (style?.strokeWidth ?? 1.75);
  const glowFilter = selected ? 'drop-shadow(0 0 4px var(--accent-edge))' : undefined;

  const baseStyle: CSSProperties = {
    ...style,
    stroke: baseStroke,
    strokeWidth: baseWidth,
    filter: glowFilter ?? style?.filter,
  };

  const pulseStyle: CSSProperties = {
    strokeWidth: selected ? 2.6 : isActive ? 2.3 : 2,
    opacity: isActive ? 1 : 0.9,
    filter: glowFilter,
  };

  return (
    <>
      {selected && (
        <path
          d={edgePath}
          fill="none"
          stroke="var(--accent-edge-soft)"
          strokeWidth={6}
          strokeLinecap="round"
          style={{ pointerEvents: 'none' }}
          aria-hidden="true"
        />
      )}
      <BaseEdge
        id={id}
        className="vf-edge-base"
        path={edgePath}
        label={label}
        labelX={labelX}
        labelY={labelY}
        labelStyle={labelStyle}
        labelShowBg={labelShowBg}
        labelBgStyle={labelBgStyle}
        labelBgPadding={labelBgPadding}
        labelBgBorderRadius={labelBgBorderRadius}
        markerStart={markerStart}
        markerEnd={markerEnd}
        interactionWidth={interactionWidth ?? 20}
        style={baseStyle}
      />
      <path d={edgePath} className="vf-edge-pulse-path" style={pulseStyle} aria-hidden="true" />
    </>
  );
});

AnimatedGlowEdge.displayName = 'AnimatedGlowEdge';

export default AnimatedGlowEdge;
