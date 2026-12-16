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

function autoAcceptedScene(lookup: AutoCardLookup, ref: string, clipId: string) {
  return autoAcceptedCard(lookup, ref)?.commands.some((cmd) => {
    if (cmd.type === 'add_take')
      return cmd.clipId === clipId && cmd.take.payload.kind === 'custom_scene';
    return (
      cmd.type === 'add_clip' &&
      cmd.clip.id === clipId &&
      cmd.clip.takes.some((take) => take.payload.kind === 'custom_scene')
    );
  });
}

/**
 * 供内置导演与外部 ACP 通道共用的冗余参数纠偏：
 * 自动接受模式下，模型误把已自动接受的卡 ID 传给 preview 或 propose_custom_scene.supersedesCardId 时静默忽略。
 * 修正后的请求仍经宿主校验、制卡、定稿锁及审阅。
 */
export function normalizeDirectorToolInput(
  name: VideoToolName,
  args: unknown,
  lookup: AutoCardLookup,
) {
  const musicEdit = name === 'propose_auto_edit' ? alignMusicOverlap(args) : undefined;
  const input = parseVideoToolInput(name, musicEdit?.args ?? args);
  if (
    name === 'preview' &&
    'cardId' in input &&
    input.cardId &&
    autoAcceptedCard(lookup, input.cardId)
  ) {
    delete input.cardId;
    return { input, note: '该卡已自动接受，预览取自当前正式时间轴。' };
  }
  if (
    name === 'propose_custom_scene' &&
    'code' in input &&
    input.clipId &&
    input.supersedesCardId &&
    autoAcceptedScene(lookup, input.supersedesCardId, input.clipId)
  ) {
    delete input.supersedesCardId;
    return { input, note: '旧卡已自动接受，已省略 supersedesCardId，按原片段的新候选提卡。' };
  }
  return { input, note: musicEdit?.note };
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
