import { randomUUID } from 'node:crypto';
import {
  ClipSchema,
  type AssetRecord,
  type NarrationWord,
  type RecognitionSegment,
  type TickRange,
} from '@linetest/contracts';
import type { EditDraft, SyncVoicePlacement } from './edit-draft.js';

function joinText(parts: string[]) {
  return parts
    .map((part, i) => {
      const space =
        /[\p{Script=Latin}\d]$/u.test(parts[i - 1] ?? '') && /^[\p{Script=Latin}\d]/u.test(part);
      return (space ? ' ' : '') + part;
    })
    .join('');
}

/** 原片与字幕窗口都是半开区间。仅有句戳时保留交叠句的原文，不虚构词级锚点。 */
function voiceTranscript(segments: readonly RecognitionSegment[], range: TickRange) {
  const words: NarrationWord[] = [];
  const parts: string[] = [];
  for (const segment of segments) {
    if (segment.endTick <= range.startTick || segment.startTick >= range.endTick) continue;
    const kept: string[] = [];
    for (const word of segment.words) {
      const startTick = Math.max(words.at(-1)?.endTick ?? 0, word.startTick - range.startTick);
      const endTick = Math.min(range.endTick, word.endTick) - range.startTick;
      if (endTick <= startTick) continue;
      words.push({ id: randomUUID(), text: word.text, startTick, endTick });
      kept.push(word.text);
    }
    // 整句沿用原始标点，局部取段只拼接实际落入窗口的词。
    if (kept.length === segment.words.length) parts.push(segment.text);
    else if (kept.length) parts.push(joinText(kept));
  }
  return { words, text: joinText(parts) };
}

/** 旁白独立持有源窗口与增益。超过 60ms 才在接缝两端各留 20ms 淡化。 */
export function appendSyncedVoice(
  draft: EditDraft,
  placement: SyncVoicePlacement & { sourceVideoId: string },
  voice: AssetRecord,
  segments: readonly RecognitionSegment[],
) {
  const { range, sourceRange, gainDb, title } = placement;
  const duration = range.endTick - range.startTick;
  const payload = {
    kind: 'narration',
    assetId: voice.id,
    sourceVideoId: placement.sourceVideoId,
    sourceRange,
    ...voiceTranscript(segments, sourceRange),
  };
  const gain = {
    id: randomUUID(),
    kind: 'gain',
    range: { startTick: 0, endTick: duration },
    gainDb: gainDb ?? 0,
    ...(duration > 3600 && { fadeInTicks: 1200, fadeOutTicks: 1200 }),
  };
  const clip = ClipSchema.parse({
    id: randomUUID(),
    title,
    range,
    activeTakeId: 'original',
    takes: [{ id: 'original', label: '视频原声', payload }],
    effects: duration > 3600 || gainDb !== undefined ? [gain] : [],
  });
  // 仅在投影中登记，正式归档和指纹复核统一交给修改卡接受流程。
  if (!draft.work.assets.some((asset) => asset.id === voice.id))
    draft.work = { ...draft.work, assets: [...draft.work.assets, voice] };
  draft.add({ type: 'add_clip', trackId: draft.allocate('voice', range), clip });
}
