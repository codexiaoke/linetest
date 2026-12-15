import { useLayoutEffect, useRef, useState, type Ref } from 'react';
import { AlertCircleIcon, ArrowRight01Icon } from '@hugeicons/core-free-icons';
import type { Send } from '../../../shared/model';
import { Button, Icon } from '../../../shared/ui';
import { permissionResponse, type Permission } from '../review/card-responses';
import { optionText, permissionDisplay } from '../review/permission-display';
import s from './PermissionDock.module.css';

const WHY = '导演自带的工具要在你电脑上执行操作，Linetest 不会替你决定，由你来允许或拒绝。';

/** 摘要宽度随面板变化。只在收起时测量，避免换行后误判为不再截断。 */
function Command({ command }: { command: string }) {
  const code = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = code.current;
    if (!el || expanded) return;
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [command, expanded]);
  return (
    <Button
      className={s.command}
      disabled={!clipped}
      title={clipped ? (expanded ? '收起命令' : '展开命令') : undefined}
      aria-expanded={clipped ? expanded : undefined}
      onClick={() => setExpanded(!expanded)}
    >
      <code ref={code}>{command}</code>
      {clipped && <Icon icon={ArrowRight01Icon} size={12} />}
    </Button>
  );
}

/** 只操作最早的待确认请求。没有单次授权选项时，不能用长期授权替代。 */
export function PermissionDock({
  item,
  remaining,
  send,
  primaryRef,
}: {
  item: Permission;
  remaining: number;
  send: Send;
  primaryRef?: Ref<HTMLButtonElement>;
}) {
  const [explain, setExplain] = useState(false);
  const { title, heading, command, cwd, paths, warning } = permissionDisplay(item);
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
        <Button size="xs" aria-expanded={explain} onClick={() => setExplain(!explain)}>
          为什么问我
        </Button>
      </div>
      {explain && <small>{WHY}</small>}
      <div className={s.details}>
        {heading && <div>{heading}</div>}
        {command && <Command command={command} />}
        {warning && <strong>{warning}</strong>}
        {cwd && <div>{cwd}</div>}
        {paths.map((path) => (
          <div key={path}>{path}</div>
        ))}
      </div>
      <div className={s.actions}>
        <Button
          ref={warning ? primaryRef : undefined}
          variant={warning ? 'primary' : 'subtle'}
          onClick={() => void send(permissionResponse(item, reject?.id ?? null))}
        >
          拒绝
        </Button>
        <Button
          ref={warning ? undefined : primaryRef}
          variant={warning ? 'subtle' : 'primary'}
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
              {option.id === 'cancel' && reject?.id === 'decline'
                ? '拒绝并结束本轮'
                : (optionText(option) ?? option.label)}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
