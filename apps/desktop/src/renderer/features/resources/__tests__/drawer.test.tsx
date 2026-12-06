import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { NotesTab } from '../NotesTab';
import { ResourcePanel } from '../ResourcePanel';
import { renderActions, resourceProps } from './resource-fixture';

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return { ...react, useState: vi.fn(react.useState) };
});

describe('资源导航轨', () => {
  it('六大创作分组加底部批注均可切换，重复点击和顶部按钮可收起，从收起态可切到另一组', () => {
    const props = resourceProps();
    let collapsed = false;
    let tab: unknown;
    function draw() {
      // 静态渲染没有挂载周期，将点击写回的分组传入下一次渲染，折叠仍由页面持有。
      vi.mocked(React.useState).mockImplementationOnce((initial?: unknown) => [
        tab ?? initial,
        (next: unknown) => {
          tab = next;
        },
      ]);
      return renderActions(
        <ResourcePanel
          {...props}
          collapsed={collapsed}
          onToggleCollapse={() => {
            collapsed = !collapsed;
          }}
        />,
      );
    }
    const allGroups = ['素材', '元素', '音频', '字幕', '特效', '转场', '批注'];
    const initialHtml = draw().html;
    expect(initialHtml).toContain('<h2>元素</h2>');
    for (const group of allGroups) expect(initialHtml).toContain('>' + group + '</span>');
    for (const group of ['素材', '音频', '字幕', '特效', '转场', '批注', '元素']) {
      draw().click(group);
      const { html } = draw();
      expect(html).toContain('<h2>' + group + '</h2>');
      expect(html).toContain('aria-label="' + group + '" aria-pressed="true"');
      expect(collapsed).toBe(false);
    }
    draw().click('元素');
    expect(draw().html).toMatch(/id="resource-drawer"[^>]*hidden/);
    draw().click('批注');
    expect(collapsed).toBe(false);
    expect(draw().html).toContain('<h2>批注</h2>');
    draw().click('收起资源面板');
    expect(collapsed).toBe(true);
  });
});

it('批注按时间排列，跳帧保留片段归属，可切换两种状态', () => {
  const props = resourceProps();
  const notes = [
    { id: 'late', text: '校对术语', atTick: 90000, status: 'resolved', clipId: 'intro' },
    { id: 'early', text: '核对开头', atTick: 2000, status: 'open' },
  ] as const;
  const view = {
    ...props.view,
    work: { ...props.view.work, annotations: notes, fps: { numerator: 30, denominator: 1 } },
  };
  const { html, click } = renderActions(<NotesTab {...props} view={view} />);
  expect(html).toContain('name="note"');
  expect(html.indexOf('核对开头')).toBeLessThan(html.indexOf('校对术语'));
  click('00:00.033');
  expect(props.seek).toHaveBeenCalledWith(1);
  click('00:01.500');
  expect(props.select).toHaveBeenCalledWith('intro', 45);
  click('标为已解决');
  expect(props.send.mock.calls.at(-1)?.[0]).toMatchObject({
    command: { type: 'update_annotation', annotation: { id: 'early', status: 'resolved' } },
  });
  click('重新打开');
  expect(props.send.mock.calls.at(-1)?.[0]).toMatchObject({
    command: { type: 'update_annotation', annotation: { id: 'late', status: 'open' } },
  });
});

it('审校切页并列显示素材授权状态和片段出处', () => {
  const props = resourceProps();
  const asset = {
    id: 'image',
    kind: 'image',
    location: { kind: 'archived', path: 'assets/diagram.png' },
    sha256: 'a'.repeat(64),
    licenseStatus: 'licensed',
  } as const;
  const view = { ...props.view, work: { ...props.view.work, assets: [asset] } };
  vi.mocked(React.useState).mockImplementationOnce(() => ['audit', vi.fn()]);
  const { html } = renderActions(<NotesTab {...props} view={view} />);
  for (const text of ['图片', 'assets/diagram.png', '已授权', '片段出处', 'demo.ts · L2–4'])
    expect(html).toContain(text);
  const empty = { ...props.view, work: { ...props.view.work, tracks: [] } };
  vi.mocked(React.useState).mockImplementationOnce(() => ['audit', vi.fn()]);
  expect(renderActions(<NotesTab {...props} view={empty} />).html).toContain(
    '暂无登记素材授权或片段出处',
  );
});
