import { BlendIcon, ScissorIcon } from '@hugeicons/core-free-icons';
import { command, TRANSITIONS, type Send, type Timing } from '../../shared/model';
import { Button, DropdownMenu } from '../../shared/ui';
import s from './ComponentsTab.module.css';

const QUICK_TRANSITIONS = ['fade', 'push', 'slide', 'wipe'] as const;

/** 快捷区使用常用转场，更多菜单仍可创建硬切与语义变形；时长不超过任一端片段。 */
export function ClipTransitions({
  from,
  to,
  disabled,
  send,
}: {
  from: Timing;
  to: Timing;
  disabled: boolean;
  send: Send;
}) {
  function add(kind: keyof typeof TRANSITIONS) {
    void send(
      command({
        type: 'add_transition',
        transition: {
          id: crypto.randomUUID(),
          kind,
          fromClipId: from.clipId,
          toClipId: to.clipId,
          durationTicks:
            kind === 'cut'
              ? 0
              : Math.min(
                  30000,
                  from.range.endTick - from.range.startTick,
                  to.range.endTick - to.range.startTick,
                ),
        },
      }),
    );
  }
  return (
    <>
      <div className={s.transitionHeading}>
        <h3>转至下一片段</h3>
        {!disabled && (
          <DropdownMenu
            label="更多转场"
            items={[
              { label: TRANSITIONS.cut, icon: ScissorIcon, run: () => add('cut') },
              {
                label: TRANSITIONS.semantic_morph,
                icon: BlendIcon,
                run: () => add('semantic_morph'),
              },
            ]}
          />
        )}
      </div>
      <div className={s.shortcuts}>
        {QUICK_TRANSITIONS.map((kind) => (
          <Button key={kind} size="xs" disabled={disabled} onClick={() => add(kind)}>
            {TRANSITIONS[kind]}
          </Button>
        ))}
      </div>
    </>
  );
}
