import type { Permission } from './card-responses';

function action(kind: string) {
  switch (kind) {
    case 'execute':
      return { title: '要在本机运行命令', phrase: '运行命令' };
    case 'edit':
    case 'delete':
    case 'move':
      return { title: '要改动文件', phrase: '改动文件' };
    case 'fetch':
      return { title: '要访问网络', phrase: '访问网络' };
  }
}

/** 旧卡可能把类型写在首行。摘要跳过类型行，展开始终显示宿主原文。 */
export function permissionDisplay(item: Permission) {
  const [first = '', second] = item.description.split('\n', 2);
  const head = first.trim().toLowerCase();
  const kind = item.toolKind ?? head;
  const skipTitle =
    action(head) || (kind === 'execute' && (head === 'run command' || head === '请求权限'));
  return {
    ...(action(kind) ?? { title: '要使用一个本机工具', phrase: '使用本机工具' }),
    summary: skipTitle && second ? second : first,
  };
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
export function optionText(option: Permission['options'][number]) {
  return options.get(option.id.toLowerCase()) ?? options.get(option.label.trim().toLowerCase());
}
