import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TICKS_PER_SECOND, type NarrationWord } from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import { paginateSubtitle, prepareWorkScenes } from '@linetest/scene-runtime';
import { expect, it, vi } from 'vitest';
import { collectSubtitleCues, exportSubtitles } from '../subtitle-exporter.js';
import {
  applyFixture,
  currentWork,
  voiceClip,
  withMediaWork,
} from '../../../__tests__/fixtures/media-fixtures.js';

it('字幕按采用候选与绝对挂靠时间排序，跳过空词和其他轨；SRT/VTT 完整原子落盘', async () => {
  await withMediaWork(async (host, directory, root) => {
    const add = (trackId: string, clip: ReturnType<typeof voiceClip>) =>
      applyFixture(host, { type: 'add_clip', trackId, clip });
    const first = voiceClip('first', '**第一句**', 60000);
    const payload = first.takes[0]?.payload;
    if (payload?.kind !== 'narration') throw new Error('缺少旁白测试候选');
    payload.secondaryText = ' **First** <line> & 字幕 ';
    first.range.endTick = 90000;
    first.cues.push({ id: 'end', label: '节点', atTick: 30000 });
    const anchored = voiceClip('second', '  Hello <world> &\n\n再见！  ', 0);
    anchored.anchor = { targetClipId: 'first', cueId: 'end', offsetTicks: 60 };
    anchored.range.endTick = 90;
    await add('voice', anchored);
    await add('voice', first);
    await add('voice', voiceClip('blank', '   '));
    await add('main', voiceClip('visual', '不能入字幕'));
    const previous = join(directory, '___字幕 A.srt');
    writeFileSync(previous, '旧字幕');
    await host.dispatch({ type: 'export_subtitles' });
    expect(readFileSync(previous, 'utf8')).toBe('旧字幕');
    const srt = join(directory, '___字幕 A-2.srt');
    expect(readFileSync(srt, 'utf8')).toBe(
      '1\n00:00:01,000 --> 00:00:01,500\n第一句\n\n2\n00:00:01,501 --> 00:00:01,503\nHello <world> &\n再见！\n',
    );
    const vtt = join(root, '字幕.vtt');
    await host.dispatch({ type: 'export_subtitles', outputPath: vtt, format: 'vtt' });
    expect(readFileSync(vtt, 'utf8')).toBe(
      'WEBVTT\n\n00:00:01.000 --> 00:00:01.500\n第一句\n\n00:00:01.501 --> 00:00:01.503\nHello &lt;world&gt; &amp;\n再见！\n',
    );
    const work = currentWork(host);
    const bilingualSrt = exportSubtitles(work, directory, 'srt', {
      outputPath: join(root, '双语.srt'),
      bilingual: true,
    });
    expect(readFileSync(bilingualSrt, 'utf8')).toBe(
      '1\n00:00:01,000 --> 00:00:01,500\n第一句\nFirst <line> & 字幕\n\n2\n00:00:01,501 --> 00:00:01,503\nHello <world> &\n再见！\n',
    );
    const bilingualVtt = exportSubtitles(work, directory, 'vtt', {
      outputPath: join(root, '双语.vtt'),
      bilingual: true,
    });
    expect(readFileSync(bilingualVtt, 'utf8')).toBe(
      'WEBVTT\n\n00:00:01.000 --> 00:00:01.500\n第一句\nFirst &lt;line&gt; &amp; 字幕\n\n00:00:01.501 --> 00:00:01.503\nHello &lt;world&gt; &amp;\n再见！\n',
    );
    expect(
      readFileSync(
        exportSubtitles(work, directory, 'vtt', { outputPath: vtt, bilingual: false }),
        'utf8',
      ),
    ).not.toContain('First');
    expect(readdirSync(directory).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    const manifest = readFileSync(join(directory, 'linetest.json'), 'utf8');
    await expect(
      host.dispatch({ type: 'export_subtitles', outputPath: join(directory, 'linetest.json') }),
    ).rejects.toThrow('后缀');
    expect(readFileSync(join(directory, 'linetest.json'), 'utf8')).toBe(manifest);
  });
});

it('长旁白的 SRT/VTT 与双语导出复用同一分屏函数，外挂字幕条目与画面分屏完全一致', async () => {
  await withMediaWork(async (host, directory, root) => {
    const longText =
      '分布式系统在并发写入时，常常会遇到**状态不一致**的问题；为了保证最终一致性，我们需要引入幂等设计与版本号校验。';
    const longSecondary =
      'During concurrent writes in distributed systems, **state inconsistency** often happens; to guarantee eventual consistency, we need idempotency and version checks.';
    const words: NarrationWord[] = [
      { id: 'w1', text: '分布式系统在并发写入时', startTick: 0, endTick: 120_000 },
      { id: 'w2', text: '常常会遇到状态不一致的问题', startTick: 120_000, endTick: 270_000 },
      { id: 'w3', text: '为了保证最终一致性', startTick: 270_000, endTick: 420_000 },
      { id: 'w4', text: '我们需要引入幂等设计与版本号校验', startTick: 420_000, endTick: 600_000 },
    ];
    const startTick = TICKS_PER_SECOND;
    const endTick = startTick + 10 * TICKS_PER_SECOND;
    const clip = voiceClip('long-narration', longText, startTick);
    clip.range.endTick = endTick;
    const payload = clip.takes[0]?.payload;
    if (payload?.kind !== 'narration') throw new Error('缺少旁白测试候选');
    payload.secondaryText = longSecondary;
    payload.words = words;

    applyFixture(host, { type: 'add_clip', trackId: 'voice', clip });
    const work = currentWork(host);

    const expectedPages = paginateSubtitle({
      text: longText,
      secondaryText: longSecondary,
      words,
      startTick,
      endTick,
      aspectRatio: work.aspectRatio,
    });
    expect(expectedPages.length).toBeGreaterThanOrEqual(3);

    const stripMarkup = (value: string) => value.replace(/\*\*([^*\n]+)\*\*/g, '$1');

    // 单语条目与画面分屏逐屏对齐。
    const monoCues = collectSubtitleCues(work, { bilingual: false });
    expect(monoCues).toEqual(
      expectedPages.map((page) => ({
        startTick: page.startTick,
        endTick: page.endTick,
        text: stripMarkup(page.text),
      })),
    );

    const monoSrtPath = exportSubtitles(work, directory, 'srt', {
      outputPath: join(root, 'long-mono.srt'),
      bilingual: false,
    });
    const monoBlocks = readFileSync(monoSrtPath, 'utf8').trim().split('\n\n');
    expect(monoBlocks).toHaveLength(expectedPages.length);
    for (const [index, page] of expectedPages.entries()) {
      expect(monoBlocks[index]).toContain(stripMarkup(page.text));
      expect(monoBlocks[index]).not.toContain('**');
    }

    // 双语 SRT/VTT 条目同样与画面双语分屏逐屏对齐。
    const bilingualCues = collectSubtitleCues(work, { bilingual: true });
    expect(bilingualCues).toEqual(
      expectedPages.map((page) => ({
        startTick: page.startTick,
        endTick: page.endTick,
        text: page.secondaryText
          ? stripMarkup(page.text) + '\n' + stripMarkup(page.secondaryText)
          : stripMarkup(page.text),
      })),
    );

    const bilingualSrtPath = exportSubtitles(work, directory, 'srt', {
      outputPath: join(root, 'long-bilingual.srt'),
      bilingual: true,
    });
    const bilingualBlocks = readFileSync(bilingualSrtPath, 'utf8').trim().split('\n\n');
    expect(bilingualBlocks).toHaveLength(expectedPages.length);
    for (const [index, page] of expectedPages.entries()) {
      expect(bilingualBlocks[index]).toContain(stripMarkup(page.text));
      if (page.secondaryText) {
        expect(bilingualBlocks[index]).toContain(stripMarkup(page.secondaryText));
      }
      expect(bilingualBlocks[index]).not.toContain('**');
    }

    const bilingualVttPath = exportSubtitles(work, directory, 'vtt', {
      outputPath: join(root, 'long-bilingual.vtt'),
      bilingual: true,
    });
    const vttText = readFileSync(bilingualVttPath, 'utf8');
    expect(vttText.startsWith('WEBVTT\n\n')).toBe(true);
    expect(vttText.trim().split('\n\n')).toHaveLength(expectedPages.length + 1);
  });
});

it.each([
  '慢慢喝。明天见！',
  '早晨，咖啡，出发！',
  'Start the morning with coffee',
  '**First cup, last drop**.',
])(
  '切分后的副文与运行时按两屏切分一致，画面和外挂字幕仅有各自的一句（%s）',
  async (secondaryText) => {
    await withMediaWork(async (host, directory, root) => {
      const first = '咖啡好了，';
      const second = '出发吧。';
      const voice = voiceClip('intro', first + second, 0);
      const payload = voice.takes[0]?.payload;
      if (payload?.kind !== 'narration') throw new Error('缺少旁白');
      payload.secondaryText = secondaryText;
      payload.words = [
        { id: 'a', text: '咖啡好了', startTick: 0, endTick: 120000 },
        { id: 'b', text: '出发吧', startTick: 120000, endTick: 240000 },
      ];
      applyFixture(host, { type: 'add_clip', trackId: 'voice', clip: voice });
      const before = currentWork(host);
      const cached = await prepareWorkScenes(before, resolveTimeline(before));
      applyFixture(host, { type: 'split_clip', clipId: 'intro', atTick: 120000, newClipId: 'end' });
      const work = currentWork(host);
      const prepared = await prepareWorkScenes(work, resolveTimeline(work), { cache: cached });
      expect(prepared.cacheKey).not.toBe(cached.cacheKey);
      // 经公开分页入口强制分成两屏，内部 splitSecondaryText 以同一组主文字数分配副文。
      const reference = paginateSubtitle({
        text: first + '\n' + second,
        secondaryText,
        aspectRatio: '16:9',
        maxLines: 1,
        startTick: 0,
        endTick: 240000,
        words: payload.words,
      });
      expect(reference).toHaveLength(2);
      const parts = prepared.clips.flatMap((c) =>
        c.payload.kind === 'narration' ? [c.payload] : [],
      );
      expect(parts.map((p) => p.text)).toEqual([first, second]);
      expect(
        parts
          .map((p) => p.secondaryText)
          .join('')
          .replaceAll('**', ''),
      ).toBe(secondaryText.replaceAll('**', ''));
      for (const ratio of ['16:9', '9:16'] as const) {
        expect(parts.flatMap((p) => p.pages[ratio])).toEqual(reference);
      }
      for (const format of ['srt', 'vtt'] as const) {
        const file = exportSubtitles(work, directory, format, {
          outputPath: join(root, 'split.' + format),
          bilingual: true,
        });
        const blocks = readFileSync(file, 'utf8')
          .trim()
          .split('\n\n')
          .slice(format === 'vtt' ? 1 : 0);
        expect(blocks.map((block) => block.split('\n').slice(-2))).toEqual(
          reference.map((page) => [page.text, page.secondaryText?.replaceAll('**', '')]),
        );
      }
    });
  },
);

it('从菜单导出字幕后在文件夹中显示文件，指定输出路径时不打扰', async () => {
  const revealFileInExplorer = vi.fn(async () => {});
  await withMediaWork(
    async (host, directory, root) => {
      applyFixture(host, { type: 'add_clip', trackId: 'voice', clip: voiceClip('a', '一句') });
      await host.dispatch({ type: 'export_subtitles', format: 'srt' });
      expect(revealFileInExplorer).toHaveBeenCalledExactlyOnceWith(
        join(directory, '___字幕 A.srt'),
      );
      await host.dispatch({ type: 'export_subtitles', outputPath: join(root, 'b.srt') });
      expect(revealFileInExplorer).toHaveBeenCalledOnce();
    },
    { revealFileInExplorer },
  );
});
