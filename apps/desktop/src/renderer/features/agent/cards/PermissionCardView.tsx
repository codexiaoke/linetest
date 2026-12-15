import { useState } from 'react';
import { Button } from '../../../shared/ui';
import type { Permission } from '../review/card-responses';
import { optionText, permissionDisplay } from '../review/permission-display';
import s from './PermissionCardView.module.css';

function answer(item: Permission) {
  const response = item.response;
  if (response.status !== 'answered') return { text: '已取消', tone: 'neutral' };
  const option = item.options.find((o) => o.id === response.optionId);
  switch (option && optionText(option)) {
    case '拒绝':
    case '总是拒绝':
      return { text: '已拒绝', tone: 'danger' };
    case '允许这一次':
      return { text: '已允许一次', tone: 'success' };
    case '本次对话都允许':
    case '总是允许':
      return { text: '已允许', tone: 'success' };
    default:
      return { text: '已选择 ' + (option?.label ?? response.optionId), tone: 'neutral' };
  }
}

/** 对话流只显示请求状态，实际权限操作集中在输入框上方。 */
export function PermissionCardView({
  item,
  focusPermission,
}: {
  item: Permission;
  focusPermission?: (() => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const { phrase, summary, description } = permissionDisplay(item);
  if (item.response.status === 'pending') {
    return (
      <Button className={s.row} data-tone="warning" onClick={focusPermission}>
        等你确认：{phrase}
      </Button>
    );
  }
  const { text, tone } = answer(item);
  return (
    <Button
      className={s.row}
      data-tone={tone}
      aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}
    >
      <span title={text}>{text}</span>
      <code>{expanded ? description : summary}</code>
    </Button>
  );
}
