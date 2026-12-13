import type { AspectRatio, NormalizedRect } from '@linetest/contracts';

/** 同一可见帧内，包装和下层检测框均已裁到画面，按成片宽高归一化。 */
export interface OverlaySample {
  box: NormalizedRect;
  targets: readonly { kind: 'faces' | 'subjects' | 'text'; box: NormalizedRect }[];
}

const weights = { faces: 8, subjects: 3, text: 1 };

function obstruction({ box, targets }: OverlaySample) {
  let score = 0;
  for (const { kind, box: target } of targets) {
    const width = Math.min(box.x + box.width, target.x + target.width) - Math.max(box.x, target.x);
    const height =
      Math.min(box.y + box.height, target.y + target.height) - Math.max(box.y, target.y);
    if (width <= 0 || height <= 0) continue;
    // 以目标自身为分母，避免小脸、短字被大卡片完全盖住时只得到很低的交并比。
    score += weights[kind] * ((width * height) / (target.width * target.height));
  }
  return score;
}

/**
 * 在整段采样中选遮挡代价最低的固定位置。优先避开底部字幕带，等分时优先默认位置，
 * 其次沿用模板声明顺序。无可见构图样本返回 undefined，区别于已分析且没有目标。
 */
export function chooseOverlayPlacement(
  aspectRatio: AspectRatio,
  defaultPlacement: string,
  candidates: readonly { placement: string; samples: readonly OverlaySample[] }[],
): string | undefined {
  const bottom = aspectRatio === '9:16' ? 0.8 : 0.82;
  let best: { placement: string; score: number; unsafe: boolean } | undefined;
  for (const { placement, samples } of candidates) {
    if (!samples.length) continue;
    const unsafe = samples.some(({ box }) => box.y + box.height > bottom + 1e-7);
    const score = samples.reduce((sum, sample) => sum + obstruction(sample), 0);
    if (
      !best ||
      (best.unsafe && !unsafe) ||
      (best.unsafe === unsafe &&
        (score < best.score || (score === best.score && placement === defaultPlacement)))
    ) {
      best = { placement, score, unsafe };
    }
  }
  return best?.placement;
}
