import { AutoEditBranches, TICKS_PER_SECOND, type VideoToolName } from '@linetest/contracts';
import { z } from 'zod';
import { parseVideoToolInput } from '../../../acp-bridge/compact-tools.js';
import type { DirectorWorkPort } from './director-runtime.js';

const segment = AutoEditBranches.audio_package.input.shape.bgmSegments.unwrap().element;
const music = z.looseObject({
  kind: z.literal('audio_package'),
  bgmSegments: z.array(segment).min(2).max(16),
});

/** 仅缩短前段的尾部。包含、同起点、大幅交叠和无效区间仍交给正式契约拒绝。 */
function alignMusic(args: unknown) {
  const parsed = music.safeParse(args);
  if (!parsed.success) return;
  const sorted = parsed.data.bgmSegments.toSorted((a, b) => a.startTick - b.startTick);
  const adjustments: string[] = [];
  for (const [i, part] of sorted.entries()) {
    const previous = sorted[i - 1];
    if (!previous || previous.endTick <= part.startTick) continue;
    if (
      previous.startTick === part.startTick ||
      previous.endTick >= part.endTick ||
      previous.endTick - part.startTick > TICKS_PER_SECOND / 5
    )
      return;
    adjustments.push(`${previous.endTick} → ${part.startTick}`);
    previous.endTick = part.startTick;
  }
  if (adjustments.length)
    return { args: parsed.data, note: '已对齐底乐接缝，前段 endTick ' + adjustments.join('、') };
}

/** 只认发起会话自动接受的卡。后台会话不借用前台日志解析短 ID。 */
function autoAcceptedCard(work: DirectorWorkPort, conversationId: string, ref: string) {
  if (
    work.getPermissionMode() === 'approval_required' ||
    work.getActiveConversationId() !== conversationId
  )
    return;
  const { card } = work.log.resolveCard(ref);
  return card.status === 'accepted' && card.autoAccepted ? card : undefined;
}

function autoAcceptedScene(
  work: DirectorWorkPort,
  conversationId: string,
  ref: string,
  clipId: string,
) {
  return autoAcceptedCard(work, conversationId, ref)?.commands.some((cmd) => {
    if (cmd.type === 'add_take')
      return cmd.clipId === clipId && cmd.take.payload.kind === 'custom_scene';
    return (
      cmd.type === 'add_clip' &&
      cmd.clip.id === clipId &&
      cmd.clip.takes.some((take) => take.payload.kind === 'custom_scene')
    );
  });
}

/** 仅为内置导演纠正可判定的冗余参数。修正后的请求仍经宿主校验、制卡、定稿锁及审阅。 */
export function directorInput(
  name: VideoToolName,
  args: unknown,
  work: DirectorWorkPort,
  conversationId: string,
) {
  const musicEdit = name === 'propose_auto_edit' ? alignMusic(args) : undefined;
  const input = parseVideoToolInput(name, musicEdit?.args ?? args);
  if (
    name === 'preview' &&
    'cardId' in input &&
    input.cardId &&
    autoAcceptedCard(work, conversationId, input.cardId)
  ) {
    delete input.cardId;
    return { input, note: '该卡已自动接受，预览取自当前正式时间轴。' };
  }
  if (
    name === 'propose_custom_scene' &&
    'code' in input &&
    input.clipId &&
    input.supersedesCardId &&
    autoAcceptedScene(work, conversationId, input.supersedesCardId, input.clipId)
  ) {
    delete input.supersedesCardId;
    return { input, note: '旧卡已自动接受，已省略 supersedesCardId，按原片段的新候选提卡。' };
  }
  return { input, note: musicEdit?.note };
}
