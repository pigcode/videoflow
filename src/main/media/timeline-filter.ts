export type ColorFilterPreset = 'none' | 'warm' | 'cool' | 'bw' | 'cinematic';
export type TransitionPreset = 'none' | 'fade' | 'dissolve' | 'wipeleft';

export interface ClipVideoFilterOptions {
  trimStartSec?: number;
  trimEndSec?: number;
  speed?: number;
  colorFilter?: ColorFilterPreset;
}

export interface XfadeTransitionInput {
  type: TransitionPreset;
  durationSec: number;
}

export interface XfadeTransitionsResult {
  offsets: number[];
  totalDurationSec: number;
  filterSpecs: string[];
}

export interface ThreeTrackAudioMixOptions {
  hasVo: boolean;
  voVolume: number;
  hasBgm: boolean;
  bgmVolume: number;
  hasSfx: boolean;
  sfxVolume: number;
  voLabel?: string;
  bgmLabel?: string;
  sfxLabel?: string;
}

export interface ThreeTrackAudioMixResult {
  filterGraph: string;
  outputLabel: string;
}

const MIN_SPEED = 0.25;
const MAX_SPEED = 4.0;
const EPS = 1e-6;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round3(value: number): number {
  const rounded = Number(value.toFixed(3));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function formatNum(value: number, digits = 3): string {
  const rounded = Number(value.toFixed(digits));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function wrapPadLabel(label: string): string {
  const trimmed = label.trim();
  return trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed : `[${trimmed}]`;
}

export function buildAtempoChain(speed: number): string {
  const clamped = Number.isFinite(speed) ? clamp(speed, MIN_SPEED, MAX_SPEED) : 1;
  if (Math.abs(clamped - 1) < EPS) {
    return 'anull';
  }

  const stages: string[] = [];
  let remaining = clamped;
  while (remaining > 2.0 + EPS) {
    stages.push('atempo=2');
    remaining /= 2;
  }
  while (remaining < 0.5 - EPS) {
    stages.push('atempo=0.5');
    remaining *= 2;
  }
  stages.push(`atempo=${formatNum(clamp(remaining, 0.5, 2.0), 4)}`);
  return stages.join(',');
}

export function buildColorFilterExpr(preset: ColorFilterPreset): string | null {
  switch (preset) {
    case 'none':
      return null;
    case 'warm':
      return 'colorbalance=rs=0.1:gs=0.03:bs=-0.1,eq=saturation=1.12:brightness=0.02';
    case 'cool':
      return 'colorbalance=rs=-0.1:gs=0.0:bs=0.12,eq=saturation=1.05:brightness=-0.01';
    case 'bw':
      return 'hue=s=0,eq=contrast=1.12';
    case 'cinematic':
      return 'eq=contrast=1.15:saturation=0.88:brightness=-0.02,colorbalance=rs=0.04:gs=-0.01:bs=0.06';
    default:
      return null;
  }
}

export function buildClipVideoFilter(opts: ClipVideoFilterOptions): string {
  const parts: string[] = [];
  const hasStart = opts.trimStartSec !== undefined && Number.isFinite(opts.trimStartSec) && opts.trimStartSec > 0;
  const hasEnd = opts.trimEndSec !== undefined && Number.isFinite(opts.trimEndSec) && opts.trimEndSec > 0;

  if (hasStart || hasEnd) {
    const trimArgs: string[] = [];
    if (hasStart) {
      trimArgs.push(`start=${formatNum(opts.trimStartSec!)}`);
    }
    if (hasEnd) {
      const safeEnd = hasStart ? Math.max(opts.trimStartSec!, opts.trimEndSec!) : opts.trimEndSec!;
      trimArgs.push(`end=${formatNum(safeEnd)}`);
    }
    parts.push(`trim=${trimArgs.join(':')}`);
    parts.push('setpts=PTS-STARTPTS');
  }

  if (opts.speed !== undefined && Number.isFinite(opts.speed)) {
    const clampedSpeed = clamp(opts.speed, MIN_SPEED, MAX_SPEED);
    if (Math.abs(clampedSpeed - 1) > EPS) {
      parts.push(`setpts=PTS/${formatNum(clampedSpeed, 4)}`);
    }
  }

  if (opts.colorFilter) {
    const colorExpr = buildColorFilterExpr(opts.colorFilter);
    if (colorExpr) {
      parts.push(colorExpr);
    }
  }

  return parts.join(',');
}

export function buildXfadeTransitions(
  durationsSec: number[],
  transitions: XfadeTransitionInput[],
): XfadeTransitionsResult {
  if (durationsSec.length === 0) {
    return { offsets: [], totalDurationSec: 0, filterSpecs: [] };
  }
  const durations = durationsSec.map((d) => (Number.isFinite(d) ? Math.max(0, d) : 0));
  if (durations.length === 1) {
    return { offsets: [], totalDurationSec: round3(durations[0]), filterSpecs: [] };
  }

  const offsets: number[] = [];
  const filterSpecs: string[] = [];
  let total = durations[0];

  for (let i = 0; i < durations.length - 1; i += 1) {
    const tr = transitions[i];
    const prevDur = durations[i];
    const nextDur = durations[i + 1];

    if (!tr || tr.type === 'none' || !Number.isFinite(tr.durationSec) || tr.durationSec <= 0) {
      total += nextDur;
      continue;
    }

    const strictLimit = Math.max(0, round3(Math.min(prevDur, nextDur) * 0.5 - 0.001));
    const effectiveDur = round3(Math.min(tr.durationSec, strictLimit));
    if (effectiveDur <= 0) {
      total += nextDur;
      continue;
    }

    const offset = round3(Math.max(0, total - effectiveDur));
    offsets.push(offset);
    filterSpecs.push(
      `xfade=transition=${tr.type}:duration=${formatNum(effectiveDur)}:offset=${formatNum(offset)}`,
    );
    total = total + nextDur - effectiveDur;
  }

  return {
    offsets,
    totalDurationSec: round3(total),
    filterSpecs,
  };
}

export function buildThreeTrackAudioMix(
  tracks: ThreeTrackAudioMixOptions,
): ThreeTrackAudioMixResult | null {
  const candidates: Array<{ enabled: boolean; volume: number; label: string; key: string }> = [
    { enabled: tracks.hasVo, volume: tracks.voVolume, label: tracks.voLabel ?? '[0:a]', key: 'vo' },
    { enabled: tracks.hasBgm, volume: tracks.bgmVolume, label: tracks.bgmLabel ?? '[1:a]', key: 'bgm' },
    { enabled: tracks.hasSfx, volume: tracks.sfxVolume, label: tracks.sfxLabel ?? '[2:a]', key: 'sfx' },
  ];

  const parts: string[] = [];
  const mixInputs: string[] = [];
  for (const item of candidates) {
    if (!item.enabled) continue;
    const vol = Math.max(0, Number.isFinite(item.volume) ? item.volume : 1);
    const outPad = `[mix_${item.key}]`;
    parts.push(`${wrapPadLabel(item.label)}volume=${formatNum(vol)}${outPad}`);
    mixInputs.push(outPad);
  }

  if (mixInputs.length === 0) {
    return null;
  }

  const outputLabel = '[amix_out]';
  parts.push(
    `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=longest:dropout_transition=0:normalize=0${outputLabel}`,
  );
  return {
    filterGraph: parts.join(';'),
    outputLabel,
  };
}

export function parseSceneDetectTimestamps(stderr: string): number[] {
  const pattern = /\bpts_time:\s*(-?\d+(?:\.\d+)?)/g;
  const unique = new Set<number>();
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(stderr)) !== null) {
    const value = Number(match[1]);
    if (!Number.isFinite(value) || value < 0) continue;
    unique.add(round3(value));
  }
  return [...unique].sort((a, b) => a - b);
}
