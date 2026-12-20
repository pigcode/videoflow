import { Theater } from '../acting/theater';
import type { Stage3DScene } from '@shared/staging';
import type { TransferRequest } from '@shared/control/types';
import { ControlPasses } from './passes';
export async function renderControls(
  request: TransferRequest,
  scene: Stage3DScene,
  onStep: (step: string, progress: number) => void,
  stop: () => boolean,
) {
  const api = window.videoflow;
  if (!scene.performance || scene.performance.id !== request.performanceId)
    throw new Error('表演内容已更新，请重新打开');
  const play = new Theater(request.seriesId, scene, scene.performance, () => {});
  let job: string | undefined, passes: ControlPasses | undefined;
  const guard = () => {
    if (stop()) throw new Error('已取消，未生成新转绘版本');
  };
  try {
    await play.ready;
    guard();
    const task = await api.beginControl(request);
    job = task.id;
    guard();
    passes = new ControlPasses(play, request.settings.aspect, task.width, task.height);
    const count = task.shots.reduce((n, s) => n + s.length, 0);
    let i = 0;
    for (const shot of task.shots)
      for (let k = 0; k < shot.length; k++) {
        guard();
        if (k % 4 === 0 || k === shot.length - 1)
          onStep(shot.key + ' · ' + shot.name + '　' + (k + 1) + ' / ' + shot.length, i / count);
        const pass = passes.get(shot, k);
        await api.writeControl(job, shot.key, pass);
        i++;
      }
    guard();
    onStep('核验素材并归档', 1);
    const result = await api.finishControl(job);
    job = undefined;
    return result;
  } finally {
    passes?.dispose();
    play.dispose();
    if (job) await api.stopControl(job).catch(() => {});
  }
}
