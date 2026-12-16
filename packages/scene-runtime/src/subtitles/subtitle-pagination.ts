import { TICKS_PER_SECOND } from '@linetest/contracts';
import type { PaginateSubtitleInput, SubtitlePage } from './types.js';
import {
  collapseExcessLines,
  parseHighlightMarkup,
  reconstructHighlightMarkup,
  tokenizePlainText,
  visibleCharWeight,
  wrapSubtitleToTwoLines,
} from './tokenize.js';
import { splitSecondaryText } from './secondary-split.js';
import { assignPageTimings, mergeShortPages, splitAtomsIntoPages } from './timing-split.js';

export type { PaginateSubtitleInput, SubtitlePage } from './types.js';
export { wrapSubtitleToTwoLines };

/** 不同画幅下的默认字幕分屏预算：以中文字宽 1 em 计，确保 1080p 下字号保持可读不压扁。 */
export const SUBTITLE_PAGINATION_LIMITS = {
  /** 16:9 横屏每屏约 24 个中文字宽，最多 2 行；1080p 安全区内可保持 48.6px 影院字号。 */
  '16:9': { maxEmPerScreen: 24, maxLines: 2 },
  /** 9:16 竖屏安全区约为横屏一半（885.6 / 1728），每屏约 13 个中文字宽且按中文词边界切分，保持大字号且绝不腰斩词组。 */
  '9:16': { maxEmPerScreen: 13, maxLines: 2 },
} as const;

/** 单屏最短停留时长（0.8 秒 = 48,000 ticks），短于此阈值的屏会与相邻屏合并以避免闪屏。 */
export const MIN_SUBTITLE_PAGE_DURATION_TICKS = Math.round(0.8 * TICKS_PER_SECOND);

/** 1080p 基准下的最小可读字号比例（40px / 1080px），横竖屏均按画幅短边等比换算。 */
export const SUBTITLE_MIN_FONT_RATIO = 40 / 1080;

function secondaryOnlyPage(input: PaginateSubtitleInput, maxLines: number): SubtitlePage[] {
  const secondary = input.secondaryText?.trim();
  if (!secondary) return [];
  const secParsed = parseHighlightMarkup(secondary);
  if (!secParsed.plain) return [];
  return [
    {
      text: '',
      secondaryText: collapseExcessLines(
        reconstructHighlightMarkup(
          secParsed.plain,
          secParsed.highlights,
          0,
          secParsed.plain.length,
        ),
        maxLines,
      ),
      startTick: input.startTick,
      endTick: Math.max(input.startTick + 1, input.endTick),
    },
  ];
}

/**
 * 纯函数字幕分屏器：供 `prepareWorkScenes` 与 SRT/VTT 导出共用，确保画面分屏与外挂字幕逐屏一致。
 *
 * 规则与不变量：
 * 1. 纯确定性函数，无随机数、无挂钟时间、无副作用，相同输入永远产出完全一致的分屏表；
 * 2. 切分优先级为「显式换行 > 句末标点（。！？；.!?;）> 句中标点（，、：,:）> 空白 > 字间硬切」，
 *    英文单词与数字作为不可切分原子绝不被拦腰截断；
 * 3. 横屏默认上限 24 em、竖屏 13 em，每屏最多 2 行；跨屏拆开的 `**高亮**` 在两屏分别闭合；
 * 4. 存在词级时间戳时按词边界对齐每屏时间，否则按各屏可见字数比例连续切分片段时长；
 * 5. 短于 0.8 秒（48,000 ticks）的屏会与相邻更紧凑的屏合并，避免快速闪屏；全片段不足 0.8 秒时至少保留 1 屏；
 * 6. 双语副文按主字幕屏数同步切分，标点子句数一致时按标点对齐，否则按字数比例与词边界切分。
 */
export function paginateSubtitle(input: PaginateSubtitleInput): SubtitlePage[] {
  const parsed = parseHighlightMarkup(input.text);
  const defaults = SUBTITLE_PAGINATION_LIMITS[input.aspectRatio];
  const maxEmPerScreen = input.maxEmPerScreen ?? defaults.maxEmPerScreen;
  const maxLines = input.maxLines ?? defaults.maxLines;
  const minPageDurationTicks = input.minPageDurationTicks ?? MIN_SUBTITLE_PAGE_DURATION_TICKS;

  if (!parsed.plain) return secondaryOnlyPage(input, maxLines);

  const atoms = tokenizePlainText(parsed.plain);
  const rawSpans = splitAtomsIntoPages(atoms, maxEmPerScreen, maxLines);
  if (!rawSpans.length) return [];

  const timed = assignPageTimings({
    plain: parsed.plain,
    spans: rawSpans,
    words: input.words,
    clipStart: input.startTick,
    clipEnd: input.endTick,
  });
  const merged = mergeShortPages(parsed.plain, timed, minPageDurationTicks);
  const weights = merged.map((page) =>
    visibleCharWeight(parsed.plain, page.plainStart, page.plainEnd),
  );
  const secondaryPages = input.secondaryText?.trim()
    ? splitSecondaryText(input.secondaryText, weights)
    : undefined;

  return merged.map((page, index) => {
    const text = collapseExcessLines(
      reconstructHighlightMarkup(parsed.plain, parsed.highlights, page.plainStart, page.plainEnd),
      maxLines,
    );
    const secondary = secondaryPages?.[index];
    return {
      text,
      ...(secondary ? { secondaryText: collapseExcessLines(secondary, maxLines) } : {}),
      startTick: page.startTick,
      endTick: page.endTick,
    };
  });
}
