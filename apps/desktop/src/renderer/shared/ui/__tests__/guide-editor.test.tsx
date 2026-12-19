import { filterGuides } from '../guides/GuideFilter';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { LibraryGuideSchema, type LibraryGuide } from '@linetest/contracts';
import { guideFromDraft, startDraft } from '../guides/guide-draft';
import { GuidePanel, type Panel } from '../guides/GuidePanel';

const source: LibraryGuide = {
  id: 'lt-halftone',
  builtin: true,
  name: '撞色网点 · 音乐海报',
  description: '节拍海报',
  cover: 'data:image/jpeg;base64,/9j/2Q==',
  previewRevision: 11,
  body: '沿用撞色网点海报画件。\n\n换题示例\n\n给唱片店做个开场。',
  design: { componentId: 'html_halftone_poster', styleKitId: 'style_riso', aspectRatio: '9:16' },
};
const text = '做一张蓝白套印的陶艺市集海报，主图是一只陶碗。';

function panel(state: Panel, origin: 'center' | 'work' | 'creation' = 'center') {
  return renderToStaticMarkup(
    <GuidePanel
      panel={state}
      origin={origin}
      guides={[source, { id: 'mine', name: '旅行', body: '慢一点。', description: '风景' }]}
      send={vi.fn()}
      choose={vi.fn()}
      back={vi.fn()}
      show={vi.fn()}
    />,
  );
}

it('选择页区分可复用的动效和文字指导，空白排在第一位', () => {
  const html = panel('new');
  expect(html.indexOf('空白模板')).toBeLessThan(html.indexOf('基于模板 撞色网点'));
  expect(html).toContain('沿用排版和动效');
  expect(html).toContain('我的模板');
  expect(html).toContain('基于模板 旅行');
  expect(html).toContain('只参考文字');
  expect(html).not.toContain('<textarea');
});

it('副本直接进入编辑，原指导折叠展示，原样片和设计继承均明示', () => {
  const html = panel({ copy: source });
  expect(html).toContain('原版封面');
  expect(html).toContain('原版样片仅供参考，不会复制');
  expect(html).toContain('你想改什么？');
  expect(html).toContain('撞色套印');
  expect(html).toContain('撞色网点海报');
  expect(html).toMatch(/aria-checked="true"/);
  expect(html).toMatch(/aria-pressed="true"[^>]*>竖屏 9:16/);
  expect(html).toMatch(/aria-expanded="false"[^>]*>.*原模板指导/);
  expect(html).toContain(source.body);
});

it('从空白写一句话直接保存，生成名称和简介，不附设计或示例媒体', () => {
  const draft = startDraft(undefined, false);
  draft.text = '  先拍手上的泥，慢慢拉远。  ';
  expect(guideFromDraft(draft, undefined, 'mine')).toEqual({
    id: 'mine',
    name: '先拍手上的泥',
    description: '先拍手上的泥，慢慢拉远。',
    body: '先拍手上的泥，慢慢拉远。',
  });
});

it('改编保留画件和风格，可单改画幅，正文可再次拆开，连续编辑不堆叠标题', () => {
  const draft = startDraft(source, false);
  expect(draft.text).toBe('');
  draft.text = text;
  draft.aspect = '16:9';
  const saved = LibraryGuideSchema.parse(guideFromDraft(draft, source, 'copy'));
  expect(saved.design).toEqual({ ...source.design, aspectRatio: '16:9' });
  expect(source.design?.aspectRatio).toBe('9:16');
  expect(saved.cover).toBe(source.cover);
  expect(saved).not.toHaveProperty('builtin');
  expect(saved).not.toHaveProperty('previewRevision');
  const detail = panel({ detail: saved });
  expect(detail).toContain('默认横屏');
  expect(detail).not.toContain('样片');
  expect(saved.body.indexOf(text)).toBeLessThan(saved.body.indexOf(source.body));
  const reopened = startDraft(saved, true);
  expect(reopened).toMatchObject({ text, reference: source.body });
  expect(guideFromDraft(reopened, saved, saved.id)).toEqual(saved);
  expect(guideFromDraft(startDraft(saved, false), saved, 'second').body).toBe(saved.body);
  const html = panel({ edit: saved });
  expect(html).toContain('已使用它的作品不受影响');
  expect(html).not.toContain('保存并新建作品');
});

it('复制含表情的长名称时，自动名称符合长度限制且不拆开字符', () => {
  const original = { ...source, name: '🎬'.repeat(30) };
  const copy = guideFromDraft(startDraft(original, false), original, 'copy');
  expect(LibraryGuideSchema.parse(copy).name).toBe('🎬'.repeat(27) + ' · 副本');
});

it.each(['', text])(
  '只参考文字时移除设计，原文里的画件要求不再优先，重开后不丢原文（%s）',
  (input) => {
    const draft = startDraft(source, false);
    draft.text = input;
    draft.inherit = false;
    const saved = guideFromDraft(draft, source, 'words');
    expect(saved).not.toHaveProperty('design');
    expect(saved.body).toContain('不套用其中的画件');
    expect(startDraft(saved, true).reference).toBe(source.body);
    expect(guideFromDraft(startDraft(saved, true), saved, 'words')).toEqual(saved);
  },
);

it('用户修改了分隔标题时按整篇文字编辑，不能丢弃后半段', () => {
  const item = {
    id: 'essay',
    name: '手写',
    description: '手写',
    body: '## 我的改动\n\n文字\n\n## 我的分镜\n\n说明',
  };
  const draft = startDraft(item, true);
  expect(draft.text).toEqual(item.body);
  expect(guideFromDraft(draft, item, item.id)).toEqual(item);
});

it('分类与搜索相交，计数随关键词变动，未分类和已归类的个人模板均可找回', () => {
  const all: LibraryGuide[] = [
    { ...source, category: '活动宣传' },
    { ...source, id: 'diff', name: '代码改错', description: 'JS', category: '技术科普' },
    { id: 'custom', name: '我的代码', description: 'JS', body: '前后对照', category: '技术科普' },
    { id: 'travel', name: '旅行', description: '江南', body: '风景' },
  ];
  const result = filterGuides(all, '活动宣传', ' js ');
  expect(result.items).toEqual([]);
  expect(result.counts).toEqual([
    { key: '全部', count: 2 },
    { key: '技术科普', count: 2 },
    { key: '活动宣传', count: 0 },
    { key: '我的模板', count: 1 },
  ]);
  expect(filterGuides(all, '技术科普', '对照').items.map((x) => x.id)).toEqual(['custom']);
  expect(filterGuides(all, '我的模板', '').items.map((x) => x.id)).toEqual(['custom', 'travel']);
  expect(filterGuides([source], '我的模板', '').current).toBe('全部');
  expect(filterGuides(all, '全部', '技术科普').items).toHaveLength(2);
});

it('改编继承模板分类，取消分类后仍能保存，只有中心的内置选题可以预填首句', () => {
  const tech: LibraryGuide = {
    ...source,
    category: '技术科普',
    body: '介绍\n\n换题示例\n\n- 找到数字 13\n- 解释比较次数',
  };
  const draft = startDraft(tech, false);
  expect(guideFromDraft(draft, tech, 'second').category).toBe('技术科普');
  draft.category = undefined;
  const personal = guideFromDraft(draft, tech, 'second');
  expect(personal).not.toHaveProperty('category');
  const html = panel({ detail: tech });
  expect(html).toContain('从一个选题开始');
  expect(html).toMatch(/>找到数字 13<svg/);
  expect(panel({ detail: personal })).not.toContain('从一个选题开始');
  for (const origin of ['creation', 'work'] as const)
    expect(panel({ detail: tech }, origin)).not.toContain('从一个选题开始');
});
