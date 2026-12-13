import {
  NEWS_PRODUCT_OVERLAY_IDS,
  OVERLAY_TEMPLATE_DEFAULTS,
  type NewsProductOverlayId,
} from '@linetest/contracts';
import {
  composeFrame,
  computeSubtitleOccupiedBounds,
  newsProductOverlayLayout,
  prepareWorkScenes,
} from '@linetest/scene-runtime';
import { expect, it } from 'vitest';
import { coreDomain } from '../ports.js';
import { buildSceneTemplate } from '../scene-templates.js';
import { acceptEdit, currentWork, withTemplateWork, voiceClip } from './media-fixtures.js';

const chars = (n: number) => '字'.repeat(n);
const row = { name: chars(10), value: 123456789.12, unit: chars(6) };
const limits = {
  overlay_news_bug: { title: chars(8), timeLabel: chars(12), live: true },
  overlay_news_ticker: {
    label: chars(6),
    items: Array.from({ length: 6 }, () => chars(40)),
    speed: 1080,
  },
  overlay_quote_card: { quote: chars(60), author: chars(16), source: chars(24) },
  overlay_part_callout: { x: 0.45, y: 0.46, title: chars(10), detail: chars(20) },
  overlay_spec_card: { title: chars(12), rows: [row, row, row, row] },
  overlay_price_tag: {
    price: 0.29,
    originalPrice: 9999999999.99,
    currency: 'CNY',
    promo: chars(12),
  },
};
const placements: Record<NewsProductOverlayId, string[]> = {
  overlay_news_bug: ['top_left', 'top_right'],
  overlay_news_ticker: [],
  overlay_quote_card: ['left', 'right', 'lower_third'],
  overlay_part_callout: [],
  overlay_spec_card: ['left', 'right', 'top_right'],
  overlay_price_tag: ['bottom_right', 'top_right', 'center'],
};

it('最小参数补齐默认项，字数按码点校验', () => {
  expect(
    buildSceneTemplate('overlay_news_bug', { title: '𠮷'.repeat(8) }).defaultProps,
  ).toMatchObject({ live: false, placement: 'top_left' });
  expect(buildSceneTemplate('overlay_news_ticker', { items: ['消息'] }).defaultProps).toEqual({
    items: ['消息'],
    speed: 120,
    label: '快讯',
  });
  expect(
    buildSceneTemplate('overlay_quote_card', { quote: '原话', author: '小李' }).defaultProps
      .placement,
  ).toBe('lower_third');
  expect(
    buildSceneTemplate('overlay_spec_card', { title: '参数', rows: [row, row] }).defaultProps,
  ).toMatchObject({ countUp: false, placement: 'right' });
  expect(buildSceneTemplate('overlay_price_tag', { price: 0 }).defaultProps).toEqual({
    price: 0,
    currency: '¥',
    placement: 'bottom_right',
  });
});

it('错误文字给出字段及下标，拒绝非法位置、超长文案、条目或数值越界', () => {
  const invalid: [
    NewsProductOverlayId,
    NonNullable<Parameters<typeof buildSceneTemplate>[1]>,
    string,
  ][] = [
    ['overlay_news_bug', { title: chars(9) }, 'title'],
    ['overlay_news_bug', { timeLabel: chars(13) }, 'timeLabel'],
    ['overlay_news_bug', { live: 1 }, 'live'],
    ['overlay_news_ticker', { label: chars(7) }, 'label'],
    ['overlay_news_ticker', { items: [] }, 'items'],
    ['overlay_news_ticker', { items: ['一', '二', '三', '四', '五', '六', '七'] }, 'items'],
    ['overlay_news_ticker', { items: ['消息', chars(41)] }, 'items[1]'],
    ['overlay_news_ticker', { speed: 0 }, 'speed'],
    ['overlay_news_ticker', { speed: 1081 }, 'speed'],
    ['overlay_quote_card', { quote: chars(61) }, 'quote'],
    ['overlay_quote_card', { author: chars(17) }, 'author'],
    ['overlay_quote_card', { source: chars(25) }, 'source'],
    ['overlay_part_callout', { x: -0.01 }, 'x'],
    ['overlay_part_callout', { y: 1.01 }, 'y'],
    ['overlay_part_callout', { title: chars(11) }, 'title'],
    ['overlay_part_callout', { detail: chars(21) }, 'detail'],
    ['overlay_spec_card', { title: chars(13) }, 'title'],
    ['overlay_spec_card', { rows: [row] }, 'rows'],
    ['overlay_spec_card', { rows: [row, row, row, row, row] }, 'rows'],
    ['overlay_spec_card', { rows: [row, { ...row, value: Infinity }] }, 'rows[1].value'],
    ['overlay_spec_card', { rows: [row, { ...row, value: 1e12 }] }, 'rows[1].value'],
    ['overlay_spec_card', { rows: [row, { ...row, name: chars(11) }] }, 'rows[1].name'],
    ['overlay_spec_card', { rows: [row, { ...row, unit: chars(7) }] }, 'rows[1].unit'],
    ['overlay_price_tag', { price: -1 }, 'price'],
    ['overlay_price_tag', { price: 1.005 }, 'price'],
    ['overlay_price_tag', { originalPrice: 0.001 }, 'originalPrice'],
    ['overlay_price_tag', { promo: chars(13) }, 'promo'],
    ['overlay_price_tag', { currency: chars(5) }, 'currency'],
  ];
  for (const [id, props, field] of invalid) {
    expect(() => buildSceneTemplate(id, { ...OVERLAY_TEMPLATE_DEFAULTS[id], ...props })).toThrow(
      'props.' + field + '：',
    );
  }
  for (const id of NEWS_PRODUCT_OVERLAY_IDS)
    expect(() => buildSceneTemplate(id, { ...limits[id], placement: 'middle' })).toThrow(
      'placement',
    );
});

it.each(NEWS_PRODUCT_OVERLAY_IDS)(
  '%s 制卡后双画幅所有位置的占用框与实测一致，避开两行字幕',
  async (id) => {
    await withTemplateWork(async (host) => {
      await host.dispatch({
        type: 'command',
        command: {
          type: 'add_clip',
          trackId: 'voice',
          clip: voiceClip('words', '字幕第一行\n字幕第二行', 0),
        },
      });
      const overrides = placements[id].map((placement) => ({ placement }));
      const cases =
        id === 'overlay_part_callout'
          ? [
              { x: 0, y: 0 },
              { x: 1, y: 1 },
              { x: 0.45, y: 0.46 },
            ]
          : overrides;
      for (const fields of cases.length ? cases : [{}]) {
        const props = { ...limits[id], ...fields, accentColor: '#ff0' };
        await acceptEdit(host, 'propose_scene', {
          kind: 'template',
          templateId: id,
          props,
          startTick: 0,
          trackId: 'overlay',
          summary: '包装',
        });
        const work = currentWork(host);
        const payload = work.tracks.find((track) => track.kind === 'overlay')?.clips[0]?.takes[0]
          ?.payload;
        if (payload?.kind !== 'custom_scene') throw Error('缺少包装');
        const prepared = await prepareWorkScenes(work, coreDomain.resolve(work));
        const code = await host.readCustomScene(payload.path);
        const layouts = newsProductOverlayLayout(id, payload.props);
        for (const aspectRatio of ['16:9', '9:16'] as const) {
          const portrait = aspectRatio === '9:16';
          const widthPx = portrait ? 1080 : 1920,
            heightPx = portrait ? 1920 : 1080;
          const viewport = { widthPx, heightPx, aspectRatio };
          const { box, point, panel } = layouts[aspectRatio];
          expect(box.x + box.width).toBeLessThanOrEqual(portrait ? 0.88 : 0.95);
          expect(box.y + box.height).toBeLessThanOrEqual(
            Math.min(portrait ? 0.8 : 0.82, computeSubtitleOccupiedBounds(viewport).topRatio),
          );
          if (point) expect(panel.x > point.x).toBe(point.x < (portrait ? 0.47 : 0.5));
          for (const frameIndex of [0, 5, 16]) {
            const { frame, issues } = composeFrame({
              prepared,
              frameIndex,
              viewport,
              customScenes: { [payload.path]: code },
            });
            expect(issues).toEqual([]);
            const element = frame.layers
              .flatMap((layer) => layer.elements)
              .find((e) => e.id === id);
            expect(element?.box).toEqual({
              x: box.x * widthPx,
              y: box.y * heightPx,
              width: box.width * widthPx,
              height: box.height * heightPx,
            });
            expect(element?.opaqueBackdrop).not.toBe(true);
          }
        }
        await host.dispatch({ type: 'undo' });
      }
    });
  },
);
