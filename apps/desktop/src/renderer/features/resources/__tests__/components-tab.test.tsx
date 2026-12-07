import { expect, it } from 'vitest';
import { ComponentsTab } from '../ComponentsTab';
import { EffectsTab } from '../EffectsTab';
import { TransitionsTab } from '../TransitionsTab';
import { AudioTab } from '../AudioTab';
import { TRANSITIONS } from '../../../shared/model';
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
  for (const [name, trackId, startTick] of [
    ['字幕', 'voice', 90000],
    ['公式', 'overlay', 90000],
    ['说明卡', 'overlay', 90000],
    ['代码步进', 'main', 240000],
    ['矩阵', 'main', 240000],
    ['队列', 'main', 240000],
    ['关系图', 'main', 240000],
    ['终端', 'main', 240000],
  ] as const) {
    click(name);
    expect(props.send).toHaveBeenLastCalledWith({
      type: 'command',
      command: expect.objectContaining({
        type: 'add_clip',
        trackId,
        clip: expect.objectContaining({
          title: name,
          range: { startTick, endTick: startTick + 240000 },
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

it('特效抽屉按分组展示八种视觉特效，未选片段或锁定片段时禁用', () => {
  const props = resourceProps();
  const idle = renderActions(<EffectsTab {...props} />);
  expect(() => idle.click('镜头放大')).toThrow();

  const clip = props.view.work.tracks[0]?.clips[0];
  if (!clip) throw Error('缺少主画面');
  const active = renderActions(<EffectsTab {...props} clip={clip} />);
  const cards = Array.from(
    active.html.matchAll(/<button[^>]+data-kind="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g),
  );
  expect(cards).toHaveLength(8);
  for (const [, , body] of cards) expect(body).toContain('<svg');
  for (const [label, effect] of [
    ['镜头放大', { kind: 'zoom', enterFraction: 0.22, exitFraction: 0.22 }],
    ['聚光', { kind: 'focus', enterFraction: 0.22, exitFraction: 0.22 }],
    ['手绘圈注', { kind: 'annotation', shape: 'circle' }],
    ['荧光笔高亮', { kind: 'annotation', shape: 'highlighter', color: '#facc15' }],
    ['花括号标注', { kind: 'annotation', shape: 'brace', label: '核心区域' }],
    ['印章标注', { kind: 'annotation', shape: 'stamp', color: '#dc2626', label: '重点' }],
  ] as const) {
    active.click(label);
    expect(props.send.mock.lastCall?.[0]).toMatchObject({
      command: { type: 'add_effect', clipId: clip.id, effect },
    });
  }
  const locked = { ...clip, locks: { ...clip.locks, locked: true } };
  expect(() => renderActions(<EffectsTab {...props} clip={locked} />).click('镜头放大')).toThrow();
});

it('转场抽屉同轨相接时可添加九种转场，无相邻片段时禁用', () => {
  const props = resourceProps();
  const clip = props.view.work.tracks[0]?.clips[0];
  const timing = props.view.timeline.clips[0];
  if (!clip || !timing) throw Error('缺少主画面');
  const unready = renderActions(<TransitionsTab {...props} clip={clip} />);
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
  expect(Object.keys(TRANSITIONS)).toHaveLength(9);
  for (const [kind, name] of Object.entries(TRANSITIONS)) {
    ready.click(name);
    expect(props.send.mock.calls.at(-1)?.[0]).toMatchObject({
      command: {
        type: 'add_transition',
        transition: { kind, fromClipId: clip.id, toClipId: next.id },
      },
    });
  }
});

it('音频抽屉默认分离音乐音效与 TTS 配音，紧凑列表可一键入轨并叠加增益', () => {
  const props = resourceProps();
  const clip = props.view.work.tracks[0]?.clips[0];
  if (!clip) throw Error('缺少片段');
  const bgm = {
    id: 'bgm',
    kind: 'audio',
    sha256: 'a'.repeat(64),
    location: { kind: 'archived', path: 'assets/bgm.wav' },
    licenseStatus: 'owned',
    durationTicks: 120000,
  } as const;
  const tts = {
    id: 'tts',
    kind: 'audio',
    sha256: 'b'.repeat(64),
    location: { kind: 'archived', path: 'assets/generated/tts-abcdef.wav' },
    licenseStatus: 'owned',
    durationTicks: 60000,
  } as const;
  const view = { ...props.view, work: { ...props.view.work, assets: [bgm, tts] } };
  const { html, click } = renderActions(<AudioTab {...props} view={view} clip={clip} />);
  expect(html).toContain('bgm.wav');
  expect(html).not.toContain('tts-abcdef.wav');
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
