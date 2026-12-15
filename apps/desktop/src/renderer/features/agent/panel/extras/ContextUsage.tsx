import { useState } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { Button, type Send } from '../../shared';
import s from '../ConversationComposer.module.css';

/** 只显示宿主上报的真实比例，超过窗口也不截断。压缩回执只属于挂载时的会话。 */
export function ContextUsage({
  snapshot,
  busy,
  send,
}: {
  snapshot: WorkbenchSnapshot;
  busy: boolean;
  send: Send;
}) {
  const [pending, setPending] = useState(false);
  const { usage, messages } = snapshot.session;
  if (!usage) return null;
  const disabled = busy || !messages.length || snapshot.view.status === 'empty';
  const percent = Math.round(usage.contextUsedRatio * 100);
  const title = [
    usage.modelId,
    `上下文 ${usage.contextTokens} / ${usage.contextWindow} Token`,
    `输入 ${usage.inputTokens} · 输出 ${usage.outputTokens} · 缓存读取 ${usage.cacheReadTokens} Token`,
    !disabled && '点击压缩上下文',
  ]
    .filter(Boolean)
    .join('\n');
  async function compact() {
    setPending(true);
    try {
      await send({ type: 'compact_session' });
    } finally {
      setPending(false);
    }
  }
  return (
    <Button
      className={s.usage}
      size="xs"
      title={title}
      aria-label={`上下文 ${percent}%，压缩上下文`}
      disabled={disabled || pending}
      data-warning={usage.contextUsedRatio >= 0.7 || undefined}
      onClick={() => void compact()}
    >
      {pending ? (
        '压缩中…'
      ) : (
        <>
          <span>上下文</span>
          {percent}%
        </>
      )}
    </Button>
  );
}
