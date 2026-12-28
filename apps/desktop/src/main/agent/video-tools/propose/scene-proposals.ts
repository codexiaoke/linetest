import { randomUUID } from 'node:crypto';
import {
  ClipSchema,
  EditProposalSchema,
  type CustomScene,
  type VideoToolInput,
} from '@linetest/contracts';
import { secToTicks, ticksToSec } from '@linetest/core';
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
  smokeCheckCustomScene,
} from './scene-proposal-helpers.js';
import { EditDraft, isVisual } from './edit-draft.js';
import { transitionIn } from './audio-package.js';

type Prepared = ReturnType<typeof prepareSceneRequest>;

// 命令经契约解析形成独立副本，自动选位后同步实际要落盘的候选。
function syncProps(draft: EditDraft, prepared: Prepared) {
  for (const cmd of draft.commands) {
    const take =
      cmd.type === 'add_clip' ? cmd.clip.takes[0] : cmd.type === 'add_take' ? cmd.take : undefined;
    if (take?.payload.kind === 'custom_scene') take.payload.props = prepared.storedProps;
  }
}

function planScene(ctx: ToolContext, prepared: Prepared, stagingPath: string) {
  const { parsed: p, storedProps } = prepared;
  const draft = new EditDraft(ctx.work);
  const clipId = p.clipId ?? randomUUID();
  const payload: CustomScene = {
    kind: 'custom_scene',
    path: stagingPath,
    runtime: p.runtime,
    templateId: p.templateId,
    props: storedProps,
  };
  const duration = p.durationSec === undefined ? undefined : secToTicks(p.durationSec);
  if (p.clipId) {
    const { clip, track } = draft.target(clipId);
    if (!isVisual(track.kind)) throw new Error('只能替换主画面轨或叠加轨上的片段');
    if (clip.locks.locked || clip.locks.elementIds.length)
      throw new Error('目标片段或元素已定稿锁定，不能替换画面');
    const position = draft.adjust(clipId, p, duration);
    draft.add(...takeCommands(clipId, p.takeId, p.label, payload));
    return { draft, clipId, ...position, clip };
  }
  const { trackId, range } = draft.place(
    p.track ?? 'main',
    p.atSec,
    duration ?? prepared.durationTicks ?? secToTicks(4),
  );
  const track = draft.work.tracks.find((t) => t.id === trackId);
  if (!track || !isVisual(track.kind)) throw new Error('画面须插入主画面轨或叠加轨');
  const exclusive = prepared.isTemplate || p.runtime === 'html';
  if (exclusive && ctx.work.tracks.some((t) => t.id === trackId))
    ctx.editor.assertSceneSlot(trackId, range, ctx.work, { isHtml: p.runtime === 'html' });
  const clip = ClipSchema.parse({
    id: clipId,
    title: p.title,
    range,
    activeTakeId: p.takeId,
    takes: [{ id: p.takeId, label: p.label, payload }],
  });
  draft.add({ type: 'add_clip', trackId, clip });
  return { draft, clipId, trackId, range, clip: undefined };
}

/** 试跑和正式写入使用同一份源码与定位。制卡失败只回收本次创建且未被卡片持有的暂存文件。 */
export async function proposeCustomSceneTool(
  ctx: ToolContext,
  input: VideoToolInput<'write_scene'>,
) {
  const { editor, request } = ctx;
  const prepared = prepareSceneRequest(ctx, input);
  const { parsed: p, isTemplate } = prepared;
  if (p.supersedesCardId) editor.resolveOpenCard(p.supersedesCardId, 'supersede');
  const stagingPath = nextStagingPath(editor, p.fileName);
  const { draft, clipId, trackId, range, clip } = planScene(ctx, prepared, stagingPath);
  const transpiled = transpileCustomSceneSource(p.code, stagingPath, p.runtime);
  const placements = await maybePlaceOverlayTemplate(ctx, prepared, {
    stagingPath,
    transpiled,
    commands: draft.commands,
  });
  syncProps(draft, prepared);
  const html =
    p.runtime === 'html'
      ? await planHtmlScene(ctx, {
          draft,
          input: p,
          source: transpiled,
          clipId,
          newRange: range,
          clip,
        })
      : undefined;
  const diagnostics = html
    ? html.diagnostics
    : await smokeCheckCustomScene(ctx, { parsed: p, isTemplate, stagingPath, transpiled });
  transitionIn(draft, clipId, p.transitionIn);
  request.throwIfAborted();
  if (editor.repo.work !== ctx.base.accepted) throw new Error('画面校验期间作品已修改，请重试');
  const proposal = EditProposalSchema.parse({
    summary: placementSummary(p.summary, placements),
    commands: draft.commands,
    stagingScenePaths: [stagingPath],
  });
  const fullPath = workPath(editor.repo.directory, stagingPath);
  createFileAtomic(fullPath, p.code);
  try {
    const card = editor.propose(proposal, {
      base: ctx.base,
      supersedesCardId: p.supersedesCardId,
      audioDrafts: draft.audioDrafts,
      ...(html?.target && { htmlTarget: html.target }),
      ...(!clip && (html || isTemplate) && { exclusiveMainClipId: clipId }),
    });
    return {
      card,
      clipId,
      trackId,
      stagingPath,
      startSec: ticksToSec(range.startTick),
      endSec: ticksToSec(range.endTick),
      ...(diagnostics?.length && { diagnostics }),
    };
  } catch (error) {
    discardUnownedStagingFiles(editor, [stagingPath], [fullPath]);
    throw error;
  }
}
