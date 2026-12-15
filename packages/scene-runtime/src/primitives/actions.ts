import type { SceneAction, TimedAction } from '../core/frame-types.js';
import { clamp, mix, sampleEase } from '../motion/math-sampling.js';

export interface ActionSample {
  action: SceneAction;
  progress: number;
  started: boolean;
}

/** 语义动作目标匹配键，兼容按 ID、扁平索引或行列号精准命中。 */
export interface ActionMatchTarget {
  readonly id: string;
  readonly index: number;
  readonly row?: number;
  readonly column?: number;
}

export function sampleActions(actions: readonly TimedAction[], tick: number): ActionSample[] {
  return actions.map(({ action, startTick }) => {
    const elapsed = tick - startTick;
    return {
      action,
      started: elapsed >= 0,
      progress:
        elapsed < 0
          ? 0
          : sampleEase('smooth', action.durationTicks ? elapsed / action.durationTicks : 1),
    };
  });
}

export function numeric(sample: ActionSample, key: string, fallback: number) {
  const value = sample.action.params[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function latest(samples: readonly ActionSample[], kind: SceneAction['kind']) {
  return samples.findLast((s) => s.started && s.action.kind === kind);
}

export function matches(sample: ActionSample, target: ActionMatchTarget): boolean {
  const p = sample.action.params;
  return (
    [p.itemId, p.nodeId, p.edgeId].every(
      (value) => typeof value !== 'string' || value === target.id,
    ) &&
    (typeof p.index !== 'number' || p.index === target.index) &&
    (typeof p.row !== 'number' || p.row === target.row) &&
    (typeof p.column !== 'number' || p.column === target.column)
  );
}

/** step.to / index 指向从零开始的步骤，省略时逐次前进；无显式动作时按片段长度均匀推进。 */
export function stepPosition(
  samples: readonly ActionSample[],
  last: number,
  phase: number,
): number {
  const steps = samples.filter((s) => s.action.kind === 'step');
  if (!steps.length) return clamp(phase * (last + 1), 0, last);
  let position = 0;
  let previous = 0;
  for (const step of steps) {
    if (!step.started) break;
    const next = clamp(numeric(step, 'to', numeric(step, 'index', previous + 1)), 0, last);
    position = mix(position, next, step.progress);
    previous = next;
  }
  return position;
}

/** 声明动作后首个动作开始前保持初态；否则按片段进度平滑采样。 */
export function revealProgress(
  samples: readonly ActionSample[],
  phase: number,
  ...kinds: SceneAction['kind'][]
) {
  const relevant = samples.filter((s) => kinds.includes(s.action.kind));
  return relevant.length
    ? (relevant.findLast((s) => s.started)?.progress ?? 0)
    : sampleEase('smooth', phase);
}
