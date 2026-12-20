import { useLayoutEffect, useRef } from 'react';
import type { QueuedPromptSummary } from '@linetest/contracts';
import {
  resolvePromptText,
  sendDraft,
  type UseConversationSubmitOptions,
} from '../useConversationSubmit';

/** 引导与排队共用独立的提交闸门，不能等普通 send_prompt 的整轮回执。 */
export function useSteering(
  opts: UseConversationSubmitOptions,
  draft: string,
  scope: string | undefined,
  pendingClarification: boolean,
) {
  const pending = useRef(false);
  const generation = useRef(0);
  useLayoutEffect(
    () => () => {
      generation.current++;
      pending.current = false;
    },
    [scope],
  );
  const blocked = opts.prompting && pendingClarification;
  const steering = opts.prompting && !blocked;
  const hasExtras = Boolean(
    opts.attachments.length || opts.selectedSkillIds.length || opts.voiceNote,
  );
  // 与主进程的 textOnly 保持一致，画布选区和时间轴引用也不能随引导丢弃。
  const textOnly = !hasExtras && !opts.selection && !opts.composer?.references.length;
  const text = resolvePromptText(opts, draft);
  const canQueue = Boolean(
    steering && scope && !opts.voiceBusy && !opts.capturing && !opts.tooMany && text,
  );
  const canSteer = canQueue && textOnly;

  async function submit(type: 'steer_prompt' | 'queue_prompt') {
    if (pending.current || !canQueue || (type === 'steer_prompt' && !canSteer)) return;
    const current = generation.current;
    pending.current = true;
    try {
      await sendDraft(opts, { type, rawText: draft, text }, () => current === generation.current);
    } finally {
      if (current === generation.current) pending.current = false;
    }
  }

  async function editQueued({ id, text }: QueuedPromptSummary) {
    const current = generation.current;
    const removed = await opts.send({ type: 'remove_queued_prompt', id });
    // 删除回执可能晚于切换会话，且等待期间用户仍能继续输入。
    if (!removed || current !== generation.current) return;
    opts.setDraft((value) => (value ? value + '\n' + text : text));
    opts.composerInputRef.current?.focus();
  }

  return {
    blocked,
    steering,
    textOnly,
    hasExtras,
    canQueue,
    canSteer,
    editQueued,
    steer: () => submit('steer_prompt'),
    queue: () => submit('queue_prompt'),
  };
}
