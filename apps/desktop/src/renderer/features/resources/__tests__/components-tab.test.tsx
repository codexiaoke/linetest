import { expect, it } from 'vitest';
import { ComponentsTab } from '../ComponentsTab';
import { addClip } from '../clip-factory';
import { renderActions, resourceProps } from './resource-fixture';

it('八张组件卡均有 SVG，点击在播放头自动选轨', () => {
  const props = resourceProps();
  const { html, click } = renderActions(<ComponentsTab {...props} />);
  const cards = Array.from(
    html.matchAll(/<button[^>]+data-kind="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g),
  );
  expect(cards).toHaveLength(8);
  for (const [, , body] of cards) expect(body).toContain('<svg');
  for (const [name, trackId] of [
    ['旁白', 'voice'],
    ['公式', 'overlay'],
    ['说明卡', 'overlay'],
    ['代码步进', 'main'],
    ['矩阵', 'main'],
    ['队列', 'main'],
    ['关系图', 'main'],
    ['终端', 'main'],
  ] as const) {
    click(name);
    expect(props.send).toHaveBeenLastCalledWith({
      type: 'command',
      command: expect.objectContaining({
        type: 'add_clip',
        trackId,
        clip: expect.objectContaining({
          title: name,
          range: { startTick: 90000, endTick: 330000 },
        }),
      }),
    });
  }
  expect(html).toContain('选中时间轴片段后可叠加特效');
  expect(() => click('镜头放大')).toThrow();
  expect(html).not.toContain('转至下一片段');
});

it('叠加轨缺失时退回主画面，旁白缺轨和试看均禁用插入', () => {
  const props = resourceProps();
  const view = {
    ...props.view,
    work: { ...props.view.work, tracks: props.view.work.tracks.filter((t) => t.kind === 'main') },
  };
  const { click } = renderActions(<ComponentsTab {...props} view={view} />);
  click('说明卡');
  expect(props.send.mock.calls[0]?.[0]).toMatchObject({ command: { trackId: 'main' } });
  expect(() => click('旁白')).toThrow();
  expect(() =>
    renderActions(<ComponentsTab {...resourceProps('preview')} />).click('代码步进'),
  ).toThrow();
});

it('可编辑片段可加特效，同轨相接的下一段可加四种快捷转场', () => {
  const props = resourceProps();
  const clip = props.view.work.tracks[0]?.clips[0];
  const timing = props.view.timeline.clips[0];
  if (!clip || !timing) throw Error('缺少主画面');
  const next = addClip('terminal_box', 'main', timing.range.endTick, 'next').clip;
  const nextTime = { ...timing, range: next.range, clipId: next.id };
  const view = {
    ...props.view,
    work: {
      ...props.view.work,
      tracks: props.view.work.tracks.map((t) =>
        t.id === 'main' ? { ...t, clips: [clip, next] } : t,
      ),
    },
    timeline: { ...props.view.timeline, clips: [nextTime, timing] },
  };
  const { click } = renderActions(<ComponentsTab {...props} view={view} clip={clip} />);
  click('镜头放大');
  expect(props.send.mock.calls[0]?.[0]).toMatchObject({
    command: { type: 'add_effect', clipId: clip.id, effect: { kind: 'zoom' } },
  });
  for (const name of ['叠化', '推进', '滑动', '擦除']) {
    click(name);
    expect(props.send.mock.calls.at(-1)?.[0]).toMatchObject({
      command: { type: 'add_transition', transition: { fromClipId: clip.id, toClipId: next.id } },
    });
  }
  const locked = { ...clip, locks: { ...clip.locks, locked: true } };
  expect(() =>
    renderActions(<ComponentsTab {...props} view={view} clip={locked} />).click('镜头放大'),
  ).toThrow();
});
