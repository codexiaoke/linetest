import { randomUUID } from 'node:crypto';
import { existsSync, unlinkSync } from 'node:fs';
import {
  EditProposalSchema,
  isPrincipleTemplateId,
  SCENE_TEMPLATE_RUNTIME_VERSION,
  validatePrincipleTemplateProps,
  VideoToolSchemas,
  type AnchorSpec,
  type ClipPayload,
  type ProposedCommand,
  type SceneTemplateId,
  type VideoToolInput,
  type VideoToolOutput,
} from '@linetest/contracts';
import { cueOffset } from '@linetest/core';
import { compileCustomSceneModule, evaluateCustomScene } from '@linetest/scene-runtime';
import { workPath } from '../acp-policy.js';
import { createFileAtomic } from '../atomic-fs.js';
import { transpileCustomSceneSource } from '../custom-scene-compiler.js';
import { buildSceneTemplate } from '../scene-templates.js';
import { auditWorkSceneTemplates } from '../template-versioning.js';
import { discardUnownedStagingFiles, nextStagingPath, type ToolContext } from './tool-context.js';

/** 自定义画面与场景模板提案：先内存转译、静态门禁与试跑，通过后才写入暂存区并制卡。 */
export async function proposeCustomSceneTool(
  ctx: ToolContext,
  input: unknown,
  name: 'propose_scene_template' | 'propose_custom_scene',
) {
  const { editor, inspector, request, work, take } = ctx;
  let sceneInput = input;
  let anchor: AnchorSpec | undefined;
  let anchorStartTick: number | undefined;
  let resolvedTemplateId: SceneTemplateId | undefined;
  if (name === 'propose_scene_template') {
    const parsedTemplate = VideoToolSchemas[name].input.safeParse(input);
    if (!parsedTemplate.success) {
      const raw = input as { templateId?: unknown; props?: unknown } | null | undefined;
      const onlyPropsFailed = parsedTemplate.error.issues.every(
        (issue) => issue.path[0] === 'props',
      );
      if (
        onlyPropsFailed &&
        raw &&
        typeof raw.templateId === 'string' &&
        isPrincipleTemplateId(raw.templateId)
      ) {
        const propsCheck = validatePrincipleTemplateProps(raw.templateId, raw.props);
        if (!propsCheck.ok) throw new Error(propsCheck.message);
      }
      throw parsedTemplate.error;
    }
    const {
      templateId,
      props: customProps,
      durationTicks,
      takeId,
      takeLabel,
      anchor: templateAnchor,
      ...rest
    } = parsedTemplate.data;
    anchor = templateAnchor;
    if (anchor) {
      const { targetClipId, cueId, offsetTicks } = anchor;
      const target = work.tracks.flatMap((t) => t.clips).find((c) => c.id === targetClipId);
      if (!target) throw new Error('词锚目标片段不存在：' + targetClipId);
      const offset = cueOffset(target, cueId);
      if (offset === undefined) throw new Error('词锚节点或当前采用的旁白词不存在：' + cueId);
      const timeline = editor.domain.resolve(work);
      const timing = timeline.clips.find((c) => c.clipId === targetClipId);
      if (!timing || timeline.unresolved.some((c) => c.clipId === targetClipId))
        throw new Error('词锚目标片段的起点无法解析');
      const resolved = timing.range.startTick + offset + offsetTicks;
      if (!Number.isSafeInteger(resolved) || resolved < 0)
        throw new Error('词锚解析起点超出有效时间范围');
      // 显式起点保留为作品的基础区间，当前占位按真实词锚求值。
      anchorStartTick = resolved;
      rest.startTick ??= resolved;
    }
    const { meta, code, defaultProps } = buildSceneTemplate(templateId, customProps);
    resolvedTemplateId = meta.id;
    let resolvedTakeId =
      takeId ?? (rest.clipId ? `template-${meta.id}-${randomUUID().slice(0, 8)}` : 'original');
    if (!takeId && rest.clipId) {
      const existingClip = work.tracks.flatMap((t) => t.clips).find((c) => c.id === rest.clipId);
      while (existingClip?.takes.some((t) => t.id === resolvedTakeId)) {
        resolvedTakeId = `template-${meta.id}-${randomUUID().slice(0, 8)}`;
      }
    }
    sceneInput = {
      ...rest,
      takeId: resolvedTakeId,
      label: takeLabel ?? meta.label,
      runtime: meta.runtime,
      code,
      fileName: `${meta.id}-${randomUUID()}.ts`,
      props: defaultProps,
      ...(rest.clipId ? {} : { durationTicks: durationTicks ?? meta.durationTicks }),
    };
  }
  const p = VideoToolSchemas.propose_custom_scene.input.parse(sceneInput);
  if (p.supersedesCardId !== undefined) editor.resolveOpenCard(p.supersedesCardId, 'supersede');
  const track = p.clipId
    ? undefined
    : p.trackId
      ? work.tracks.find((t) => t.id === p.trackId)
      : work.tracks.find((t) => t.kind === 'main');
  if (p.clipId) {
    if (name === 'propose_scene_template') {
      const targetTrack = work.tracks.find((t) => t.clips.some((c) => c.id === p.clipId));
      const targetClip = targetTrack?.clips.find((c) => c.id === p.clipId);
      if (!targetTrack || !targetClip) throw new Error('找不到目标片段：' + p.clipId);
      if (targetTrack.kind !== 'main' && targetTrack.kind !== 'overlay')
        throw new Error('模板只能原位替换主画面轨或叠加轨上的片段');
      const clipLabel = targetClip.title
        ? `「${targetClip.title}」（${targetClip.id}）`
        : targetClip.id;
      if (targetClip.locks.locked)
        throw new Error(`目标片段${clipLabel}已被定稿锁锁定，无法原位替换为模板，请先解锁后再操作`);
      if (targetClip.locks.elementIds.length > 0)
        throw new Error(
          `目标片段${clipLabel}包含定稿锁定元素（${targetClip.locks.elementIds.join('、')}），无法原位替换为模板，请先解锁后再操作`,
        );
      if (targetClip.takes.some((t) => t.id === p.takeId))
        throw new Error('目标片段已存在同名候选 ID：' + p.takeId);
    }
  } else if (!track) {
    throw new Error('目标轨道不存在');
  }
  const startTick =
    p.startTick ?? track?.clips.reduce((end, clip) => Math.max(end, clip.range.endTick), 0) ?? 0;
  const range = { startTick, endTick: startTick + (p.durationTicks ?? 300_000) };
  if (name === 'propose_scene_template' && !p.clipId && track) {
    const start = anchorStartTick ?? startTick;
    editor.assertTemplateSlot(
      track.id,
      { startTick: start, endTick: start + (p.durationTicks ?? 300_000) },
      work,
      { anchored: !!anchor },
    );
  }
  let stagingPath = nextStagingPath(editor, p.fileName);
  const width = work.aspectRatio === '9:16' ? 1080 : 1920;
  const height = work.aspectRatio === '9:16' ? 1920 : 1080;
  // 先在内存中执行 TS 转译、静态安全门禁、沙箱编译与试跑，失败直接返回明确错误而不写入垃圾文件。
  const transpiled = transpileCustomSceneSource(p.code, stagingPath, p.runtime);
  if (p.runtime === 'svg') {
    evaluateCustomScene(transpiled, {
      frameIndex: 0,
      localFrame: 0,
      totalFrames: 90,
      progress: 0.5,
      width,
      height,
      fps: work.fps,
      theme: work.visualTheme,
      props: p.props,
    });
  } else if (inspector.smokeRenderSurface) {
    const timeSec = work.fps.numerator > 0 ? (45 * work.fps.denominator) / work.fps.numerator : 0;
    await inspector.smokeRenderSurface(
      {
        clipId: p.clipId ?? 'smoke-preview',
        path: stagingPath,
        runtime: p.runtime,
        frameIndex: 45,
        localFrame: 45,
        totalFrames: 90,
        progress: 0.5,
        timeSec,
        width,
        height,
        fps: work.fps,
        theme: work.visualTheme,
        props: p.props,
      },
      transpiled,
      work,
      editor.repo.directory,
      request,
    );
  } else if (name === 'propose_scene_template') {
    throw new Error('画面模板需要离屏渲染校验');
  }
  request.throwIfAborted();
  if (editor.repo.work !== work) throw new Error('画面校验期间作品已修改，请重试');
  stagingPath = nextStagingPath(editor, p.fileName);
  const fullPath = workPath(editor.repo.directory, stagingPath);
  createFileAtomic(fullPath, p.code);
  try {
    const payload: ClipPayload = {
      kind: 'custom_scene',
      path: stagingPath,
      runtime: p.runtime,
      ...(resolvedTemplateId !== undefined ? { templateId: resolvedTemplateId } : {}),
      props: p.props,
    };
    if (p.clipId) {
      const { card } = take(
        {
          summary: p.summary,
          clipId: p.clipId,
          takeId: p.takeId,
          label: p.label,
          supersedesCardId: p.supersedesCardId,
        },
        payload,
        [stagingPath],
      );
      return VideoToolSchemas[name].output.parse({ stagingPath, card });
    }
    if (!track) throw new Error('目标轨道不存在');
    const clipId = randomUUID();
    const card = editor.propose(
      EditProposalSchema.parse({
        summary: p.summary,
        commands: [
          {
            type: 'add_clip',
            trackId: track.id,
            clip: {
              id: clipId,
              title: p.clipTitle ?? p.label,
              takes: [{ id: p.takeId, label: p.label, payload }],
              activeTakeId: p.takeId,
              range,
              ...(anchor && { anchor }),
            },
          },
        ],
        stagingScenePaths: [stagingPath],
      }),
      {
        ...(name === 'propose_scene_template' && (track.kind === 'main' || anchor)
          ? { exclusiveMainClipId: clipId }
          : {}),
        supersedesCardId: p.supersedesCardId,
      },
    );
    return VideoToolSchemas[name].output.parse({ stagingPath, card });
  } catch (error) {
    try {
      const saved = editor.repo.index
        .pendingCards()
        .some((card) => card.stagingScenePaths.includes(stagingPath));
      // 自动接受失败时仍可审阅已保存的卡，只有制卡失败才清理临时文件。
      if (!saved && existsSync(fullPath)) unlinkSync(fullPath);
    } catch {
      // 清理失败时不掩盖原始错误。
    }
    throw error;
  }
}

/** 扫描落后运行时版本的模板片段，沿用原参数重新生成源码并打包为单张修改卡。 */
export function proposeRefreshSceneTemplatesTool(ctx: ToolContext, input: unknown) {
  const { editor, request, work } = ctx;
  const p = VideoToolSchemas.propose_refresh_scene_templates.input.parse(input);
  if (p.supersedesCardId !== undefined) editor.resolveOpenCard(p.supersedesCardId, 'supersede');
  const audit = auditWorkSceneTemplates(
    work,
    editor.repo.directory,
    p.clipIds ? { clipIds: p.clipIds } : {},
  );

  type RefreshOutput = VideoToolOutput<'propose_refresh_scene_templates'>;
  const skippedClips: RefreshOutput['skippedClips'] = [];
  const unidentifiedClips: RefreshOutput['unidentifiedClips'] = audit.unidentified.map((item) => ({
    clipId: item.clipId,
    clipTitle: item.clipTitle,
    path: item.path,
    message: item.reason,
  }));

  if (p.clipIds !== undefined) {
    for (const item of audit.current) {
      skippedClips.push({
        clipId: item.clipId,
        clipTitle: item.clipTitle,
        templateId: item.templateId,
        reason: 'up_to_date',
        message: `模板已是当前最新运行时版本（v${item.runtimeVersion}），无需刷新`,
      });
    }
    for (const item of audit.notTemplate) {
      skippedClips.push({
        clipId: item.clipId,
        clipTitle: item.clipTitle,
        reason: 'not_template',
        message: '该片段当前采用候选不是内置模板，已跳过',
      });
    }
  }
  for (const item of audit.missingSource) {
    skippedClips.push({
      clipId: item.clipId,
      clipTitle: item.clipTitle,
      reason: 'missing_source',
      message: `无法读取画面源码（${item.path}）：${item.reason}`,
    });
  }

  const planned: {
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
  }[] = [];
  const reservedPaths = new Set<string>();

  for (const item of audit.outdated) {
    request.throwIfAborted();
    if (item.clip.locks.locked) {
      skippedClips.push({
        clipId: item.clipId,
        clipTitle: item.clipTitle,
        templateId: item.templateId,
        reason: 'locked',
        message: '片段已被定稿锁锁定，已跳过模板刷新',
      });
      continue;
    }
    if (item.clip.locks.elementIds.length > 0) {
      skippedClips.push({
        clipId: item.clipId,
        clipTitle: item.clipTitle,
        templateId: item.templateId,
        reason: 'locked',
        message: `片段包含定稿锁定元素（${item.clip.locks.elementIds.join('、')}），已跳过模板刷新`,
      });
      continue;
    }
    if (isPrincipleTemplateId(item.templateId)) {
      const checked = validatePrincipleTemplateProps(item.templateId, item.payload.props);
      if (!checked.ok) {
        skippedClips.push({
          clipId: item.clipId,
          clipTitle: item.clipTitle,
          templateId: item.templateId,
          reason: 'invalid_props',
          message: checked.message,
        });
        continue;
      }
    }
    const { meta, code, defaultProps } = buildSceneTemplate(item.templateId, item.payload.props);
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
      props: defaultProps,
      stagingPath,
    });
  }

  if (planned.length === 0) {
    if (p.supersedesCardId !== undefined) {
      throw new Error('没有可刷新的落后模板片段，无法生成取代旧卡的新修改卡');
    }
    const parts: string[] = ['没有需要刷新的模板片段'];
    if (skippedClips.length > 0) parts.push(`跳过 ${skippedClips.length} 个`);
    if (unidentifiedClips.length > 0) parts.push(`无法识别 ${unidentifiedClips.length} 个`);
    return VideoToolSchemas.propose_refresh_scene_templates.output.parse({
      currentRuntimeVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
      refreshedClips: [],
      skippedClips,
      unidentifiedClips,
      stagingScenePaths: [],
      message: parts.join('；'),
    });
  }

  request.throwIfAborted();
  if (editor.repo.work !== work) throw new Error('模板刷新期间作品已修改，请重试');

  const commands: ProposedCommand[] = [];
  const stagingScenePaths: string[] = [];
  const writtenFullPaths: string[] = [];
  const refreshedClips: RefreshOutput['refreshedClips'] = [];

  try {
    for (const entry of planned) {
      const fullPath = workPath(editor.repo.directory, entry.stagingPath);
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

    const summary =
      p.summary ??
      `刷新 ${refreshedClips.length} 个模板至运行时 v${SCENE_TEMPLATE_RUNTIME_VERSION}`;
    const card = editor.propose(
      EditProposalSchema.parse({ summary, commands, stagingScenePaths }),
      { supersedesCardId: p.supersedesCardId },
    );
    const msgParts = [
      `已生成修改卡，刷新 ${refreshedClips.length} 个模板至运行时 v${SCENE_TEMPLATE_RUNTIME_VERSION}`,
    ];
    if (skippedClips.length > 0) msgParts.push(`跳过 ${skippedClips.length} 个`);
    if (unidentifiedClips.length > 0) msgParts.push(`无法识别 ${unidentifiedClips.length} 个`);
    return VideoToolSchemas.propose_refresh_scene_templates.output.parse({
      card,
      currentRuntimeVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
      refreshedClips,
      skippedClips,
      unidentifiedClips,
      stagingScenePaths,
      message: msgParts.join('；'),
    });
  } catch (error) {
    discardUnownedStagingFiles(editor, stagingScenePaths, writtenFullPaths);
    throw error;
  }
}
