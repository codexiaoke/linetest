import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { NotesTab } from '../NotesTab';
import { ResourcePanel } from '../ResourcePanel';
import { renderActions, resourceProps } from './resource-fixture';

vi.mock('react/jsx-dev-runtime', { spy: true });

const examples = new Map([
  ['素材', '素材导入后会自动分析。想用哪段，点「引用」或直接告诉导演。'],
  ['元素', '想加片名、地点邮戳、要点卡？告诉导演，例如“开头加一个地点邮戳，写‘青岛 · 第一天’”。'],
  ['音频', '想换底乐或加音效？告诉导演，例如“底乐换成轻快一点的，人声出来时压低一点”。'],
  ['字幕', '要改字、重新配音或换字幕样式，引用那一句告诉导演，例如“这句改成……”。'],
  ['特效', '想调色或加特效？告诉导演，例如“全片用通透的胶片调色”。'],
  ['转场', '想换转场？告诉导演，例如“第二段和第三段之间用甩镜转场”。'],
]);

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
    expect(initialHtml).toContain('<h2>素材</h2>');
    for (const group of allGroups) expect(initialHtml).toContain('>' + group + '</span>');
    for (const group of ['元素', '音频', '字幕', '特效', '转场', '批注', '素材']) {
      draw().click(group);
      const { html } = draw();
      expect(html).toContain('<h2>' + group + '</h2>');
      expect(html).toContain('aria-label="' + group + '" aria-pressed="true"');
      if (group !== '批注') expect(html).toContain(examples.get(group));
      expect(collapsed).toBe(false);
    }
    draw().click('素材');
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

it.each([true, false])('定稿状态 %s 时仍能提交批注，定稿后仅按时间点添加', async (locked) => {
  const props = resourceProps();
  const original = props.view.work.tracks[0]?.clips[0];
  if (!original) throw Error('缺少主画面');
  const clip = { ...original, locks: { ...original.locks, locked } };
  const annotations = [
    { id: 'note', clipId: clip.id, text: '复核片头', atTick: 0, status: 'open' as const },
  ];
  const tracks = props.view.work.tracks.map((t) =>
    t.kind === 'main' ? { ...t, clips: [clip] } : t,
  );
  const view = { ...props.view, work: { ...props.view.work, tracks, annotations } };
  const { html, submit, click } = renderActions(<NotesTab {...props} view={view} clip={clip} />);
  expect(html).toMatch(/<input(?=[^>]*name="note")(?![^>]*disabled)[^>]*>/);
  expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>添加批注<\/button>/);
  if (locked) {
    expect(html).toContain('这段已定稿，批注暂时不能修改，可以新加一条');
    expect(() => click('标为已解决')).toThrow('无法点击');
  }
  const fields = new FormData();
  fields.set('note', ' 调整这里 ');
  props.send.mockResolvedValue(true);
  await submit('添加批注', fields);
  expect(props.send).toHaveBeenCalledExactlyOnceWith({
    type: 'command',
    command: {
      type: 'add_annotation',
      annotation: {
        id: expect.stringMatching(/.+/),
        text: '调整这里',
        status: 'open',
        atTick: props.tick,
        ...(!locked && { clipId: clip.id }),
      },
    },
  });
});

it('批注角标的悬停提示和无障碍名称说明待处理组成，已处理和已授权不计入', () => {
  const props = resourceProps();
  function draw(open: boolean, unconfirmed: number) {
    const assets = Array.from({ length: unconfirmed + 1 }, (_, i) => ({
      id: String(i),
      kind: 'image' as const,
      sha256: 'a'.repeat(64),
      location: { kind: 'archived' as const, path: 'assets/diagram.png' },
      licenseStatus: i === 0 ? ('owned' as const) : ('unconfirmed' as const),
    }));
    const annotations = [
      {
        id: 'note',
        text: '检查字幕',
        atTick: 0,
        status: open ? ('open' as const) : ('resolved' as const),
      },
    ];
    const view = { ...props.view, work: { ...props.view.work, assets, annotations } };
    return renderActions(
      <ResourcePanel {...props} view={view} collapsed={false} onToggleCollapse={vi.fn()} />,
    ).html;
  }
  for (const [open, count, hint] of [
    [false, 7, '7 项待处理：0 条批注，7 个素材授权未确认'],
    [true, 1, '2 项待处理：1 条批注，1 个素材授权未确认'],
    [true, 0, '1 项待处理：1 条批注，0 个素材授权未确认'],
  ] as const) {
    const html = draw(open, count);
    expect(html).toContain('aria-label="批注，' + hint + '"');
    expect(html).toContain('>' + hint + '</span>');
  }
  expect(draw(false, 0)).not.toMatch(/项待处理|railBadge/);
});
