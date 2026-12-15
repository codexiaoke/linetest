import { TICKS_PER_SECOND, type TransitionSpec } from '@linetest/contracts';
import {
  activeTake,
  command,
  tickFrame,
  TRANSITIONS,
  type ClipView,
  type Send,
  type Timing,
  type WorkView,
} from '../../../shared/model';
import { copySelection } from '../timeline-batch';
import { detachAnchor, splitAt } from '../timeline-snap';
import {
  clipReference,
  type ContextMenuAction,
  type CopiedClip,
  type TimelineComposer,
  type TimelineMenuState,
} from './timeline-types';

const QUICK_TRANSITION_KINDS: readonly (keyof typeof TRANSITIONS)[] = [
  'fade',
  'blur_dissolve',
  'whip_pan',
  'light_leak',
  'zoom_through',
  'push',
  'dip_black',
];

export interface TimelineContextActionsInput {
  contextMenu: TimelineMenuState | null;
  view: WorkView;
  allClipMap: ReadonlyMap<string, ClipView>;
  timings: ReadonlyMap<string, Timing>;
  selectedIds: ReadonlySet<string>;
  clipboardCount: number;
  baseEditable: boolean;
  tick: number;
  span: number;
  composer: TimelineComposer;
  playLoop?: ((startFrame: number, endFrame: number) => void) | undefined;
  onOpenClipSource?: ((clip: ClipView) => void) | undefined;
  send: Send;
  applyTransitionToSeam: (
    fromClipId: string,
    toClipId: string,
    kind: TransitionSpec['kind'],
  ) => void;
  setClipboard: (items: readonly CopiedClip[]) => void;
  handlePaste: (targetTick?: number) => Promise<void>;
  handleDuplicate: () => Promise<void>;
  toggleLock: (clip: ClipView) => void;
}

function buildTransitionActions(
  transitionId: string,
  input: TimelineContextActionsInput,
): ContextMenuAction[] {
  const { view, timings, span, baseEditable, playLoop, applyTransitionToSeam, send } = input;
  const existing = view.work.transitions.find((t) => t.id === transitionId);
  if (!existing) return [];
  const from = timings.get(existing.fromClipId);
  const to = timings.get(existing.toClipId);
  const seamTick = from && to ? Math.round((from.range.endTick + to.range.startTick) / 2) : 0;
  const halfWindow = Math.round(TICKS_PER_SECOND * 0.6);
  const hasPreview = Boolean(playLoop && to);
  const actions: ContextMenuAction[] = [];

  if (playLoop && to) {
    actions.push({
      label: '试看切点（1.2 秒）',
      run: () =>
        playLoop(
          tickFrame(Math.max(0, seamTick - halfWindow), view.work.fps),
          tickFrame(Math.min(span, seamTick + halfWindow), view.work.fps),
        ),
    });
  }
  const alternatives = QUICK_TRANSITION_KINDS.filter((kind) => kind !== existing.kind);
  alternatives.forEach((kind, index) => {
    actions.push({
      label: '替换为：' + TRANSITIONS[kind],
      separatorBefore: index === 0 && hasPreview,
      disabled: !baseEditable,
      run: () => applyTransitionToSeam(existing.fromClipId, existing.toClipId, kind),
    });
  });
  actions.push({
    label: '删除转场（' + TRANSITIONS[existing.kind] + '）',
    danger: true,
    separatorBefore: true,
    disabled: !baseEditable,
    run: () => void send(command({ type: 'remove_transition', transitionId: existing.id })),
  });
  return actions;
}

function buildClipEditActions(
  targetClip: ClipView,
  input: TimelineContextActionsInput,
): ContextMenuAction[] {
  const { timings, baseEditable, tick, view, selectedIds, clipboardCount } = input;
  const targetRange = timings.get(targetClip.id)?.range;
  const canSplitTarget =
    baseEditable &&
    !targetClip.locks.locked &&
    targetRange !== undefined &&
    tick > targetRange.startTick &&
    tick < targetRange.endTick;
  const actions: ContextMenuAction[] = [
    {
      label: '引用给导演',
      disabled: !input.composer,
      run: () => input.composer?.addReference(clipReference(targetClip)),
    },
    {
      label: '在播放头切分',
      shortcut: '⌘B',
      separatorBefore: true,
      disabled: !canSplitTarget,
      run: () => void input.send(splitAt(targetClip.id, tick, crypto.randomUUID())),
    },
    {
      label: '复制',
      shortcut: '⌘C',
      run: () => {
        const ids = selectedIds.has(targetClip.id) ? selectedIds : new Set([targetClip.id]);
        const items = copySelection(view, ids);
        if (items.length) input.setClipboard(items);
      },
    },
  ];
  if (clipboardCount > 0) {
    actions.push({
      label: '粘贴到播放头',
      shortcut: '⌘V',
      disabled: !baseEditable,
      run: () => void input.handlePaste(tick),
    });
  }
  actions.push({
    label: '创建副本',
    shortcut: '⌘D',
    disabled: !baseEditable,
    run: () => void input.handleDuplicate(),
  });
  return actions;
}

function buildClipMetaActions(
  targetClip: ClipView,
  input: TimelineContextActionsInput,
): ContextMenuAction[] {
  const { baseEditable, toggleLock, onOpenClipSource, send } = input;
  const actions: ContextMenuAction[] = [
    {
      label: targetClip.locks.locked ? '取消定稿' : '这段满意，定稿',
      separatorBefore: true,
      disabled: !baseEditable,
      run: () => toggleLock(targetClip),
    },
  ];
  if (targetClip.anchor) {
    actions.push({
      label: '解除时间挂靠',
      disabled: !baseEditable || targetClip.locks.locked,
      run: () => void send(detachAnchor(targetClip.id)),
    });
  }
  if (activeTake(targetClip)?.payload.kind === 'custom_scene' && onOpenClipSource) {
    actions.push({ label: '查看源码', run: () => onOpenClipSource(targetClip) });
  }
  actions.push({
    label: '删除片段',
    shortcut: '⌫',
    danger: true,
    separatorBefore: true,
    disabled: !baseEditable || targetClip.locks.locked,
    run: () => void send(command({ type: 'remove_clip', clipId: targetClip.id })),
  });
  return actions;
}

/** 按右键目标类型生成时间轴片段或转场的快捷菜单动作列表。 */
export function buildTimelineContextActions(
  input: TimelineContextActionsInput,
): ContextMenuAction[] {
  if (!input.contextMenu) return [];
  if (input.contextMenu.kind === 'transition') {
    return buildTransitionActions(input.contextMenu.transitionId, input);
  }
  const targetClip = input.allClipMap.get(input.contextMenu.id);
  if (!targetClip) return [];
  return [...buildClipEditActions(targetClip, input), ...buildClipMetaActions(targetClip, input)];
}
