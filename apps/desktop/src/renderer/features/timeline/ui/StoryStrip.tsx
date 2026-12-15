import { LockIcon } from '@hugeicons/core-free-icons';
import { TICKS_PER_SECOND, type TransitionSpec } from '@linetest/contracts';
import { tickFrame, TRANSITIONS, type ClipView, type Timing } from '../../../shared/model';
import { Button, Icon, TransitionGlyph } from '../../../shared/ui';
import type { TimelineFps, TimelineMenuState } from '../model/timeline-types';
import s from './StoryStrip.module.css';

export interface StoryStripProps {
  hasMessages: boolean;
  storyClips: readonly ClipView[];
  timings: ReadonlyMap<string, Timing>;
  selectedIds: ReadonlySet<string>;
  transitionByToClip: ReadonlyMap<string, TransitionSpec>;
  fps: TimelineFps;
  span: number;
  seek: (frame: number) => void;
  playLoop?: ((startFrame: number, endFrame: number) => void) | undefined;
  onSelectClip: (id: string, frame: number, event: React.MouseEvent) => void;
  onOpenMenu: (menu: TimelineMenuState) => void;
}

function StoryTransitionButton({
  incoming,
  seamTick,
  startFrame,
  fps,
  span,
  playLoop,
  seek,
  onOpenMenu,
}: {
  incoming: TransitionSpec;
  seamTick: number;
  startFrame: number;
  fps: TimelineFps;
  span: number;
  playLoop?: ((startFrame: number, endFrame: number) => void) | undefined;
  seek: (frame: number) => void;
  onOpenMenu: (menu: TimelineMenuState) => void;
}) {
  const halfWindow = Math.round(TICKS_PER_SECOND * 0.6);
  const hint = playLoop ? '（点击试看切点，右键替换或删除）' : '（右键替换或删除）';
  return (
    <Button
      size="xs"
      iconOnly
      className={s.storyTransition}
      aria-label={'转场：' + TRANSITIONS[incoming.kind]}
      title={'转场：' + TRANSITIONS[incoming.kind] + hint}
      onClick={() => {
        if (playLoop) {
          playLoop(
            tickFrame(Math.max(0, seamTick - halfWindow), fps),
            tickFrame(Math.min(span, seamTick + halfWindow), fps),
          );
        } else {
          seek(startFrame);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpenMenu({
          kind: 'transition',
          transitionId: incoming.id,
          x: e.clientX,
          y: e.clientY,
        });
      }}
    >
      <TransitionGlyph kind={incoming.kind} />
    </Button>
  );
}

function StoryCardItem({
  item,
  timing,
  prevTiming,
  incoming,
  selected,
  fps,
  span,
  seek,
  playLoop,
  onSelectClip,
  onOpenMenu,
}: {
  item: ClipView;
  timing: Timing | undefined;
  prevTiming: Timing | undefined;
  incoming: TransitionSpec | undefined;
  selected: boolean;
  fps: TimelineFps;
  span: number;
  seek: (frame: number) => void;
  playLoop?: ((startFrame: number, endFrame: number) => void) | undefined;
  onSelectClip: (id: string, frame: number, event: React.MouseEvent) => void;
  onOpenMenu: (menu: TimelineMenuState) => void;
}) {
  const seconds = timing
    ? ((timing.range.endTick - timing.range.startTick) / TICKS_PER_SECOND).toFixed(1)
    : '';
  const seamTick =
    incoming && prevTiming && timing
      ? Math.round((prevTiming.range.endTick + timing.range.startTick) / 2)
      : timing?.range.startTick;

  return (
    <div className={s.storyItem} role="listitem">
      {incoming && timing && seamTick !== undefined && (
        <StoryTransitionButton
          incoming={incoming}
          seamTick={seamTick}
          startFrame={timing.startFrame}
          fps={fps}
          span={span}
          playLoop={playLoop}
          seek={seek}
          onOpenMenu={onOpenMenu}
        />
      )}
      <Button
        className={s.storyCard}
        aria-pressed={selected}
        title={item.title || '未命名片段'}
        onClick={(e) => {
          if (timing) onSelectClip(item.id, timing.startFrame, e);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onOpenMenu({ kind: 'clip', id: item.id, x: e.clientX, y: e.clientY });
        }}
      >
        <span className={s.storyCardTitle}>{item.title || '未命名片段'}</span>
        <span className={s.storyCardMeta}>
          {item.locks.locked && (
            <span className={s.storyLock} title="已定稿" aria-label="已定稿">
              <Icon icon={LockIcon} size={11} />
            </span>
          )}
          {item.takes.length > 1 && <span className={s.storyTakes}>{item.takes.length}版</span>}
          {seconds && <small>{seconds}s</small>}
        </span>
      </Button>
    </div>
  );
}

/** 收起模式下的精简分镜故事条，按顺序呈现主画片段与相邻转场徽标。 */
export function StoryStrip({
  hasMessages,
  storyClips,
  timings,
  selectedIds,
  transitionByToClip,
  fps,
  span,
  seek,
  playLoop,
  onSelectClip,
  onOpenMenu,
}: StoryStripProps) {
  if (!storyClips.length) {
    return (
      <div className={s.storyStrip} role="list" aria-label="分镜故事条">
        <p className={s.storyEmpty}>
          {hasMessages
            ? '导演做好的修改，接受后会出现在这里。'
            : '还没有分镜。在右侧告诉导演你想做什么，比如“把这几段素材剪成 30 秒 Vlog”。'}
        </p>
      </div>
    );
  }

  return (
    <div className={s.storyStrip} role="list" aria-label="分镜故事条">
      {storyClips.map((item, idx) => {
        const prevClip = idx > 0 ? storyClips[idx - 1] : undefined;
        return (
          <StoryCardItem
            key={item.id}
            item={item}
            timing={timings.get(item.id)}
            prevTiming={prevClip ? timings.get(prevClip.id) : undefined}
            incoming={transitionByToClip.get(item.id)}
            selected={selectedIds.has(item.id)}
            fps={fps}
            span={span}
            seek={seek}
            playLoop={playLoop}
            onSelectClip={onSelectClip}
            onOpenMenu={onOpenMenu}
          />
        );
      })}
    </div>
  );
}
