import { DesktopRequestSchema, SCENE_TEMPLATE_CATALOG } from '@linetest/contracts';
import { expect, it } from 'vitest';
import { ComponentsTab } from '../ComponentsTab';
import { EffectsTab } from '../EffectsTab';
import { TransitionsTab } from '../TransitionsTab';
import { AudioTab } from '../AudioTab';
import { TRANSITIONS } from '../../../shared/model';
import { addClip } from '../clip-factory';
import { renderActions, resourceProps } from './resource-fixture';

it('元素库分组展示带 SVG 的卡片，点击在播放头自动选轨', () => {
  const props = resourceProps();
  const { html, click } = renderActions(<ComponentsTab {...props} />);
  const sections = html.split(/<h3>(.*?)<\/h3>/).slice(1);
  expect(sections.filter((_, i) => i % 2 === 0)).toEqual([
    '数据与对比',
    '贴纸与叙事',
    '媒体与引用',
    '代码与原理',
    '原理模板',
    '3D 与动效舞台',
    '实拍透明包装',
    '科幻原语',
  ]);
  expect(
    sections
      .filter((_, i) => i % 2 === 1)
      .map((section) => Array.from(section.matchAll(/data-kind="([^"]+)"/g), (match) => match[1])),
  ).toEqual([
    ['data_chart', 'compare_table', 'metric_hud'],
    ['mascot_badge', 'kanban_board'],
    ['quote_card', 'pip_frame', 'callout_card', 'narration'],
    ['code_stepper', 'terminal_box', 'diagram_graph', 'queue_track', 'matrix_grid', 'math_formula'],
    [
      'principle_token_stream',
      'principle_formula_stage',
      'principle_matrix_grid',
      'principle_distribution_compare',
      'principle_param_sweep',
      'principle_timeline_bars',
    ],
    [
      'three_hero_stage',
      'canvas_blueprint_orbit',
      'canvas_corkboard_stage',
      'canvas_wish_pond_stage',
      'canvas_chapter_title',
      'canvas_metric_hero',
      'canvas_flow_pipeline',
    ],
    ['overlay_keyword_pop', 'overlay_talking_callout'],
    ['wire_sphere', 'dial_gauge', 'terrain_peak', 'formula_card'],
  ]);
  const cards = Array.from(
    html.matchAll(/<button[^>]+data-kind="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g),
  );
  expect(cards).toHaveLength(34);
  for (const [, , body] of cards) expect(body).toContain('<svg');
  for (const [name, trackId, startTick] of [
    ['数据图表', 'main', 240000],
    ['对比表', 'main', 240000],
    ['数据 HUD', 'main', 240000],
    ['贴纸角色', 'overlay', 90000],
    ['故事看板', 'main', 240000],
    ['引用卡片', 'overlay', 90000],
    ['画中画框', 'overlay', 90000],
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

it('科幻原语按组件 ID 无重叠插入主画轨', () => {
  const props = resourceProps();
  const { click, html } = renderActions(<ComponentsTab {...props} />);
  expect(html).toContain('在线素材与生成');
  for (const [label, widgetId] of [
    ['线框球体', 'wire_sphere'],
    ['刻度仪表', 'dial_gauge'],
    ['地形山峰', 'terrain_peak'],
    ['科幻公式卡', 'formula_card'],
  ] as const) {
    click(label);
    expect(DesktopRequestSchema.parse(props.send.mock.lastCall?.[0])).toMatchObject({
      type: 'command',
      command: {
        type: 'add_clip',
        trackId: 'main',
        clip: {
          range: { startTick: 240000, endTick: 480000 },
          takes: [
            {
              payload: {
                kind: 'primitive_scene',
                objects: [{ kind: 'pack_widget', packId: 'cosmic_scifi', widgetId }],
              },
            },
          ],
        },
      },
    });
  }
  expect(() =>
    renderActions(<ComponentsTab {...resourceProps('preview')} />).click('线框球体'),
  ).toThrow();
});

it('叠加轨缺失时退回主画面，字幕缺轨和试看均禁用插入', () => {
  const props = resourceProps();
  const view = {
    ...props.view,
    work: { ...props.view.work, tracks: props.view.work.tracks.filter((t) => t.kind === 'main') },
  };
  const { click } = renderActions(<ComponentsTab {...props} view={view} />);
  for (const name of ['引用卡片', '画中画框', '公式', '说明卡']) {
    click(name);
    expect(props.send.mock.lastCall?.[0]).toMatchObject({ command: { trackId: 'main' } });
  }
  expect(() => click('在实拍画面边缘弹出关键词、徽章和简短标注')).toThrow();
  expect(() => click('字幕')).toThrow();
  expect(() =>
    renderActions(<ComponentsTab {...resourceProps('preview')} />).click('代码步进'),
  ).toThrow();
});

it('模板按各自时长寻找对应轨道空位，试看或缺轨时禁用', () => {
  const props = resourceProps();
  const first = props.view.timeline.clips[0];
  if (!first) throw Error('缺少主画面');
  const view = {
    ...props.view,
    timeline: {
      ...props.view.timeline,
      clips: [
        first,
        { ...first, clipId: 'next', range: { startTick: 480000, endTick: 720000 } },
        {
          ...first,
          trackId: 'overlay',
          clipId: 'overlay-first',
          range: { startTick: 0, endTick: 150000 },
        },
      ],
    },
  };
  const ready = renderActions(<ComponentsTab {...props} view={view} />);
  const preview = renderActions(<ComponentsTab {...resourceProps('preview')} />);
  const empty = renderActions(
    <ComponentsTab {...props} view={{ ...view, work: { ...view.work, tracks: [] } }} />,
  );
  for (const template of SCENE_TEMPLATE_CATALOG) {
    const runtime = template.runtime === 'three' ? 'Three.js' : 'Canvas 2D';
    expect(ready.html).toContain('>' + runtime + '</small>');
    expect(ready.html).toContain(template.label);
    ready.click(template.description);
    const mainStartTick = template.durationTicks > 240_000 ? 720000 : 240000;
    expect(props.send).toHaveBeenLastCalledWith({
      type: 'insert_scene_template',
      templateId: template.id,
      trackId: template.category === 'overlay' ? 'overlay' : first.trackId,
      startTick: template.category === 'overlay' ? props.tick : mainStartTick,
    });
    expect(() => preview.click(template.description)).toThrow();
    expect(() => empty.click(template.description)).toThrow();
  }
});

it('首条叠加轨占用时，透明包装可投到播放头处空闲的第二条叠加轨', () => {
  const props = resourceProps();
  const { work, timeline } = props.view;
  const overlay = work.tracks.find((t) => t.kind === 'overlay');
  const timing = timeline.clips[0];
  if (!overlay || !timing) throw new Error('缺少测试轨道');
  const view = {
    ...props.view,
    work: { ...work, tracks: [...work.tracks, { ...overlay, id: 'overlay-free', clips: [] }] },
    timeline: {
      ...timeline,
      clips: [...timeline.clips, { ...timing, clipId: 'busy', trackId: overlay.id }],
    },
  };
  renderActions(<ComponentsTab {...props} view={view} />).click('在人物身侧随口播节奏逐条展示要点');
  expect(props.send).toHaveBeenCalledWith({
    type: 'insert_scene_template',
    templateId: 'overlay_talking_callout',
    trackId: 'overlay-free',
    startTick: props.tick,
  });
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
  expect(html).toContain('内置微音效');
  click('弹出气泡');
  expect(props.send).toHaveBeenLastCalledWith({
    type: 'insert_sfx',
    sfxId: 'pop',
    startTick: props.tick,
    trackId: 'audio',
  });
});
