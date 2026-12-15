import { COLOR_GRADE_PRESETS, SCENE_TEMPLATE_CATALOG } from '@linetest/contracts';
import { expect, it } from 'vitest';
import { ComponentsTab } from '../tabs/ComponentsTab';
import { EffectsTab } from '../tabs/EffectsTab';
import { TransitionsTab } from '../tabs/TransitionsTab';
import { AudioTab } from '../tabs/AudioTab';
import { ELEMENT_CLIP_NAMES, TRANSITIONS } from '../../../shared/model';
import { renderActions, resourceProps } from './resource-fixture';

function checkGallery(html: string, count: number, extraButtons = 0) {
  const cards = html.match(/<article[^>]+data-kind="[^"]+"[^>]*>[\s\S]*?<\/article>/g);
  expect(cards).toHaveLength(count);
  for (const card of cards ?? []) {
    expect(card).toContain('<svg');
    expect(card).toContain('aria-description="');
    expect(card).toContain('draggable="true"');
    expect(card).toContain('+ 选用');
  }
  expect(html.match(/<button\b/g)).toHaveLength(count + extraButtons);
  expect(html).not.toMatch(/点击应用|同步到全部主画/);
}

it('元素库优先展示实拍透明包装与常用卡片，进阶代码/原理/3D 收进折叠区且隐藏渲染引擎术语', () => {
  const { html } = renderActions(<ComponentsTab />);
  const sections = html.split(/<h3>(.*?)<\/h3>/).slice(1);
  expect(sections.filter((_, i) => i % 2 === 0)).toEqual([
    '实拍透明包装',
    '常用标注与引用',
    '数据与对比',
    '贴纸与叙事',
    '代码与原理',
    '3D 与动效舞台',
    '原理模板',
    '科幻原语',
  ]);
  const overlayIds = SCENE_TEMPLATE_CATALOG.filter((t) => t.category === 'overlay').map(
    (t) => t.id,
  );
  const stageIds = SCENE_TEMPLATE_CATALOG.filter((t) => t.category === 'stage').map((t) => t.id);
  const principleIds = SCENE_TEMPLATE_CATALOG.filter((t) => t.category === 'principle').map(
    (t) => t.id,
  );
  expect(
    sections
      .filter((_, i) => i % 2 === 1)
      .map((section) => Array.from(section.matchAll(/data-kind="([^"]+)"/g), (match) => match[1])),
  ).toEqual([
    overlayIds,
    ['callout_card', 'quote_card', 'pip_frame', 'narration'],
    ['data_chart', 'compare_table', 'metric_hud'],
    ['mascot_badge', 'kanban_board'],
    ['code_stepper', 'terminal_box', 'diagram_graph', 'queue_track', 'matrix_grid', 'math_formula'],
    stageIds,
    principleIds,
    ['wire_sphere', 'dial_gauge', 'terrain_peak', 'formula_card'],
  ]);
  expect(html).toContain('进阶：代码、原理与 3D 舞台');
  expect(html).not.toContain('>Three.js</small>');
  expect(html).not.toContain('>Canvas 2D</small>');
  checkGallery(html, Object.keys(ELEMENT_CLIP_NAMES).length + SCENE_TEMPLATE_CATALOG.length + 4, 1);
  expect(html).not.toContain('镜头放大');
  expect(html).not.toContain('叠化');
  expect(html).not.toContain('在线素材与生成');
  for (const name of [
    ...Object.values(ELEMENT_CLIP_NAMES),
    '线框球体',
    '刻度仪表',
    '地形山峰',
    '科幻公式卡',
  ])
    expect(html).toContain(name);
  for (const template of SCENE_TEMPLATE_CATALOG) {
    expect(html).toContain(template.label);
    expect(html).toContain(template.description);
  }
});

it('特效抽屉按分组展示视觉特效和全部调色预设', () => {
  const { html } = renderActions(<EffectsTab />);
  checkGallery(html, 13);
  expect(html).toContain('<h3>电影调色</h3>');
  for (const { label, id, description } of COLOR_GRADE_PRESETS) {
    expect(html).toContain('data-kind="grade_' + id + '"');
    expect(html).toContain(label);
    expect(html).toContain(description);
  }
  for (const name of [
    '镜头放大',
    '聚光',
    '手绘圈注',
    '荧光笔高亮',
    '花括号标注',
    '印章标注',
    '光标强调',
    '隐私模糊',
  ])
    expect(html).toContain(name);
});

it('转场抽屉展示十四种转场', () => {
  const { html } = renderActions(<TransitionsTab />);
  checkGallery(html, 14);
  expect(Object.keys(TRANSITIONS)).toHaveLength(14);
  for (const [kind, name] of Object.entries(TRANSITIONS)) {
    expect(html).toContain('data-kind="' + kind + '"');
    expect(html).toContain(name);
  }
});

it('音频抽屉默认分离音乐音效与 TTS 配音，导入仅登记素材', () => {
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
  expect(html).toContain('0:02');
  click('导入音频');
  expect(props.send).toHaveBeenCalledExactlyOnceWith({ type: 'import_asset' });
  expect(html).toContain('内置微音效');
  expect(html).toContain('弹出气泡');
});
