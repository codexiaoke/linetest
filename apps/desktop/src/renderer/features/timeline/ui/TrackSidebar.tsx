import { Cancel01Icon, PlusSignIcon } from '@hugeicons/core-free-icons';
import { participatesInMix, type TrackKind } from '@linetest/contracts';
import { TRACK_KIND_TITLES, type Audition, type Send, type TrackView } from '../../../shared/model';
import { Button, DropdownMenu, Icon } from '../../../shared/ui';
import { ADD_TRACK_KINDS } from '../model/timeline-types';
import { TrackAudioControls } from './TrackAudioControls';
import s from './TrackSidebar.module.css';

export interface TrackSidebarProps {
  displayTracks: readonly TrackView[];
  trackOrdinal: ReadonlyMap<string, number>;
  kindTotals: ReadonlyMap<TrackKind, number>;
  mainTrackCount: number;
  baseEditable: boolean;
  audition: Audition;
  toggleAudition: (id: string, field: 'muted' | 'solo') => void;
  send: Send;
  onAddTrack: (kind: TrackKind) => void;
  onRemoveTrack: (trackId: string) => void;
}

/** 左侧固定轨道标签栏：新增轨道入口、轨道序号、混音试听/增益控件与空轨道删除按钮。 */
export function TrackSidebar({
  displayTracks,
  trackOrdinal,
  kindTotals,
  mainTrackCount,
  baseEditable,
  audition,
  toggleAudition,
  send,
  onAddTrack,
  onRemoveTrack,
}: TrackSidebarProps) {
  return (
    <div className={s.labels}>
      <div className={s.labelHead}>
        <small>轨道</small>
        {baseEditable && (
          <DropdownMenu
            label="新增轨道"
            icon={PlusSignIcon}
            items={ADD_TRACK_KINDS.map((kind) => ({
              label: '新增' + TRACK_KIND_TITLES[kind] + '轨',
              icon: PlusSignIcon,
              run: () => onAddTrack(kind),
            }))}
          />
        )}
      </div>
      <div className={s.topDropSpacer} aria-hidden="true" />
      {displayTracks.map((track) => {
        const idx = trackOrdinal.get(track.id) ?? 1;
        const showIndex = (kindTotals.get(track.kind) ?? 1) > 1;
        const canRemove =
          baseEditable && track.clips.length === 0 && (track.kind !== 'main' || mainTrackCount > 1);
        const showAudio = participatesInMix(track);
        return (
          <div className={s.trackHeader} key={track.id} data-kind={track.kind}>
            <strong title={track.title}>
              {TRACK_KIND_TITLES[track.kind]}
              {showIndex ? ' ' + idx : ''}
            </strong>
            {(showAudio || canRemove) && (
              <div className={s.trackActions}>
                {showAudio && (
                  <TrackAudioControls
                    track={track}
                    audition={audition}
                    toggleAudition={toggleAudition}
                    editable={baseEditable}
                    send={send}
                  />
                )}
                {canRemove && (
                  <Button
                    iconOnly
                    className={s.removeTrackBtn}
                    aria-label={'删除空轨道：' + track.title}
                    title="删除空轨道"
                    onClick={() => onRemoveTrack(track.id)}
                  >
                    <Icon icon={Cancel01Icon} size={11} />
                  </Button>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
