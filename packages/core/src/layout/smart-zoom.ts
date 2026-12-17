import {
  EffectSpecSchema,
  type EffectEasing,
  type EffectSpec,
  type NormalizedRect,
  type ShotComposition,
} from '@linetest/contracts';

/** 显式选框与检测框均按原始画幅归一化。 */
export type SmartZoomTarget = 'face' | 'subject' | 'center' | NormalizedRect;
type Composition = Pick<ShotComposition, 'faces' | 'subjects'>;

function largestBox(boxes: Composition['faces']): NormalizedRect | undefined {
  let best: Composition['faces'][number] | undefined;
  let area = 0;
  for (const box of boxes) {
    const size = box.width * box.height;
    if (!best || size > area || (size === area && box.confidence > best.confidence)) {
      best = box;
      area = size;
    }
  }
  return best;
}

function clampRegion(rect: NormalizedRect): NormalizedRect {
  // 靠边时平移取景框，避免裁掉扩展出来的留白或产生零宽高。
  const width = Math.min(1, Math.max(Number.EPSILON, rect.width));
  const height = Math.min(1, Math.max(Number.EPSILON, rect.height));
  return {
    x: Math.max(0, Math.min(1 - width, rect.x)),
    y: Math.max(0, Math.min(1 - height, rect.y)),
    width,
    height,
  };
}

/** 默认先找脸再找主体，检测缺失时居中；返回纯矩形，避免把检测置信度带进特效契约。 */
export function resolveSmartZoomRegion(
  target: SmartZoomTarget | undefined,
  composition?: Composition | null,
): NormalizedRect {
  if (typeof target === 'object') return clampRegion(target);
  const center = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
  if (target === 'center' || !composition) return center;
  const face = target === 'subject' ? undefined : largestBox(composition.faces);
  const box = face ?? largestBox(composition.subjects);
  if (!box) return center;
  const width = Math.max(0.45, box.width);
  const height = Math.max(0.45, box.height);
  return clampRegion({
    x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2,
    width,
    height,
  });
}

const ZOOM_MODES = {
  ken_burns: { scale: 1.06, enterFraction: 0.5, exitFraction: 0 },
  punch_in: { scale: 1.08, enterFraction: 0, exitFraction: 0 },
  in_out: { scale: 1.25, enterFraction: 0.22, exitFraction: 0.22 },
};

/** 时间区间相对宿主片段。默认缓推在前半段入场并保持，避免静态图在切点前回拉。 */
export function buildSmartZoomEffect(input: {
  id: string;
  durationTicks: number;
  startOffsetTicks?: number;
  scale?: number;
  target?: SmartZoomTarget;
  composition?: Composition | null;
  mode?: keyof typeof ZOOM_MODES;
  easing?: EffectEasing;
}): Extract<EffectSpec, { kind: 'zoom' }> {
  const startTick = input.startOffsetTicks ?? 0;
  const mode = ZOOM_MODES[input.mode ?? 'ken_burns'];
  const effect = {
    id: input.id,
    kind: 'zoom' as const,
    range: { startTick, endTick: startTick + input.durationTicks },
    region: resolveSmartZoomRegion(input.target, input.composition),
    ...mode,
    scale: input.scale ?? mode.scale,
    easing: input.easing ?? 'smooth',
  };
  EffectSpecSchema.parse(effect);
  return effect;
}
