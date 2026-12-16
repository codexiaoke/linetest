import { randomUUID } from 'node:crypto';
import {
  EditProposalSchema,
  SCENE_TEMPLATE_RUNTIME_VERSION,
  SceneBranches,
  hasVariableReference,
  isPrincipleTemplateId,
  validatePrincipleTemplateProps,
  type ProposedCommand,
  type SceneTemplateId,
  type VideoToolInput,
} from '@linetest/contracts';
import { compileCustomSceneModule } from '@linetest/scene-runtime';
import { auditWorkSceneTemplates, buildWorkTemplate } from '../../../domains/templates/index.js';
import { workPath } from '../../../infra/acp-policy.js';
import { createFileAtomic } from '../../../infra/atomic-fs.js';
import { transpileCustomSceneSource } from '../../../infra/media/custom-scene-compiler.js';
import { discardUnownedStagingFiles, nextStagingPath, type ToolContext } from '../tool-context.js';

type RefreshOutput = ReturnType<typeof SceneBranches.refresh_templates.output.parse>;
type AuditResult = ReturnType<typeof auditWorkSceneTemplates>;

interface PlannedTemplateRefresh {
  clipId: string;
  clipTitle: string;
  templateId: SceneTemplateId;
  fromVersion: number | null;
  takeId: string;
  takeLabel: string;
  runtime: 'canvas2d' | 'three';
  code: string;
  props: VideoToolInput<'propose_custom_scene'>['props'];
  stagingPath: string;
}

function collectInitialSkippedClips(
  audit: AuditResult,
  explicitSelection: boolean,
): RefreshOutput['skippedClips'] {
  const skipped: RefreshOutput['skippedClips'] = [];
  if (explicitSelection) {
    for (const item of audit.current) {
      skipped.push({
        clipId: item.clipId,
        clipTitle: item.clipTitle,
        templateId: item.templateId,
        reason: 'up_to_date',
        message: `模板已是当前最新运行时版本（v${item.runtimeVersion}），无需刷新`,
      });
    }
    for (const item of audit.notTemplate) {
      skipped.push({
        clipId: item.clipId,
        clipTitle: item.clipTitle,
        reason: 'not_template',
        message: '该片段当前采用候选不是内置模板，已跳过',
      });
    }
  }
  for (const item of audit.missingSource) {
    skipped.push({
      clipId: item.clipId,
      clipTitle: item.clipTitle,
      reason: 'missing_source',
      message: `无法读取画面源码（${item.path}）：${item.reason}`,
    });
  }
  return skipped;
}

function skipReasonForOutdated(
  item: AuditResult['outdated'][number],
): RefreshOutput['skippedClips'][number] | undefined {
  if (item.clip.locks.locked) {
    return {
      clipId: item.clipId,
      clipTitle: item.clipTitle,
      templateId: item.templateId,
      reason: 'locked',
      message: '片段已被定稿锁锁定，已跳过模板刷新',
    };
  }
  if (item.clip.locks.elementIds.length > 0) {
    return {
      clipId: item.clipId,
      clipTitle: item.clipTitle,
      templateId: item.templateId,
      reason: 'locked',
      message: `片段包含定稿锁定元素（${item.clip.locks.elementIds.join('、')}），已跳过模板刷新`,
    };
  }
  if (isPrincipleTemplateId(item.templateId) && !hasVariableReference(item.payload.props)) {
    const checked = validatePrincipleTemplateProps(item.templateId, item.payload.props);
    if (!checked.ok) {
      return {
        clipId: item.clipId,
        clipTitle: item.clipTitle,
        templateId: item.templateId,
        reason: 'invalid_props',
        message: checked.message,
      };
    }
  }
  return undefined;
}

function planOutdatedRefreshes(
  ctx: ToolContext,
  audit: AuditResult,
  skippedClips: RefreshOutput['skippedClips'],
): PlannedTemplateRefresh[] {
  const { editor, request, work } = ctx;
  const planned: PlannedTemplateRefresh[] = [];
  const reservedPaths = new Set<string>();
  for (const item of audit.outdated) {
    request.throwIfAborted();
    const skipped = skipReasonForOutdated(item);
    if (skipped) {
      skippedClips.push(skipped);
      continue;
    }
    const { meta, code, storedProps } = buildWorkTemplate(
      item.templateId,
      item.payload.props,
      work.variables,
      item.clipTitle || item.clipId,
    );
    let stagingPath = nextStagingPath(editor, `${meta.id}-${randomUUID().slice(0, 8)}.ts`);
    while (reservedPaths.has(stagingPath)) {
      stagingPath = nextStagingPath(editor, `${meta.id}-${randomUUID().slice(0, 8)}.ts`);
    }
    reservedPaths.add(stagingPath);
    const transpiled = transpileCustomSceneSource(code, stagingPath, meta.runtime);
    compileCustomSceneModule(transpiled, meta.runtime);

    let takeId = `refresh-${meta.id}-v${SCENE_TEMPLATE_RUNTIME_VERSION}-${randomUUID().slice(0, 8)}`;
    while (item.clip.takes.some((t) => t.id === takeId)) {
      takeId = `refresh-${meta.id}-v${SCENE_TEMPLATE_RUNTIME_VERSION}-${randomUUID().slice(0, 8)}`;
    }
    planned.push({
      clipId: item.clipId,
      clipTitle: item.clipTitle,
      templateId: meta.id,
      fromVersion: item.runtimeVersion,
      takeId,
      takeLabel: `${meta.label}（v${SCENE_TEMPLATE_RUNTIME_VERSION}）`,
      runtime: meta.runtime,
      code,
      props: storedProps,
      stagingPath,
    });
  }
  return planned;
}

function formatRefreshMessage(
  lead: string,
  skippedCount: number,
  unidentifiedCount: number,
): string {
  const parts = [lead];
  if (skippedCount > 0) parts.push(`跳过 ${skippedCount} 个`);
  if (unidentifiedCount > 0) parts.push(`无法识别 ${unidentifiedCount} 个`);
  return parts.join('；');
}

function writePlannedTemplateStages(ctx: ToolContext, planned: readonly PlannedTemplateRefresh[]) {
  const commands: ProposedCommand[] = [];
  const stagingScenePaths: string[] = [];
  const writtenFullPaths: string[] = [];
  const refreshedClips: RefreshOutput['refreshedClips'] = [];
  for (const entry of planned) {
    const fullPath = workPath(ctx.editor.repo.directory, entry.stagingPath);
    createFileAtomic(fullPath, entry.code);
    writtenFullPaths.push(fullPath);
    stagingScenePaths.push(entry.stagingPath);
    commands.push(
      {
        type: 'add_take',
        clipId: entry.clipId,
        take: {
          id: entry.takeId,
          label: entry.takeLabel,
          payload: {
            kind: 'custom_scene',
            path: entry.stagingPath,
            runtime: entry.runtime,
            templateId: entry.templateId,
            props: entry.props,
          },
        },
      },
      { type: 'switch_take', clipId: entry.clipId, takeId: entry.takeId },
    );
    refreshedClips.push({
      clipId: entry.clipId,
      clipTitle: entry.clipTitle,
      templateId: entry.templateId,
      fromVersion: entry.fromVersion,
      toVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
      takeId: entry.takeId,
      stagingPath: entry.stagingPath,
    });
  }
  return { commands, stagingScenePaths, writtenFullPaths, refreshedClips };
}

/** 扫描落后运行时版本的模板片段，沿用原参数重新生成源码并打包为单张修改卡。 */
export function proposeRefreshSceneTemplatesTool(
  ctx: ToolContext,
  p: ReturnType<typeof SceneBranches.refresh_templates.input.parse>,
) {
  const { editor, request, work } = ctx;
  if (p.supersedesCardId !== undefined) editor.resolveOpenCard(p.supersedesCardId, 'supersede');
  const audit = auditWorkSceneTemplates(
    work,
    editor.repo.directory,
    p.clipIds ? { clipIds: p.clipIds } : {},
  );
  const skippedClips = collectInitialSkippedClips(audit, p.clipIds !== undefined);
  const unidentifiedClips: RefreshOutput['unidentifiedClips'] = audit.unidentified.map((item) => ({
    clipId: item.clipId,
    clipTitle: item.clipTitle,
    path: item.path,
    message: item.reason,
  }));
  const planned = planOutdatedRefreshes(ctx, audit, skippedClips);

  if (planned.length === 0) {
    if (p.supersedesCardId !== undefined) {
      throw new Error('没有可刷新的落后模板片段，无法生成取代旧卡的新修改卡');
    }
    return SceneBranches.refresh_templates.output.parse({
      currentRuntimeVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
      refreshedClips: [],
      skippedClips,
      unidentifiedClips,
      stagingScenePaths: [],
      message: formatRefreshMessage(
        skippedClips.length &&
          !unidentifiedClips.length &&
          skippedClips.every((clip) => clip.reason === 'not_template')
          ? '所选片段均非内置模板，未修改。自定义画面请用 propose_custom_scene 给原片段添加新候选'
          : '没有需要刷新的模板片段',
        skippedClips.length,
        unidentifiedClips.length,
      ),
    });
  }

  request.throwIfAborted();
  if (editor.repo.work !== ctx.base.accepted) throw new Error('模板刷新期间作品已修改，请重试');
  const staged = writePlannedTemplateStages(ctx, planned);
  try {
    const summary =
      p.summary ??
      `刷新 ${staged.refreshedClips.length} 个模板至运行时 v${SCENE_TEMPLATE_RUNTIME_VERSION}`;
    const card = editor.propose(
      EditProposalSchema.parse({
        summary,
        commands: staged.commands,
        stagingScenePaths: staged.stagingScenePaths,
      }),
      { base: ctx.base, supersedesCardId: p.supersedesCardId },
    );
    return SceneBranches.refresh_templates.output.parse({
      card,
      currentRuntimeVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
      refreshedClips: staged.refreshedClips,
      skippedClips,
      unidentifiedClips,
      stagingScenePaths: staged.stagingScenePaths,
      message: formatRefreshMessage(
        `已生成修改卡，刷新 ${staged.refreshedClips.length} 个模板至运行时 v${SCENE_TEMPLATE_RUNTIME_VERSION}`,
        skippedClips.length,
        unidentifiedClips.length,
      ),
    });
  } catch (error) {
    discardUnownedStagingFiles(editor, staged.stagingScenePaths, staged.writtenFullPaths);
    throw error;
  }
}
