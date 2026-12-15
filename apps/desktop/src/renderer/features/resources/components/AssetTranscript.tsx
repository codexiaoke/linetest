import type { AssetRecord, AssetUnderstandingDetail } from '@linetest/contracts';
import { timecode } from '../../../shared/model';
import { ReferenceButton } from './ReferenceButton';
import s from './AssetAnalysis.module.css';

type TranscriptLine = Extract<
  AssetUnderstandingDetail['transcript'],
  { status: 'done' }
>['segments'][number];

/** 搜索和详情使用相同的素材本地时间及原始句序号。 */
export function TranscriptLines({
  asset,
  lines,
}: {
  asset: AssetRecord;
  lines: (TranscriptLine & { segmentIndex?: number })[];
}) {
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
          <p>{line.text}</p>
        </li>
      ))}
    </ul>
  );
}
