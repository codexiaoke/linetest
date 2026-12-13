import { expect, it } from 'vitest';
import { chooseOverlayPlacement, type OverlaySample } from '../src/index.js';

const left = { x: 0.06, y: 0.065, width: 0.25, height: 0.1 };
const right = { ...left, x: 0.69 };
const keyword = {
  top_left: left,
  top_right: right,
  lower_third: { ...left, y: 0.65 },
  top_center: { ...left, x: 0.375 },
};
function pick(...frames: OverlaySample['targets'][]) {
  return chooseOverlayPlacement(
    '16:9',
    'top_right',
    Object.entries(keyword).map(([placement, box]) => ({
      placement,
      samples: frames.map((targets) => ({ box, targets })),
    })),
  );
}

it('关键词保持安全的默认右上角，右侧有人脸与文字时选左上角', () => {
  expect(pick([{ kind: 'faces', box: left }])).toBe('top_right');
  expect(
    pick([
      { kind: 'faces', box: right },
      { kind: 'text', box: right },
    ]),
  ).toBe('top_left');
  expect(pick([])).toBe('top_right');
  expect(pick()).toBeUndefined();
});

it('全挡时跨帧累加，以目标被遮比例和人脸、主体、文字优先级稳定选位', () => {
  const start: OverlaySample['targets'] = [
    { kind: 'faces', box: right },
    { kind: 'subjects', box: left },
    { kind: 'text', box: keyword.top_center },
    { kind: 'text', box: { ...keyword.lower_third, x: 0.19 } },
  ];
  expect(pick(start)).toBe('lower_third');
  const end: OverlaySample['targets'] = [{ kind: 'faces', box: keyword.lower_third }];
  expect(pick(start, end)).toBe('top_center');
  expect(pick(end, start)).toBe('top_center');
});

it('横屏留底 18%，竖屏留底 20%，字幕区优先于遮挡分数', () => {
  const candidates: { placement: string; samples: OverlaySample[] }[] = [
    { placement: 'top', samples: [{ box: left, targets: [{ kind: 'faces', box: left }] }] },
    { placement: 'bottom', samples: [{ box: { ...right, y: 0.71 }, targets: [] }] },
  ];
  expect(chooseOverlayPlacement('16:9', 'bottom', candidates)).toBe('bottom');
  expect(chooseOverlayPlacement('9:16', 'bottom', candidates)).toBe('top');
});
