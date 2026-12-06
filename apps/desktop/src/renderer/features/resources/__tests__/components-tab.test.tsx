import { expect, it } from 'vitest';
import { ComponentsTab } from '../ComponentsTab';
import { EffectsTab } from '../EffectsTab';
import { TransitionsTab } from '../TransitionsTab';
import { AudioTab } from '../AudioTab';
import { addClip } from '../clip-factory';
import { renderActions, resourceProps } from './resource-fixture';

it('元素库按三组展示八张带 SVG 的卡片，点击在播放头自动选轨且不包含特效与转场', () => {
  const props = resourceProps();
  const { html, click } = renderActions(<ComponentsTab {...props} />);
  for (const heading of ['代码与终端', '图解与结构', '标注与文字']) expect(html).toContain(heading);
  const cards = Array.from(
    html.matchAll(/<button[^>]+data-kind="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g),
  );
  expect(cards).toHaveLength(8);
  for (const [, , body] of cards) expect(body).toContain('<svg');
  for (const [name, trackId] of [
    ['字幕', 'voice'],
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
  expect(html).not.toContain('镜头放大');
  expect(html).not.toContain('叠化');
});

it('叠加轨缺失时退回主画面，字幕缺轨和试看均禁用插入', () => {
  const props = resourceProps();
  const view = {
    ...props.view,
    work: { ...props.view.work, tracks: props.view.work.tracks.filter((t) => t.kind === 'main') },
  };
  const { click } = renderActions(<ComponentsTab {...props} view={view} />);
  click('说明卡');
  expect(props.send.mock.calls[0]?.[0]).toMatchObject({ command: { trackId: 'main' } });
  expect(() => click('字幕')).toThrow();
  expect(() =>
    renderActions(<ComponentsTab {...resourceProps('preview')} />).click('代码步进'),
  ).toThrow();
});

it('特效抽屉未选片段时展示引导，选中可编辑片段可叠加五种视觉特效', () => {
  const props = resourceProps();
  const idle = renderActions(<EffectsTab {...props} />);
  expect(idle.html).toContain('请先在时间轴选中一个片段');
  expect(() => idle.click('镜头放大')).toThrow();

  const clip = props.view.work.tracks[0]?.clips[0];
  if (!clip) throw Error('缺少主画面');
  const active = renderActions(<EffectsTab {...props} clip={clip} />);
  expect(active.html).toContain('当前片段');
  const cards = Array.from(
    active.html.matchAll(/<button[^>]+data-kind="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g),
  );
  expect(cards).toHaveLength(5);
  for (const [, , body] of cards) expect(body).toContain('<svg');
  active.click('镜头放大');
  expect(props.send.mock.calls[0]?.[0]).toMatchObject({
    command: { type: 'add_effect', clipId: clip.id, effect: { kind: 'zoom' } },
  });
  const locked = { ...clip, locks: { ...clip.locks, locked: true } };
  expect(() => renderActions(<EffectsTab {...props} clip={locked} />).click('镜头放大')).toThrow();
});

it('转场抽屉含接缝示意图引导，同轨相接时可添加六种转场', () => {
  const props = resourceProps();
  const clip = props.view.work.tracks[0]?.clips[0];
  const timing = props.view.timeline.clips[0];
  if (!clip || !timing) throw Error('缺少主画面');
  const unready = renderActions(<TransitionsTab {...props} clip={clip} />);
  expect(unready.html).toContain('如何添加转场');
  expect(() => unready.click('叠化')).toThrow();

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
  const ready = renderActions(<TransitionsTab {...props} view={view} clip={clip} />);
  expect(ready.html).toContain('当前接缝');
  for (const name of ['叠化', '硬切', '推进', '滑动', '擦除', '语义变形']) {
    ready.click(name);
    expect(props.send.mock.calls.at(-1)?.[0]).toMatchObject({
      command: { type: 'add_transition', transition: { fromClipId: clip.id, toClipId: next.id } },
    });
  }
});

it('音频抽屉管理音频素材导入、入轨和音量增益特效', () => {
  const props = resourceProps();
  const clip = props.view.work.tracks[0]?.clips[0];
  if (!clip) throw Error('缺少片段');
  const asset = {
    id: 'bgm',
    kind: 'audio',
    sha256: 'a'.repeat(64),
    location: { kind: 'archived', path: 'assets/bgm.wav' },
    licenseStatus: 'owned',
    durationTicks: 120000,
  } as const;
  const view = { ...props.view, work: { ...props.view.work, assets: [asset] } };
  const { html, click } = renderActions(<AudioTab {...props} view={view} clip={clip} />);
  expect(html).toContain('bgm.wav');
  expect(html).toContain('00:02.000');
  click('导入音频');
  expect(props.send).toHaveBeenLastCalledWith({ type: 'import_asset', insertAtTick: props.tick });
  click('插入时间轴');
  expect(props.send).toHaveBeenLastCalledWith({
    type: 'command',
    command: expect.objectContaining({ type: 'add_clip', trackId: 'audio' }),
  });
  click('增益（−3 dB）');
  expect(props.send).toHaveBeenLastCalledWith({
    type: 'command',
    command: expect.objectContaining({
      type: 'add_effect',
      clipId: clip.id,
      effect: expect.objectContaining({ kind: 'gain' }),
    }),
  });
});
