import type { CSSProperties } from 'react';
import type { NormalizedRect } from '@linetest/contracts';
import type { EvaluatedFrame } from '@linetest/scene-runtime';

type Layer = EvaluatedFrame['layers'][number];

export function boxStyle(box: NormalizedRect): CSSProperties {
  return {
    left: 100 * box.x + '%',
    top: 100 * box.y + '%',
    width: 100 * box.width + '%',
    height: 100 * box.height + '%',
  };
}

export function elementStyle(element: Layer['elements'][number], layer: Layer): CSSProperties {
  const b = { ...element.box };
  for (const e of layer.effects) {
    if (e.kind !== 'zoom') continue;
    b.x = e.center.x + (b.x - e.center.x) * e.scale;
    b.y = e.center.y + (b.y - e.center.y) * e.scale;
    b.width *= e.scale;
    b.height *= e.scale;
  }
  return {
    ...boxStyle({
      x: (b.x - layer.box.x) / layer.box.width,
      y: (b.y - layer.box.y) / layer.box.height,
      width: b.width / layer.box.width,
      height: b.height / layer.box.height,
    }),
    transform: 'rotate(' + (element.morph?.rotationDegrees ?? 0) + 'deg)',
  };
}
