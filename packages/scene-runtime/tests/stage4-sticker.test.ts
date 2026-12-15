import { expect, it } from 'vitest';
import type { PrimitiveObject, SemanticAction } from '@linetest/contracts';
import {
  evalFrame,
  inspectFrameLayout,
  prepareWorkScenes,
  renderFrameToHtml,
} from '../src/index.js';
import type { FrameViewport } from '../src/core/frame-types.js';
import { action, clip, wide, tall, timelineFor, workFor, track } from './fixtures.js';

const moods = [
  'happy',
  'thinking',
  'confused',
  'sweat',
  'idea',
  'pray',
  'confident',
  'surprised',
] as const;
const mascotStyles = ['monocle', 'classic', 'minimal'] as const;

const mascotBase = {
  id: 'mascot',
  kind: 'mascot_badge',
  mood: 'happy',
  style: 'monocle',
  name: '讲师角色',
  speech: '先想清楚需求，再让 AI 动手',
} satisfies PrimitiveObject;

const storyCard = {
  id: 'story',
  kind: 'kanban_board',
  layout: 'story_card',
  title: '用户故事结构化拆解',
  badge: 'STORY',
  columns: [
    {
      id: 'role',
      title: '作为',
      tag: '角色',
      tone: 'warm',
      cards: [{ id: 'c1', label: '工作永远做不完的打工人' }],
    },
    {
      id: 'goal',
      title: '我想要',
      tag: '功能',
      tone: 'cool',
      cards: [{ id: 'c2', label: '按重要性和紧急性筛选优先事项', highlight: true }],
    },
    {
      id: 'value',
      title: '以便',
      tag: '价值',
      tone: 'accent',
      cards: [{ id: 'c3', label: '让有限精力发挥最大产出' }],
    },
  ],
} satisfies PrimitiveObject;

const priorityBoard = {
  id: 'board',
  kind: 'kanban_board',
  layout: 'columns',
  title: '需求优先级看板',
  badge: 'MVP',
  columns: [
    {
      id: 'p0',
      title: 'P0',
      tag: 'must have',
      tone: 'warm',
      cards: [{ id: 'p0-1', label: '核心任务清单', body: '四象限排序', highlight: true }],
    },
    {
      id: 'p1',
      title: 'P1',
      tag: 'should have',
      tone: 'cool',
      cards: [
        { id: 'p1-1', label: '快捷键录入', body: '防打断收集' },
        { id: 'p1-2', label: '每日复盘统计' },
      ],
    },
    {
      id: 'p2',
      title: 'P2',
      tag: 'could have',
      tone: 'muted',
      cards: [{ id: 'p2-1', label: '完成动效反馈', body: '细节打磨' }],
    },
  ],
} satisfies PrimitiveObject;

async function sample(object: PrimitiveObject, actions: SemanticAction[] = [], light = false) {
  const work = workFor(
    track('main', clip('shot', { kind: 'primitive_scene', objects: [object], actions })),
  );
  if (light) {
    work.visualTheme = {
      ...work.visualTheme,
      background: '#f7f3ea',
      foreground: '#1c1917',
      accent: '#d97706',
    };
  }
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  return (f: number, view: FrameViewport = wide) => evalFrame(prepared, f, view);
}

it('mascot_badge 8 种情绪与 3 种造型在双画幅下零质检告警，且支持 step 切换情绪与乱序复现', async () => {
  for (const mood of moods) {
    for (const style of mascotStyles) {
      const at = await sample({ ...mascotBase, mood, style }, [], mood === 'idea');
      for (const view of [wide, tall]) {
        const frame = at(60, view);
        expect(inspectFrameLayout(frame), `${mood}/${style}`).toEqual([]);
        const svg = renderFrameToHtml(frame);
        expect(svg).toContain('data-element-id="mascot"');
        expect(svg).not.toMatch(/NaN|Infinity|undefined/);
      }
    }
  }
  const stepped = await sample(mascotBase, [
    action('mascot', 'step', { mood: 'idea' }, 24000),
    action('mascot', 'highlight', {}, 48000),
  ]);
  const before = renderFrameToHtml(stepped(4));
  const after = renderFrameToHtml(stepped(30));
  expect(after).not.toBe(before);
  // 灵光一现表情含金色灯泡元素。
  expect(after).toContain('#fde047');
  // 乱序回跳结果逐字符一致。
  stepped(90);
  expect(renderFrameToHtml(stepped(30))).toBe(after);
});

it('kanban_board 的 story_card 与 columns 在横竖画幅深浅主题下均零告警且支持动作聚焦', async () => {
  for (const light of [false, true]) {
    for (const board of [storyCard, priorityBoard]) {
      const at = await sample(
        board,
        [action(board.id, 'fill', {}, 12000), action(board.id, 'highlight', { index: 0 }, 36000)],
        light,
      );
      for (const view of [wide, tall]) {
        const frame = at(90, view);
        expect(inspectFrameLayout(frame), `${board.layout}/${String(light)}`).toEqual([]);
        const svg = renderFrameToHtml(frame);
        expect(svg).toContain(`data-element-id="${board.id}"`);
        expect(svg).not.toMatch(/NaN|Infinity|undefined/);
      }
      const mid = renderFrameToHtml(at(30));
      at(110);
      expect(renderFrameToHtml(at(30))).toBe(mid);
    }
  }
});

it('字幕 pill 胶囊模式在浅色主题下使用深灰圆角胶囊与统一亮白文字，不做逐词变色过渡', async () => {
  const work = workFor(
    track('main', clip('m', { kind: 'primitive_scene', objects: [storyCard], actions: [] })),
    track(
      'voice',
      clip('v', {
        kind: 'narration',
        text: '只占其中一小部分',
        words: [
          { id: 'w1', text: '只占', startTick: 0, endTick: 60000 },
          { id: 'w2', text: '其中一小部分', startTick: 60000, endTick: 120000 },
        ],
      }),
    ),
  );
  work.visualTheme = {
    background: '#f7f3ea',
    foreground: '#1c1917',
    accent: '#d97706',
    fontFamily: 'serif',
    presetId: 'draft_paper',
    surfacePattern: 'paper',
    subtitleStyle: 'pill',
  };
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  const frame = evalFrame(prepared, 30, wide);
  expect(inspectFrameLayout(frame)).toEqual([]);
  const svg = renderFrameToHtml(frame);
  expect(svg).toContain('fill="#18181b"');
  expect(svg).toContain('fill="#f8fafc"');
  expect(svg).toMatch(/rx="[1-9]/);
  // 胶囊字幕中所有文字均保持纯白，不会在朗读中闪烁成强调色。
  const subLayer = frame.layers.find((l) => l.trackKind === 'voice');
  const textParts = subLayer?.elements[0]?.parts.filter((p) => p.kind === 'text') ?? [];
  expect(textParts.every((p) => p.ink === 'foreground' && p.colorHex === '#f8fafc')).toBe(true);
});
