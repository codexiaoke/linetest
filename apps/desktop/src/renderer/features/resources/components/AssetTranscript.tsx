import { useContext, useMemo, useState } from 'react';
import { Tick02Icon } from '@hugeicons/core-free-icons';
import {
  promptReferenceLabel,
  TICKS_PER_SECOND,
  type AssetRecord,
  type CleanTranscriptSegment,
} from '@linetest/contracts';
import { DirectorComposerContext, timecode, type WorkView } from '../../../shared/model';
import { Badge, Button, Icon } from '../../../shared/ui';
import {
  buildTalkingHeadCutPrompt,
  classifyTranscriptLines,
  summarizeTranscriptSelection,
  type TranscriptLine,
} from '../model/transcript-review';
import { transcriptUsage, type LineUsage } from '../model/transcript-usage';
import { ReferenceButton } from './ReferenceButton';
import s from './AssetAnalysis.module.css';

type Props = {
  asset: AssetRecord;
  lines: readonly TranscriptLine[];
  cleanSegments?: readonly CleanTranscriptSegment[] | undefined;
  work?: WorkView['work'];
};

const filters = ['全部', '拟保留', '拟剔除'] as const;
const usageBadges = {
  full: { tone: 'success', label: '完整' },
  partial: { tone: 'warning', label: '部分' },
  unused: { tone: 'default', label: '未用' },
} as const;
type Filter = (typeof filters)[number];

/** 搜索和详情共用素材时间和原句引用，只有详情可操作删留。 */
function TranscriptRow({
  asset,
  line,
  segmentIndex,
  review,
}: {
  asset: AssetRecord;
  line: TranscriptLine;
  segmentIndex: number;
  review?: {
    usage: LineUsage | undefined;
    kept: boolean;
    suggestedKeep: boolean;
    toggle: () => void;
  };
}) {
  const number = segmentIndex + 1;
  const badge = review?.usage && usageBadges[review.usage];
  return (
    <li data-cut={review && !review.kept}>
      <div className={s.lineMeta}>
        {review && (
          <Button
            size="xs"
            variant="subtle"
            aria-label={'拟保留第 ' + number + ' 句'}
            aria-pressed={review.kept}
            title={review.kept ? '拟剔除此句' : '拟保留此句'}
            onClick={review.toggle}
          >
            <span className={s.check}>{review.kept && <Icon icon={Tick02Icon} size={12} />}</span>
            {number}
          </Button>
        )}
        <time>{timecode(line.startTick)}</time>
        {review && !review.suggestedKeep && <Badge tone="warning">建议剔除</Badge>}
      </div>
      <div className={s.lineActions}>
        {badge && <Badge tone={badge.tone}>{badge.label}</Badge>}
        <ReferenceButton
          target={{ kind: 'transcript', assetId: asset.id, segmentIndex }}
          text={line.text}
          name={'台词 第 ' + number + ' 句'}
        />
      </div>
      <p>{line.text}</p>
    </li>
  );
}

/** 短到不足显示精度的删句也要与零节省区分。 */
function ReviewSummary({
  keptCount,
  totalCount,
  savedDurationTicks,
  suggestedCutCount,
}: ReturnType<typeof summarizeTranscriptSelection>) {
  const seconds = Number((savedDurationTicks / TICKS_PER_SECOND).toFixed(2));
  return (
    <div className={s.summary}>
      <strong>
        拟保留 {keptCount} / {totalCount} 句
      </strong>
      {savedDurationTicks > 0 && <span>预计精简 {seconds || '不到 0.01'} 秒</span>}
      {suggestedCutCount > 0 && <span>系统建议剔除 {suggestedCutCount} 句</span>}
    </div>
  );
}

function UsageSummary({ status, used, total, full, partial }: ReturnType<typeof transcriptUsage>) {
  if (status === 'absent') return <span>还没用到时间轴上</span>;
  if (status === 'visual') return <span>时间轴只用了画面，原声没有用到</span>;
  return (
    <>
      <strong>{`时间轴用了 ${used} / ${total} 句（完整 ${full}、部分 ${partial}）`}</strong>
      <small>勾选是交给导演的拟剪方案；完整、部分、未用是时间轴上的实际结果。</small>
    </>
  );
}

/** 快照变化只重算实际用量。拟剪选择跟随本次展开的原句，重新转写后不沿用。 */
function TranscriptReview({
  asset,
  lines,
  cleanSegments,
  work,
}: Props & { work: WorkView['work'] }) {
  const usage = useMemo(() => transcriptUsage(work, asset.id, lines), [work, asset.id, lines]);
  const composer = useContext(DirectorComposerContext);
  const { items, hasCleanSuggestions } = useMemo(
    () => classifyTranscriptLines(lines, cleanSegments),
    [lines, cleanSegments],
  );
  const [filter, setFilter] = useState<Filter>('全部');
  const [selection, setSelection] = useState<{
    lines: Props['lines'];
    keepSet: Set<number>;
    filled: boolean;
  }>();
  const current = selection?.lines === lines ? selection : undefined;
  const suggested = new Set(
    items.filter((item) => item.suggestedKeep).map((item) => item.segmentIndex),
  );
  const keepSet = current?.keepSet ?? suggested;
  const summary = summarizeTranscriptSelection(items, keepSet);
  const { keptCount, suggestedCutCount } = summary;
  const visible = items.filter(
    (item) => filter === '全部' || keepSet.has(item.segmentIndex) === (filter === '拟保留'),
  );

  function select(keepSet: Set<number>) {
    setSelection({ lines, keepSet, filled: false });
  }

  function toggle(index: number) {
    const next = new Set(keepSet);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    select(next);
  }

  function fillDraft() {
    if (!composer) return;
    const target = { kind: 'asset' as const, assetId: asset.id };
    const name = promptReferenceLabel(
      target,
      asset.location.path.split(/[\\/]/).at(-1) || asset.id,
    );
    const prompt = buildTalkingHeadCutPrompt(
      name,
      items,
      keepSet,
      asset.kind === 'audio' ? 'audio' : 'video',
    );
    if (!prompt) return;
    composer.addReference({ ...target, label: name });
    composer.suggest(prompt);
    setSelection({ lines, keepSet, filled: true });
  }

  return (
    <>
      <div className={s.review}>
        <ReviewSummary {...summary} />
        <UsageSummary {...usage} />
        <div className={s.actions} role="group" aria-label="筛选转写句">
          {filters.map((name) => (
            <Button
              key={name}
              size="xs"
              aria-pressed={filter === name}
              onClick={() => setFilter(name)}
            >
              {name}
            </Button>
          ))}
        </div>
        <div className={s.actions}>
          {hasCleanSuggestions && suggestedCutCount > 0 && (
            <Button size="xs" variant="subtle" onClick={() => select(suggested)}>
              按建议
            </Button>
          )}
          <Button
            size="xs"
            variant="subtle"
            onClick={() => select(new Set(items.map((item) => item.segmentIndex)))}
          >
            全选
          </Button>
          <Button
            size="xs"
            variant="primary"
            disabled={!composer || keptCount === 0}
            onClick={fillDraft}
          >
            交给导演精剪
          </Button>
        </div>
        {keptCount === 0 && <span role="status">至少保留 1 句</span>}
        {current?.filled && <span role="status">已填入导演输入框</span>}
      </div>
      {!visible.length && <p>{filter === '拟保留' ? '没有拟保留的句子' : '没有拟剔除的句子'}</p>}
      <ul className={s.lines}>
        {visible.map((item) => (
          <TranscriptRow
            key={item.segmentIndex}
            asset={asset}
            line={item}
            segmentIndex={item.segmentIndex}
            review={{
              usage: usage.status === 'audible' ? usage.states[item.segmentIndex] : undefined,
              kept: keepSet.has(item.segmentIndex),
              suggestedKeep: item.suggestedKeep,
              toggle: () => toggle(item.segmentIndex),
            }}
          />
        ))}
      </ul>
    </>
  );
}

/** 搜索结果保留原始句号，空转写不展示审片工具。 */
export function TranscriptLines(props: Props) {
  const { asset, lines, work } = props;
  if (work && lines.length) return <TranscriptReview key={asset.id} {...props} work={work} />;
  return (
    <ul className={s.lines}>
      {lines.map((line, index) => (
        <TranscriptRow
          key={line.segmentIndex ?? index}
          asset={asset}
          line={line}
          segmentIndex={line.segmentIndex ?? index}
        />
      ))}
    </ul>
  );
}
