import { randomUUID } from 'node:crypto';
import {
  ClipSchema,
  EditProposalSchema,
  SceneBranches,
  VideoToolSchemas,
  type ClipPayload,
  type ProposedCommand,
  type TickRange,
  type Track,
} from '@linetest/contracts';
import { placementSummary } from '../../../domains/media/index.js';
import { workPath } from '../../../infra/acp-policy.js';
import { createFileAtomic } from '../../../infra/atomic-fs.js';
import { transpileCustomSceneSource } from '../../../infra/media/custom-scene-compiler.js';
import {
  discardUnownedStagingFiles,
  nextStagingPath,
  takeCommands,
  type ToolContext,
} from '../tool-context.js';
import { planHtmlScene } from './html-scene-proposal.js';
import {
  maybePlaceOverlayTemplate,
  prepareSceneRequest,
  resolveTargetTrackAndClip,
  smokeCheckCustomScene,
  type CustomSceneInput,
  type PreparedSceneRequest,
  type TemplateSceneInput,
} from './scene-proposal-helpers.js';

export { proposeRefreshSceneTemplatesTool } from './scene-template-refresh.js';

interface BuildSceneCommandsInput {
  readonly prepared: PreparedSceneRequest;
  readonly stagingPath: string;
  readonly clipId: string;
  readonly track: Track | undefined;
  readonly range: TickRange;
  readonly htmlCommands?: readonly ProposedCommand[] | undefined;
}

function buildSceneCommands(input: BuildSceneCommandsInput): ProposedCommand[] {
  const { prepared, stagingPath, clipId, track, range, htmlCommands } = input;
  const {
    parsed: p,
    resolvedTemplateId,
    containerMediaClipIds,
    storedProps,
    addTrack,
    containerCommands,
    anchor,
  } = prepared;
  const payload: ClipPayload = {
    kind: 'custom_scene',
    path: stagingPath,
    runtime: p.runtime,
    ...(resolvedTemplateId !== undefined ? { templateId: resolvedTemplateId } : {}),
    ...(containerMediaClipIds?.length ? { containerMediaClipIds: [...containerMediaClipIds] } : {}),
    props: storedProps ?? p.props,
  };
  const commands: ProposedCommand[] = [];
  if (addTrack) commands.push({ type: 'add_track', track: addTrack });
  if (p.clipId) {
    commands.push(...takeCommands(clipId, p.takeId, p.label, payload));
  } else {
    if (!track) throw new Error('目标轨道不存在');
    commands.push({
      type: 'add_clip',
      trackId: track.id,
      clip: ClipSchema.parse({
        id: clipId,
        title: p.clipTitle ?? p.label,
        takes: [{ id: p.takeId, label: p.label, payload }],
        activeTakeId: p.takeId,
        range,
        ...(anchor && { anchor }),
      }),
    });
  }
  if (containerCommands) commands.push(...containerCommands);
  if (htmlCommands) commands.push(...htmlCommands);
  return commands;
}

function assertSceneSlotIfNeeded(
  ctx: ToolContext,
  prepared: PreparedSceneRequest,
  track: Track | undefined,
  startTick: number,
) {
  const { parsed: p, isTemplate, anchor, anchorStartTick, addTrack } = prepared;
  const isHtml = p.runtime === 'html';
  if (!(isTemplate || isHtml) || p.clipId || !track || addTrack) return;
  const start = anchorStartTick ?? startTick;
  ctx.editor.assertSceneSlot(
    track.id,
    { startTick: start, endTick: start + (p.durationTicks ?? 300_000) },
    ctx.work,
    { anchored: Boolean(anchor), isHtml },
  );
}

interface CommitStagedSceneInput {
  readonly prepared: PreparedSceneRequest;
  readonly clipId: string;
  readonly track: Track | undefined;
  readonly range: TickRange;
  readonly html: Awaited<ReturnType<typeof planHtmlScene>> | undefined;
  readonly placements: Awaited<ReturnType<typeof maybePlaceOverlayTemplate>>;
}

function commitStagedSceneCard(ctx: ToolContext, input: CommitStagedSceneInput) {
  const { editor } = ctx;
  const { prepared, clipId, track, range, html, placements } = input;
  const { parsed: p, isTemplate, anchor } = prepared;
  const isHtml = p.runtime === 'html';
  const stagingPath = nextStagingPath(editor, p.fileName);
  const fullPath = workPath(editor.repo.directory, stagingPath);
  createFileAtomic(fullPath, p.code);
  try {
    const exclusive = Boolean(
      track && (isHtml || (isTemplate && (track.kind === 'main' || anchor))),
    );
    const commands = buildSceneCommands({
      prepared,
      stagingPath,
      clipId,
      track,
      range,
      htmlCommands: html?.commands,
    });
    const card = editor.propose(
      EditProposalSchema.parse({
        summary: placementSummary(p.summary, placements),
        commands,
        stagingScenePaths: [stagingPath],
      }),
      {
        ...(exclusive ? { exclusiveMainClipId: clipId } : {}),
        ...(html && { audioDrafts: html.audioDrafts, htmlTarget: html.target }),
        base: ctx.base,
        supersedesCardId: p.supersedesCardId,
      },
    );
    if (isTemplate) {
      return SceneBranches.template.output.parse({
        stagingPath,
        card,
        ...(placements.length && { placements }),
      });
    }
    return VideoToolSchemas.propose_custom_scene.output.parse({
      stagingPath,
      card,
      ...(html?.diagnostics.length && { diagnostics: html.diagnostics }),
    });
  } catch (error) {
    discardUnownedStagingFiles(editor, [stagingPath], [fullPath]);
    throw error;
  }
}

/** 自定义画面与场景模板提案：先内存转译、静态门禁与试跑，通过后才写入暂存区并制卡。 */
export async function proposeCustomSceneTool(
  ctx: ToolContext,
  input: CustomSceneInput | TemplateSceneInput,
) {
  const { editor, request } = ctx;
  const prepared = prepareSceneRequest(ctx, input);
  const { parsed: p, isTemplate } = prepared;
  if (p.supersedesCardId !== undefined) editor.resolveOpenCard(p.supersedesCardId, 'supersede');
  const { track, targetClip } = resolveTargetTrackAndClip(ctx, prepared);
  const clipId = p.clipId ?? randomUUID();
  const startTick =
    p.startTick ?? track?.clips.reduce((end, clip) => Math.max(end, clip.range.endTick), 0) ?? 0;
  const range = { startTick, endTick: startTick + (p.durationTicks ?? 300_000) };
  assertSceneSlotIfNeeded(ctx, prepared, track, startTick);

  const previewPath = nextStagingPath(editor, p.fileName);
  // 先在内存中执行 TS 转译、静态安全门禁，并在 HTML 试跑前固化自动选位，确保试跑与落盘位置一致。
  const transpiled = transpileCustomSceneSource(p.code, previewPath, p.runtime);
  const placements = await maybePlaceOverlayTemplate(ctx, prepared, {
    stagingPath: previewPath,
    transpiled,
    commands: buildSceneCommands({
      prepared,
      stagingPath: previewPath,
      clipId,
      track,
      range,
    }),
  });
  const html =
    p.runtime === 'html'
      ? await planHtmlScene(ctx, {
          input: p,
          source: transpiled,
          clipId,
          newRange: range,
          clip: targetClip,
        })
      : undefined;
  // HTML 已在 planHtmlScene 中按真实片段区间试跑并净化，无需再请求画布离屏检查。
  if (!html) {
    await smokeCheckCustomScene(ctx, {
      parsed: p,
      isTemplate,
      stagingPath: previewPath,
      transpiled,
    });
  }
  request.throwIfAborted();
  if (editor.repo.work !== ctx.base.accepted) throw new Error('画面校验期间作品已修改，请重试');
  return commitStagedSceneCard(ctx, { prepared, clipId, track, range, html, placements });
}
