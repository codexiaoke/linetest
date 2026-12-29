import type { AgentPermissionMode, VideoToolName } from '@linetest/contracts';
import { parseVideoToolInput } from '../../../acp-bridge/compact-tools.js';
import type { SessionLog } from '../../domains/work/index.js';
import type { DirectorWorkPort } from './director-runtime.js';

interface AutoCardLookup {
  readonly permissionMode: AgentPermissionMode;
  readonly log: Pick<SessionLog, 'findConversationCard'>;
  readonly conversationId: string;
}

/** 只认发起会话自动接受的卡。后台会话不借用前台日志解析短 ID。 */
function autoAcceptedCard(lookup: AutoCardLookup, ref: string) {
  if (lookup.permissionMode === 'approval_required') return;
  const card = lookup.log.findConversationCard(lookup.conversationId, ref);
  return card?.status === 'accepted' && card.autoAccepted ? card : undefined;
}

function cardTouchesClip(
  card: NonNullable<ReturnType<typeof autoAcceptedCard>>,
  clipId: string,
): boolean {
  return card.commands.some((cmd) => {
    if ('clipId' in cmd && cmd.clipId === clipId) return true;
    return cmd.type === 'add_clip' && cmd.clip.id === clipId;
  });
}

function sameTargets(
  input: Record<string, unknown>,
  card: NonNullable<ReturnType<typeof autoAcceptedCard>>,
) {
  const ids = new Set<string>();
  if (typeof input.clipId === 'string') ids.add(input.clipId);
  if (Array.isArray(input.clipIds)) for (const id of input.clipIds) ids.add(id);
  for (const list of [input.items, input.commands, input.ops]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item.clipId === 'string') ids.add(item.clipId);
      else if (item.op === 'set_style' && item.styleKitId)
        return list.length === 1 && card.commands.some((c) => c.type === 'apply_style_kit');
      else return false;
    }
  }
  return ids.size > 0 && [...ids].every((id) => cardTouchesClip(card, id));
}

function omitAutoAcceptedPreview(
  name: VideoToolName,
  input: Record<string, unknown>,
  lookup: AutoCardLookup,
): string | undefined {
  if (name !== 'preview_canvas' || typeof input.cardId !== 'string' || !input.cardId)
    return undefined;
  if (!autoAcceptedCard(lookup, input.cardId)) return undefined;
  delete input.cardId;
  return '该卡已自动接受，预览取自当前正式时间轴。';
}

function omitAutoAcceptedSupersede(
  name: VideoToolName,
  input: Record<string, unknown>,
  lookup: AutoCardLookup,
): string | undefined {
  const ref = typeof input.supersedesCardId === 'string' ? input.supersedesCardId : '';
  if (!ref) return undefined;
  if (!['edit_timeline', 'write_scene', 'speak_narration'].includes(name)) return;
  const card = autoAcceptedCard(lookup, ref);
  if (!card || !sameTargets(input, card)) return;
  delete input.supersedesCardId;
  return '旧卡已自动接受，已省略 supersedesCardId，按同目标新修改卡提交。';
}

/**
 * 供内置导演与外部 ACP 通道共用的冗余参数纠偏：
 * 自动接受模式下，模型误把已自动接受的同目标旧卡 ID 传给 preview_canvas 或提案 supersedesCardId 时静默忽略。
 * 跨片段误传与手动审阅模式仍保留原样交给宿主拦截，修正后的请求仍经宿主校验、制卡、定稿锁及审阅。
 */
export function normalizeDirectorToolInput(
  name: VideoToolName,
  args: unknown,
  lookup: AutoCardLookup,
) {
  const input = parseVideoToolInput(name, args);
  const mutable: Record<string, unknown> = input;
  // 增量复查和实际取图按同一发起会话解析已自动接受的卡。
  const previewNote =
    name === 'delegate_task' && 'recheck' in input && input.recheck
      ? omitAutoAcceptedPreview('preview_canvas', input.recheck, lookup)
      : omitAutoAcceptedPreview(name, mutable, lookup);
  if (previewNote) return { input, note: previewNote };
  return { input, note: omitAutoAcceptedSupersede(name, mutable, lookup) };
}

/** 内置导演薄封装，复用与外部 ACP 完全一致的纠偏逻辑。 */
export function directorInput(
  name: VideoToolName,
  args: unknown,
  work: DirectorWorkPort,
  conversationId: string,
) {
  return normalizeDirectorToolInput(name, args, {
    permissionMode: work.getPermissionMode(),
    log: work.log,
    conversationId,
  });
}
