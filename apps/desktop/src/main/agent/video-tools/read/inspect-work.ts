import {
  searchSfx,
  TICKS_PER_SECOND,
  TemplateToolSchemas,
  type VideoToolInput,
} from '@linetest/contracts';
import { builtInDirectorSkills } from '../../session/skills-loader.js';
import type { ToolContext } from '../tool-context.js';
import { inspectTemplateTool } from '../templates/inspect-template.js';
import { searchTemplatesTool } from '../templates/search-templates.js';
import { readSceneSource } from './scene-source-reader.js';
import { getWorkOutlineTool, inspectSingleClip } from './outline-tools.js';

type Input = VideoToolInput<'inspect_work'>;

function readSkills(ctx: ToolContext, { listSkills, skill, skills }: Input) {
  if (!listSkills && skill === undefined && !skills) return;
  const loader = ctx.services.skills ?? builtInDirectorSkills();
  const single = typeof skill === 'string' ? { name: skill.trim() } : skill;
  const sections = new Map<string, string>();
  if (listSkills || (single && !single.name)) sections.set('', loader.readSkill());
  if (single?.name)
    sections.set(
      JSON.stringify([single.name, single.file]),
      loader.readSkill(single.name, single.file),
    );
  for (const { name, file } of skills ?? []) {
    const key = JSON.stringify([name, file]);
    if (!sections.has(key))
      sections.set(
        key,
        '## ' + name + (file ? ' · ' + file : '') + '\n\n' + loader.readSkill(name, file),
      );
  }
  return [...sections.values()].join('\n\n');
}

function readTemplates(ctx: ToolContext, input: Input) {
  const {
    templateId: id,
    templateKind: kind,
    templateQuery: query,
    templateGenre: genre,
    templateAspectRatio: aspectRatio,
    templateLimit: limit,
  } = input;
  if (id) return { template: inspectTemplateTool(ctx, { id, kind }) };
  // templateLimit 有契约默认值，不能据此判断是否发起模板查询。
  if ([kind, query, genre, aspectRatio].every((v) => v === undefined)) return {};
  return {
    templates: searchTemplatesTool(
      ctx,
      TemplateToolSchemas.search_templates.input.parse({ kind, query, genre, aspectRatio, limit }),
    ),
  };
}

/** 查询项可叠加。只有纯技能回执才会被桥接端压缩为 Markdown。 */
export async function inspectWorkTool(ctx: ToolContext, input: Input) {
  const { clipId, clipIds, path, source } = input;
  const ids = new Set([...(clipId ? [clipId] : []), ...(clipIds ?? [])]);
  const clips = [];
  for (const id of ids) clips.push(await inspectSingleClip(ctx, id, input));
  const markdown = readSkills(ctx, input);
  const result = {
    ...readTemplates(ctx, input),
    ...(input.sfxQuery && {
      soundEffects: searchSfx(input.sfxQuery)
        .slice(0, 35)
        .map(({ id, durationTicks, peakTick, ...info }) => ({
          ...info,
          sfxId: id,
          durationSec: durationTicks / TICKS_PER_SECOND,
          peakSec: peakTick / TICKS_PER_SECOND,
        })),
    }),
    ...(clips.length && { clips }),
    ...(path && {
      sceneSource: { path, source: readSceneSource(ctx.editor.repo.directory, path) },
    }),
    ...(source &&
      !ids.size && { provenance: ctx.editor.repo.index.queryProvenance({ source }).matches }),
    ...(markdown !== undefined && { markdown }),
  };
  return input.includeOutline ||
    input.bgmClipId ||
    input.beatFromSec !== undefined ||
    !Object.keys(result).length
    ? { ...result, outline: await getWorkOutlineTool(ctx, input) }
    : result;
}
