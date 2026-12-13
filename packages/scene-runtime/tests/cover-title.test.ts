import { DEFAULT_WORK_VISUAL_THEME } from '@linetest/contracts';
import { expect, it } from 'vitest';
import { prepareCoverTitle } from '../src/index.js';

it.each(['16:9', '9:16'] as const)(
  '封面 %s 长标题不出界，保留成片并转义文字，重绘结果一致',
  (aspectRatio) => {
    const viewport = {
      aspectRatio,
      widthPx: aspectRatio === '16:9' ? 1920 : 1080,
      heightPx: aspectRatio === '16:9' ? 1080 : 1920,
    };
    const frame = {
      frameIndex: 0,
      tick: 0,
      theme: DEFAULT_WORK_VISUAL_THEME,
      layers: [],
      viewport,
    };
    const template = prepareCoverTitle(frame, '字'.repeat(16), '</text><script>&');
    const svg = '<svg><g id="wrapper"/></svg>';
    for (const { placement, box } of template.placements) {
      expect(box.x).toBeGreaterThan(0);
      expect(box.y).toBeGreaterThan(0);
      expect(box.x + box.width).toBeLessThan(1);
      expect(box.y + box.height).toBeLessThan(1);
      const result = template.render(svg, placement);
      expect(result).toContain('<g id="wrapper"/>');
      expect(result).toContain('&lt;/text&gt;&lt;script&gt;&amp;');
      expect(result).toContain(frame.theme.accent);
      expect(result.match(/<text /g)).toHaveLength(3);
      expect(result).toEqual(template.render(svg, placement));
    }
  },
);
