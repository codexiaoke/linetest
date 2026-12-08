import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { TimelinePanel } from '../TimelinePanel';

function renderTimeline(status: 'base' | 'preview', send = vi.fn<Send>()) {
  const { view } = fixture(status);
  if (view.status === 'empty') throw Error('缺少作品');
  const tracks = view.work.tracks.map((track) => {
    if (track.kind === 'voice') return { ...track, title: '旁白', muted: true, gainDb: -6 };
    if (track.kind === 'audio') return { ...track, title: '底乐', solo: true, gainDb: 3 };
    return track;
  });
  return renderToStaticMarkup(
    <TimelinePanel
      view={{ ...view, work: { ...view.work, tracks } }}
      clip={undefined}
      tick={0}
      select={vi.fn()}
      seek={vi.fn()}
      send={send}
    />,
  );
}

it('仅人声和音频轨道提供静音、独奏与增益，命令独立更新各字段', () => {
  const buttons = vi.spyOn(ui, 'Button');
  const sliders = vi.spyOn(ui, 'Slider');
  const send = vi.fn<Send>();
  try {
    const html = renderTimeline('base', send);
    expect(html.match(/aria-label="静音轨道：/g)).toHaveLength(2);
    expect(html.match(/aria-label="独奏轨道：/g)).toHaveLength(2);
    expect(html).toMatch(/aria-label="静音轨道：旁白" aria-pressed="true"[^>]*>M<\/button>/);
    expect(html).toMatch(/aria-label="独奏轨道：底乐" aria-pressed="true"[^>]*>S<\/button>/);
    expect(html).toContain('>-6dB</button>');
    expect(html).toContain('>+3dB</button>');
    for (const title of ['main', 'overlay', 'cue']) {
      expect(html).not.toContain('静音轨道：' + title);
      expect(html).not.toContain('独奏轨道：' + title);
      expect(html).not.toContain('轨道增益：' + title);
    }

    function button(label: string) {
      const props = buttons.mock.calls.find(([props]) => props['aria-label'] === label)?.[0];
      if (!props) throw Error('缺少按钮：' + label);
      return props;
    }
    Reflect.apply(button('静音轨道：旁白').onClick ?? vi.fn(), undefined, []);
    expect(send).toHaveBeenLastCalledWith({
      type: 'command',
      command: { type: 'set_track_audio', trackId: 'voice', muted: false },
    });
    Reflect.apply(button('独奏轨道：底乐').onClick ?? vi.fn(), undefined, []);
    expect(send).toHaveBeenLastCalledWith({
      type: 'command',
      command: { type: 'set_track_audio', trackId: 'audio', solo: false },
    });
    sliders.mock.calls
      .find(([slider]) => slider['aria-label'] === '轨道增益：旁白')?.[0]
      .onChange(-2.5);
    expect(send).toHaveBeenLastCalledWith({
      type: 'command',
      command: { type: 'set_track_audio', trackId: 'voice', gainDb: -2.5 },
    });
    Reflect.apply(button('轨道增益：底乐（+3dB）').onDoubleClick ?? vi.fn(), undefined, []);
    expect(send).toHaveBeenLastCalledWith({
      type: 'command',
      command: { type: 'set_track_audio', trackId: 'audio', gainDb: 0 },
    });
  } finally {
    buttons.mockRestore();
    sliders.mockRestore();
  }
});

it('试看时混音表头只读且增益调节入口不可展开', () => {
  const html = renderTimeline('preview');
  expect(html).toMatch(/aria-label="静音轨道：旁白"[^>]*disabled=""/);
  expect(html).toMatch(/aria-label="独奏轨道：底乐"[^>]*disabled=""/);
  expect(html).toMatch(/aria-label="轨道增益：底乐（\+3dB）"[^>]*disabled=""/);
  expect(html).not.toContain('popovertarget=');
});
