import { useLayoutEffect, useRef } from 'react';
import type { Send } from '../../shared';
import type { DraftControls } from './useDraftControls';

/** 插话使用独立的发送闸门，不能等普通 send_prompt 的整轮回执。 */
export function useSteering(
  ui: DraftControls,
  send: Send,
  scope: string | undefined,
  input: {
    builtinBusy: boolean;
    pendingClarification: boolean;
    attachments: number;
    capturing: boolean;
    voiceBusy: boolean;
  },
) {
  const pending = useRef<symbol | undefined>(undefined);
  useLayoutEffect(
    () => () => {
      pending.current = undefined;
    },
    [scope],
  );
  const blocked = input.builtinBusy && input.pendingClarification;
  const steering = input.builtinBusy && !blocked;
  const textOnly = !input.attachments && !ui.selectedSkillIds.length && !ui.voiceNote;
  const text = ui.draft.trim();
  const canSteer = Boolean(
    steering && textOnly && text && !input.voiceBusy && !input.capturing && scope,
  );
  async function steer() {
    if (!canSteer || pending.current) return;
    const request = Symbol();
    pending.current = request;
    ui.composerInputRef.current?.clear();
    ui.setDraft('');
    ui.hasVoiceDraftRef.current = false;
    ui.setCommandTrigger(null);
    ui.setPlusOpen(false);
    try {
      const sent = await send({ type: 'steer_prompt', text });
      if (!sent && pending.current === request) ui.setDraft((value) => value || ui.draft);
    } finally {
      if (pending.current === request) pending.current = undefined;
    }
  }
  return { blocked, steering, textOnly, canSteer, steer };
}
