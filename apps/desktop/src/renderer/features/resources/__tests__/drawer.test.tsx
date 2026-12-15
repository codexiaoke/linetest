import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { NotesTab } from '../NotesTab';
import { ResourcePanel } from '../ResourcePanel';
import { renderActions, resourceProps } from './resource-fixture';

vi.mock('react/jsx-dev-runtime', { spy: true });

const examples = new Map([
  ['素材', '素材导入后会自动分析。想用哪段，点「引用」或直接告诉导演。'],
  ['包装', '想加片名、地点邮戳、要点卡？点「让导演用」，或直接说“开头加一个地点邮戳”。'],
  ['音频', '可先试听内置氛围底乐与音效，喜欢的点「让导演用」，人声出来会自动压低背景音乐。'],
  ['字幕', '要改字、重新配音或换字幕样式，引用那一句告诉导演，例如“这句改成……”。'],
  ['调色', '想调色或突出画面重点？点「让导演用」，或告诉导演“全片用通透的胶片调色”。'],
  ['转场', '想让两段画面衔接更流畅？点「让导演用」，或说“第二段和第三段之间用甩镜转场”。'],
]);

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return { ...react, useState: vi.fn(react.useState) };
});

describe('资源导航轨', () => {
  it('七大直达入口（素材、包装、音频、字幕、调色、转场加底部审校）均可切换，重复点击和顶部按钮可收起', () => {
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
    const allGroups = ['素材', '包装', '音频', '字幕', '调色', '转场', '审校'];
    const initialHtml = draw().html;
    expect(initialHtml).toContain('<h2>素材</h2>');
    for (const group of allGroups) expect(initialHtml).toContain('>' + group + '</span>');
    for (const group of ['包装', '音频', '字幕', '调色', '转场', '审校', '素材']) {
      draw().click(group);
      const { html } = draw();
      expect(html).toContain('<h2>' + group + '</h2>');
      expect(html).toContain('aria-label="' + group + '" aria-pressed="true"');
      if (group !== '审校') expect(html).toContain(examples.get(group));
      expect(collapsed).toBe(false);
    }
    draw().click('素材');
    expect(draw().html).toMatch(/id="resource-drawer"[^>]*hidden/);
    draw().click('审校');
    expect(collapsed).toBe(false);
    expect(draw().html).toContain('<h2>审校</h2>');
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
  expect(html).toContain('title="跳转到批注（00:00.033）"');
  expect(html).toContain('title="跳转到批注（00:01.500）"');
  click('00:00');
  expect(props.seek).toHaveBeenCalledWith(1);
  click('00:01');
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
  expect(html).not.toContain('assets/');
  for (const text of ['图片', 'diagram.png', '已授权', '片段出处', 'demo.ts · L2–4'])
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

it('批注角标只统计未处理批注，未标注来源的素材不计入', () => {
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
  for (const count of [0, 12]) {
    expect(draw(false, count)).not.toMatch(/条批注待处理|railBadge/);
    const html = draw(true, count);
    expect(html).toContain('aria-label="审校，1 条批注待处理"');
    expect(html).toContain('>1 条批注待处理</span>');
    expect(html).not.toContain('素材授权未确认');
  }
  expect(draw(false, 0)).not.toMatch(/项待处理|railBadge/);
});
