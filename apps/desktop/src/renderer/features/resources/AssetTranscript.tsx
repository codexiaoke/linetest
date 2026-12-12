import {
  createMediaClip,
  mediaTrackKind,
  type AssetRecord,
  type AssetUnderstandingDetail,
} from '@linetest/contracts';
import { insertClipNonOverlapping, timecode, trackRanges } from '../../shared/model';
import { Button } from '../../shared/ui';
import type { ResourcePanelProps } from './ResourcePanel';
import { ReferenceButton } from './ReferenceButton';
import s from './AssetAnalysis.module.css';

type TranscriptLine = Extract<
  AssetUnderstandingDetail['transcript'],
  { status: 'done' }
>['segments'][number];
export type AssetEditProps = Pick<ResourcePanelProps, 'view' | 'tick' | 'send'> & {
  asset: AssetRecord;
};

/** 搜索和详情使用相同的素材本地时间；直接编辑只能在正式时间轴提交。 */
export function TranscriptLines({
  asset,
  view,
  tick,
  send,
  lines,
}: AssetEditProps & { lines: (TranscriptLine & { segmentIndex?: number })[] }) {
  const kind = mediaTrackKind(asset.kind);
  const track = view.work.tracks.find((item) => item.kind === kind);
  function insert(line: TranscriptLine) {
    if (view.status !== 'base' || !kind) return;
    const durationTicks = Math.max(1, line.endTick - line.startTick);
    // 按句入轨只向后找空位，避免普通插入的最近空位落在播放头之前。
    let startTick = tick;
    for (const range of track ? trackRanges(view, track.id) : []) {
      if (startTick + durationTicks <= range.startTick) break;
      startTick = Math.max(startTick, range.endTick);
    }
    void insertClipNonOverlapping(
      view,
      send,
      kind,
      startTick,
      durationTicks,
      (start) => {
        const clip = createMediaClip(
          asset,
          line.text,
          start,
          crypto.randomUUID(),
          crypto.randomUUID(),
        );
        clip.range.endTick = start + durationTicks;
        for (const take of clip.takes) {
          if (take.payload.kind === 'media')
            take.payload.sourceRange = {
              startTick: line.startTick,
              endTick: line.startTick + durationTicks,
            };
        }
        return clip;
      },
      track?.id,
    );
  }
  return (
    <ul className={s.lines}>
      {lines.map((line, index) => (
        <li key={line.startTick}>
          <time>{timecode(line.startTick)}</time>
          <ReferenceButton
            target={{
              kind: 'transcript',
              assetId: asset.id,
              segmentIndex: line.segmentIndex ?? index,
            }}
            text={line.text}
            name={'台词 第 ' + ((line.segmentIndex ?? index) + 1) + ' 句'}
          />
          <Button
            size="xs"
            variant="subtle"
            disabled={view.status !== 'base' || !kind}
            onClick={() => insert(line)}
          >
            插入到时间轴
          </Button>
          <p>{line.text}</p>
        </li>
      ))}
    </ul>
  );
}
