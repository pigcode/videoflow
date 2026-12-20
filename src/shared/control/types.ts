import type { Stage3DScene } from '../staging';
import type { DeskScope } from '../stage-publish';
import type { ControlFrame } from './tracks';
import type { TransferSettings, ControlShot, LiveStyle } from './plan';
import type { CanvasMutationOp } from '../studio-types';

export const streams = ['pose', 'depth', 'matte', 'clay'] as const;
export type Stream = (typeof streams)[number];
export type PassData = Record<Stream, Uint8Array> & { info: ControlFrame };
export interface TransferRequest extends DeskScope {
  performanceId: string;
  settings: TransferSettings;
}
export type H3Workflow = Record<string, { class_type: string; inputs: Record<string, unknown> }>;
export interface ShotFiles extends ControlShot {
  clips: Record<Stream, string>;
  tracks: string;
  still: string;
  sound?: string;
  refs: string[];
  voices: string[];
  prompt: string;
  seed: number;
  workflow: string;
  check: string;
  repairs: Partial<Record<'hands' | 'face' | 'paper', string>>;
}
export interface AssetRef {
  identityVersion?:number;
  kind: 'outfit' | 'portrait' | 'voice' | 'set' | 'rig' | 'audio' | 'result' | 'setModel' | 'background';
  label: string;
  actorId?: string;
  entityId?: string;
  path: string;
  sha256: string;
  bytes: number;
}
export interface TransferInfo {
  id: string;
  name: string;
  createdAt: string;
  episodeId: string;
  sceneId: string;
  performanceId: string;
  path: string;
  count: number;
  originalFrames: number;
  width: number;
  height: number;
  style: LiveStyle;
  assets: AssetRef[];
  signature: string;
}
export interface TransferRecord extends TransferInfo {
  settings: TransferSettings;
  shots: ShotFiles[];
  source: Stage3DScene;
  files: Record<string, string>;
}
export interface LibraryResponse {
  accepted: { release: string; shot: string; title: string; path: string; date: string }[];
  history: TransferInfo[];
  unique: number;
  bytes: number;
}
export interface DraftPlan {
  nodes: string[];
  ops: CanvasMutationOp[];
}
export interface TransferResult {
  info: TransferInfo;
  reused: number;
}
export type TransferDecision = 'pending' | 'approved' | 'rejected';
export interface Candidate {
  id: string;
  key: string;
  path: string;
  date: string;
  sha256: string;
  comparison: string;
  status: TransferDecision;
  note: string;
  thumbnail: string;
  probe: { start: number; count: number; fps: number; width: number; height: number };
  checks: {
    time: number;
    people: number;
    palms: number;
    expectedFaces: number;
    expectedHands: number;
    deviation?: number;
    flags: string[];
  }[];
}
export interface CandidateRequest extends DeskScope {
  release: string;
  shot: string;
}
export interface ReviewResult {
  record: TransferRecord;
  candidates: Candidate[];
}
