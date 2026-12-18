import { expect, it } from 'vitest';
import {
  buildInlineAssetUrl,
  extractInlineMediaRequests,
  inlineMediaImageKey,
  resolveInlineMediaMarkup,
  TRANSPARENT_MEDIA_PLACEHOLDER,
} from '../src/index.js';

const ctx = { localTick: 60000, defaultFps: { numerator: 30, denominator: 1 }, mediaSources: {} };
const original = 'lt-asset://a1';
const foreground = original + '?matte=foreground';
const image = 'data:image/png;base64,AAAA';
const matte = 'data:image/png;base64,BBBB';

it('固定秒数、播放窗口与两种抠像参数可组合，裸 & 和 XHTML 实体形式均可解析', () => {
  const still = buildInlineAssetUrl('a1', { atSec: 1.5, matte: 'foreground' });
  expect(still).toBe(original + '?at=1.5&matte=foreground');
  expect(buildInlineAssetUrl('a1', { matte: 'foreground', matteQuality: 'hair' })).toBe(
    foreground + '&quality=hair',
  );
  const moving = buildInlineAssetUrl('a1', {
    inSec: 2,
    speed: 2,
    matte: 'mask',
    matteQuality: 'fast',
  });
  expect(moving).toBe(original + '?in=2&speed=2&matte=mask&quality=fast');
  const html =
    '<img src="' +
    still +
    '"><style>div{mask-image:url(' +
    moving.replaceAll('&', '&amp;') +
    ')}</style>';
  const refs = extractInlineMediaRequests(html, ctx);
  expect(refs).toMatchObject([
    { sourceFrame: 45, matte: 'foreground' },
    { sourceFrame: 120, matte: 'mask', matteQuality: 'fast' },
  ]);
  expect(refs.map(inlineMediaImageKey)).toEqual(['a1#matte:foreground', 'a1#matte:mask:fast']);
});

it('无抠像、无效模式和单独指定画质均保持原有字段及键', () => {
  expect(buildInlineAssetUrl('a1', { matteQuality: 'hair' })).toBe(original);
  for (const token of [
    original,
    original + '?quality=hair',
    original + '?matte=bad&quality=fast',
  ]) {
    const refs = extractInlineMediaRequests(token, ctx);
    expect(refs).toStrictEqual([{ token, assetId: 'a1', sourceTick: 60000, sourceFrame: 30 }]);
    expect(refs.map(inlineMediaImageKey)).toEqual(['a1']);
  }
  const refs = extractInlineMediaRequests(foreground + '&quality=bad', ctx);
  expect(refs[0]).not.toHaveProperty('matteQuality');
  expect(refs.map(inlineMediaImageKey)).toEqual(['a1#matte:foreground']);
});

it('同一层原图地址在前时不会吞掉后续前景和遮罩，未就绪的前景透明占位', () => {
  const html =
    '<img src="' +
    original +
    '">TITLE<img src="' +
    foreground +
    '"><image href="' +
    foreground +
    '&quality=hair"/>';
  const refs = extractInlineMediaRequests(html, ctx);
  expect(
    resolveInlineMediaMarkup(html, refs, {
      a1: { 0: image },
      'a1#matte:foreground': { 30: matte },
    }),
  ).toBe(
    '<img src="' +
      image +
      '">TITLE<img src="' +
      matte +
      '"><image href="' +
      TRANSPARENT_MEDIA_PLACEHOLDER +
      '"/>',
  );
});

it('CSS 属性中的引号实体保留在 URL 之外，遮罩不会被当作原图', () => {
  const html =
    '<div style="mask-image:url(&quot;lt-asset://a1?matte=mask&amp;quality=hair&quot;)"></div>';
  const refs = extractInlineMediaRequests(html, ctx);
  expect(refs.map(inlineMediaImageKey)).toEqual(['a1#matte:mask:hair']);
  expect(resolveInlineMediaMarkup(html, refs, { 'a1#matte:mask:hair': { 0: matte } })).toBe(
    '<div style="mask-image:url(&quot;' + matte + '&quot;)"></div>',
  );
});
