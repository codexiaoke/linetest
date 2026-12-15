import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { Permission } from '../review/card-responses';
import { PermissionCardView } from '../cards/PermissionCardView';
import { PermissionDock } from '../cards/PermissionDock';
import * as ui from '../../../shared/ui';
import type { Send } from '../../../shared/model';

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
  renderToStaticMarkup(<PermissionCardView item={{ ...item, ...patch }} />);

function dock(patch: Partial<Permission>) {
  const send = vi.fn<Send>().mockResolvedValue(true);
  const buttons = vi.spyOn(ui, 'Button');
  const html = renderToStaticMarkup(
    <PermissionDock item={{ ...item, ...patch }} remaining={0} send={send} />,
  );
  const actions = buttons.mock.calls.map(([props]) => props);
  buttons.mockRestore();
  return {
    html,
    send,
    click(label: string) {
      const button = actions.find((props) => props.children === label);
      if (!button?.onClick || button.disabled) throw Error('缺少按钮 ' + label);
      Reflect.apply(button.onClick, undefined, []);
    },
  };
}

it.each([
  ['execute', '导演想在你的电脑上运行：', '运行命令'],
  ['edit', '要改动文件', '改动文件'],
  ['delete', '要改动文件', '改动文件'],
  ['move', '要改动文件', '改动文件'],
  ['fetch', '要访问网络', '访问网络'],
  ['read', '要使用一个本机工具', '使用本机工具'],
])('工具类型 %s 优先于描述，待答行只显示短语', (toolKind, title, phrase) => {
  const { html } = dock({ toolKind });
  expect(html).toContain(title);
  expect(html).toContain('查看视频');
  expect(html).toContain('>为什么问我<');
  const row = render({ toolKind });
  expect(row).toContain('等你确认：' + phrase);
  expect(row).not.toMatch(/查看视频|为什么问我|<article/);
});

it('旧卡从首行推断类型，单行未截断的命令不显示展开箭头', () => {
  expect(dock({}).html).toContain('导演想在你的电脑上运行：');
  expect(dock({}).html).toContain('aria-expanded="false"');
  const { html } = dock({ toolKind: 'execute', description: 'echo ok' });
  expect(html).toContain('>echo ok</code>');
  expect(html).not.toContain('展开命令');
  expect(html.match(/<svg/g)).toHaveLength(1);
});

it.each([
  ['allow_once', 'Allow', '允许这一次', '已允许一次', 'success'],
  ['allow_session', 'Allow for this session', '本次对话都允许', '已允许', 'success'],
  ['allow_always', 'Always allow', '总是允许', '已允许', 'success'],
  ['reject_once', 'Reject', '拒绝', '已拒绝', 'danger'],
  ['reject_always', 'Always reject', '总是拒绝', '已拒绝', 'danger'],
  ['cancel', 'Cancel', '拒绝', '已拒绝', 'danger'],
  ['custom', 'Ask later', 'Ask later', '已选择 Ask later', 'neutral'],
])('按 %s 或厂商标签翻译并显示旧卡回答', (id, label, text, result, tone) => {
  for (const option of [
    { id, label: id === 'custom' ? label : '自定义' },
    { id: 'vendor', label },
  ]) {
    const options = [option];
    expect(dock({ options }).html).toContain('>' + text + '<');
    const row = render({ options, response: { status: 'answered', optionId: option.id } });
    expect(row).toContain('>' + result + '<');
    expect(row).toContain('data-tone="' + tone + '"');
    expect(row).toContain('<code>查看视频</code>');
    expect(row).not.toMatch(/<article|<h4|assets\/sample/);
  }
});

it('取消用中性点，点击单行记录可以展开和收起原文', () => {
  const buttons = vi.spyOn(ui, 'Button');
  for (const expanded of [false, true]) {
    const setExpanded = vi.fn();
    vi.mocked(React.useState).mockImplementationOnce(() => [expanded, setExpanded]);
    const html = render({ response: { status: 'cancelled' } });
    expect(html).toContain('已取消');
    expect(html).toContain('data-tone="neutral"');
    expect(html.includes(item.description)).toBe(expanded);
    const click = buttons.mock.lastCall?.[0].onClick;
    if (!click) throw Error();
    Reflect.apply(click, undefined, []);
    expect(setExpanded).toHaveBeenCalledWith(!expanded);
  }
});

it('拒绝在左，单次允许在右，首个匹配项和次要选项均回传原 ID', () => {
  const { html, send, click } = dock({
    options: [
      { id: 'allow_session', label: 'Allow for this session' },
      { id: 'vendor', label: 'Allow' },
      { id: 'cancel', label: 'Cancel' },
      { id: 'reject_once', label: 'Reject' },
      { id: 'allow_once', label: 'Allow' },
    ],
  });
  expect(html).toMatch(
    /data-variant="subtle"[^>]*>拒绝<.*data-variant="primary"[^>]*>允许这一次<.*>本次对话都允许</,
  );
  click('允许这一次');
  click('拒绝');
  click('本次对话都允许');
  expect(send.mock.calls).toEqual(
    ['vendor', 'cancel', 'allow_session'].map((optionId) => [
      { type: 'permission_response', requestId: item.requestId, optionId },
    ]),
  );
});

it('没有拒绝项时发 null，不能把总是允许当作单次授权', () => {
  const { html, send, click } = dock({ options: [{ id: 'allow_always', label: 'Always allow' }] });
  expect(html).toMatch(/<button[^>]*disabled[^>]*>允许这一次</);
  click('拒绝');
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'permission_response',
    requestId: item.requestId,
    optionId: null,
  });
});

it('Codex 两种拒绝意图分别回传原始选项，缺命令提示并优先拒绝', () => {
  const { html, click, send } = dock({
    description: 'execute',
    options: [
      { id: 'allow_once', label: 'Allow' },
      { id: 'decline', label: 'No, continue without running it' },
      { id: 'cancel', label: 'Cancel' },
    ],
  });
  expect(html).not.toMatch(/execute|No, continue/);
  expect(html).toContain('导演没有说明要运行什么，建议拒绝。');
  expect(html).toMatch(/data-variant="primary"[^>]*>拒绝</);
  click('拒绝');
  click('拒绝并结束本轮');
  expect(send.mock.calls.map(([req]) => req)).toMatchObject([
    { optionId: 'decline' },
    { optionId: 'cancel' },
  ]);
});
