import { useState } from 'react';
import { ArrowRight01Icon } from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../shared/ui';
import type { Send } from '../../shared/model';
import { permissionResponse, type Permission } from './card-responses';
import { primitives as s } from '../../shared/styles';
import cards from './ChatCards.module.css';

function permissionTitle(kind: string) {
  switch (kind) {
    case 'execute':
      return '导演想在本机运行命令';
    case 'edit':
    case 'delete':
    case 'move':
      return '导演想改动文件';
    case 'fetch':
      return '导演想访问网络';
    default:
      return undefined;
  }
}

const options = new Map([
  ['allow_once', '允许这一次'],
  ['allow', '允许这一次'],
  ['allow_session', '本次对话都允许'],
  ['allow for this session', '本次对话都允许'],
  ['allow_always', '总是允许'],
  ['always allow', '总是允许'],
  ['reject_once', '拒绝'],
  ['reject', '拒绝'],
  ['cancel', '拒绝'],
  ['reject_always', '总是拒绝'],
  ['always reject', '总是拒绝'],
]);

// 快照只带选项 ID 和标签。仅翻译已知项，回传时保留原 ID，未知回答不推断授权结果。
function optionText(option: Permission['options'][number]) {
  return options.get(option.id.toLowerCase()) ?? options.get(option.label.trim().toLowerCase());
}

function answerText(item: Permission) {
  const response = item.response;
  if (response.status !== 'answered') return '已拒绝';
  const option = item.options.find((o) => o.id === response.optionId);
  if (!option) return response.optionId;
  const text = optionText(option);
  if (!text) return '已选择 ' + option.label;
  return text === '拒绝' || text === '总是拒绝' ? '已拒绝' : '已允许';
}

/** 宿主将工具标题或类型、命令与路径按行拼入描述，展开时保留全文供核对。 */
export function PermissionCardView({ item, send }: { item: Permission; send: Send }) {
  const [expanded, setExpanded] = useState(false);
  const [first, ...details] = item.description.split('\n');
  const kind = first?.trim().toLowerCase() ?? '';
  const title = permissionTitle(kind);
  const summary = title ? details[0] : first;
  return (
    <article className={s.card}>
      <h4>{title ?? '导演想使用一个本机工具'}</h4>
      <Button
        className={cards.permissionDetail}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <Icon icon={ArrowRight01Icon} size={12} />
        <span>{expanded ? item.description : summary || '查看详情'}</span>
      </Button>
      {item.response.status === 'pending' ? (
        <>
          <small>Linetest 的剪辑不需要本机命令，不确定时选拒绝。</small>
          <div className={s.row + ' ' + cards.permissionOptions}>
            {item.options.map((o) => (
              <Button key={o.id} onClick={() => void send(permissionResponse(item, o.id))}>
                {optionText(o) ?? o.label}
              </Button>
            ))}
            {!item.options.some((o) => optionText(o) === '拒绝') && (
              <Button onClick={() => void send(permissionResponse(item, null))}>拒绝</Button>
            )}
          </div>
        </>
      ) : (
        <small>{answerText(item)}</small>
      )}
    </article>
  );
}
