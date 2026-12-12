import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { Permission } from '../card-responses';
import { PermissionCardView } from '../PermissionCardView';
import * as ui from '../../../shared/ui';

vi.mock('react', { spy: true });
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(React.useState).mockReset();
});

const item: Permission = {
  kind: 'permission',
  requestId: 'permission',
  description: 'execute\n查看视频\nassets/sample.png',
  options: [{ id: 'cancel', label: 'Cancel' }],
  response: { status: 'pending' },
};
const render = (patch: Partial<Permission>) =>
  renderToStaticMarkup(<PermissionCardView item={{ ...item, ...patch }} send={vi.fn()} />);

it.each([
  ['execute', '导演想在本机运行命令'],
  ['edit', '导演想改动文件'],
  ['delete', '导演想改动文件'],
  ['move', '导演想改动文件'],
  ['fetch', '导演想访问网络'],
  ['读取文件', '导演想使用一个本机工具'],
])('工具描述 %s 使用中文标题，保留操作说明', (kind, title) => {
  const html = render({ description: kind + '\n查看视频' });
  expect(html).toContain(title);
  expect(html).toContain(kind === '读取文件' ? kind : '查看视频');
  expect(html).toContain('Linetest 的剪辑不需要本机命令，不确定时选拒绝。');
});

it.each([
  ['allow_once', 'Allow', '允许这一次', '已允许'],
  ['allow_session', 'Allow for this session', '本次对话都允许', '已允许'],
  ['allow_always', 'Always allow', '总是允许', '已允许'],
  ['reject_once', 'Reject', '拒绝', '已拒绝'],
  ['reject_always', 'Always reject', '总是拒绝', '已拒绝'],
  ['cancel', 'Cancel', '拒绝', '已拒绝'],
])('按 %s 或厂商标签翻译并显示回答结果', (id, label, text, result) => {
  for (const option of [
    { id, label: '自定义' },
    { id: 'vendor', label },
  ]) {
    const options = [option];
    expect(render({ options })).toContain('>' + text + '<');
    expect(render({ options, response: { status: 'answered', optionId: option.id } })).toContain(
      result,
    );
  }
});

it('未知回答显示原选项，取消显示已拒绝，展开可查看完整描述', () => {
  const options = [{ id: 'custom', label: 'Ask later' }];
  expect(render({ options })).toContain('Ask later');
  expect(render({ options, response: { status: 'answered', optionId: 'custom' } })).toContain(
    '已选择 Ask later',
  );
  expect(render({ response: { status: 'cancelled' } })).toContain('已拒绝');
  expect(render({})).not.toContain('assets/sample.png');
  vi.mocked(React.useState).mockImplementationOnce(() => [true, vi.fn()]);
  expect(render({})).toContain(item.description);
});

it('只有一个拒绝按钮，回传原来的 cancel 选项', () => {
  const buttons = vi.spyOn(ui, 'Button');
  const send = vi.fn();
  renderToStaticMarkup(<PermissionCardView item={item} send={send} />);
  const reject = buttons.mock.calls.filter(([p]) => p.children === '拒绝');
  expect(reject).toHaveLength(1);
  Reflect.apply(reject[0]?.[0].onClick ?? vi.fn(), undefined, []);
  expect(send).toHaveBeenCalledWith({
    type: 'permission_response',
    requestId: item.requestId,
    optionId: 'cancel',
  });
});
