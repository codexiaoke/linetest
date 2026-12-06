import { command, TRANSITIONS } from '../../shared/model';
import { Button } from '../../shared/ui';
import { TransitionPreviewIcon } from './PrimitivePreviewIcon';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './ComponentsTab.module.css';

type TransitionKind = keyof typeof TRANSITIONS;

const TRANSITION_GROUPS: readonly { title: string; kinds: readonly TransitionKind[] }[] = [
  { title: '基础过渡', kinds: ['fade', 'cut'] },
  { title: '动势切换', kinds: ['push', 'slide', 'wipe'] },
  { title: '语义衔接', kinds: ['semantic_morph'] },
];

/** 转场作用于当前选中片段与同轨紧邻下一片段的交界处。 */
export function TransitionsTab({ view, clip, send }: ResourcePanelProps) {
  const timing = view.timeline.clips.find((c) => c.clipId === clip?.id);
  const sameTrack =
    timing &&
    view.timeline.clips
      .filter((c) => c.trackId === timing.trackId)
      .sort((a, b) => a.range.startTick - b.range.startTick);
  const next = timing && sameTrack?.[sameTrack.indexOf(timing) + 1];
  const adjacent =
    next && timing && next.range.startTick <= timing.range.endTick ? next : undefined;
  const nextClip =
    adjacent &&
    view.work.tracks
      .find((t) => t.id === adjacent.trackId)
      ?.clips.find((c) => c.id === adjacent.clipId);
  const locked = Boolean(clip?.locks.locked || nextClip?.locks.locked);
  const ready = view.status === 'base' && Boolean(timing && adjacent && !locked);
  const tip = ready ? undefined : locked ? '相邻片段已锁定' : '请选中同轨相邻的前一个片段';
  function add(kind: TransitionKind) {
    if (!timing || !adjacent) return;
    void send(
      command({
        type: 'add_transition',
        transition: {
          id: crypto.randomUUID(),
          kind,
          fromClipId: timing.clipId,
          toClipId: adjacent.clipId,
          durationTicks:
            kind === 'cut'
              ? 0
              : Math.min(
                  30000,
                  timing.range.endTick - timing.range.startTick,
                  adjacent.range.endTick - adjacent.range.startTick,
                ),
        },
      }),
    );
  }
  return (
    <>
      {TRANSITION_GROUPS.map((group) => (
        <div key={group.title} className={s.section}>
          <h3>{group.title}</h3>
          <div className={s.library}>
            {group.kinds.map((kind) => (
              <Button
                key={kind}
                className={s.primitive}
                data-kind={kind}
                disabled={!ready}
                title={tip}
                onClick={() => add(kind)}
              >
                <span className={s.sample}>
                  <TransitionPreviewIcon kind={kind} />
                </span>
                <span className={s.label}>{TRANSITIONS[kind]}</span>
              </Button>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
