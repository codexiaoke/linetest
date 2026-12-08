import {
  SilentReadingCpmSchema,
  TICKS_PER_SECOND,
  type RationalFps,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { frameToTickRange, tickRangeToFrameBounds, tickToFrameFloor } from './time-math.js';
import { resolveClipRanges } from './timeline-resolver.js';

const MIN_READING_TICKS = 1.5 * TICKS_PER_SECOND;

/** 汉字等东亚文字按字计，其他文字及数字按词计，句内和句末分别留出短停与长停。 */
export function computeSilentReadingDurationTicks(
  text: string,
  cpm = 220,
  fps: RationalFps = { numerator: 30, denominator: 1 },
): number {
  const rate = SilentReadingCpmSchema.parse(cpm);
  const eastAsian = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
  const characters = text.match(eastAsian)?.length ?? 0;
  const words =
    text
      .replace(eastAsian, ' ')
      .match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:['’.-][\p{L}\p{N}\p{M}]+)*/gu)?.length ?? 0;
  const shortPauses = text.match(/[,，、:：;；]+/g)?.length ?? 0;
  const longPauses = text.match(/[。！？!?…]+|(?<!\d)\.+|\.+(?!\d)|\n+/g)?.length ?? 0;
  const seconds = ((characters + words) * 60) / rate + shortPauses * 0.15 + longPauses * 0.3;
  const ticks = Math.min(
    12 * TICKS_PER_SECOND,
    Math.max(MIN_READING_TICKS, Math.ceil(seconds * TICKS_PER_SECOND)),
  );
  const { endFrame } = tickRangeToFrameBounds({ startTick: 0, endTick: ticks }, fps);
  return frameToTickRange(endFrame, fps).startTick;
}

/** 按已采用的无声台词排时，保留原入点、全部候选的词、节点和特效，不夺占后续台词的位置。 */
export function buildSilentPacingCommands(
  work: WorkDocument,
  cpm = work.silentReadingCpm ?? 220,
): WorkCommand[] {
  const { ranges, invalid } = resolveClipRanges(work);
  const commands: WorkCommand[] = [];
  for (const { clips } of work.tracks) {
    const ordered = clips
      .map((clip) => ({ clip, range: ranges.get(clip.id) ?? clip.range }))
      .sort((a, b) => a.range.startTick - b.range.startTick);
    for (const [index, { clip, range }] of ordered.entries()) {
      if (clip.locks.locked || clip.locks.elementIds.length || invalid.has(clip.id)) continue;
      const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
      if (
        payload?.kind !== 'narration' ||
        clip.takes.some(
          (take) => take.payload.kind !== 'narration' || take.payload.assetId !== undefined,
        )
      )
        continue;
      const lines = [payload.text, payload.secondaryText].filter((line) => line?.trim());
      if (!lines.length) continue;
      const duration = computeSilentReadingDurationTicks(lines.join('\n'), cpm, work.fps);
      // trim_clip 同时裁剪局部时间数据，因此把词末尾和节点纳入最小窗口。
      let minimum = MIN_READING_TICKS;
      for (const cue of clip.cues) minimum = Math.max(minimum, cue.atTick + 1);
      for (const { payload: candidate } of clip.takes) {
        if (candidate.kind === 'narration') {
          minimum = Math.max(minimum, candidate.words.at(-1)?.endTick ?? 0);
        }
      }
      for (const effect of clip.effects) {
        if (!effect.anchor) minimum = Math.max(minimum, effect.range.endTick);
      }
      const nextStart = ordered[index + 1]?.range.startTick ?? Number.MAX_SAFE_INTEGER;
      const lastTick = Math.max(nextStart, range.endTick);
      const desired = range.startTick + Math.max(minimum, duration);
      if (!Number.isSafeInteger(desired)) continue;
      const { endFrame } = tickRangeToFrameBounds({ startTick: 0, endTick: desired }, work.fps);
      // 即使入点未吸附帧，也将新出点吸附到时间轴的绝对帧边界。
      let endTick = frameToTickRange(endFrame, work.fps).startTick;
      if (endTick > lastTick) {
        endTick = frameToTickRange(tickToFrameFloor(lastTick, work.fps), work.fps).startTick;
      }
      if (endTick < range.startTick + minimum || endTick === range.endTick) continue;
      commands.push({
        type: 'trim_clip',
        clipId: clip.id,
        range: { startTick: range.startTick, endTick },
      });
    }
  }
  return commands;
}
