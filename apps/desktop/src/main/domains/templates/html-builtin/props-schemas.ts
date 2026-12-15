import {
  VariableReferenceSchema,
  type BuiltinHtmlTemplateId,
  type TemplatePropField,
} from '@linetest/contracts';
import { z } from 'zod';

// 编辑器和沙箱物化共用同一份字段声明。变量仅允许替代文字、数值或单个列表项。
function line(key: string, label: string, defaultValue: string, max: number): TemplatePropField {
  return { key, label, type: 'string', defaultValue, required: false, max };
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

export const fields: Record<BuiltinHtmlTemplateId, TemplatePropField[]> = {
  html_kinetic_headline: [
    line('eyebrow', '眉题', '街头摄影 · 第三课', 26),
    list('lines', '标题分行', ['等一束光', '落在', '快门之前'], [2, 4]),
    line('accentWord', '强调词', '', 16),
    line('footnote', '脚注', '看准明暗交界，再按下快门。', 36),
  ],
  html_bento_showcase: [
    line('title', '标题', '口袋录音机', 24),
    line('heroLabel', '主指标', '连续录音', 16),
    line('heroValue', '主数值', '36 h', 12),
    line('heroSub', '主说明', '从日出，录到第二天的夜晚', 28),
    {
      ...list(
        'cards',
        '指标卡',
        ['机身重量|42 g|轻装出门', '存储空间|64 GB|本地保存', '拾音距离|5 m|围桌访谈'],
        [2, 3],
      ),
      description: '每项填写「标签|数值|说明」',
    },
  ],
  html_talking_editorial_card: [
    placement('top-left', ['top-left', 'top-right', 'left', 'right']),
    line('kicker', '栏目', '采访笔记', 14),
    line('title', '卡片标题', '如何追问', 16),
    list('points', '要点', ['先复述原话', '问当时的细节', '留几秒空白'], [1, 3]),
  ],
  html_talking_punch_banner: [
    placement('top', ['top', 'upper-center']),
    line('badge', '角标', '拍摄提醒', 10),
    line('headline', '重音大字', '先听，再拍', 18),
    line('subtext', '补充说明', '戴上耳机确认现场声', 26),
  ],
  html_talking_tech_hud: [
    placement('right', ['right', 'left']),
    line('moduleName', '模块名', '音频引擎', 16),
    {
      ...list('metrics', '参数', ['延迟|12 ms', '采样率|48 kHz', '位深|24 bit'], [1, 4]),
      description: '每项填写「指标|读数」',
    },
    line('codeTag', '代码标识', 'audio.input', 22),
  ],
  html_keynote_stat_hero: [
    line('eyebrow', '眉题', '一次导出，省下多少时间？', 32),
    line('beforeLabel', '对比前', '原始耗时', 16),
    line('beforeValue', '原数值', '48 s', 12),
    line('afterLabel', '对比后', '优化后', 16),
    line('afterValue', '新数值', '12 s', 12),
    line('deltaTag', '变化', '耗时减少 75%', 18),
    line('caption', '口径说明', '同一台设备 · 同一段 4K 素材', 40),
  ],
  html_app_walkthrough_frame: [
    line('appName', '应用名', '随身笔记', 16),
    line('stepBadge', '步骤', '步骤 02', 12),
    line('headline', '标题', '出发前，记得离线保存', 22),
    list('items', '设置项', ['同步笔记', '离线保存', '自动备份', '使用蜂窝网络'], [3, 4]),
    {
      key: 'activeIndex',
      label: '目标行序号',
      type: 'number',
      min: 0,
      max: 3,
      defaultValue: 1,
      required: false,
      description: '从 0 开始计数',
    },
    line('tip', '操作提示', '提前下载附件，断网也能看。', 36),
  ],
  html_principle_architecture: [
    line('title', '标题', '一张照片如何变小', 24),
    line('subtitle', '总结', '先找出重复信息，再用更短的编码表示。', 40),
    list('steps', '链路节点', ['切分像素块', '分离频率', '量化系数', '压缩编码'], [3, 4]),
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
    line('source', '出处', '海岛手记 · 第三页', 30),
    line('highlight', '强调词', '轮廓', 20),
  ],
  html_outro_cta_card: [
    line('eyebrow', '眉题', '街头摄影 · 本期练习', 24),
    line('title', '标题', '带着这三点出门', 22),
    list('takeaways', '总结', ['找一处明暗交界', '等一个人入画', '只按一次快门'], [2, 3]),
    line('ctaLabel', '行动号召', '去拍一张吧', 18),
  ],
};

function listItem(key: string) {
  const count = key === 'cards' ? 3 : key === 'metrics' ? 2 : 1;
  return z
    .string()
    .trim()
    .min(1)
    .refine(
      (value) => {
        const parts = count === 1 ? [value] : value.split('|');
        return (
          parts.length === count &&
          parts.every((part) => part.trim().length > 0 && part.length <= (count === 1 ? 24 : 16))
        );
      },
      count === 1 ? '每项最多 24 个字' : `请用 | 分隔 ${count} 个非空字段，每段最多 16 个字`,
    );
}

function fieldSchema(field: TemplatePropField) {
  const { type, options, min = 0, max = 1, key, defaultValue } = field;
  if (type === 'enum') return z.enum(options ?? []).default(String(defaultValue));
  if (type === 'string_list')
    return z
      .array(listItem(key).or(VariableReferenceSchema))
      .min(min)
      .max(max)
      .default(() => (Array.isArray(defaultValue) ? [...defaultValue] : []));
  if (type === 'number')
    return z.int().min(min).max(max).or(VariableReferenceSchema).default(Number(defaultValue));
  return z
    .string()
    .trim()
    .min(defaultValue === '' ? 0 : 1)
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
