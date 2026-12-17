import {
  BUILTIN_STYLE_KITS,
  DirectorBlueprintSchema,
  StyleKitSchema,
  TICKS_PER_SECOND,
  WorkAudioMixConfigSchema,
  type BlueprintBeat,
  type Clip,
  type DesktopRequest,
  type TemplateGenre,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import { BUILTIN_HTML_COMPONENTS } from '../html-builtin/index.js';
import type { TemplateRegistry } from '../registry/template-registry.js';
import { UserTemplateCatalogProvider } from '../registry/user-provider.js';
import { personalId, publishTemplates, type PersonalTemplate } from './storage.js';

/** 只从当前作品的已采用候选取结构，不把备选内容、素材位置或源码写进配方。 */
export type SaveWorkAsBlueprintInput = Omit<
  Extract<DesktopRequest, { type: 'save_work_as_blueprint' }>,
  'type'
> & {
  work: WorkDocument;
  configDir: string;
  registry: TemplateRegistry;
};

function styleFor(input: SaveWorkAsBlueprintInput, id: string, genre: TemplateGenre) {
  const { work, registry } = input;
  const existing = work.templateContext?.styleKitId;
  if (existing && registry.resolveStyleKit(existing)) return { defaultStyleKitId: existing };
  // 作品没有声明底乐预设和微音效，按题材补齐这些建议，实际色板和闪避配置以作品为准。
  const base =
    BUILTIN_STYLE_KITS.find((kit) => kit.genres.includes(genre)) ?? BUILTIN_STYLE_KITS[0];
  if (!base) throw new Error('缺少基础风格包');
  const { background, foreground, accent } = work.visualTheme;
  const proposed = id.slice(0, 58) + '_style';
  const styleId =
    proposed === id || registry.inspect('style_kit', proposed)
      ? personalId()
      : personalId(proposed);
  const createdStyleKit = StyleKitSchema.parse({
    id: styleId,
    name: input.name + '的风格',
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
    pacing: {
      ...base.pacing,
      silentReadingCpm: work.silentReadingCpm ?? base.pacing.silentReadingCpm,
    },
  });
  return { defaultStyleKitId: styleId, createdStyleKit };
}

function roleAt(i: number, count: number): BlueprintBeat['role'] {
  if (i === 0) return 'hook';
  if (i === count - 1) return 'outro';
  if (i === 1 && count > 3) return 'intro';
  if (i === count - 2 && count > 4) return 'proof';
  return i % 2 === 0 ? 'point' : 'demo';
}

function extractStructure(input: SaveWorkAsBlueprintInput, genre: TemplateGenre) {
  const { work, registry } = input;
  const provider = new UserTemplateCatalogProvider(input.configDir);
  const starts = new Map(resolveTimeline(work).clips.map((c) => [c.clipId, c.range.startTick]));
  const main = work.tracks
    .filter((t) => t.kind === 'main')
    .flatMap((t) => t.clips)
    .sort((a, b) => (starts.get(a.id) ?? 0) - (starts.get(b.id) ?? 0));
  if (!main.length) throw new Error('作品至少需要一个画面片段才能存为成片配方');
  const recommended = new Set<string>();
  function component(clip: Clip) {
    const payload = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
    const id = payload?.kind === 'custom_scene' ? payload.templateId : undefined;
    if (
      !id ||
      !(
        recommended.has(id) ||
        registry.resolveComponent(id) ||
        provider.resolveUserComponentSource(id)
      )
    )
      return;
    recommended.add(id);
    return id;
  }
  const beats = main.map((clip, i) => {
    const { startTick, endTick } = clip.range;
    const label = clip.title.trim() || '画面 ' + (i + 1);
    const componentId = component(clip);
    return {
      role: roleAt(i, main.length),
      label,
      targetSeconds: Math.max(1, (endTick - startTick) / TICKS_PER_SECOND),
      ...(componentId && { componentId }),
      note: '围绕「' + label + '」安排画面和解说。',
    };
  });
  for (const track of work.tracks) if (track.kind !== 'main') track.clips.forEach(component);
  if (!recommended.size)
    recommended.add(
      BUILTIN_HTML_COMPONENTS.find((c) => c.genres.includes(genre))?.id ?? 'html_kinetic_headline',
    );
  return { beats, recommendedComponentIds: [...recommended] };
}

/** 按时间顺序提取主轨节拍，新生成的风格与配方只能一同发布。 */
export function saveWorkAsBlueprint(input: SaveWorkAsBlueprintInput) {
  const { configDir, work, name, tagline, description, tags = [], genre = 'general' } = input;
  const id = personalId(input.id);
  const structure = extractStructure(input, genre);
  const { defaultStyleKitId, createdStyleKit } = styleFor(input, id, genre);
  const blueprint = DirectorBlueprintSchema.parse({
    id,
    name,
    tagline,
    description,
    tags,
    genre,
    source: 'user',
    version: '1.0.0',
    license: 'Proprietary-User',
    defaultAspectRatio: work.aspectRatio,
    supportedAspectRatios: [work.aspectRatio, work.aspectRatio === '16:9' ? '9:16' : '16:9'],
    defaultStyleKitId,
    ...structure,
    directorNotes: input.directorNotes?.trim() || '按节拍安排画面，时长随素材和解说调整。',
    examplePrompt: input.examplePrompt?.trim() || '用「' + name + '」的结构剪辑这组素材。',
  });
  const items: PersonalTemplate[] = [{ kind: 'blueprint', meta: blueprint }];
  if (createdStyleKit) items.push({ kind: 'style_kit', meta: createdStyleKit });
  publishTemplates(configDir, items);
  return { id, blueprint, ...(createdStyleKit && { createdStyleKit }) };
}
