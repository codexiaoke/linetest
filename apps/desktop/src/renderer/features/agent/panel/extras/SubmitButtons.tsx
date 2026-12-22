import { Button } from '../../shared';
import type { ConversationPanelState } from '../useConversationPanelState';
import s from '../ConversationComposer.module.css';

/** 回车根据内容自动分流，两个按钮始终只执行各自标明的操作。 */
export function SteeringButtons({ state }: { state: ConversationPanelState }) {
  return (
    <>
      <Button
        size="xs"
        className={s.steer}
        disabled={!state.canSteer}
        title={state.textOnly ? '引导导演的下一步（回车）' : '引导仅支持纯文字，请将这条消息排队'}
        onClick={() => void state.steer()}
      >
        引导
      </Button>
      <Button
        size="xs"
        className={s.steer}
        disabled={!state.canQueue}
        title="排到下一条（Tab）"
        onClick={() => void state.queue()}
      >
        排队
      </Button>
    </>
  );
}
