import { COLOR_GRADE_PRESETS, SCENE_TEMPLATE_CATALOG } from '@linetest/contracts';
import { expect, it } from 'vitest';
import { ComponentsTab } from '../ComponentsTab';
import { EffectsTab } from '../EffectsTab';
import { TransitionsTab } from '../TransitionsTab';
import { AudioTab } from '../AudioTab';
import { ELEMENT_CLIP_NAMES, TRANSITIONS } from '../../../shared/model';
import { renderActions, resourceProps } from './resource-fixture';

function checkGallery(html: string, count: number) {
  const cards = html.match(/<article[^>]+data-kind="[^"]+"[^>]*>[\s\S]*?<\/article>/g);
  expect(cards).toHaveLength(count);
  for (const card of cards ?? []) {
    expect(card).toContain('<svg');
    expect(card).toMatch(/<small>[^<]+<\/small>/);
  }
  expect(html.match(/<button\b/g)).toHaveLength(count);
  expect(html.match(/>让导演用<\/button>/g)).toHaveLength(count);
  expect(html).not.toMatch(/draggable="true"|拖入|拖到|点击应用|同步到全部主画/);
}

it('元素库分组展示带 SVG 的只读卡片', () => {
  const { html } = renderActions(<ComponentsTab />);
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
  checkGallery(html, 40);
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
    const runtime = template.runtime === 'three' ? 'Three.js' : 'Canvas 2D';
    expect(html).toContain('>' + runtime + '</small>');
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

it('转场抽屉展示十三种转场', () => {
  const { html } = renderActions(<TransitionsTab />);
  checkGallery(html, 13);
  expect(Object.keys(TRANSITIONS)).toHaveLength(13);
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
  expect(html).toContain('00:02.000');
  click('导入音频');
  expect(props.send).toHaveBeenCalledExactlyOnceWith({ type: 'import_asset' });
  expect(html).toContain('内置微音效');
  expect(html).toContain('弹出气泡');
});
