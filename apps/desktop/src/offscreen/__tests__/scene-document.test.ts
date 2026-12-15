import { expect, it } from 'vitest';
import { sceneDocument } from '../../renderer/features/preview/scene-document';
import offscreen from '../index.html?raw';

it('预览和离屏测量、导出的文档都只采用浅色配色', () => {
  for (const html of [sceneDocument(''), offscreen]) {
    expect(html).toContain('<meta name="color-scheme" content="only light"');
    expect(html).toMatch(/html\s*\{\s*color-scheme:\s*only light\s*;?\s*\}/);
  }
});
