import {
  BUILTIN_STYLE_KITS,
  StyleKitSchema,
  WorkAudioMixConfigSchema,
  type DesktopRequest,
  type WorkDocument,
} from '@linetest/contracts';
import type { TemplateRegistry } from '../registry/template-registry.js';
import { personalId, publishTemplates } from './storage.js';

/** 只提取可复用的视觉与混音设置，不把素材路径、片段或指导正文写入风格包。 */
export type SaveWorkAsStyleKitInput = Omit<
  Extract<DesktopRequest, { type: 'save_work_as_style_kit' }>,
  'type'
> & {
  work: WorkDocument;
  configDir: string;
  registry: TemplateRegistry;
};

export function saveWorkAsStyleKit(input: SaveWorkAsStyleKitInput) {
  const { work, registry, genre = 'general' } = input;
  const existing = work.templateContext?.styleKitId;
  // 实际色板和闪避配置以作品为准，未落进作品的声音、转场建议沿用所选风格或题材默认值。
  const base =
    (existing ? registry.resolveStyleKit(existing) : undefined) ??
    BUILTIN_STYLE_KITS.find((kit) => kit.genres.includes(genre)) ??
    BUILTIN_STYLE_KITS[0];
  if (!base) throw new Error('缺少基础风格包');
  const { background, foreground, accent } = work.visualTheme;
  const kit = StyleKitSchema.parse({
    id: personalId(input.id),
    name: input.name,
    source: 'user',
    version: '1.0.0',
    license: 'Proprietary-User',
    description: input.description,
    tagline: input.tagline,
    genres: [genre],
    tags: input.tags ?? [],
    visualTheme: work.visualTheme,
    palettePreview: {
      background,
      foreground,
      accent,
      surface: work.visualTheme.surface ?? background,
    },
    audioPackage: { ...base.audioPackage, ...WorkAudioMixConfigSchema.parse(work.audioMix ?? {}) },
    preferredTransition: base.preferredTransition,
    transitionPalette: base.transitionPalette,
    pacing: {
      ...base.pacing,
      silentReadingCpm: work.silentReadingCpm ?? base.pacing.silentReadingCpm,
    },
  });
  publishTemplates(input.configDir, [{ kind: 'style_kit', meta: kit }]);
  return kit;
}
