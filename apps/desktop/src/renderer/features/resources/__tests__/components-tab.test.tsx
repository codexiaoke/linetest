import {
  COLOR_GRADE_PRESETS,
  DesktopRequestSchema,
  SCENE_TEMPLATE_CATALOG,
} from '@linetest/contracts';
import { isValidElement, type ComponentProps } from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ComponentsTab } from '../ComponentsTab';
import { EffectsTab } from '../EffectsTab';
import { TransitionsTab } from '../TransitionsTab';
import { AudioTab } from '../AudioTab';
import {
  buildAddEffectCommand,
  peekActiveTimelineDrag,
  TIMELINE_DRAG_MIME,
  TRANSITIONS,
} from '../../../shared/model';
import { addClip } from '../clip-factory';
import { renderActions, resourceProps } from './resource-fixture';

vi.mock('react/jsx-dev-runtime', { spy: true });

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
    [
      'overlay_keyword_pop',
      'overlay_talking_callout',
      'overlay_vlog_title',
      'overlay_location_stamp',
      'overlay_letterbox_caption',
      'overlay_camera_rec',
      'overlay_polaroid_note',
      'overlay_chapter_card',
    ],
    ['wire_sphere', 'dial_gauge', 'terrain_peak', 'formula_card'],
  ]);
  const cards = Array.from(
    html.matchAll(/<button[^>]+data-kind="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g),
  );
  expect(cards).toHaveLength(40);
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

it('特效抽屉按分组展示视觉特效，未选片段或锁定片段时禁用', () => {
  const props = resourceProps();
  const idle = renderActions(<EffectsTab {...props} />);
  expect(() => idle.click('镜头放大')).toThrow();

  const clip = props.view.work.tracks[0]?.clips[0];
  if (!clip) throw Error('缺少主画面');
  const active = renderActions(<EffectsTab {...props} clip={clip} />);
  const cards = Array.from(
    active.html.matchAll(/<button[^>]+data-kind="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g),
  );
  expect(cards).toHaveLength(13);
  expect(active.html).toContain('<h3>电影调色</h3>');
  for (const [, , body] of cards) expect(body).toContain('<svg');
  for (const { label, id } of COLOR_GRADE_PRESETS) {
    active.click(label);
    expect(DesktopRequestSchema.parse(props.send.mock.lastCall?.[0])).toMatchObject({
      type: 'command',
      command: {
        type: 'add_effect',
        clipId: clip.id,
        effect: {
          kind: 'color_grade',
          preset: id,
          intensity: 1,
          range: { startTick: 0, endTick: clip.range.endTick - clip.range.startTick },
        },
      },
    });
  }
  expect(() => active.click('同步到全部主画')).toThrow();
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

it('切换调色一次移除全部旧调色，其他特效留在原片段', () => {
  const props = resourceProps();
  const clip = addClip('code_stepper', 'main', 60000, 'shot').clip;
  const grade = { ...buildAddEffectCommand('grade_fuji_fresh', clip, 'first').effect };
  const zoom = buildAddEffectCommand('zoom', clip, 'zoom').effect;
  const selected = { ...clip, effects: [grade, zoom, { ...grade, id: 'second' }] };
  renderActions(<EffectsTab {...props} clip={selected} />).click('落日余晖');
  expect(props.send).toHaveBeenCalledTimes(1);
  expect(DesktopRequestSchema.parse(props.send.mock.lastCall?.[0])).toMatchObject({
    type: 'commands',
    commands: [
      { type: 'remove_effect', clipId: 'shot', effectId: 'first' },
      { type: 'remove_effect', clipId: 'shot', effectId: 'second' },
      {
        type: 'add_effect',
        clipId: 'shot',
        effect: { kind: 'color_grade', preset: 'golden_hour', intensity: 1 },
      },
    ],
  });
});

it('同步沿用源调色和微调，按各主画时长批量替换并跳过定稿、元素锁及叠加轨', () => {
  const props = resourceProps();
  const clip = addClip('code_stepper', 'main', 0, 'source').clip;
  const grade = {
    kind: 'color_grade',
    id: 'sample',
    preset: 'night_glow',
    intensity: 0.6,
    exposure: 0.15,
    contrast: -0.1,
    saturation: 0.2,
    temperature: -0.1,
    vignette: 0.1,
    range: { startTick: 100, endTick: 2000 },
    targetElementId: 'source-object',
  } as const;
  const selected = { ...clip, effects: [grade], locks: { locked: true, elementIds: [] } };
  const target = {
    ...clip,
    id: 'target',
    range: { startTick: 5000, endTick: 75000 },
    effects: [{ ...grade, id: 'old' }],
  };
  const other = { ...clip, id: 'other', range: { startTick: 75000, endTick: 100000 } };
  const protectedClip = {
    ...target,
    id: 'protected',
    locks: { locked: false, elementIds: ['old'] },
  };
  const locked = { ...selected, id: 'locked' };
  const view = {
    ...props.view,
    work: {
      ...props.view.work,
      tracks: props.view.work.tracks.map((track) => ({
        ...track,
        clips:
          track.kind === 'main'
            ? [selected, locked, protectedClip, target, other]
            : [{ ...target, id: track.id + '-clip' }],
      })),
    },
  };
  renderActions(<EffectsTab {...props} view={view} clip={selected} />).click('同步到全部主画');
  expect(props.send).toHaveBeenCalledTimes(1);
  const request = DesktopRequestSchema.parse(props.send.mock.lastCall?.[0]);
  if (request.type !== 'commands') throw Error('应一次提交全部主画调色');
  const settings = {
    kind: grade.kind,
    preset: grade.preset,
    intensity: grade.intensity,
    exposure: grade.exposure,
    contrast: grade.contrast,
    saturation: grade.saturation,
    temperature: grade.temperature,
    vignette: grade.vignette,
  };
  expect(request.commands).toEqual([
    { type: 'remove_effect', clipId: target.id, effectId: 'old' },
    {
      type: 'add_effect',
      clipId: target.id,
      effect: { ...settings, id: expect.any(String), range: { startTick: 0, endTick: 70000 } },
    },
    {
      type: 'add_effect',
      clipId: other.id,
      effect: { ...settings, id: expect.any(String), range: { startTick: 0, endTick: 25000 } },
    },
  ]);
  const ids = request.commands.flatMap((cmd) => (cmd.type === 'add_effect' ? [cmd.effect.id] : []));
  expect(new Set([grade.id, ...ids]).size).toBe(3);
  expect(() =>
    renderActions(<EffectsTab {...resourceProps('preview')} clip={selected} />).click(
      '同步到全部主画',
    ),
  ).toThrow();
  expect(() =>
    renderActions(<EffectsTab {...props} clip={protectedClip} />).click('海风胶片'),
  ).toThrow();
});

it('五套调色可在未选片段时拖动，落点生成单条铺满目标片段的命令', () => {
  const factory = vi.mocked(jsxDEV);
  factory.mockClear();
  renderToStaticMarkup(<EffectsTab {...resourceProps()} />);
  const hosts = factory.mock.results
    .map(({ value }) => value)
    .filter(
      (el) => isValidElement<ComponentProps<'div'>>(el) && el.type === 'div' && el.props.draggable,
    );
  const target = addClip('terminal_box', 'main', 60000, 'target').clip;
  for (const { id } of COLOR_GRADE_PRESETS) {
    const kind = `grade_${id}` as const;
    const host = hosts.find((el) => el.key === kind);
    if (
      !isValidElement<ComponentProps<'div'>>(host) ||
      !host.props.onDragStart ||
      !host.props.onDragEnd
    )
      throw Error('缺少调色拖拽事件');
    const dataTransfer = { setData: vi.fn() };
    Reflect.apply(host.props.onDragStart, undefined, [{ dataTransfer }]);
    try {
      const payload = peekActiveTimelineDrag();
      expect(dataTransfer.setData).toHaveBeenCalledWith(
        TIMELINE_DRAG_MIME,
        JSON.stringify({ kind: 'effect', effectKind: kind }),
      );
      if (payload?.kind !== 'effect') throw Error('缺少特效拖拽载荷');
      expect(buildAddEffectCommand(payload.effectKind, target, 'drop')).toEqual({
        type: 'add_effect',
        clipId: target.id,
        effect: {
          id: 'drop',
          kind: 'color_grade',
          preset: id,
          intensity: 1,
          range: { startTick: 0, endTick: 240000 },
        },
      });
    } finally {
      Reflect.apply(host.props.onDragEnd, undefined, []);
    }
    expect(peekActiveTimelineDrag()).toBeUndefined();
  }
});

it('转场抽屉同轨相接时可添加十三种转场，无相邻片段时禁用', () => {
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
  expect(Object.keys(TRANSITIONS)).toHaveLength(13);
  for (const [kind, name] of Object.entries(TRANSITIONS)) {
    ready.click(name);
    expect(props.send.mock.calls.at(-1)?.[0]).toMatchObject({
      command: {
        type: 'add_transition',
        transition: { kind, fromClipId: clip.id, toClipId: next.id },
      },
    });
  }
  for (const [label, duration] of [
    ['快门闪光', 18_000],
    ['甩镜模糊', 21_000],
    ['胶片漏光', 30_000],
    ['虚化溶解', 30_000],
  ] as const) {
    ready.click(label);
    expect(props.send.mock.lastCall?.[0]).toMatchObject({
      command: { transition: { durationTicks: duration } },
    });
  }
  for (const shorter of [timing, nextTime]) {
    const range =
      shorter === timing
        ? { ...timing.range, startTick: timing.range.endTick - 6_000 }
        : { ...nextTime.range, endTick: nextTime.range.startTick + 6_000 };
    const timeline = {
      ...view.timeline,
      clips: view.timeline.clips.map((c) => (c === shorter ? { ...c, range } : c)),
    };
    const short = renderActions(
      <TransitionsTab {...props} view={{ ...view, timeline }} clip={clip} />,
    );
    for (const label of ['快门闪光', '甩镜模糊', '胶片漏光', '虚化溶解']) {
      short.click(label);
      expect(props.send.mock.lastCall?.[0]).toMatchObject({
        command: { transition: { durationTicks: 6_000 } },
      });
    }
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
