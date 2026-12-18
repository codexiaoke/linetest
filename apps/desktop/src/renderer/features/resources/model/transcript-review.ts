import {
  normalizeTranscriptText,
  TICKS_PER_SECOND,
  type CleanTranscriptSegment,
} from '@linetest/contracts';

/** 句号始终指向素材的原始转写，过滤和重新勾选都不重新编号。 */
export type TranscriptLine = CleanTranscriptSegment & { segmentIndex?: number };
type ReviewItem = CleanTranscriptSegment & { segmentIndex: number; suggestedKeep: boolean };

/** 清理可能把一句拆成多个短片段。仅在时间有交集时比较原文，避免相邻重说互相命中。 */
function matches(line: TranscriptLine, clean: CleanTranscriptSegment) {
  const overlap = Math.min(line.endTick, clean.endTick) - Math.max(line.startTick, clean.startTick);
  if (overlap >= (line.endTick - line.startTick) * 0.4) return true;
  if (overlap === clean.endTick - clean.startTick) return true;
  const text = normalizeTranscriptText(line.text);
  return text.length > 0 && text === normalizeTranscriptText(clean.text);
}

/** 原始句和推荐区间各自有序且互不重叠，游标只向前移动。空建议表示全部剔除，缺失才默认全留。 */
export function classifyTranscriptLines(
  segments: readonly TranscriptLine[],
  cleanSegments?: readonly CleanTranscriptSegment[],
) {
  let cursor = 0;
  const items = segments.map((line, index) => {
    const segmentIndex = line.segmentIndex ?? index;
    if (!cleanSegments) return { ...line, segmentIndex, suggestedKeep: true };
    while ((cleanSegments[cursor]?.endTick ?? Infinity) <= line.startTick) cursor++;
    let suggestedKeep = false;
    for (let i = cursor; i < cleanSegments.length; i++) {
      const clean = cleanSegments[i];
      if (!clean || clean.startTick >= line.endTick) break;
      if (matches(line, clean)) {
        suggestedKeep = true;
        break;
      }
    }
    return { ...line, segmentIndex, suggestedKeep };
  });
  return { items, hasCleanSuggestions: cleanSegments !== undefined };
}

/** 只估算勾选句段本身的时长，不把句间空白或导演后续裁掉的气口计入。 */
export function summarizeTranscriptSelection(
  items: readonly ReviewItem[],
  keepSet: ReadonlySet<number>,
) {
  let keptCount = 0;
  let suggestedCutCount = 0;
  let originalDurationTicks = 0;
  let keptDurationTicks = 0;
  for (const item of items) {
    const durationTicks = Math.max(0, item.endTick - item.startTick);
    originalDurationTicks += durationTicks;
    if (!item.suggestedKeep) suggestedCutCount++;
    if (keepSet.has(item.segmentIndex)) {
      keptCount++;
      keptDurationTicks += durationTicks;
    }
  }
  return {
    totalCount: items.length,
    keptCount,
    cutCount: items.length - keptCount,
    suggestedCutCount,
    originalDurationTicks,
    keptDurationTicks,
    savedDurationTicks: originalDurationTicks - keptDurationTicks,
  };
}

/** 出草稿时才转为秒，保留六位小数，回转整数刻度时不会丢失一帧内的精度。 */
function ticksToSec(tick: number) {
  return Number((tick / TICKS_PER_SECOND).toFixed(6));
}

/** 草稿中的 ranges 是原片秒数清单。实际 place_media 每次只接收一对入出点，且仅视频能分离原声。 */
export function buildTalkingHeadCutPrompt(
  assetName: string,
  items: readonly ReviewItem[],
  keepSet: ReadonlySet<number>,
  kind: 'video' | 'audio' = 'video',
) {
  const kept = items.filter((item) => keepSet.has(item.segmentIndex));
  if (!kept.length) return;
  const cuts = items.filter((item) => !keepSet.has(item.segmentIndex));
  const selection = cuts.length
    ? '保留第 ' + kept.map((item) => item.segmentIndex + 1).join('、') + ' 句'
    : '保留全部 ' + kept.length + ' 句';
  const excerpts = cuts.map(({ segmentIndex, text }) => {
    const chars = Array.from(text.replace(/\s+/gu, ' '));
    const excerpt = chars.slice(0, 20).join('') + (chars.length > 20 ? '…' : '');
    return '第 ' + (segmentIndex + 1) + ' 句“' + excerpt + '”';
  });
  const ranges = kept.map(({ startTick, endTick }) => [ticksToSec(startTick), ticksToSec(endTick)]);
  return [
    '请为素材「' + assetName + '」做口播精剪，按原始转写顺序' + selection + '。',
    excerpts.length ? '剔除' + excerpts.join('、') + '。' : '不剔除整句。',
    'ranges（按保留顺序，原片秒数 [inSec, outSec]）' + JSON.stringify(ranges),
    '请核对词戳，去掉长气口，保留自然停顿。用 edit_timeline 逐段按入出点调用 place_media，提交修改卡。',
    kind === 'audio'
      ? '将原声顺接到音频轨，按转写同步字幕。'
      : '视频保持原速，设置 syncVoice: true、enhanceVoice: true，分离原声、同步字幕并美化人声。',
  ].join('\n');
}
