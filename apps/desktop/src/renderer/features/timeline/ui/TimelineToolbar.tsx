import { LockIcon, MagnetIcon, SquareUnlock02Icon, TimelineIcon } from '@hugeicons/core-free-icons';
import { activeTake, command, type ClipView, type Send } from '../../../shared/model';
import { Badge, Button, Icon, Select, Slider } from '../../../shared/ui';
import { MAX_ZOOM, MIN_ZOOM } from '../model/timeline-types';
import { detachAnchor } from '../timeline-snap';
import { ClipMetaPopover } from './ClipMetaPopover';
import s from './TimelineToolbar.module.css';

export interface TimelineToolbarProps {
  expanded: boolean;
  onToggleExpand?: (() => void) | undefined;
  isMulti: boolean;
  selectedCount: number;
  unlockedSelectedCount: number;
  allSelectedLocked: boolean;
  clip: ClipView | undefined;
  baseEditable: boolean;
  clipEditable: boolean;
  canSplitClip: boolean;
  overlapCount: number;
  snapEnabled: boolean;
  zoom: number;
  send: Send;
  onOpenClipSource?: ((clip: ClipView) => void) | undefined;
  setSnapEnabled: (value: boolean) => void;
  setZoom: (value: number) => void;
  toggleLock: (clip: ClipView) => void;
  toggleSelectedLocks: () => void;
  handleCopy: () => void;
  handleDuplicate: () => Promise<void>;
  handleDeleteSelected: () => Promise<void>;
  handleSplitSelected: () => void;
  handleResolveOverlaps: () => Promise<void>;
  deselect: () => void;
}

function MultiSelectionActions(p: TimelineToolbarProps) {
  return (
    <div className={s.actions} role="group" aria-label="多选片段操作">
      <Badge tone="accent">已选 {p.selectedCount} 项</Badge>
      <Button size="xs" onClick={p.handleCopy}>
        复制
      </Button>
      <Button size="xs" disabled={!p.baseEditable} onClick={() => void p.handleDuplicate()}>
        副本
      </Button>
      <Button size="xs" disabled={!p.baseEditable} onClick={p.toggleSelectedLocks}>
        {p.allSelectedLocked ? '取消定稿' : '定稿'}（
        {p.allSelectedLocked ? p.selectedCount : p.unlockedSelectedCount}）
      </Button>
      <Button
        size="xs"
        variant="danger"
        disabled={!p.baseEditable || p.unlockedSelectedCount === 0}
        onClick={() => void p.handleDeleteSelected()}
      >
        删除 ({p.unlockedSelectedCount})
      </Button>
      <Button size="xs" onClick={p.deselect}>
        取消选择
      </Button>
    </div>
  );
}

function SingleClipActions(p: TimelineToolbarProps & { clip: ClipView }) {
  const { clip, baseEditable, clipEditable, canSplitClip, send } = p;
  return (
    <div className={s.actions} role="group" aria-label="片段操作">
      {clip.takes.length > 1 && (
        <div
          className={s.versionControl}
          title={`切换当前片段的候选版本（共 ${clip.takes.length} 版）`}
        >
          <span className={s.versionLabel}>版本</span>
          <Select
            aria-label="采用候选"
            value={clip.activeTakeId}
            disabled={!baseEditable || clip.locks.locked}
            options={clip.takes.map((t, index) => ({
              value: t.id,
              label: `v${index + 1} · ${t.label}`,
            }))}
            onChange={(takeId) =>
              void send(command({ type: 'switch_take', clipId: clip.id, takeId }))
            }
          />
        </div>
      )}
      <Button
        size="xs"
        variant={clip.locks.locked ? 'subtle' : 'ghost'}
        aria-label={clip.locks.locked ? '取消定稿' : '这段满意，定稿'}
        aria-pressed={clip.locks.locked}
        disabled={!baseEditable}
        onClick={() => p.toggleLock(clip)}
      >
        <Icon icon={clip.locks.locked ? LockIcon : SquareUnlock02Icon} size={12} />
        {clip.locks.locked ? '已定稿' : '这段满意，定稿'}
      </Button>
      <ClipMetaPopover key={clip.id} clip={clip} send={send} editable={baseEditable} />
      <Button
        size="xs"
        disabled={!canSplitClip}
        title="在当前播放头切分 (⌘B)"
        onClick={p.handleSplitSelected}
      >
        切分
      </Button>
      <Button
        size="xs"
        disabled={!baseEditable}
        title="创建副本 (⌘D)"
        onClick={() => void p.handleDuplicate()}
      >
        副本
      </Button>
      {clip.anchor && (
        <Button
          size="xs"
          disabled={!clipEditable}
          title="解除片段的词/提示点挂靠"
          onClick={() => void send(detachAnchor(clip.id))}
        >
          解除挂靠
        </Button>
      )}
      {activeTake(clip)?.payload.kind === 'custom_scene' && p.onOpenClipSource && (
        <Button size="xs" onClick={() => p.onOpenClipSource?.(clip)}>
          查看源码
        </Button>
      )}
      <Button
        size="xs"
        disabled={!clipEditable}
        title="删除片段 (⌫)"
        onClick={() => void send(command({ type: 'remove_clip', clipId: clip.id }))}
      >
        删除
      </Button>
    </div>
  );
}

/** 时间轴顶栏：显示模式标题、选中片段操作（单选/多选）、重叠整理、吸附、缩放与分镜条切换。 */
export function TimelineToolbar(props: TimelineToolbarProps) {
  const { expanded, onToggleExpand, isMulti, clip, baseEditable, overlapCount } = props;
  return (
    <header className={s.header}>
      <h2 className={s.title} title={expanded ? '多轨时间轴' : '分镜条'} aria-label="时间轴">
        <Icon icon={TimelineIcon} />
        <span>{expanded ? '时间轴' : '分镜条'}</span>
      </h2>
      {isMulti ? (
        <MultiSelectionActions {...props} />
      ) : (
        clip && <SingleClipActions {...props} clip={clip} />
      )}
      <div className={s.zoom}>
        {expanded && overlapCount > 0 && baseEditable && (
          <Button
            size="xs"
            variant="subtle"
            title="将同轨重叠的片段自动错开或分流至新轨道"
            onClick={() => void props.handleResolveOverlaps()}
          >
            整理重叠 ({overlapCount})
          </Button>
        )}
        {expanded && (
          <>
            <Button
              size="xs"
              aria-pressed={props.snapEnabled}
              title="吸附到片段边缘和词节点"
              onClick={() => props.setSnapEnabled(!props.snapEnabled)}
            >
              <Icon icon={MagnetIcon} size={13} />
              吸附
            </Button>
            <span>缩放</span>
            <Slider
              aria-label="时间轴缩放"
              min={MIN_ZOOM}
              max={MAX_ZOOM}
              step={0.25}
              value={props.zoom}
              onChange={props.setZoom}
            />
          </>
        )}
        {onToggleExpand && (
          <Button
            size="xs"
            variant={expanded ? 'subtle' : 'ghost'}
            aria-expanded={expanded}
            onClick={onToggleExpand}
          >
            {expanded ? '收起为分镜条' : '展开多轨'}
          </Button>
        )}
      </div>
    </header>
  );
}
