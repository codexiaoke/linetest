import {
  VariableReferenceSchema,
  type BuiltinHtmlTemplateId,
  type TemplatePropField,
} from '@linetest/contracts';
import { z } from 'zod';

// 编辑器和沙箱物化共用同一份字段声明。变量仅允许替代文字、数值或列表项内的标量字段。
function line(key: string, label: string, defaultValue: string, max: number): TemplatePropField {
  const field = optLine(key, label, defaultValue, max);
  return defaultValue ? { ...field, required: true, min: 1 } : field;
}

function optLine(key: string, label: string, defaultValue: string, max: number): TemplatePropField {
  return { key, label, type: 'string', defaultValue, required: false, min: 0, max };
}

function list(
  key: string,
  label: string,
  defaultValue: string[],
  range: [number, number],
): TemplatePropField {
  return {
    key,
    label,
    type: 'string_list',
    defaultValue,
    required: false,
    min: range[0],
    max: range[1],
  };
}

function placement(defaultValue: string, options: string[]): TemplatePropField {
  return { key: 'placement', label: '位置', type: 'enum', required: false, options, defaultValue };
}

function choice(
  key: string,
  label: string,
  defaultValue: string,
  options: string[],
): TemplatePropField {
  return { key, label, type: 'enum', required: false, options, defaultValue };
}

function flag(key: string, label: string, defaultValue: boolean): TemplatePropField {
  return { key, label, type: 'boolean', required: false, defaultValue };
}

const textOrVar = (min: number, max: number) =>
  z.string().trim().min(min).max(max).or(VariableReferenceSchema);

const cardObjectSchema = z.strictObject({
  label: textOrVar(1, 16),
  value: textOrVar(1, 16),
  detail: textOrVar(1, 20),
});

const metricObjectSchema = z.strictObject({
  name: textOrVar(1, 16),
  value: textOrVar(1, 16),
  ratio: z.number().min(0).max(1).or(VariableReferenceSchema).optional(),
});

const pointObjectSchema = z.strictObject({
  text: textOrVar(1, 28),
  detail: textOrVar(0, 32).optional(),
  highlight: z.boolean().optional(),
});

const stepObjectSchema = z.strictObject({
  title: textOrVar(1, 20),
  detail: textOrVar(0, 28).optional(),
});

function poster(title: string, kicker: string, label: string, options: [string, ...string[]]) {
  return [
    line('title', '主标题', title, 32),
    optLine('kicker', '副标题', kicker, 48),
    choice('variant', label, options[0], options),
  ];
}

export const fields: Record<BuiltinHtmlTemplateId, TemplatePropField[]> = {
  html_beacon: poster('灯塔来信', 'LETTERS FROM THE CAPE', '天象', ['moon', 'crescent', 'stars']),
  html_citrus: poster('柚子气泡', 'POMELO SODA', '切片', ['orange', 'lime', 'grapefruit']),
  html_arcade: poster('夜行玩家', 'NIGHT DRIVE', '座驾', ['car', 'bike']),
  html_prism: poster('PRISM', '光的另一面', '曲面', ['knot', 'loop', 'twist']),
  html_rally: poster('决胜一刻', 'FULL COURT', '球种', ['basketball', 'tennis']),
  html_ink: poster('白露', '秋从今夜起', '枝叶', ['bamboo', 'plum']),
  html_bloom: poster('花园来信', '夏日相聚', '花型', ['rose', 'daisy']),
  html_orbit: poster('行星的引力', 'GRAVITY', '天体', ['rings', 'eclipse']),
  html_folio: poster('失重的午后', '一页一世界', '装帧', ['sun', 'waves']),
  html_radio: poster('深夜电台', 'ON AIR', '声纹', ['bars', 'lines']),
  html_mosaic: poster('万象生长', 'KALEIDOSCOPE', '花瓣', ['eight', 'twelve']),
  html_gauge: poster('36%', '能耗下降', '刻度', ['segments', 'line']),
  html_halftone_poster: [
    line('title', '主标题', '声场', 32),
    optLine('kicker', '副标题', '', 32),
    choice('subject', '主视觉', 'vinyl', ['vinyl', 'sax', 'synth', 'book', 'custom']),
    {
      key: 'bpm',
      label: '每分钟拍数',
      type: 'number',
      min: 40,
      max: 240,
      required: false,
      defaultValue: 116,
    },
  ],
  html_kinetic_headline: [
    optLine('eyebrow', '眉题', '核心观点', 26),
    list('lines', '标题分行', ['等一束光', '落在', '快门之前'], [2, 4]),
    optLine('accentWord', '强调词', '', 16),
    optLine('strikeLine', '纠偏划线句', '', 22),
    optLine('footnote', '脚注', '看准明暗交界，再按下快门。', 36),
  ],
  html_bento_showcase: [
    line('title', '标题', '口袋录音机', 24),
    line('heroLabel', '主指标', '连续录音', 16),
    line('heroValue', '主数值', '36 h', 14),
    optLine('heroSub', '主说明', '从日出，录到第二天的夜晚', 28),
    {
      key: 'cards',
      label: '指标卡',
      type: 'object_list',
      required: false,
      min: 2,
      max: 3,
      description: '每张卡填写标签、数值与说明（兼容旧版「标签|数值|说明」格式）',
      itemFields: [
        { key: 'label', label: '标签', type: 'string', required: true, max: 16 },
        { key: 'value', label: '数值', type: 'string', required: true, max: 16 },
        { key: 'detail', label: '说明', type: 'string', required: true, max: 20 },
      ],
      defaultValue: [
        { label: '机身重量', value: '42 g', detail: '轻装出门' },
        { label: '存储空间', value: '64 GB', detail: '本地保存' },
        { label: '拾音距离', value: '5 m', detail: '围桌访谈' },
      ],
    },
  ],
  html_talking_editorial_card: [
    placement('top_right', ['top_right', 'top_left', 'right', 'left', 'bottom_card']),
    optLine('kicker', '栏目', '口播提要', 14),
    line('title', '卡片标题', '三个关键动作', 18),
    list('points', '要点', ['先抛核心结论', '给真实案例佐证', '留出停顿消化'], [1, 4]),
    choice('revealMode', '展开方式', 'stagger', ['stagger', 'all']),
  ],
  html_talking_punch_banner: [
    placement('top', ['top', 'upper_center']),
    optLine('badge', '角标', '重点强调', 12),
    line('headline', '重音大字', '先定节奏，再讲细节', 18),
    optLine('subtext', '补充说明', '前 3 秒决定完播率', 26),
  ],
  html_talking_tech_hud: [
    placement('right', ['right', 'left', 'bottom_card']),
    line('moduleName', '模块名', '实时管线', 16),
    {
      key: 'metrics',
      label: '参数',
      type: 'object_list',
      required: false,
      min: 1,
      max: 4,
      description: '每项填写指标名、读数与可选比例（兼容旧版「指标|读数」格式）',
      itemFields: [
        { key: 'name', label: '指标', type: 'string', required: true, max: 16 },
        { key: 'value', label: '读数', type: 'string', required: true, max: 16 },
        { key: 'ratio', label: '进度比例', type: 'number', required: false, min: 0, max: 1 },
      ],
      defaultValue: [
        { name: '端到端延迟', value: '12 ms' },
        { name: '采样精度', value: '48 kHz' },
        { name: '吞吐占比', value: '86%' },
      ],
    },
    optLine('codeTag', '代码标识', 'pipeline.audio', 24),
    flag('countUp', '数字滚动', true),
  ],
  html_talking_lower_third: [
    placement('bottom_left', ['bottom_left', 'bottom_right', 'top_left', 'top_right']),
    line('name', '姓名', '林舟', 16),
    optLine('role', '头衔说明', '产品架构师 · AI 视频工作流', 26),
    optLine('badge', '身份标签', '主讲人', 12),
  ],
  html_keynote_stat_hero: [
    optLine('eyebrow', '眉题', '一次导出，省下多少时间？', 32),
    line('beforeLabel', '对比前', '原始耗时', 16),
    line('beforeValue', '原数值', '48 s', 14),
    line('afterLabel', '对比后', '优化后', 16),
    line('afterValue', '新数值', '12 s', 14),
    optLine('deltaTag', '变化', '耗时减少 75%', 20),
    optLine('caption', '口径说明', '同一台设备 · 同一段 4K 素材', 40),
  ],
  html_app_walkthrough_frame: [
    line('appName', '应用名', '随身笔记', 16),
    optLine('stepBadge', '步骤', '步骤 02', 12),
    line('headline', '标题', '出发前，记得离线保存', 22),
    list('items', '设置项', ['同步笔记', '离线保存', '自动备份', '使用蜂窝网络'], [3, 5]),
    {
      key: 'activeIndex',
      label: '目标行序号',
      type: 'number',
      min: 0,
      max: 4,
      defaultValue: 1,
      required: false,
      description: '从 0 开始计数',
    },
    choice('action', '交互动作', 'enable', ['enable', 'disable', 'tap']),
    choice('device', '界面外壳', 'phone', ['phone', 'desktop']),
    optLine('statusLabel', '结果胶囊', '', 10),
    optLine('tip', '操作提示', '提前下载附件，断网也能流畅查阅。', 36),
  ],
  html_principle_architecture: [
    line('title', '标题', '一张照片如何变小', 24),
    optLine('subtitle', '总结', '先找出重复信息，再用更短的编码表示。', 42),
    list('steps', '链路节点', ['切分像素块', '分离频率', '量化系数', '压缩编码'], [3, 6]),
  ],
  html_vlog_film_diary: [
    line('location', '地点', '东山岛', 16),
    line('dateText', '日期', '08 · 17', 18),
    line('note', '手记', '海风吹乱了地图', 24),
    line('filmStock', '胶片型号', 'COLOR 400', 18),
  ],
  html_vlog_dv_finder: [
    line('sceneLabel', '场景', '码头清晨', 16),
    line('timecodePrefix', '时间码前缀', 'TC', 8),
    line('isoText', '感光度', 'ISO 400', 12),
    {
      key: 'batteryPct',
      label: '电量百分比',
      type: 'number',
      min: 0,
      max: 100,
      defaultValue: 86,
      required: false,
    },
  ],
  html_quote_spotlight: [
    line('quote', '引言', '潮水退去以后，岸边才露出整座岛的轮廓。', 72),
    line('author', '署名', '林舟', 18),
    optLine('source', '出处', '海岛手记 · 第三页', 30),
    optLine('highlight', '强调词', '轮廓', 20),
  ],
  html_outro_cta_card: [
    optLine('eyebrow', '眉题', '本期总结', 24),
    line('title', '标题', '记住这三步', 22),
    list(
      'takeaways',
      '总结',
      ['先定结构节奏', '主画面一次说清一件事', '最后落到可执行动作'],
      [2, 4],
    ),
    optLine('ctaLabel', '行动号召', '立即上手试试', 18),
  ],
};

function pipeListItem(count: 2 | 3) {
  return z
    .string()
    .trim()
    .min(1)
    .refine((value) => {
      const parts = value.split('|');
      return (
        parts.length === count && parts.every((part) => part.trim().length > 0 && part.length <= 20)
      );
    }, `请用 | 分隔 ${count} 个非空字段，每段最多 20 个字`);
}

function plainListItem(maxLen: number) {
  return z.string().trim().min(1).max(maxLen, `每项最多 ${maxLen} 个字`);
}

function normalizePlacementAlias(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  return raw.trim().replaceAll('-', '_');
}

function arrayFieldSchema(field: TemplatePropField) {
  const { key, min = 0, max = 1, defaultValue } = field;
  if (key === 'cards') {
    const defaults = z.array(cardObjectSchema).parse(defaultValue ?? []);
    return z
      .array(z.union([cardObjectSchema, pipeListItem(3), VariableReferenceSchema]))
      .min(min)
      .max(max)
      .default(() => defaults.map((entry) => ({ ...entry })));
  }
  if (key === 'metrics') {
    const defaults = z.array(metricObjectSchema).parse(defaultValue ?? []);
    return z
      .array(z.union([metricObjectSchema, pipeListItem(2), VariableReferenceSchema]))
      .min(min)
      .max(max)
      .default(() => defaults.map((entry) => ({ ...entry })));
  }
  const defaults = Array.isArray(defaultValue)
    ? defaultValue.filter((entry): entry is string => typeof entry === 'string')
    : [];
  const item =
    key === 'points'
      ? z.union([plainListItem(28), pointObjectSchema, VariableReferenceSchema])
      : key === 'steps'
        ? z.union([plainListItem(20), stepObjectSchema, VariableReferenceSchema])
        : z.union([plainListItem(26), VariableReferenceSchema]);
  return z
    .array(item)
    .min(min)
    .max(max)
    .default(() => [...defaults]);
}

function fieldSchema(field: TemplatePropField) {
  const { type, options, min = 0, max = 1, key, defaultValue } = field;
  if (type === 'enum') {
    const base = z.enum(options ?? []).default(String(defaultValue));
    return key === 'placement' ? z.preprocess(normalizePlacementAlias, base) : base;
  }
  if (type === 'boolean') return z.boolean().default(Boolean(defaultValue));
  if (type === 'string_list' || type === 'object_list') return arrayFieldSchema(field);
  if (type === 'number') {
    return z.int().min(min).max(max).or(VariableReferenceSchema).default(Number(defaultValue));
  }
  return z
    .string()
    .trim()
    .min(min)
    .max(max)
    .or(VariableReferenceSchema)
    .default(String(defaultValue));
}

export function propsSchema(id: BuiltinHtmlTemplateId) {
  const shape = Object.fromEntries(fields[id].map((field) => [field.key, fieldSchema(field)]));
  return z
    .strictObject(shape)
    .refine(
      ({ items, activeIndex }) =>
        typeof activeIndex !== 'number' || !Array.isArray(items) || activeIndex < items.length,
      { path: ['activeIndex'], message: '目标行超出设置项范围' },
    );
}
