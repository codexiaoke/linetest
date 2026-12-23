import type { ChatMessage, ModificationCard, WorkDocument } from '@linetest/contracts';
import {
  AUTO_ACCEPT_FAILURE_REASON,
  sessionCards,
  type WorkEditor,
} from '../../domains/work/index.js';
import type { ToolContext } from './tool-context.js';

const MAX_SCENE_REWORKS = 3;

/** 逐处判断紧邻的否定，避免「不要直接做」被当成开工许可。 */
export function requestsDirectProduction(text: string) {
  return /(?<!(?:不要|别|不能|不许|不准|不可|不可以|禁止|勿|不)\s*)(?:直接做|直接开始|直接生成|直接出片|不用确认|不用问我|别问我)/u.test(
    text,
  );
}

/** 只看正式时间轴的采用态，未接受的画面方案和纯文稿都不能跳过开工确认。 */
function isNewFilm(work: WorkDocument) {
  return !work.tracks.some((track) => {
    if (track.kind === 'main') return track.clips.length > 0;
    if (track.kind !== 'voice') return false;
    return track.clips.some((clip) => {
      const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
      return payload?.kind === 'narration' && !!payload.assetId;
    });
  });
}

function approved(messages: readonly ChatMessage[], lastUser: number) {
  let allowed = false;
  for (const [index, message] of messages.entries()) {
    if (message.role === 'user') {
      allowed ||= message.items.some(
        (item) => item.kind === 'text' && requestsDirectProduction(item.text),
      );
      continue;
    }
    for (const item of message.items) {
      if (
        item.kind !== 'user_request' ||
        item.request.type !== 'confirm' ||
        item.request.purpose !== 'start'
      )
        continue;
      // 谢绝后没有新回复时，不能复用更早的开工许可。
      if (item.status === 'done' || index < lastUser) allowed = true;
      else if (item.status === 'declined') allowed = false;
    }
  }
  return allowed;
}

function wroteScene(card: ModificationCard, clipId: string) {
  if (card.status === 'withdrawn' && card.withdrawnReason === AUTO_ACCEPT_FAILURE_REASON)
    return false;
  // write_scene 总会写入带运行时的暂存候选。文件代理提交的裸源码、切换候选和附带音效不计。
  return card.commands.some((cmd) => {
    const payload =
      cmd.type === 'add_clip' && cmd.clip.id === clipId
        ? cmd.clip.takes[0]?.payload
        : cmd.type === 'add_take' && cmd.clipId === clipId
          ? cmd.take.payload
          : undefined;
    return (
      payload?.kind === 'custom_scene' &&
      !!payload.runtime &&
      card.stagingScenePaths.includes(payload.path)
    );
  });
}

/** 不依赖回合内开关；内置导演与外接 ACP 均从发起对话的有序消息恢复授权。 */
export function assertProductionAllowed(editor: WorkEditor, clipId?: string) {
  const messages = editor.log.sentMessages;
  const lastUser = messages.findLastIndex((m) => m.role === 'user');
  if (lastUser < 0) return;
  if (isNewFilm(editor.repo.work) && !approved(messages, lastUser))
    throw new Error(
      '新片要先让用户看过稿子和画面方案。请用 ask_user 的 confirm（purpose: "start"）请用户确认，然后结束本轮，用户同意后再配音和做画面。',
    );
  if (!clipId) return;
  // 以制卡顺序计数，首次写入不算返工。工具日志可能迟到或截断，不能作为成功依据。
  const writes = sessionCards(messages.slice(lastUser + 1)).filter((card) =>
    wroteScene(card, clipId),
  );
  if (writes.length > MAX_SCENE_REWORKS)
    throw new Error(
      `这段画面已经返工 ${MAX_SCENE_REWORKS} 次，先停在当前版本。做完其他部分后，把没解决的问题列给用户，用 ask_user 的 confirm（purpose: "polish"）问要不要继续改，然后结束本轮。`,
    );
}

/** ACP 可以并发试跑同一片段，进入同步制卡时须再查一次，防止多次占用最后一次返工。 */
export function guardSceneWrite(ctx: ToolContext, clipId?: string): ToolContext {
  const { editor, base } = ctx;
  assertProductionAllowed(editor, clipId);
  if (!clipId) return ctx;
  return {
    ...ctx,
    base: {
      ...base,
      assertCurrent() {
        base.assertCurrent();
        assertProductionAllowed(editor, clipId);
      },
    },
  };
}
