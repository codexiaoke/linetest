import { CheckListIcon, CursorRectangleSelection01Icon } from '@hugeicons/core-free-icons';
import { Badge, Button, Icon } from '../../../shared/ui';
import s from '../PreviewMonitor.module.css';

/** 监看走带条右侧工具栏：框选提问、排版检查与多候选 A/B 对比开关。 */
export function PreviewToolsBar({
  boxing,
  inspect,
  issueCount,
  canCompare,
  comparing,
  onToggleBox,
  onToggleInspect,
  onToggleCompare,
}: {
  boxing: boolean;
  inspect: boolean;
  issueCount: number;
  canCompare: boolean;
  comparing: boolean;
  onToggleBox: () => void;
  onToggleInspect: () => void;
  onToggleCompare: () => void;
}) {
  return (
    <div className={s.tools}>
      <Button
        size="xs"
        aria-label="框选提问"
        title="框选提问"
        aria-pressed={boxing}
        onClick={onToggleBox}
      >
        <Icon icon={CursorRectangleSelection01Icon} size={13} />
        <span>框选提问</span>
      </Button>
      <Button
        size="xs"
        aria-label="排版检查"
        aria-description={issueCount ? issueCount + ' 个排版问题' : undefined}
        title="排版检查"
        aria-pressed={inspect}
        onClick={onToggleInspect}
      >
        <Icon icon={CheckListIcon} size={13} />
        <span>排版检查</span>
        {issueCount > 0 && <Badge tone="warning">{issueCount}</Badge>}
      </Button>
      {canCompare && (
        <Button
          size="xs"
          aria-label="A/B 对比"
          title="A/B 对比"
          aria-pressed={comparing}
          onClick={onToggleCompare}
        >
          A/B<span>对比</span>
        </Button>
      )}
    </div>
  );
}
