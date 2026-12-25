import { useEffect, useMemo, type RefObject } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { ClipView } from '../../../shared/model';
import {
  buildMentionOptions,
  filterSkills,
  mergeComposerSkills,
  type ComposerCommandTrigger,
} from '../composer/composer-skills';
import { taskTargets } from '../collaboration/names';
import { isDirectorWorkEmpty } from '../composer/director-presets';
import { hasBuiltinKey } from '../settings/builtin/accounts';
import { groupPlans, supersededChains } from '../stream/turn-card-sections';
import { groupTimelineBlocks } from '../stream/turn-timeline';
import {
  agentDisplayName,
  buildQuickActions,
  CONNECTION_LABELS,
  modificationCards,
  reviewScope,
} from './panel-helpers';

export function useDismissPopovers(
  open: boolean,
  ref: RefObject<HTMLDivElement | null>,
  onClose: () => void,
): void {
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, ref, onClose]);
}

function deriveAgentStatus(snapshot: WorkbenchSnapshot, busy: boolean) {
  const { connection } = snapshot.session;
  const headerAgentId =
    (connection.status === 'ready' ? connection.agentId : undefined) ??
    snapshot.preferredAgent?.id ??
    snapshot.detectedAgents?.[0]?.id;
  const builtin = headerAgentId === 'builtin';
  return {
    headerAgentId,
    headerAgentName: agentDisplayName(headerAgentId),
    missingKey: builtin && !hasBuiltinKey(snapshot),
    needsDisclosure: builtin && !snapshot.builtinDisclosureAccepted,
    state: busy && connection.status === 'ready' ? '生成中' : CONNECTION_LABELS[connection.status],
    currentReviewScope: reviewScope(snapshot),
  };
}

// 仅当修改卡成员或顺序改变才重建跨回合索引，避免正文追加让所有历史行失效。
function createCardSelector() {
  let previous: ReturnType<typeof modificationCards> = [];
  return (messages: WorkbenchSnapshot['session']['messages']) => {
    const next = modificationCards(messages);
    if (next.length !== previous.length || next.some((card, i) => card !== previous[i])) {
      previous = next;
    }
    return previous;
  };
}

function useSessionCardsAndTimeline(
  messages: WorkbenchSnapshot['session']['messages'],
  busy: boolean,
  view: WorkbenchSnapshot['view'],
) {
  const blocks = useMemo(() => groupTimelineBlocks(messages, busy, view), [messages, busy, view]);
  const latestTurn = blocks.findLast((block) => block.kind !== 'system');
  const tailHasLiveWork =
    busy && latestTurn?.kind === 'agent_turn' && latestTurn.workEntries.length > 0;
  const selectCards = useMemo(createCardSelector, []);
  const allCards = useMemo(() => selectCards(messages), [messages, selectCards]);
  const plans = useMemo(() => groupPlans(allCards), [allCards]);
  const chains = useMemo(() => supersededChains(allCards), [allCards]);
  const pendingCards = useMemo(
    () =>
      allCards.filter(
        ({ status, undoBlockedReason }) => status === 'pending' && !undoBlockedReason,
      ),
    [allCards],
  );
  const pendingPermissions = useMemo(
    () =>
      messages.flatMap(({ items }) =>
        items.flatMap((item) =>
          item.kind === 'permission' && item.response.status === 'pending' ? [item] : [],
        ),
      ),
    [messages],
  );
  const pendingClarification = useMemo(
    () =>
      messages.some((m) =>
        m.items.some((item) => item.kind === 'clarification' && item.status === 'pending'),
      ),
    [messages],
  );
  return {
    blocks,
    tailHasLiveWork,
    plans,
    chains,
    pendingCards,
    pendingPermissions,
    pendingClarification,
  };
}

/** 派生会话时间线、待审卡片、技能/引用过滤列表与智能体状态摘要。 */
export function useDerivedSessionState(
  snapshot: WorkbenchSnapshot,
  busy: boolean,
  clip: ClipView | undefined,
  commandTrigger: ComposerCommandTrigger | null,
) {
  const { messages, availableCommands } = snapshot.session;
  const view = snapshot.view;
  const availableSkills = useMemo(
    () => mergeComposerSkills(snapshot.skillsState?.availableSkills ?? [], availableCommands),
    [snapshot.skillsState?.availableSkills, availableCommands],
  );
  const filteredSkills = useMemo(
    () =>
      commandTrigger?.mode === 'skill'
        ? filterSkills(availableSkills, commandTrigger.query, commandTrigger.symbol)
        : [],
    [availableSkills, commandTrigger],
  );
  const { agentConfigs, detectedAgents, builtinDirector, builtinProviders } = snapshot;
  const targets = useMemo(
    () => taskTargets({ agentConfigs, detectedAgents, builtinDirector, builtinProviders }),
    [agentConfigs, detectedAgents, builtinDirector, builtinProviders],
  );
  const filteredMentions = useMemo(
    () =>
      commandTrigger?.mode === 'mention'
        ? buildMentionOptions(view, commandTrigger.query, targets)
        : [],
    [view, commandTrigger, targets],
  );
  const timeline = useSessionCardsAndTimeline(messages, busy, view);
  const isEmptyWork = view.status !== 'empty' && isDirectorWorkEmpty(view.work);
  const quickActions = useMemo(
    () => buildQuickActions(view, isEmptyWork, clip),
    [view, isEmptyWork, clip],
  );
  return {
    availableSkills,
    filteredSkills,
    targets,
    filteredMentions,
    ...timeline,
    isEmptyWork,
    quickActions,
    ...deriveAgentStatus(snapshot, busy),
  };
}
