import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { TopToolbar } from '../TopToolbar';

afterEach(() => vi.restoreAllMocks());

it.each(['base', 'preview'] as const)(
  '顶栏 %s 不提供画幅、风格和字幕编辑，导入仅登记素材',
  (status) => {
    const snapshot = fixture(status);
    const view = snapshot.view;
    if (view.status === 'empty') throw Error('缺少合成作品');
    const send = vi.fn();
    const menus = vi.spyOn(ui, 'DropdownMenu');
    const html = renderToStaticMarkup(
      <TopToolbar
        snapshot={snapshot}
        view={view}
        tick={7200}
        send={send}
        openSettings={vi.fn()}
        session={{ position: { frame: 0, prompterOpen: false }, update: vi.fn() }}
      />,
    );
    expect(html).not.toMatch(/成片画幅|成片风格|字幕样式|经典底条|圆角胶囊|工程蓝图/);
    expect(html).toContain(
      `title="${view.work.metadata.title}">${view.work.metadata.title}</strong>`,
    );
    expect(html).toContain('title="撤回上一次接受的修改"');
    expect(html).toContain('title="重做"');
    const items = menus.mock.calls.find(([p]) => p.label === '更多')?.[0].items;
    expect(items?.some((i) => i.label === '历史快照')).toBe(true);
    const action = items?.find((i) => i.label === '导入素材…');
    if (status === 'preview') expect(action).toBeUndefined();
    else {
      action?.run();
      expect(send).toHaveBeenCalledWith({ type: 'import_asset' });
    }
  },
);
