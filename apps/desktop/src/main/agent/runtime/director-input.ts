import type { AgentPermissionMode, VideoToolName } from '@linetest/contracts';
import { parseVideoToolInput } from '../../../acp-bridge/compact-tools.js';
import { alignMusicOverlap } from '../../../acp-bridge/tool-schema.js';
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

function canOmitAutoAcceptedSupersede(
  name: VideoToolName,
  clipId: string | undefined,
  lookup: AutoCardLookup,
  ref: string,
): boolean {
  const card = autoAcceptedCard(lookup, ref);
  if (!card) return false;
  if (name === 'apply_style_kit') {
    return card.commands.some((cmd) => cmd.type === 'apply_style_kit');
  }
  if (clipId) return cardTouchesClip(card, clipId);
  return false;
}

function omitAutoAcceptedPreview(
  name: VideoToolName,
  input: Record<string, unknown>,
  lookup: AutoCardLookup,
): string | undefined {
  if (name !== 'preview' || typeof input.cardId !== 'string' || !input.cardId) return undefined;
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
  const clipId = typeof input.clipId === 'string' ? input.clipId : undefined;
  if (!canOmitAutoAcceptedSupersede(name, clipId, lookup, ref)) return undefined;
  delete input.supersedesCardId;
  return '旧卡已自动接受，已省略 supersedesCardId，按同目标新修改卡提交。';
}

/**
 * 供内置导演与外部 ACP 通道共用的冗余参数纠偏：
 * 自动接受模式下，模型误把已自动接受的同目标旧卡 ID 传给 preview 或提案 supersedesCardId 时静默忽略。
 * 跨片段误传与手动审阅模式仍保留原样交给宿主拦截，修正后的请求仍经宿主校验、制卡、定稿锁及审阅。
 */
export function normalizeDirectorToolInput(
  name: VideoToolName,
  args: unknown,
  lookup: AutoCardLookup,
) {
  const musicEdit = name === 'propose_auto_edit' ? alignMusicOverlap(args) : undefined;
  const input = parseVideoToolInput(name, musicEdit?.args ?? args);
  const mutable: Record<string, unknown> = input;
  const previewNote = omitAutoAcceptedPreview(name, mutable, lookup);
  if (previewNote) return { input, note: previewNote };
  const supersedeNote = omitAutoAcceptedSupersede(name, mutable, lookup);
  const note = [musicEdit?.note, supersedeNote].filter(Boolean).join('；') || undefined;
  return { input, note };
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
