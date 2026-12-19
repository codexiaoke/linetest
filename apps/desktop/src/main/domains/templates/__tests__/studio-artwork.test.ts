import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { DEFAULT_WORK_VISUAL_THEME, BUILTIN_STYLE_KITS } from '@linetest/contracts';
import { evaluateHtmlCustomScene, MOTION_TOOLKIT } from '@linetest/scene-runtime';
import { buildBuiltinHtmlTemplate } from '../html-builtin/index.js';

function lastFrame(id: string, title: string) {
  const { source, props } = buildBuiltinHtmlTemplate('html_' + id, { title });
  const theme =
    BUILTIN_STYLE_KITS.find((k) => k.id === 'style_' + id)?.visualTheme ??
    DEFAULT_WORK_VISUAL_THEME;
  const { svg } = evaluateHtmlCustomScene(source, {
    width: 1080,
    height: 1920,
    progress: 1,
    frameIndex: 179,
    localFrame: 179,
    totalFrames: 180,
    timeSec: 179 / 30,
    fps: { numerator: 30, denominator: 1 },
    clipId: id,
    theme,
    props,
    motion: MOTION_TOOLKIT,
  });
  return { svg, source, theme };
}

it.each(['arcade', 'beacon', 'bloom', 'citrus', 'folio', 'ink', 'mosaic', 'radio', 'rally'])(
  '%s 只携带本画件的底片，改字后的输出仍是完整离线图片',
  (id) => {
    const asset = new URL('../html-builtin/sources/studio/photos/' + id + '.jpg', import.meta.url);
    const image = 'data:image/jpeg;base64,' + readFileSync(asset).toString('base64');
    const { source, svg } = lastFrame(id, '停格');
    expect(source.match(/data:image\/jpeg;base64,/g)).toHaveLength(1);
    expect(svg).toContain('href="' + image + '"');
    expect(svg).toContain('停格');
  },
);

it.each([
  ['0%', 0],
  ['36%', 36],
  ['72.5%', 72.5],
  ['100%', 100],
] as const)('读数 %s 按真实比例着色，保留末格小数', (title, value) => {
  const { svg, theme } = lastFrame('gauge', title);
  const cells = Array.from(
    svg.matchAll(/<rect [^>]*width="([^"]+)" height="76" fill="([^"]+)"/g),
  ).filter((m) => m[2] === theme.accent);
  expect(cells).toHaveLength(100);
  expect(cells.reduce((sum, m) => sum + Number(m[1]), 0) / 76).toBeCloseTo(value);
  expect(svg).toContain(title);
});

it.each(['128 本', '-30%', '136%', '未公布'])('%s 不用百格图暗示占比', (title) => {
  const { svg } = lastFrame('gauge', title);
  expect(svg).not.toMatch(/<rect [^>]*height="76"/);
});
