import type { Permission } from './card-responses';

function action(kind: string) {
  switch (kind) {
    case 'execute':
      return { title: '导演想在你的电脑上运行：', phrase: '运行命令' };
    case 'edit':
    case 'delete':
    case 'move':
      return { title: '要改动文件', phrase: '改动文件' };
    case 'fetch':
      return { title: '要访问网络', phrase: '访问网络' };
  }
}

function isGenericLabel(text: string): boolean {
  return /^(?:execute|run command|请求权限)$/i.test(text.trim());
}

function resolveWarning(missing: boolean, pending: boolean): string | undefined {
  if (!missing) return undefined;
  // 只在待决定时给建议；已处理的卡不再提示“建议拒绝”。
  return pending ? '导演没有说明要运行什么，建议拒绝。' : '未说明内容的命令';
}

function resolveCommand(item: Permission, first: string, rest: readonly string[]): string {
  if (item.details) return item.details.command ?? '';
  const head = first.trim().toLowerCase();
  return action(head) || isGenericLabel(first) ? rest.join('\n') : item.description;
}

function firstSummaryLine(candidates: readonly (string | undefined)[]): string {
  const chosen = candidates.find(Boolean) ?? '请求权限';
  return chosen.split('\n')[0] ?? '请求权限';
}

function resolveHeading(label: string | undefined, rawCommand: string): string | undefined {
  if (!label || label === rawCommand || isGenericLabel(label)) return undefined;
  return label;
}

/** 老卡只有多行说明。新卡必须有明确的命令字段，标题和文件名不能当作命令。 */
export function permissionDisplay(item: Permission) {
  const [first = '', ...rest] = item.description.split('\n');
  const kind = item.toolKind ?? first.trim().toLowerCase();
  const { details } = item;
  const rawCommand = resolveCommand(item, first, rest);
  const missing = kind === 'execute' && (!rawCommand || isGenericLabel(rawCommand));
  const command = missing ? undefined : rawCommand;
  const heading = resolveHeading(details?.title, rawCommand);
  const warning = resolveWarning(missing, item.response.status === 'pending');
  const paths = details?.paths.map((path) => '涉及文件：' + path) ?? [];
  const cwd = details?.cwd && '在：' + details.cwd;
  const lines = [heading, command, warning, cwd, ...paths].filter(Boolean);
  return {
    ...(action(kind) ?? { title: '要使用一个本机工具', phrase: '使用本机工具' }),
    heading,
    command,
    warning,
    paths,
    cwd,
    summary: firstSummaryLine([warning, command, heading, cwd, paths[0]]),
    description: details || missing ? lines.join('\n') : item.description,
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
  ['decline', '拒绝'],
  ['reject', '拒绝'],
  ['cancel', '拒绝'],
  ['reject_always', '总是拒绝'],
  ['always reject', '总是拒绝'],
]);

// 快照只带选项 ID 和标签。仅翻译已知项，回传时保留原 ID，未知回答不推断授权结果。
export function optionText(option: Permission['options'][number]) {
  return options.get(option.id.toLowerCase()) ?? options.get(option.label.trim().toLowerCase());
}
