import {
  BlurIcon,
  CircleDashedIcon,
  Cursor01Icon,
  FocusIcon,
  VolumeHighIcon,
  ZoomInAreaIcon,
} from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../shared/ui';
import { command } from '../../shared/model';
import {
  addClip,
  addEffect,
  CLIP_NAMES,
  EFFECT_NAMES,
  insertionTrack,
  type ClipKind,
} from './clip-factory';
import { ClipTransitions } from './ClipTransitions';
import { PrimitivePreviewIcon } from './PrimitivePreviewIcon';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './ComponentsTab.module.css';

const EFFECT_ICONS = {
  zoom: ZoomInAreaIcon,
  cursor: Cursor01Icon,
  annotation: CircleDashedIcon,
  focus: FocusIcon,
  privacy: BlurIcon,
  gain: VolumeHighIcon,
};

/** 组件在播放头直接落轨；特效只作用于选中片段，转场还需同轨相接或重叠的下一段。 */
export function ComponentsTab({ view, clip, tick, send }: ResourcePanelProps) {
  const timing = view.timeline.clips.find((c) => c.clipId === clip?.id);
  const sameTrack =
    timing &&
    view.timeline.clips
      .filter((c) => c.trackId === timing.trackId)
      .sort((a, b) => a.range.startTick - b.range.startTick);
  const next = timing && sameTrack?.[sameTrack.indexOf(timing) + 1];
  const adjacent =
    next && timing && next.range.startTick <= timing.range.endTick ? next : undefined;
  const nextLocked =
    adjacent &&
    view.work.tracks
      .find((t) => t.id === adjacent.trackId)
      ?.clips.find((c) => c.id === adjacent.clipId)?.locks.locked;
  const editable = view.status === 'base' && clip && !clip.locks.locked;
  return (
    <>
      <h3>视觉原语</h3>
      <div className={s.library}>
        {(Object.keys(CLIP_NAMES) as ClipKind[]).map((kind) => {
          const track = insertionTrack(kind, view.work.tracks);
          return (
            <Button
              key={kind}
              className={s.primitive}
              data-kind={kind}
              disabled={view.status !== 'base' || !track}
              title={track ? '插入到' + track.title : '缺少适用轨道'}
              onClick={() =>
                track && void send(command(addClip(kind, track.id, tick, crypto.randomUUID())))
              }
            >
              <span className={s.sample}>
                <PrimitivePreviewIcon kind={kind} />
              </span>
              <span className={s.label}>{CLIP_NAMES[kind]}</span>
            </Button>
          );
        })}
      </div>
      <h3>片段特效</h3>
      <div className={s.shortcuts}>
        {(Object.keys(EFFECT_NAMES) as (keyof typeof EFFECT_NAMES)[]).map((kind) => (
          <Button
            key={kind}
            size="xs"
            disabled={!editable}
            onClick={() => clip && void send(command(addEffect(kind, clip, crypto.randomUUID())))}
          >
            <Icon icon={EFFECT_ICONS[kind]} size={13} />
            {EFFECT_NAMES[kind]}
          </Button>
        ))}
      </div>
      {!clip && <p className={s.hint}>选中时间轴片段后可叠加特效</p>}
      {adjacent && timing && (
        <ClipTransitions
          from={timing}
          to={adjacent}
          disabled={!editable || Boolean(nextLocked)}
          send={send}
        />
      )}
    </>
  );
}
