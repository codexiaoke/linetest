import { Button, isMacPlatform, type Send } from '../../shared';
import type { ConversationPanelState } from '../useConversationPanelState';
import s from '../ConversationComposer.module.css';

function sendHint({ busy, canSteer, previewOnly }: ConversationPanelState) {
  if (busy) {
    const steerHint = canSteer ? `，${isMacPlatform() ? '⌘' : 'Ctrl'}+Enter 立即引导` : '';
    return '排到下一条 (Enter)' + steerHint;
  }
  return previewOnly ? '直接发给导演，不添加批注' : '发送 (Enter)';
}

/** 生成中写好下一句才出现发送键；停止键始终保留，有草稿时也能随时中断。 */
export function SubmitButtons({
  state,
  send,
  assist,
}: {
  assist: boolean;
  state: ConversationPanelState;
  send: Send;
}) {
  const { busy, canQueue, canSend, previewOnly } = state;
  return (
    <span className={s.submitButtons}>
      {(assist || !busy || canQueue) && (
        <Button
          type="submit"
          className={s.sendCircle}
          aria-label={assist ? '发送协作任务' : !busy && previewOnly ? '直接发给导演' : '发送'}
          title={assist ? '发送协作任务 (Enter)' : sendHint(state)}
          disabled={!assist && !busy && !canSend}
        >
          <svg width="15" height="15" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path
              d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </Button>
      )}
      {busy && (
        <Button
          type="button"
          className={s.stopCircle}
          aria-label="停止生成"
          title="停止本轮生成"
          onClick={() => void send({ type: 'cancel_prompt' })}
        >
          <span className={s.stopSquare} aria-hidden="true" />
        </Button>
      )}
    </span>
  );
}
