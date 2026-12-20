import type { Stage3DScene } from '@shared/staging';

export interface History {
  scene: Stage3DScene;
  past: Stage3DScene[];
  future: Stage3DScene[];
  group?: string;
  changedAt: number;
}
export type Edit =
  | { type: 'edit'; scene: Stage3DScene; key?: string; time: number }
  | { type: 'undo' | 'redo' }
  | { type: 'loaded' | 'captured'; scene: Stage3DScene };
function withoutHistory(s: Stage3DScene) {
  return { ...s, snapshots: [] };
}
export function editScene(h: History, action: Edit): History {
  if (action.type === 'loaded') return { scene: action.scene, past: [], future: [], changedAt: 0 };
  if (action.type === 'captured') return { ...h, scene: action.scene, group: undefined };
  if (action.type === 'edit') {
    if (h.scene === action.scene) return h;
    const consecutive = action.key && h.group === action.key && action.time - h.changedAt < 480;
    return {
      past: consecutive ? h.past : [...h.past.slice(-29), withoutHistory(h.scene)],
      scene: action.scene,
      future: [],
      group: action.key,
      changedAt: action.time,
    };
  }
  const back = action.type === 'undo';
  const target = back ? h.past.at(-1) : h.future.at(-1);
  if (!target) return h;
  const prev = withoutHistory(h.scene);
  return {
    scene: { ...target, snapshots: h.scene.snapshots },
    past: back ? h.past.slice(0, -1) : [...h.past, prev],
    future: back ? [...h.future, prev] : h.future.slice(0, -1),
    changedAt: 0,
  };
}
