import {
  clearActiveTimelineDrag,
  command,
  TRANSITIONS,
  writeTimelineDrag,
} from '../../shared/model';
import { Button } from '../../shared/ui';
import { TransitionPreviewIcon } from './PrimitivePreviewIcon';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './ComponentsTab.module.css';

type TransitionKind = keyof typeof TRANSITIONS;

const SHORT_TRANSITION_TICKS: Partial<Record<TransitionKind, number>> = {
  cut: 0,
  film_flash: 18_000,
  whip_pan: 21_000,
};

const TRANSITION_GROUPS: readonly { title: string; kinds: readonly TransitionKind[] }[] = [
  { title: '基础过渡', kinds: ['fade', 'cut'] },
  { title: '动势切换', kinds: ['push', 'slide', 'wipe', 'whip_pan'] },
  {
    title: '电影感转场',
    kinds: ['zoom_dissolve', 'dip_black', 'dip_white', 'light_leak', 'blur_dissolve', 'film_flash'],
  },
  { title: '语义衔接', kinds: ['semantic_morph'] },
];

/** 转场作用于当前选中片段与同轨紧邻下一片段的交界处，支持点击或直接拖到接缝片段上。 */
export function TransitionsTab({ view, clip, send }: ResourcePanelProps) {
  const base = view.status === 'base';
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
  const ready = base && Boolean(timing && adjacent && !locked);
  const tip = ready
    ? '点击或拖到相邻片段上添加转场'
    : locked
      ? '相邻片段已锁定'
      : '请选中同轨相邻前一片段，或直接拖到片段上';
  function add(kind: TransitionKind) {
    if (!timing || !adjacent) return;
    const existing = view.work.transitions.find(
      (t) => t.fromClipId === timing.clipId && t.toClipId === adjacent.clipId,
    );
    const transition = {
      id: existing?.id ?? crypto.randomUUID(),
      kind,
      fromClipId: timing.clipId,
      toClipId: adjacent.clipId,
      durationTicks: Math.min(
        SHORT_TRANSITION_TICKS[kind] ?? 30_000,
        timing.range.endTick - timing.range.startTick,
        adjacent.range.endTick - adjacent.range.startTick,
      ),
    };
    void send(command({ type: existing ? 'update_transition' : 'add_transition', transition }));
  }
  return (
    <>
      {TRANSITION_GROUPS.map((group) => (
        <div key={group.title} className={s.section}>
          <h3>{group.title}</h3>
          <div className={s.library}>
            {group.kinds.map((kind) => (
              <div
                key={kind}
                className={s.dragHost}
                draggable={base}
                title={tip}
                onDragStart={(e) => {
                  if (!base) return;
                  writeTimelineDrag(e.dataTransfer, {
                    kind: 'transition',
                    transitionKind: kind,
                  });
                }}
                onDragEnd={() => clearActiveTimelineDrag()}
              >
                <Button
                  className={s.primitive}
                  data-kind={kind}
                  disabled={!ready}
                  onClick={() => add(kind)}
                >
                  <span className={s.sample}>
                    <TransitionPreviewIcon kind={kind} />
                  </span>
                  <span className={s.label}>{TRANSITIONS[kind]}</span>
                </Button>
              </div>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
