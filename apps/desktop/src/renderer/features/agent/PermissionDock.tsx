import { useLayoutEffect, useRef, useState, type Ref } from 'react';
import { AlertCircleIcon, ArrowRight01Icon } from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../shared/ui';
import type { Send } from '../../shared/model';
import { permissionResponse, type Permission } from './card-responses';
import { optionText, permissionDisplay } from './permission-display';
import s from './PermissionDock.module.css';

const WHY = 'Linetest 的剪辑用不到本机命令，拿不准就拒绝。';

/** 摘要宽度随面板变化。只在收起时测量，避免换行后误判为不再截断。 */
function Command({ summary, description }: { summary: string; description: string }) {
  const code = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  const multiline = description.includes('\n');
  useLayoutEffect(() => {
    const el = code.current;
    if (!el || expanded || multiline) return;
    const measure = () => setClipped(el.scrollWidth > el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [summary, expanded, multiline]);
  const expandable = multiline || clipped;
  return (
    <Button
      className={s.command}
      disabled={!expandable}
      aria-expanded={expandable ? expanded : undefined}
      onClick={() => setExpanded(!expanded)}
    >
      <code ref={code}>{expanded ? description : summary}</code>
      {expandable && <Icon icon={ArrowRight01Icon} size={12} />}
    </Button>
  );
}

/** 只操作最早的待确认请求。没有单次授权选项时，不能用长期授权替代。 */
export function PermissionDock({
  item,
  remaining,
  send,
  allowRef,
}: {
  item: Permission;
  remaining: number;
  send: Send;
  allowRef?: Ref<HTMLButtonElement>;
}) {
  const { title, summary } = permissionDisplay(item);
  const allow = item.options.find((option) => optionText(option) === '允许这一次');
  const reject = item.options.find((option) => optionText(option) === '拒绝');
  const secondary = item.options.filter((option) => option !== allow && option !== reject);
  return (
    <div className={s.dock} role="region" aria-label="等你确认">
      <div className={s.header}>
        <strong>
          <Icon icon={AlertCircleIcon} size={13} />
          {title}
        </strong>
        {remaining > 0 && <span>还有 {remaining} 个</span>}
        <span role="note" title={WHY} aria-label={WHY}>
          为什么问我
        </span>
      </div>
      <Command summary={summary} description={item.description} />
      <div className={s.actions}>
        <Button
          variant="subtle"
          onClick={() => void send(permissionResponse(item, reject?.id ?? null))}
        >
          拒绝
        </Button>
        <Button
          ref={allowRef}
          variant="primary"
          disabled={!allow}
          onClick={() => allow && void send(permissionResponse(item, allow.id))}
        >
          允许这一次
        </Button>
      </div>
      {secondary.length > 0 && (
        <div className={s.secondary}>
          {secondary.map((option) => (
            <Button
              key={option.id}
              size="xs"
              onClick={() => void send(permissionResponse(item, option.id))}
            >
              {optionText(option) ?? option.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
