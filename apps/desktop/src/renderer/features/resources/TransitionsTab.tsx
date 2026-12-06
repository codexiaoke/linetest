import { command, TRANSITIONS } from '../../shared/model';
import { Button } from '../../shared/ui';
import { TransitionGuideIllustration, TransitionPreviewIcon } from './PrimitivePreviewIcon';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './ComponentsTab.module.css';

type TransitionKind = keyof typeof TRANSITIONS;

const TRANSITION_GROUPS: readonly { title: string; kinds: readonly TransitionKind[] }[] = [
  { title: '基础过渡', kinds: ['fade', 'cut'] },
  { title: '动势切换', kinds: ['push', 'slide', 'wipe'] },
  { title: '语义衔接', kinds: ['semantic_morph'] },
];

/** 转场作用于当前选中片段与同轨紧邻下一片段的交界处；未就绪时顶部展示直观引导。 */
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
  const heading =
    ready && clip && nextClip
      ? '当前接缝：' + (clip.title || clip.id) + ' → ' + (nextClip.title || nextClip.id)
      : locked
        ? '相邻片段已锁定'
        : '如何添加转场';
  const detail = ready
    ? '点击下方任意转场即可添加到这两个相邻片段之间。'
    : locked
      ? '前后任一片段处于定稿锁状态，解锁后即可添加转场。'
      : '在时间轴选中前一个片段，且后方紧邻另一同轨片段时，即可点击下方转场生效。';
  return (
    <>
      <div className={s.guideCard} data-ready={ready || undefined}>
        <TransitionGuideIllustration />
        <strong>{heading}</strong>
        <p>{detail}</p>
      </div>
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
