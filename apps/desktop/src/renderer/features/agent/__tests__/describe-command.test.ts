import { containerLayout } from '@linetest/scene-runtime';
import { expect, it } from 'vitest';
import {
  CLICK_ZOOM_ID_PREFIX,
  ClipSchema,
  ProposedCommandSchema,
  TICKS_PER_SECOND,
  WORK_VISUAL_THEME_PRESETS,
  type ProposedCommand,
} from '@linetest/contracts';
import { fixture } from '../../../shared/testing';
import { cardSummary, describeCommand, describeCommands } from '../review/describe-command';
import { reviewTime, trackName } from '../review/review-labels';

it.each([
  [0, '0:00'],
  [TICKS_PER_SECOND - 1, '0:00'],
  [12 * TICKS_PER_SECOND, '0:12'],
  [60 * TICKS_PER_SECOND, '1:00'],
  [3600 * TICKS_PER_SECOND - 1, '59:59'],
  [3600 * TICKS_PER_SECOND, '1:00:00'],
  [36061 * TICKS_PER_SECOND, '10:01:01'],
] as const)('把 %i 刻度显示为 %s', (ticks, expected) => {
  expect(reviewTime(ticks)).toBe(expected);
});

const clipId = 'private-clip';
const trackId = 'private-main';
const takeId = 'private-version';
const range = { startTick: 720000, endTick: 1080000 };
const take = {
  id: takeId,
  label: '暖色版',
  payload: { kind: 'narration', text: '海边', words: [] },
} as const;
const effect = {
  id: 'private-effect',
  kind: 'color_grade',
  preset: 'coastal_film',
  range: { startTick: 0, endTick: 360000 },
} as const;
const clip = ClipSchema.parse({
  id: clipId,
  title: '海边日落',
  range,
  activeTakeId: takeId,
  takes: [take],
  effects: [effect],
});
const transition = {
  id: 'private-transition',
  fromClipId: clipId,
  toClipId: 'private-end',
  kind: 'whip_pan',
  durationTicks: 12000,
} as const;
const annotation = {
  id: 'private-note',
  atTick: 900000,
  text: '这里慢一点',
  status: 'open',
} as const;
const base = fixture('base').view;
if (base.status === 'empty') throw Error();
const view = {
  ...base,
  work: {
    ...base.work,
    tracks: [
      {
        id: trackId,
        title: 'private-main',
        kind: 'main',
        clips: [clip, { ...clip, id: transition.toClipId, title: '晚霞' }],
      },
      { id: 'private-bgm', title: '背景音乐', kind: 'audio', clips: [] },
    ],
    transitions: [transition],
    annotations: [annotation],
  },
  timeline: {
    ...base.timeline,
    clips: [
      {
        clipId,
        trackId,
        range: { startTick: 780000, endTick: 1140000 },
        startFrame: 312,
        endFrame: 456,
      },
    ],
  },
} as const;

const examples: [ProposedCommand, string][] = [
  [
    { type: 'set_variable', variable: { id: 'private-price', label: '售价', value: 199 } },
    '把「售价」改成 199，影响 0 处',
  ],
  [{ type: 'remove_variable', variableId: 'private-price' }, '删除作品数据'],
  [{ type: 'remove_track', trackId: 'private-bgm' }, '删除空轨道「背景音乐」'],
  [{ type: 'edit_take', clipId, takeId, text: '海边日落' }, '把「海边」改成「海边日落」'],
  [{ type: 'add_clip', clip, trackId }, '在主画面 0:12 加入「海边日落」'],
  [{ type: 'remove_clip', clipId }, '删除「海边日落」'],
  [{ type: 'move_clip', clipId, trackId, startTick: 900000 }, '把「海边日落」移到主画面 0:15'],
  [{ type: 'trim_clip', clipId, range }, '把「海边日落」调整为 0:12–0:18'],
  [
    { type: 'split_clip', clipId, atTick: 900000, newClipId: 'private-split' },
    '在 0:15 把「海边日落」切成两段',
  ],
  [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }, '改为 9:16 竖屏'],
  [{ type: 'set_work_title', title: '海边日落', titleSource: 'director' }, '标题改为「海边日落」'],
  [
    { type: 'set_cut', cut: { id: 'private-cut', title: '海边', segments: [range] } },
    '保存精华版「海边」',
  ],
  [{ type: 'remove_cut', cutId: 'private-cut' }, '删除精华版'],
  [
    { type: 'set_visual_theme', visualTheme: WORK_VISUAL_THEME_PRESETS[0].theme },
    '把成片风格改为暗黑流光',
  ],
  [
    {
      type: 'apply_style_kit',
      styleKitId: 'style_deep_space',
      visualTheme: WORK_VISUAL_THEME_PRESETS[0].theme,
    },
    '把整片风格切换为「深空流光」',
  ],
  [
    { type: 'add_take', clipId, take: { ...take, payload: { ...take.payload, words: [] } } },
    '给「海边日落」做一个新版本',
  ],
  [{ type: 'switch_take', clipId, takeId }, '把「海边日落」换成「暖色版」'],
  [{ type: 'remove_take', clipId, takeId }, '删除「海边日落」的「暖色版」'],
  [
    {
      type: 'set_anchor',
      clipId,
      anchor: { targetClipId: transition.toClipId, cueId: 'private-cue', offsetTicks: 0 },
    },
    '让「海边日落」跟随「晚霞」移动',
  ],
  [
    {
      type: 'set_transform',
      clipId,
      aspectRatio: '16:9',
      transform: {
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        rotationDegrees: 0,
        opacity: 1,
        blendMode: 'normal',
        fit: 'cover',
      },
    },
    '调整「海边日落」在 16:9 画面中的位置和大小',
  ],
  [{ type: 'add_effect', clipId, effect }, '给「海边日落」加上调色（海风胶片）'],
  [{ type: 'update_effect', clipId, effect }, '调整「海边日落」的调色（海风胶片）'],
  [{ type: 'remove_effect', clipId, effectId: effect.id }, '去掉「海边日落」的调色（海风胶片）'],
  [{ type: 'add_transition', transition }, '在「海边日落」和「晚霞」之间加甩镜转场'],
  [{ type: 'update_transition', transition }, '调整「海边日落」和「晚霞」之间的甩镜转场'],
  [
    { type: 'remove_transition', transitionId: transition.id },
    '去掉「海边日落」和「晚霞」之间的甩镜转场',
  ],
  [
    {
      type: 'update_primitive',
      clipId,
      takeId,
      object: { id: 'private-object', kind: 'callout_card', title: '日落', body: '海边' },
    },
    '修改「海边日落」中的画面元素',
  ],
  [{ type: 'add_annotation', annotation }, '在 0:15 添加批注“这里慢一点”'],
  [
    { type: 'update_annotation', annotation: { ...annotation, status: 'resolved' } },
    '把批注“这里慢一点”标为已处理',
  ],
  [
    { type: 'add_track', track: { id: 'private-track', kind: 'audio', title: '转场音效' } },
    '新增一条音效轨',
  ],
  [{ type: 'set_track_audio', trackId: 'private-bgm', gainDb: -6 }, '底乐轨音量 −6 dB'],
  [
    { type: 'set_audio_mix', audioMix: { duckingEnabled: true, duckingGainDb: -9 } },
    '有人说话时自动调低底乐（−9 dB）',
  ],
  [
    { type: 'set_pronunciation_dict', rules: [{ id: 'private-rule', term: '行', reading: '航' }] },
    '更新读音词典，共 1 条读音',
  ],
  [
    {
      type: 'set_media_playback',
      clipId,
      takeId,
      playback: { mode: 'play', speed: 2, reverse: true, loop: true },
    },
    '把「海边日落」改为 2 倍速、倒放、循环',
  ],
];

it('覆盖导演可提交的每一种命令', () => {
  expect(examples.map(([cmd]) => cmd.type).sort()).toEqual(
    ProposedCommandSchema.options.map((schema) => schema.shape.type.value).sort(),
  );
});

it('换肤说明列出可选修改，未命名的个人风格不泄露内部标识', () => {
  const cmd = {
    type: 'apply_style_kit',
    styleKitId: 'user_private-kit',
    visualTheme: WORK_VISUAL_THEME_PRESETS[0].theme,
    preferredTransition: { type: 'fade', durationTicks: 12000 },
    skipLockedTransitions: true,
    audioMix: { duckingEnabled: true, duckingGainDb: -10 },
  } as const;
  expect(describeCommand(cmd)).toEqual({
    group: '成片风格',
    text: '切换整片风格',
    detail: '更新未定稿转场，调整人声闪避',
  });
  expect(describeCommand({ ...cmd, styleKitName: '夜航' }).text).toBe('把整片风格切换为「夜航」');
});

it.each(examples)('转译为 %s 对应的人话', (command, text) => {
  const cmd = ProposedCommandSchema.parse(command);
  const row = describeCommand(cmd, view);
  expect(row.text).toBe(text);
  if (cmd.type === 'set_work_title') expect(row.group).toBe('标题');
  for (const description of [row, describeCommand(cmd)]) {
    expect(JSON.stringify(description)).not.toMatch(/private-|take|候选|\.staging|\w+_\w+/i);
  }
});

it('优先使用解析时间，标题空白、与编号相同或含路径时按位置说明', () => {
  const cmd = { type: 'remove_clip', clipId } as const;
  expect(describeCommand(cmd, view).detail).toBe('0:13–0:19');
  for (const title of ['', clipId, 'scenes/.staging/draft.ts']) {
    const tracks = [{ id: trackId, title: '', kind: 'main' as const, clips: [{ ...clip, title }] }];
    expect(describeCommand(cmd, { ...view, work: { ...view.work, tracks } }).text).toBe(
      '删除主画面第 1 段（0:13）',
    );
  }
  expect(describeCommand(cmd).text).toBe('删除这段内容');
});

it('同卡新建轨道和片段后能接着引用，非模板版本也能合并，错配版本保留单独说明', () => {
  const add = { type: 'add_take', clipId, take } as const;
  const change = { type: 'switch_take', clipId, takeId } as const;
  const rows = describeCommands([
    { type: 'add_track', track: { id: trackId, title: trackId, kind: 'overlay' } },
    { type: 'add_clip', clip, trackId },
    add,
    change,
  ]);
  expect(rows.map((row) => row.text)).toEqual([
    '新增一条叠加轨',
    '在叠加 0:12 加入「海边日落」',
    '给「海边日落」做了一个新版本并换上',
  ]);
  expect(describeCommands([add, { ...change, takeId: 'other' }])).toHaveLength(2);
  expect(describeCommands([add, { ...change, clipId: 'other' }])).toHaveLength(2);
  expect(trackName({ kind: 'cue', title: '' })).toBe('字幕');
  expect(trackName({ kind: 'voice', title: '' })).toBe('人声');
});

it('旧卡摘要中的路径、命令和编号不会出现在外层', () => {
  for (const summary of ['scenes/.staging/draft.ts', 'trim_clip', '调整 private-clip']) {
    expect(
      cardSummary(
        {
          cardId: 'id',
          summary,
          status: 'pending',
          commands: [{ type: 'trim_clip', clipId, range }],
          stagingScenePaths: [],
          tunableParams: [],
        },
        view,
      ),
    ).toBe('把「海边日落」调整为 0:12–0:18');
  }
});

it('两段交错提交新版本时分别配对，删除后的切换不合并', () => {
  const add = { type: 'add_take', clipId, take } as const;
  const change = { type: 'switch_take', clipId, takeId } as const;
  const other = transition.toClipId;
  expect(
    describeCommands(
      [add, { ...add, clipId: other }, change, { ...change, clipId: other }],
      view,
    ).map((row) => row.text),
  ).toEqual(['给「海边日落」做了一个新版本并换上', '给「晚霞」做了一个新版本并换上']);
  expect(
    describeCommands([add, { type: 'remove_take', clipId, takeId }, change], view),
  ).toHaveLength(3);
});

it('摘要中的转场编号也回退为具体动作', () => {
  expect(
    cardSummary(
      {
        cardId: 'id',
        summary: '添加 private-transition',
        status: 'pending',
        commands: [{ type: 'add_transition', transition }],
        stagingScenePaths: [],
        tunableParams: [],
      },
      view,
    ),
  ).toBe('在「海边日落」和「晚霞」之间加甩镜转场');
});

it('新增画面和原位换版本都按采用的候选说明原声', () => {
  const movie = {
    ...take,
    payload: {
      kind: 'media',
      stream: 'visual',
      assetId: 'v',
      sourceAudio: { mode: 'on', assetId: 'voice' },
    },
  } as const;
  const rows = describeCommands([
    { type: 'add_clip', trackId, clip: { ...clip, takes: [movie] } },
    { type: 'add_take', clipId, take: movie },
    { type: 'switch_take', clipId, takeId },
  ]);
  expect(rows.map((r) => r.text.endsWith('（含原声）'))).toEqual([true, true]);
  expect(describeCommand({ type: 'add_clip', trackId, clip }).text).not.toContain('含原声');
});

it('点击推近与原声并列说明，手工推近不计入自动补全数量', () => {
  const movie = {
    ...take,
    payload: {
      kind: 'media',
      stream: 'visual',
      assetId: 'v',
      sourceAudio: { mode: 'on', assetId: 'voice' },
    },
  } as const;
  const zoom = {
    kind: 'zoom',
    scale: 1.35,
    range: effect.range,
    region: { x: 0.45, y: 0.45, width: 0.1, height: 0.1 },
  } as const;
  const describe = (...ids: string[]) =>
    describeCommand(
      {
        type: 'add_clip',
        trackId,
        clip: { ...clip, takes: [movie], effects: ids.map((id) => ({ ...zoom, id })) },
      },
      view,
    ).text;
  expect(describe('manual')).toBe('在主画面 0:12 加入「海边日落」（含原声）');
  expect(describe(CLICK_ZOOM_ID_PREFIX + '1', CLICK_ZOOM_ID_PREFIX + '2')).toBe(
    '在主画面 0:12 加入「海边日落」（含原声）（含点击推近 2 处）',
  );
});

it.each([
  ['overlay_phone_mockup', {}, 0, '手机样机'],
  ['overlay_laptop_mockup', {}, 0, '笔记本样机'],
  ['overlay_split_screen', {}, 0, '左右分屏'],
  ['overlay_split_screen', { direction: 'horizontal', divider: true }, 0, '左右分屏'],
  ['overlay_split_screen', { direction: 'vertical', divider: false }, 1, '上下分屏'],
  ['overlay_picture_in_picture', { placement: 'bottom_left' }, 1, '画中画小窗'],
] as const)('同卡双画幅定位只说明一次放进%s', (templateId, props, index, label) => {
  const payload = {
    kind: 'custom_scene',
    runtime: 'canvas2d',
    templateId,
    props,
    path: 'scenes/device.ts',
  } as const;
  const layout = containerLayout(templateId, props);
  const moves = (['16:9', '9:16'] as const).map((aspectRatio) => {
    const box = layout[aspectRatio][index];
    if (!box) throw Error('缺少洞口');
    return {
      type: 'set_transform',
      clipId,
      aspectRatio,
      transform: { ...box, rotationDegrees: 0, opacity: 1, fit: 'cover', blendMode: 'normal' },
    } as const;
  });
  const commands = [
    { type: 'add_clip', trackId, clip: { ...clip, id: 'frame', takes: [{ ...take, payload }] } },
    ...moves,
  ] satisfies ProposedCommand[];
  const rows = describeCommands(commands, view);
  if (templateId === 'overlay_split_screen') {
    const portrait = describeCommands(commands, {
      ...view,
      work: { ...view.work, aspectRatio: '9:16' },
    });
    const expected = 'direction' in props ? label : '上下分屏';
    expect(portrait[1]?.text).toBe('把「海边日落」放进' + expected);
  }
  expect(rows.map((row) => row.text)).toEqual([expect.any(String), '把「海边日落」放进' + label]);
  expect(describeCommands(moves, view)).toHaveLength(2);
});

it('试看和接受后仍用卡内旧稿、轨道名，按 12 字截断，撤销摘要点名短号', () => {
  const command = {
    type: 'edit_take',
    clipId,
    takeId,
    text: '这是修改以后的台词正文第十三字',
  } as const;
  const context = [
    { commandIndex: 0, baseText: '这是修改以前的台词正文第十三字' },
    { commandIndex: 1, trackTitle: '临时轨' },
  ];
  expect(
    describeCommands([command, { type: 'remove_track', trackId: 'gone' }], view, context),
  ).toMatchObject([
    { text: '把「这是修改以前的台词正文第…」改成「这是修改以后的台词正文第…」' },
    { text: '删除空轨道「临时轨」' },
  ]);
  expect(describeCommand({ ...command, text: '海边', secondaryText: 'Beach' }, view).text).toBe(
    '把副文改成「Beach」',
  );
  expect(
    cardSummary({
      cardId: 'undo',
      undoOfCardId: 'abc12345-original',
      status: 'pending',
      summary: '撤销 #abc12345：缩短片头',
      commands: [],
      tunableParams: [],
      stagingScenePaths: [],
    }),
  ).toBe('撤销 #abc12345：缩短片头');
});

it.each([
  ['overlay_news_bug', { title: '晚间新闻' }, '加新闻角标「晚间新闻」'],
  ['overlay_news_ticker', { items: ['甲', '乙'] }, '加滚动快讯（2 条）'],
  ['overlay_quote_card', { author: '李明' }, '加引语卡「李明」'],
  ['overlay_part_callout', { title: '调焦环' }, '标注部件「调焦环」'],
  ['overlay_spec_card', { title: '镜头规格' }, '加参数卡「镜头规格」'],
  ['overlay_price_tag', { price: 29.9 }, '加价格标签 ¥29.90'],
  ['overlay_price_tag', { price: 59, currency: '€' }, '加价格标签 €59'],
] as const)('%s 在新增和原位替换时显示具体包装内容', (templateId, props, label) => {
  const overlay = {
    ...take,
    payload: {
      kind: 'custom_scene',
      runtime: 'canvas2d',
      path: 'scenes/frame.ts',
      templateId,
      props,
    },
  } as const;
  expect(
    describeCommand({ type: 'add_clip', trackId, clip: { ...clip, takes: [overlay] } }, view).text,
  ).toBe('在主画面 0:12 ' + label);
  expect(describeCommand({ type: 'add_take', clipId, take: overlay }, view).detail).toContain(
    label,
  );
});

it('过滤带内部路径的摘要时保留自动避让说明', () => {
  expect(
    cardSummary(
      {
        cardId: 'id',
        summary: 'scenes/.staging/draft.ts（已避开人物）',
        status: 'pending',
        commands: [],
        stagingScenePaths: ['scenes/.staging/draft.ts'],
        tunableParams: [],
      },
      view,
    ),
  ).toBe('新建一个画面（已避开人物）');
});

it('改值卡面最多列五个标题，定稿优先点名，原始上下文保留全部片段', () => {
  const cmd = {
    type: 'set_variable',
    variable: { id: 'price', label: '售价', value: 199 },
  } as const;
  const clips = ['A', 'B', 'C', 'D', 'E', 'F'].map((letter) => ({
    id: 'id' + letter,
    title: '片段' + letter,
    locked: false,
  }));
  const describe = (count: number) =>
    describeCommand(cmd, view, undefined, { commandIndex: 0, affectedClips: clips.slice(0, count) })
      .text;
  expect(describe(3)).toBe('把「售价」改成 199，影响 3 处：片段A、片段B、片段C');
  expect(describe(5)).toBe('把「售价」改成 199，影响 5 处：片段A、片段B、片段C、片段D、片段E');
  const card = {
    summary: '调整',
    commands: [cmd],
    status: 'pending',
    cardId: 'test',
    tunableParams: [],
    stagingScenePaths: [],
    commandContext: [{ commandIndex: 0, affectedClips: clips }],
  } as const;
  expect(cardSummary(card, view)).toBe(
    '把「售价」改成 199，影响 6 处：片段A、片段B、片段C、片段D、片段E等 6 处',
  );
  const last = clips.at(-1);
  if (!last) throw new Error('缺少第六处引用');
  last.locked = true;
  expect(cardSummary(card, view)).toContain('片段F（已定稿）');
  expect(clips.map((c) => c.title)).toEqual(['片段A', '片段B', '片段C', '片段D', '片段E', '片段F']);
});

it('价格标签按作品变量显示货币，新增、替换和同卡改值都用代入后的价格', () => {
  const variable = { id: 'currency', label: '货币', value: '$' };
  const priced = { ...view, work: { ...view.work, variables: [variable] } };
  const overlay = {
    ...take,
    payload: {
      kind: 'custom_scene',
      runtime: 'canvas2d',
      path: 'scenes/tag.ts',
      templateId: 'overlay_price_tag',
      props: { price: 99, currency: { $var: variable.id } },
    },
  } as const;
  const add = { type: 'add_clip', trackId, clip: { ...clip, takes: [overlay] } } as const;
  const replace = { type: 'add_take', clipId, take: overlay } as const;
  expect(describeCommand(add, priced).text).toContain('加价格标签 $99');
  expect(describeCommand(replace, priced).detail).toContain('加价格标签 $99');
  expect(
    describeCommands([replace, { type: 'switch_take', clipId, takeId }], priced)[0]?.detail,
  ).toContain('$99');
  expect(describeCommands([{ type: 'set_variable', variable }, add], view)[1]?.text).toContain(
    '$99',
  );
  expect(describeCommand(add, view).text).not.toContain('¥99');
});
