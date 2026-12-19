import { designedRows } from './sfx-designed.js';
import { recordedRows } from './sfx-recorded.js';
import { TICKS_PER_SECOND } from '../shared/time.js';

export const SFX_CATEGORIES = ['操作', '转场', '电影', '科技', '趣味', '生活', '环境'] as const;
type Row = (typeof designedRows)[number] | (typeof recordedRows)[number];
export type SfxPreset = {
  id: Row[0];
  label: string;
  category: (typeof SFX_CATEGORIES)[number];
  description: string;
  mood: string;
  intensity: '轻' | '中' | '强';
  durationTicks: number;
  peakTick: number;
  source: '合成' | '实录';
};
function preset(
  [id, label, durationMs, peakTick, category, mood, intensity, description]: Row,
  source: SfxPreset['source'],
): SfxPreset {
  return {
    id,
    label,
    durationTicks: durationMs * (TICKS_PER_SECOND / 1000),
    peakTick,
    category,
    mood,
    intensity,
    description,
    source,
  };
}

/** UI、导演检索和枚举校验共用同一份目录，渲染端无需读文件或接收音频字节。 */
export const SFX_PRESET_CATALOG: readonly SfxPreset[] = [
  ...designedRows.map((row) => preset(row, '合成')),
  ...recordedRows.map((row) => preset(row, '实录')),
];

/** 组合关键词取交集，优先返回直接点名的音效。 */
export function searchSfx(query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (!terms.length) return SFX_PRESET_CATALOG;
  return SFX_PRESET_CATALOG.filter((x) => {
    const text = [x.label, x.category, x.id, x.description, x.mood, x.intensity, x.source]
      .join(' ')
      .toLowerCase();
    return terms.every((term) => {
      if (SFX_CATEGORIES.some((category) => category === term)) return x.category === term;
      if (['轻', '中', '强'].includes(term)) return x.intensity === term;
      return text.includes(term);
    });
  }).sort(
    (a, b) =>
      Number(terms.includes(b.label) || terms.includes(b.id)) -
      Number(terms.includes(a.label) || terms.includes(a.id)),
  );
}
