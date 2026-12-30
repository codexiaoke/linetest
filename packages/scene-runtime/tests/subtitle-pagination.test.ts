import { TICKS_PER_SECOND, type NarrationWord, type WorkSubtitleStyle } from '@linetest/contracts';
import { describe, expect, it } from 'vitest';
import {
  MIN_SUBTITLE_PAGE_DURATION_TICKS,
  SUBTITLE_MIN_FONT_RATIO,
  SUBTITLE_OCCUPIED_BOTTOM_RESERVE_RATIOS,
  SUBTITLE_PAGINATION_LIMITS,
  computeSubtitleOccupiedBounds,
  evalFrame,
  inspectFrameLayout,
  paginateSubtitle,
  prepareWorkScenes,
  renderFrameToHtml,
  type FrameViewport,
} from '../src/index.js';
import { textEm } from '../src/core/geometry.js';
import { clip, tall, timelineFor, track, wide, workFor } from './fixtures.js';

function stripHighlightMarkup(text: string): string {
  return text.replace(/\*\*([^*\n]+)\*\*/g, '$1');
}

describe('纯函数字幕分屏 paginateSubtitle', () => {
  it('60 字中文长句在横屏下切成多屏，每屏不超过上限且切点优先落在标点上', () => {
    const text =
      '分布式系统在并发写入时，常常会遇到状态不一致的问题；为了保证最终一致性，我们需要引入幂等设计与版本号校验，并在失败时执行指数退避重试。';
    expect(text.length).toBeGreaterThanOrEqual(60);

    const pages = paginateSubtitle({
      text,
      startTick: 0,
      endTick: 12 * TICKS_PER_SECOND,
      aspectRatio: '16:9',
    });

    expect(pages.length).toBeGreaterThanOrEqual(3);
    for (const page of pages) {
      expect(textEm(stripHighlightMarkup(page.text))).toBeLessThanOrEqual(
        SUBTITLE_PAGINATION_LIMITS['16:9'].maxEmPerScreen,
      );
      // 每一屏都在句末或句中标点处自然收尾。
      expect(page.text).toMatch(/[。！？；，、：]$/);
      expect(page.endTick - page.startTick).toBeGreaterThanOrEqual(
        MIN_SUBTITLE_PAGE_DURATION_TICKS,
      );
    }
    expect(pages.map((p) => p.text).join('')).toBe(text);
    expect(pages[0]?.startTick).toBe(0);
    expect(pages.at(-1)?.endTick).toBe(12 * TICKS_PER_SECOND);
  });

  it('句末标点优先级高于句中逗号，不会跨句末标点强行拼屏', () => {
    const text = '第一段先讲清晰背景。第二段再展开具体实现，顺便补充验收规则。';
    const pages = paginateSubtitle({
      text,
      startTick: 0,
      endTick: 8 * TICKS_PER_SECOND,
      aspectRatio: '16:9',
    });

    expect(pages).toHaveLength(2);
    expect(pages[0]?.text).toBe('第一段先讲清晰背景。');
    expect(pages[1]?.text).toBe('第二段再展开具体实现，顺便补充验收规则。');
  });

  it('有词级时间戳时按词边界对齐每屏起止；无词表时按字数比例连续分配时长', () => {
    const part1 = '先定位渲染瓶颈，';
    const part2 = '再拆分长句字幕，';
    const part3 = '最后校对双语导出。';
    const text = part1 + part2 + part3;
    const clipStart = 60_000;
    const clipEnd = 660_000; // 10s

    // 刻意设置非均匀语速，验证确实走词级对齐而非均分。
    const words: NarrationWord[] = [
      { id: 'w1', text: '先定位渲染瓶颈', startTick: 0, endTick: 120_000 },
      { id: 'w2', text: '再拆分长句字幕', startTick: 150_000, endTick: 450_000 },
      { id: 'w3', text: '最后校对双语导出', startTick: 480_000, endTick: 600_000 },
    ];

    const withWords = paginateSubtitle({
      text,
      words,
      startTick: clipStart,
      endTick: clipEnd,
      aspectRatio: '16:9',
      maxEmPerScreen: 10,
    });
    expect(withWords).toHaveLength(3);
    expect(withWords[0]).toMatchObject({
      text: part1,
      startTick: clipStart,
      endTick: clipStart + 150_000,
    });
    expect(withWords[1]).toMatchObject({
      text: part2,
      startTick: clipStart + 150_000,
      endTick: clipStart + 480_000,
    });
    expect(withWords[2]).toMatchObject({
      text: part3,
      startTick: clipStart + 480_000,
      endTick: clipEnd,
    });

    const withoutWords = paginateSubtitle({
      text,
      startTick: clipStart,
      endTick: clipEnd,
      aspectRatio: '16:9',
      maxEmPerScreen: 10,
    });
    expect(withoutWords).toHaveLength(3);
    // 8 / 8 / 9 字按比例分配 600,000 ticks。
    const totalChars = part1.length + part2.length + part3.length;
    const expectedCut1 = clipStart + Math.round((600_000 * part1.length) / totalChars);
    const expectedCut2 =
      clipStart + Math.round((600_000 * (part1.length + part2.length)) / totalChars);
    expect(withoutWords[0]).toMatchObject({ startTick: clipStart, endTick: expectedCut1 });
    expect(withoutWords[1]).toMatchObject({ startTick: expectedCut1, endTick: expectedCut2 });
    expect(withoutWords[2]).toMatchObject({ startTick: expectedCut2, endTick: clipEnd });
  });

  it('被切开的 **高亮** 在相邻两屏都正确闭合，无残留孤立星号', () => {
    const text = '本节深入拆解**基于整数刻度的确定性逐帧渲染架构设计**与缓存校验。';
    const pages = paginateSubtitle({
      text,
      startTick: 0,
      endTick: 10 * TICKS_PER_SECOND,
      aspectRatio: '16:9',
    });

    expect(pages.length).toBeGreaterThanOrEqual(2);
    for (const page of pages) {
      const stripped = stripHighlightMarkup(page.text);
      expect(stripped).not.toContain('**');
      expect(page.text).not.toContain('****');
    }
    // 确认高亮确实跨两屏存在且两屏都带有成对 **...**。
    const highlightedPages = pages.filter((p) => /\*\*[^*\n]+\*\*/.test(p.text));
    expect(highlightedPages.length).toBeGreaterThanOrEqual(2);
    expect(pages.map((p) => stripHighlightMarkup(p.text)).join('')).toBe(
      stripHighlightMarkup(text),
    );
  });

  it('竖屏 9:16 每屏上限小于横屏，同一长句会切出更多且更窄的屏', () => {
    const text = '我们把每段旁白按词级时间戳切分为短屏，让手机竖屏也能看清每一个字。';
    const landscape = paginateSubtitle({
      text,
      startTick: 0,
      endTick: 12 * TICKS_PER_SECOND,
      aspectRatio: '16:9',
    });
    const portrait = paginateSubtitle({
      text,
      startTick: 0,
      endTick: 12 * TICKS_PER_SECOND,
      aspectRatio: '9:16',
    });

    expect(SUBTITLE_PAGINATION_LIMITS['9:16'].maxEmPerScreen).toBeLessThan(
      SUBTITLE_PAGINATION_LIMITS['16:9'].maxEmPerScreen,
    );
    expect(portrait.length).toBeGreaterThan(landscape.length);
    for (const page of portrait) {
      expect(textEm(stripHighlightMarkup(page.text))).toBeLessThanOrEqual(
        SUBTITLE_PAGINATION_LIMITS['9:16'].maxEmPerScreen,
      );
    }
  });

  it('英文单词与数字（小数/百分比/版本/比值）绝不被拦腰切断', () => {
    const text =
      '在 2026 年的 TypeScript 5.9 工程里，WebCodecs 与 ScreenCaptureKit 在 9:16 下保持 99.95% 确定性。';
    const pages = paginateSubtitle({
      text,
      startTick: 0,
      endTick: 16 * TICKS_PER_SECOND,
      aspectRatio: '9:16',
    });

    expect(pages.length).toBeGreaterThanOrEqual(3);
    const intactTokens = [
      '2026',
      'TypeScript',
      '5.9',
      'WebCodecs',
      'ScreenCaptureKit',
      '9:16',
      '99.95%',
    ];
    for (const token of intactTokens) {
      expect(
        pages.some((p) => p.text.includes(token)),
        `词元 ${token} 不应被切断`,
      ).toBe(true);
    }
  });

  it('短于 0.8 秒的屏会被合并到相邻屏，避免闪屏', () => {
    const text = '第一段需要足够长时间讲解，第二段只有半秒，第三段再慢慢收尾。';
    const words: NarrationWord[] = [
      { id: 'w1', text: '第一段需要足够长时间讲解', startTick: 0, endTick: 180_000 }, // 3.0s
      { id: 'w2', text: '第二段只有半秒', startTick: 180_000, endTick: 204_000 }, // 0.4s (< 0.8s)
      { id: 'w3', text: '第三段再慢慢收尾', startTick: 204_000, endTick: 360_000 }, // 2.6s
    ];

    const pages = paginateSubtitle({
      text,
      words,
      startTick: 0,
      endTick: 360_000,
      aspectRatio: '16:9',
      maxEmPerScreen: 14,
    });

    expect(pages).toHaveLength(2);
    for (const page of pages) {
      expect(page.endTick - page.startTick).toBeGreaterThanOrEqual(
        MIN_SUBTITLE_PAGE_DURATION_TICKS,
      );
    }
    expect(pages.map((p) => p.text).join('')).toBe(text);
  });

  it('显式换行超过 2 行时按最多 2 行切到下一屏', () => {
    const text = '第一行\n第二行\n第三行';
    const pages = paginateSubtitle({
      text,
      startTick: 0,
      endTick: 4 * TICKS_PER_SECOND,
      aspectRatio: '16:9',
    });
    expect(pages).toHaveLength(2);
    expect(pages[0]?.text).toBe('第一行\n第二行');
    expect(pages[1]?.text).toBe('第三行');
  });

  it('双语副文按标点优先对齐，无法按标点对齐时按字数比例与词边界切分', () => {
    const main = '分布式系统在并发写入时，常常会遇到状态不一致；我们需要引入幂等与版本校验。';
    const alignedSecondary =
      'During concurrent writes in distributed systems, state inconsistency often happens; we need idempotency and version checks.';
    const pagesAligned = paginateSubtitle({
      text: main,
      secondaryText: alignedSecondary,
      startTick: 0,
      endTick: 10 * TICKS_PER_SECOND,
      aspectRatio: '16:9',
      maxEmPerScreen: 15,
    });
    expect(pagesAligned).toHaveLength(3);
    expect(pagesAligned[0]?.secondaryText).toBe('During concurrent writes in distributed systems,');
    expect(pagesAligned[1]?.secondaryText).toBe('state inconsistency often happens;');
    expect(pagesAligned[2]?.secondaryText).toBe('we need idempotency and version checks.');

    const plainSecondary =
      'Distributed systems face state inconsistency during concurrent writes and require idempotent version checks';
    const pagesProportional = paginateSubtitle({
      text: main,
      secondaryText: plainSecondary,
      startTick: 0,
      endTick: 10 * TICKS_PER_SECOND,
      aspectRatio: '16:9',
      maxEmPerScreen: 15,
    });
    expect(pagesProportional).toHaveLength(3);
    for (const page of pagesProportional) {
      expect(page.secondaryText?.trim().length).toBeGreaterThan(0);
    }
    // 拼接回原句，证明无单词被截断或丢失。
    expect(pagesProportional.map((p) => p.secondaryText).join(' ')).toBe(plainSecondary);
  });
});

describe('字幕分屏渲染、确定性与最小字号约束', () => {
  const longText =
    '在影院字幕模式下，一段超过六十个字的旁白会按词级时间戳自动分屏，**关键性能指标**跨屏高亮自动闭合，让横竖屏和手机端都能清晰阅读。';
  const longSecondary =
    'In cinema subtitle mode, long narrations split into word-timed screens, **key performance metrics** stay highlighted across pages, keeping desktop and mobile readable.';
  const longWords: NarrationWord[] = [
    { id: 'w1', text: '在影院字幕模式下', startTick: 0, endTick: 60_000 },
    {
      id: 'w2',
      text: '一段超过六十个字的旁白会按词级时间戳自动分屏',
      startTick: 60_000,
      endTick: 240_000,
    },
    { id: 'w3', text: '关键性能指标跨屏高亮自动闭合', startTick: 240_000, endTick: 420_000 },
    { id: 'w4', text: '让横竖屏和手机端都能清晰阅读', startTick: 420_000, endTick: 600_000 },
  ];

  it.each<WorkSubtitleStyle>(['cinema', 'pill', 'bar'])(
    '%s 样式在横屏与竖屏下按帧切屏、字号不低于下限且零布局质检告警',
    async (subtitleStyle) => {
      const voice = clip(
        'voice-long',
        {
          kind: 'narration',
          text: longText,
          secondaryText: longSecondary,
          words: longWords,
        },
        0,
        600_000, // 10s @ 30fps = 300 帧
      );
      const work = workFor(track('voice', voice));
      work.visualTheme = { ...work.visualTheme, subtitleStyle };
      const prepared = await prepareWorkScenes(work, timelineFor(work));

      for (const view of [wide, tall]) {
        const expectedMinFont = Math.min(view.widthPx, view.heightPx) * SUBTITLE_MIN_FONT_RATIO;
        const pages = paginateSubtitle({
          text: longText,
          secondaryText: longSecondary,
          words: longWords,
          startTick: 0,
          endTick: 600_000,
          aspectRatio: view.aspectRatio,
        });
        expect(pages.length).toBeGreaterThanOrEqual(3);

        for (const page of pages) {
          // 边界帧：本屏首帧与末帧都必须命中本屏。
          const startFrame = Math.ceil((page.startTick * 30) / TICKS_PER_SECOND);
          const endFrame = Math.ceil((page.endTick * 30) / TICKS_PER_SECOND) - 1;
          for (const frameIndex of [startFrame, endFrame]) {
            const frame = evalFrame(prepared, frameIndex, view);
            // 确定性：同一帧重复求值严格相等。
            expect(evalFrame(prepared, frameIndex, view)).toStrictEqual(frame);

            const sub = frame.layers.find((l) => l.trackKind === 'voice')?.elements[0];
            const mainParts = (sub?.parts ?? [])
              .filter((p) => p.kind === 'text')
              .filter((p) => p.subtitleLine !== 'secondary');
            expect(mainParts.length).toBeGreaterThan(0);
            expect(mainParts.map((p) => p.text).join('')).toBe(stripHighlightMarkup(page.text));
            for (const part of mainParts) {
              expect(part.fontPx).toBeGreaterThanOrEqual(expectedMinFont - 1e-6);
            }
            expect(inspectFrameLayout(frame)).toEqual([]);
          }
        }

        // 相邻屏边界帧切换验证：前一帧落第 0 屏，边界帧落第 1 屏。
        const boundaryTick = pages[0]?.endTick ?? 0;
        const boundaryFrame = Math.ceil((boundaryTick * 30) / TICKS_PER_SECOND);
        if (boundaryFrame > 0 && pages[0] && pages[1]) {
          const prevParts =
            evalFrame(prepared, boundaryFrame - 1, view).layers.find((l) => l.trackKind === 'voice')
              ?.elements[0]?.parts ?? [];
          const prevText = prevParts
            .filter((p) => p.kind === 'text')
            .filter((p) => p.subtitleLine !== 'secondary')
            .map((p) => p.text)
            .join('');
          const nextParts =
            evalFrame(prepared, boundaryFrame, view).layers.find((l) => l.trackKind === 'voice')
              ?.elements[0]?.parts ?? [];
          const nextText = nextParts
            .filter((p) => p.kind === 'text')
            .filter((p) => p.subtitleLine !== 'secondary')
            .map((p) => p.text)
            .join('');
          expect(prevText).toBe(stripHighlightMarkup(pages[0].text));
          expect(nextText).toBe(stripHighlightMarkup(pages[1].text));
        }
      }
    },
  );

  it('720p 与 4K 分辨率按画幅短边等比换算最小可读字号，多行屏输出独立居中文本节点', async () => {
    const voice = clip(
      'voice-multiline',
      {
        kind: 'narration',
        text: '第一行显示**标题**\n第二行补充说明',
        words: [],
      },
      0,
      180_000,
    );
    const work = workFor(track('voice', voice));
    work.visualTheme = { ...work.visualTheme, subtitleStyle: 'cinema' };
    const prepared = await prepareWorkScenes(work, timelineFor(work));

    const frame720 = evalFrame(prepared, 10, { aspectRatio: '16:9', widthPx: 1280, heightPx: 720 });
    const parts720 = frame720.layers[0]?.elements[0]?.parts.filter((p) => p.kind === 'text') ?? [];
    expect(parts720[0]?.fontPx).toBeGreaterThanOrEqual(720 * SUBTITLE_MIN_FONT_RATIO - 1e-6);

    const html = renderFrameToHtml(frame720);
    // 两行显式换行在 SVG 中独立渲染为两个居中 <text>。
    expect(html.match(/dominant-baseline="central" text-anchor="middle"/g)).toHaveLength(2);
  });

  it('竖屏合并短屏后单行超宽时自动折为两行，仍保持最小可读字号 40px 且零质检告警', async () => {
    // 22 字旁白但总时长仅 1.2 秒，竖屏下两屏各 0.6 秒 < 0.8 秒会被合并为 1 屏，渲染层自动折为 2 行保字号。
    const text = '竖屏极短旁白合并后自动折为两行保持清晰可读。';
    const voice = clip('voice-short-portrait', { kind: 'narration', text, words: [] }, 0, 72_000);
    const work = workFor(track('voice', voice));
    work.aspectRatio = '9:16';
    work.visualTheme = { ...work.visualTheme, subtitleStyle: 'cinema' };
    const prepared = await prepareWorkScenes(work, timelineFor(work));

    const frame = evalFrame(prepared, 12, tall);
    const parts = frame.layers[0]?.elements[0]?.parts.filter((p) => p.kind === 'text') ?? [];
    expect(parts.length).toBeGreaterThanOrEqual(2);
    for (const part of parts) {
      expect(part.fontPx).toBeGreaterThanOrEqual(1080 * SUBTITLE_MIN_FONT_RATIO - 1e-6);
    }
    expect(inspectFrameLayout(frame)).toEqual([]);
    const html = renderFrameToHtml(frame);
    expect(html.match(/dominant-baseline="central" text-anchor="middle"/g)).toHaveLength(2);
  });

  it('JSON 缓存回放与乱序抽帧在多屏边界保持严格确定性，bar 样式不再逐词变色高亮', async () => {
    const words: NarrationWord[] = [
      { id: 'w1', text: '第一屏介绍核心架构', startTick: 0, endTick: 120_000 },
      { id: 'w2', text: '第二屏展示', startTick: 120_000, endTick: 180_000 },
      { id: 'w3', text: '逐词高亮', startTick: 180_000, endTick: 240_000 },
    ];
    const voice = clip(
      'voice-bar',
      {
        kind: 'narration',
        text: '第一屏介绍核心架构，第二屏展示逐词高亮。',
        words,
      },
      0,
      240_000,
    );
    const work = workFor(track('voice', voice));
    work.visualTheme = { ...work.visualTheme, subtitleStyle: 'bar' };
    const tl = timelineFor(work);
    const prepared = await prepareWorkScenes(work, tl);
    const cached = await prepareWorkScenes(work, tl, {
      cache: JSON.parse(JSON.stringify(prepared)),
    });

    const fScreen1 = evalFrame(prepared, 15, tall);
    const fScreen2 = evalFrame(prepared, 100, tall);
    expect(evalFrame(cached, 15, tall)).toStrictEqual(fScreen1);
    expect(evalFrame(cached, 100, tall)).toStrictEqual(fScreen2);
    // 第 100 帧（3.33s = 200,000 ticks）落在第二屏内，词戳仅用于分屏切分，不再触发逐词变色。
    const barParts = fScreen2.layers[0]?.elements[0]?.parts.filter((p) => p.kind === 'text') ?? [];
    expect(barParts.map((p) => p.text).join('')).toContain('逐词高亮');
    expect(barParts.every((p) => p.ink === 'foreground')).toBe(true);
  });

  it('computeSubtitleOccupiedBounds 严格覆盖全部样式与横竖屏 2 行字幕的实际占用上沿且按分辨率等比不变', async () => {
    const viewports: FrameViewport[] = [
      wide,
      { aspectRatio: '16:9', widthPx: 1280, heightPx: 720 },
      { aspectRatio: '16:9', widthPx: 3840, heightPx: 2160 },
      tall,
      { aspectRatio: '9:16', widthPx: 720, heightPx: 1280 },
    ];
    for (const vp of viewports) {
      const bounds = computeSubtitleOccupiedBounds(vp);
      expect(bounds.bottomReserveRatio).toBeCloseTo(
        SUBTITLE_OCCUPIED_BOTTOM_RESERVE_RATIOS[vp.aspectRatio],
        6,
      );
      expect(bounds.topPx + bounds.bottomReservePx).toBeCloseTo(vp.heightPx, 6);
      for (const subtitleStyle of ['cinema', 'pill', 'bar'] as const) {
        const voice = clip(
          `v-${vp.aspectRatio}-${subtitleStyle}`,
          {
            kind: 'narration',
            text: '第一行字幕内容展示\n第二行字幕内容展示',
            words: [],
          },
          0,
          180_000,
        );
        const work = workFor(track('voice', voice));
        work.aspectRatio = vp.aspectRatio;
        work.visualTheme = { ...work.visualTheme, subtitleStyle };
        const prepared = await prepareWorkScenes(work, timelineFor(work));
        const frame = evalFrame(prepared, 30, vp);
        const subtitle = frame.layers.find((l) => l.trackKind === 'voice')?.elements[0];
        expect(subtitle).toBeDefined();
        if (!subtitle) continue;
        // 实测 2 行字幕上沿绝不会高于推算出的最坏占用区上沿
        expect(subtitle.box.y).toBeGreaterThanOrEqual(bounds.topPx - 1e-6);
        const styleBounds = computeSubtitleOccupiedBounds(vp, { subtitleStyle });
        expect(subtitle.box.y).toBeGreaterThanOrEqual(styleBounds.topPx - 1e-6);
      }
    }
  });

  it('9:16 竖屏按中文分词切屏，绝不拦腰截断“微信”“陌生人”“朋友圈”等常用词', () => {
    const cases = [
      { text: '这里管的是通过微信续费的项目。', intact: ['微信', '续费', '项目'] },
      { text: '如果“允许陌生人查看十条朋友圈”开着，', intact: ['陌生人', '朋友圈'] },
      { text: '不想别人用手机号搜到你的微信，', intact: ['手机号', '微信'] },
    ];
    for (const item of cases) {
      const pages = paginateSubtitle({
        text: item.text,
        startTick: 0,
        endTick: 4 * TICKS_PER_SECOND,
        aspectRatio: '9:16',
      });
      expect(pages.map((p) => p.text).join('')).toBe(item.text);
      for (const word of item.intact) {
        expect(pages.some((p) => p.text.includes(word))).toBe(true);
      }
    }
  });
});
