import { expect, it } from 'vitest';
import {
  ClipPayloadSchema,
  clipVariableReferences,
  PrimitiveSceneSchema,
  TimelineEditInputSchema,
  WorkDocumentSchema,
  resolveTemplateProps,
  type SceneTemplateId,
  type CustomScene,
} from '../src/index.js';
import { clip, work, narration } from './fixtures.js';

const price = { id: 'price', label: '售价', value: 199 };
const ref = { $var: 'price' };
const props = { price: ref };
const tag = {
  kind: 'custom_scene',
  templateId: 'overlay_price_tag',
  path: 'scenes/price.ts',
  props,
};
const document = {
  ...work,
  variables: [price],
  tracks: [
    {
      ...work.tracks[0],
      clips: [{ ...clip, takes: [...clip.takes, { id: 'b', label: '备选', payload: tag }] }],
    },
  ],
};

it('旧作品无须补表，保存不展开引用，未采用的候选也校验变量存在性与字段类型', () => {
  expect(WorkDocumentSchema.parse(work)).not.toHaveProperty('variables');
  expect(WorkDocumentSchema.parse(document)).toEqual(document);
  expect(() => WorkDocumentSchema.parse({ ...document, variables: undefined })).toThrow(
    /缓存入队.*props.price.*不存在/,
  );
  expect(() =>
    WorkDocumentSchema.parse({ ...document, variables: [{ ...price, value: '199' }] }),
  ).toThrow(/缓存入队.*props.price/);
  expect(WorkDocumentSchema.safeParse({ ...work, variables: [price, price] }).success).toBe(false);
  expect(
    WorkDocumentSchema.safeParse({ ...work, variables: [{ ...price, value: ref }] }).success,
  ).toBe(false);
});

it('引用只用于原语文字和数值，寻址、动作、旁白和字幕仍要求原类型', () => {
  const obj = { kind: 'callout_card', id: 'a', title: ref, body: '售价 {price} 元' };
  const scene = { kind: 'primitive_scene', objects: [obj], actions: [] };
  expect(PrimitiveSceneSchema.parse(scene)).toEqual(scene);
  for (const payload of [
    { ...scene, objects: [{ ...obj, id: ref }] },
    { ...scene, objects: [{ ...obj, title: { ...ref, default: 90 } }] },
    { ...scene, objects: [{ ...obj, title: { $var: ' ' } }] },
    {
      ...scene,
      objects: [
        {
          kind: 'pack_widget',
          id: 'a',
          packId: 'pack',
          widgetId: 'widget',
          params: { title: ref },
        },
      ],
    },
    {
      ...scene,
      actions: [
        {
          id: 'act',
          kind: 'step',
          targetId: 'a',
          timing: { atTick: 0 },
          durationTicks: 10,
          params: { value: ref },
        },
      ],
    },
    { ...narration, text: ref },
    { ...narration, secondaryText: ref },
  ])
    expect(ClipPayloadSchema.safeParse(payload).success).toBe(false);
});

it('模板按最终值校验多阶段、嵌套数值和文字，不能将选择器、开关和未知参数伪装成引用', () => {
  const variables = [price, { id: 'name', label: '型号', value: 'L2' }];
  const name = { $var: 'name' };
  const cases: [SceneTemplateId, CustomScene['props'], object][] = [
    ['overlay_price_tag', props, { price: 199, currency: '¥' }],
    ['overlay_split_screen', { firstLabel: name }, { firstLabel: 'L2' }],
    ['canvas_metric_hero', { beforeValue: ref, title: name }, { beforeValue: 199, title: 'L2' }],
    [
      'canvas_flow_pipeline',
      { nodes: [{ label: name }, { label: '出库' }] },
      { nodes: [{ label: 'L2' }, { label: '出库' }] },
    ],
    [
      'principle_token_stream',
      {
        stages: [
          {
            at: 0,
            props: {
              title: name,
              tokens: [{ state: 'accepted', text: name }],
              producer: '甲',
              beats: [ref],
            },
          },
        ],
      },
      {
        stages: [
          {
            at: 0,
            props: { title: 'L2', tokens: [{ state: 'accepted', text: 'L2' }], beats: [199] },
          },
        ],
      },
    ],
  ];
  for (const [id, input, expected] of cases)
    expect(resolveTemplateProps(id, input, variables)).toMatchObject(expected);
  for (const [id, input] of [
    ['overlay_price_tag', { price: { ...ref, other: true } }],
    ['overlay_price_tag', { price: 100, placement: name }],
    ['overlay_news_bug', { title: '快报', live: ref }],
    ['canvas_metric_hero', { beforeRatio: name }],
    ['canvas_chapter_title', { unknown: name }],
  ] as const)
    expect(() => resolveTemplateProps(id, input, variables)).toThrow();
});

it('命令请求不能伪造影响范围或用变量替换命令结构字段', () => {
  const set = { type: 'set_variable', variable: price };
  const proposal = { summary: '改价', commands: [set] };
  expect(TimelineEditInputSchema.parse(proposal).commands).toEqual([set]);
  for (const command of [
    { ...set, affectedClips: [] },
    { type: 'remove_variable', variableId: ref },
    { type: 'remove_clip', clipId: ref },
  ])
    expect(TimelineEditInputSchema.safeParse({ ...proposal, commands: [command] }).success).toBe(
      false,
    );
});

it('历史手写画面的 $var 只是普通 JSON，不参与变量索引与求值，新提案仍拒绝', () => {
  const literal = { config: { $var: 'my-json' } };
  const payload = { kind: 'custom_scene' as const, path: 'scenes/old.ts', props: literal };
  const take = { id: 'legacy', label: '手写', payload };
  const old = { ...clip, takes: [take], activeTakeId: take.id };
  const parsed = WorkDocumentSchema.parse({
    ...work,
    tracks: [{ ...work.tracks[0], clips: [old] }],
  });
  expect(parsed.tracks[0]?.clips[0]?.takes[0]?.payload).toEqual(payload);
  expect([...clipVariableReferences({ takes: [take] })]).toEqual([]);
  expect(resolveTemplateProps(undefined, literal, [])).toEqual(literal);
  for (const command of [
    { type: 'add_clip', clip: old, trackId: 'main' },
    { type: 'add_take', clipId: clip.id, take },
  ])
    expect(
      TimelineEditInputSchema.safeParse({ summary: '手写', commands: [command] }).success,
    ).toBe(false);
});
