import { readFileSync } from 'node:fs';
import {
  BGM_PRESET_CATALOG,
  EditingGuideTopicSchema,
  SCENE_TEMPLATE_CATALOG,
  SFX_PRESET_CATALOG,
  VideoToolSchemas,
  WORK_VISUAL_THEME_PRESETS,
  type EditingGuideTopic,
  type VideoToolName,
} from '@linetest/contracts';
import { expect, it } from 'vitest';
import { transpileCustomSceneSource } from '../custom-scene-compiler.js';
import { ACP_DIRECTOR_BOOTSTRAP, getEditingGuide } from '../editing-guide.js';

const skillDirectory = new URL('../../../../../skills/linetest-video-director/', import.meta.url);
const skill = readFileSync(new URL('SKILL.md', skillDirectory), 'utf8');

const TOPIC_TERMS: Record<EditingGuideTopic, string[]> = {
  workflow: [
    'propose_timeline_edit',
    'batch_synthesize_narration',
    'propose_audio_package',
    'preflight_export',
    'supersedesCardId',
    'withdraw_change_card',
    'propose_talking_head_cut',
    'propose_vlog_montage',
    'inspect_source_frames',
    'golden_hour',
    'night_glow',
    'overlay_keyword_pop',
    'overlay_talking_callout',
    'anchor',
    'secondaryText',
    'subtitleStyle: "cinema"',
    'linetest.json',
    '禁止直改',
    '解锁定稿',
    '~/.linetest/config.json',
    ...WORK_VISUAL_THEME_PRESETS.map(({ id }) => id),
  ],
  visual_direction: [
    'cosmic_scifi',
    'propose_scene_template',
    'propose_custom_scene',
    '18%',
    '3–5 秒',
  ],
  primitives: [
    'propose_primitive_scene',
    'propose_refresh_scene_templates',
    'pack_widget',
    'semantic_morph',
    ...SCENE_TEMPLATE_CATALOG.map(({ id }) => id),
  ],
  custom_scene: [
    'overlay_keyword_pop',
    'overlay_talking_callout',
    'overlay_vlog_title',
    'overlay_location_stamp',
    'overlay_letterbox_caption',
    'barHeightRatio',
    'revealMode',
    'read_custom_scene_source',
    'scenes/.staging/',
    'Math.random',
    'createComposer',
  ],
  timing_audio: [
    'pronunciationDict',
    'syncVisualTrack: true',
    'clampedMainClips',
    'beatsNeedRealign',
    'synthesize_narration',
    'propose_audio_package',
    'audioOffsetTicks',
    ...BGM_PRESET_CATALOG.map(({ id }) => id),
    ...SFX_PRESET_CATALOG.map(({ id }) => id),
  ],
  layout_qa: [
    'inspect_frames',
    '网格拼图',
    'cardId',
    'supersedesCardId',
    'withdraw_change_card',
    'PNG',
    'issues',
    'text_truncated',
    'outside_safe_area',
  ],
  capture_packaging: [
    'inspect_clip',
    'propose_trim_capture_idles',
    'enterFraction',
    'exitFraction',
  ],
  portrait_short: ['propose_portrait_reflow', 'propose_silent_pacing', 'blur_background', '20%'],
};

it.each(EditingGuideTopicSchema.options)('为 %s 返回可用的渐进指南', (topic) => {
  const guide = VideoToolSchemas.get_editing_guide.output.parse(getEditingGuide(topic));
  expect(guide.topic).toBe(topic);
  expect(guide.title.trim()).not.toBe('');
  expect(guide.markdown.length).toBeGreaterThan(300);
  for (const term of TOPIC_TERMS[topic]) expect(guide.markdown).toContain(term);
  const row = skill.split('\n').find((line) => line.startsWith('| `' + topic + '` '));
  const reference = row?.match(/\((references\/[^)]+\.md)\)/)?.[1];
  if (!reference) throw new Error('技能手册缺少主题参考 ' + topic);
  expect(guide.markdown).toBe(readFileSync(new URL(reference, skillDirectory), 'utf8').trim());
});

it('技能手册列出冻结契约中的全部主题与工具路由', () => {
  const entries = Array.from(skill.matchAll(/^\| `([a-z_]+)` +\|/gm), (match) => match[1]);
  expect(entries).toEqual([
    'topic',
    ...EditingGuideTopicSchema.options,
    ...Object.keys(VideoToolSchemas),
  ]);
});

it('指南中的工具调用 JSON 示例均通过对应的输入契约', () => {
  const tools: VideoToolName[] = [];
  for (const topic of EditingGuideTopicSchema.options) {
    const { markdown } = getEditingGuide(topic);
    // 编号列表里缩进的原语 JSON 是字段示例，独立 JSON 块由上一段引出完整的工具入参。
    for (const example of markdown.matchAll(/^```json\n([\s\S]*?)^```$/gm)) {
      const intro = markdown.slice(0, example.index).trimEnd().split('\n\n').at(-1) ?? '';
      const tool = [...intro.matchAll(/`([a-z_]+)`/g)]
        .map((match) => match[1])
        .find(
          (name): name is VideoToolName =>
            name !== undefined && Object.hasOwn(VideoToolSchemas, name),
        );
      if (!tool) throw new Error(`指南 ${topic} 的 JSON 示例缺少工具名`);
      VideoToolSchemas[tool].input.parse(JSON.parse(example[1] ?? ''));
      tools.push(tool);
    }
  }
  expect(tools).toEqual(expect.arrayContaining(['propose_effect', 'propose_audio_package']));
});

it('首轮引导保留边界和关键工具，中文篇幅受控', () => {
  const chineseCharacters = ACP_DIRECTOR_BOOTSTRAP.match(/\p{Script=Han}/gu)?.length ?? 0;
  expect(chineseCharacters).toBeGreaterThanOrEqual(320);
  expect(chineseCharacters).toBeLessThanOrEqual(420);
  expect(ACP_DIRECTOR_BOOTSTRAP.length).toBeLessThan(1050);
  const keyTools = [
    'get_editing_guide',
    'get_work_outline',
    'list_assets',
    'inspect_clip',
    'inspect_frames',
    'read_custom_scene_source',
    'propose_timeline_edit',
    'propose_primitive_scene',
    'propose_scene_template',
    'propose_custom_scene',
    'batch_synthesize_narration',
    'propose_audio_package',
    'propose_portrait_reflow',
    'propose_silent_pacing',
    'propose_trim_capture_idles',
    'supersedesCardId',
    'withdraw_change_card',
  ];
  const boundaries = [
    '修改卡',
    '禁止直改 linetest.json',
    '解锁定稿',
    '作品外路径',
    '60,000 ticks/s',
    'cardId',
  ];
  for (const term of [...keyTools, ...boundaries, ...EditingGuideTopicSchema.options]) {
    expect(ACP_DIRECTOR_BOOTSTRAP).toContain(term);
  }
});

it('三份自定义画面配方通过宿主的源码编译与安全校验', () => {
  const { markdown } = getEditingGuide('custom_scene');
  const recipes = Array.from(markdown.matchAll(/```js\n([\s\S]*?)\n```/g), (match) => match[1]);
  expect(recipes).toHaveLength(3);
  const runtimes = ['canvas2d', 'canvas2d', 'three'] as const;
  for (const [index, runtime] of runtimes.entries()) {
    expect(transpileCustomSceneSource(recipes[index] ?? '', 'scenes/recipe.ts', runtime)).toContain(
      'renderFrame',
    );
  }
});
