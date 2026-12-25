import {
  ACTIVE_BUILTIN_HTML_TEMPLATE_IDS,
  BUILTIN_HTML_TEMPLATE_METAS,
  BUILTIN_STYLE_KITS,
  CONTAINER_TEMPLATE_IDS,
  NEWS_PRODUCT_OVERLAY_IDS,
  TemplateCatalogSnapshotSchema,
  COLOR_GRADE_PRESETS,
} from '@linetest/contracts';
import { expect, it, vi } from 'vitest';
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

it('元素库未载入模板目录时仅展示基础原语卡片，不回退旧静态目录或不可编辑的科幻原语', () => {
  const { html } = renderActions(<ComponentsTab />);
  const sections = html.split(/<h3>(.*?)<\/h3>/).slice(1);
  expect(sections.filter((_, i) => i % 2 === 0)).toEqual([
    '常用标注与引用',
    '数据与对比',
    '贴纸与叙事',
    '代码与原理',
  ]);
  expect(
    sections
      .filter((_, i) => i % 2 === 1)
      .map((section) => Array.from(section.matchAll(/data-kind="([^"]+)"/g), (match) => match[1])),
  ).toEqual([
    ['callout_card', 'quote_card', 'pip_frame', 'narration'],
    ['data_chart', 'compare_table', 'metric_hud'],
    ['mascot_badge', 'kanban_board'],
    ['code_stepper', 'terminal_box', 'diagram_graph', 'queue_track', 'matrix_grid', 'math_formula'],
  ]);
  expect(html).toContain('进阶：代码、原理与 3D 舞台');
  expect(html).not.toContain('科幻原语');
  expect(html).not.toContain('>Three.js</small>');
  expect(html).not.toContain('>Canvas 2D</small>');
  checkGallery(html, Object.keys(ELEMENT_CLIP_NAMES).length, 1);
  expect(html).not.toContain('镜头放大');
  expect(html).not.toContain('叠化');
  expect(html).not.toContain('在线素材与生成');
  for (const name of Object.values(ELEMENT_CLIP_NAMES)) expect(html).toContain(name);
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

it('转场抽屉展示十七种转场', () => {
  const { html } = renderActions(<TransitionsTab />);
  checkGallery(html, 17);
  expect(Object.keys(TRANSITIONS)).toHaveLength(17);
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
  expect(html).not.toContain('data-sfx-id=');
});

const thumbnailDataUrl = 'data:image/webp;base64,AQID';
const templates = TemplateCatalogSnapshotSchema.parse({
  styleKits: BUILTIN_STYLE_KITS,
  components: [
    ...BUILTIN_HTML_TEMPLATE_METAS,
    {
      ...BUILTIN_HTML_TEMPLATE_METAS[0],
      id: 'personal',
      name: '手写版',
      source: 'user',
      thumbnailDataUrl,
    },
    ...[...NEWS_PRODUCT_OVERLAY_IDS, ...CONTAINER_TEMPLATE_IDS].map((id) => ({
      ...BUILTIN_HTML_TEMPLATE_METAS[0],
      id,
      name: id,
      legacySceneTemplateId: id,
      runtime: 'canvas2d',
      category: CONTAINER_TEMPLATE_IDS.some((entry) => entry === id) ? 'container' : 'overlay',
      opaqueBackdrop: false,
      trackPreference: 'overlay',
    })),
  ],
});

it('风格包按作品标记当前，展示四色，换肤和请导演换肤各自独立', () => {
  const props = resourceProps();
  const suggest = vi.fn();
  const templateContext = { styleKitId: 'style_warm_film' };
  const view = { ...props.view, work: { ...props.view.work, templateContext } };
  const { html, click } = renderActions(
    <ComponentsTab
      {...props}
      view={view}
      templates={templates}
      onUseTemplateWithDirector={suggest}
    />,
  );
  expect(html.match(/data-current="true"/g)).toHaveLength(1);
  expect(html).toMatch(/温暖胶片 <span[^>]*>当前/);
  expect(templates.styleKits).toHaveLength(25);
  expect(html).toMatch(/aria-expanded="false"[^>]*>.*成片风格包 · 温暖胶片<\/button>/);
  for (const kit of templates.styleKits) {
    for (const color of Object.values(kit.palettePreview))
      expect(html).toContain('background-color:' + color);
    expect(html).toContain(kit.tagline);
    click('换风格 ' + kit.name);
    expect(props.send).toHaveBeenLastCalledWith({ type: 'apply_style_kit', styleKitId: kit.id });
  }
  click('让导演换肤 深空流光');
  expect(suggest).toHaveBeenCalledExactlyOnceWith('请将成片风格换为「深空流光」。', {
    kind: 'template',
    templateKind: 'style_kit',
    templateId: 'style_deep_space',
    label: '风格：深空流光',
  });
  expect(props.send).toHaveBeenCalledTimes(templates.styleKits.length);
});

it('个人模板置顶、按创作意图分组且自动隐藏历史退役项，全部活跃画件可拖拽并附带结构化芯片', () => {
  const props = resourceProps();
  const suggest = vi.fn();
  const { html, click } = renderActions(
    <ComponentsTab {...props} templates={templates} onUseTemplateWithDirector={suggest} />,
  );
  expect(html).toMatch(/我的模板.*手写版.*标题与章节.*口播与人物.*数据与产品.*素材容器/);
  expect(html).toContain('src="' + thumbnailDataUrl + '"');
  expect(ACTIVE_BUILTIN_HTML_TEMPLATE_IDS).toHaveLength(30);
  expect(html).not.toContain('data-kind="html_vlog_film_diary"');
  expect(html).not.toContain('data-kind="html_vlog_dv_finder"');
  for (const item of templates.components.filter((c) => c.catalogTier !== 'legacy')) {
    expect(html).toContain('data-kind="' + item.id + '"');
  }
  click('让导演用 节奏大字报');
  expect(suggest).toHaveBeenCalledExactlyOnceWith(
    '请使用画件模板「节奏大字报」（html_kinetic_headline）制作下一段画面：',
    {
      kind: 'template',
      templateKind: 'component',
      templateId: 'html_kinetic_headline',
      label: '模板：节奏大字报',
    },
  );
  expect(props.send).not.toHaveBeenCalled();
  click('插入 节奏大字报');
  expect(props.send).toHaveBeenCalledExactlyOnceWith({
    type: 'insert_component_template',
    templateId: 'html_kinetic_headline',
  });
  click('插入 手写版');
  expect(props.send).toHaveBeenLastCalledWith({
    type: 'insert_component_template',
    templateId: 'personal',
  });
});

it('试看时不能换风格、插入或拖拽，仍可先写导演草稿', () => {
  const props = resourceProps('preview');
  const suggest = vi.fn();
  const { html, click } = renderActions(
    <ComponentsTab {...props} templates={templates} onUseTemplateWithDirector={suggest} />,
  );
  expect(html).not.toContain('draggable="true"');
  expect(() => click('换风格 工程蓝图')).toThrow('无法点击');
  expect(() => click('插入 手写版')).toThrow('无法点击');
  click('让导演用 手写版');
  expect(suggest).toHaveBeenCalledOnce();
  expect(props.send).not.toHaveBeenCalled();
});
