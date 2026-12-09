import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { basename, extname } from 'node:path';
import {
  EditProposalSchema,
  VideoToolSchemas,
  type ClipPayload,
  type EditProposal,
  type ExportPreset,
  type VideoToolName,
  type WorkDocument,
} from '@linetest/contracts';
import { evaluateCustomScene } from '@linetest/scene-runtime';
import { workPath } from './acp-policy.js';
import { createFileAtomic } from './atomic-fs.js';
import { captureEventsForPath } from './capture-events.js';
import { transpileCustomSceneSource } from './custom-scene-compiler.js';
import { getEditingGuide } from './editing-guide.js';
import { safeExportTitle } from './export-path.js';
import { runExportPreflight } from './export-preflight.js';
import type { JobQueue } from './job-queue.js';
import type { FrameInspectorPort } from './ports.js';
import { exportSubtitles } from './subtitle-exporter.js';
import {
  isDraftNarrationAsset,
  synthesizeNarrationDraft,
  type GenerateNarrationOptions,
  type TtsSynthesizer,
} from './tts-service.js';
import type { WorkEditor } from './work-editor.js';

/** 宿主为视频工具注入的可选系统服务（配音引擎、导出编码器与默认导出预设）。 */
export interface VideoToolServices {
  speechEngine?: () => { provider: string; label: string; configured: boolean };
  speechSynthesizer?: (signal: AbortSignal) => TtsSynthesizer | undefined;
  defaultVoiceKey?: () => string | undefined;
  narrationOptions?: (
    input: {
      profileId?: string | undefined;
      voice?: string | undefined;
      speed?: number | undefined;
    },
    signal: AbortSignal,
  ) => { options: GenerateNarrationOptions; synthesizer?: TtsSynthesizer | undefined };
  defaultExportPreset?: () => ExportPreset;
  saveExportSnapshot?: (label: string) => void;
  exportWork?: (
    work: WorkDocument,
    preset: ExportPreset,
    path: string | undefined,
    signal: AbortSignal,
    progress: (fraction: number) => void,
    workDirectory: string,
  ) => Promise<string>;
}

/** 限制智能体请求的导出路径必须落在当前作品 `exports/` 目录内，防止越界写入。 */
function confinedExportPath(
  directory: string,
  requested: string | undefined,
  fallbackBase: string,
  ext: string,
): string {
  mkdirSync(workPath(directory, 'exports'), { recursive: true });
  const rawName = requested
    ? basename(requested.trim())
    : `${safeExportTitle(fallbackBase)}.${ext}`;
  const normalized = extname(rawName).toLowerCase() === `.${ext}` ? rawName : `${rawName}.${ext}`;
  const cleanName = normalized.replace(/[\\/:*?"<>|]+/g, '-').trim();
  if (!cleanName || cleanName === `.${ext}`) throw new Error('导出文件名无效');
  return workPath(directory, `exports/${cleanName}`);
}

/** 在 `scenes/.staging/` 中分配一个不与现有暂存文件冲突的安全相对路径。 */
function nextStagingPath(directory: string, fileName: string): string {
  const baseRel = `scenes/.staging/${fileName}`;
  if (!existsSync(workPath(directory, baseRel))) return baseRel;
  const ext = extname(fileName);
  const stem = fileName.slice(0, fileName.length - ext.length);
  const unique = `${stem}-${randomUUID().slice(0, 6)}${ext}`;
  return `scenes/.staging/${unique}`;
}

/** ACP 工具只通过本作品的读取、提案与受限导出入口，所有协议入参及出参在 socket 两端独立校验。 */
export async function videoTool(
  editor: WorkEditor,
  queue: JobQueue,
  inspector: FrameInspectorPort,
  name: VideoToolName,
  input: unknown,
  request: AbortSignal,
  services: VideoToolServices = {},
) {
  request.throwIfAborted();
  const work = editor.repo.work;
  function proposeEdit(proposal: EditProposal) {
    // 普通提案只可引用已登记素材；尚未采用的配音只能由专用待审卡带入。
    for (const command of proposal.commands) {
      const takes =
        command.type === 'add_clip'
          ? command.clip.takes
          : command.type === 'add_take'
            ? [command.take]
            : [];
      for (const { payload } of takes) {
        if (
          payload.kind === 'narration' &&
          payload.assetId &&
          isDraftNarrationAsset(payload.assetId) &&
          !work.assets.some(({ id }) => id === payload.assetId)
        )
          throw new Error('请先审阅并接受该录音的配音修改卡');
      }
    }
    return { card: editor.propose(proposal) };
  }
  function propose(summary: string, commands: unknown[], stagingScenePaths: string[] = []) {
    return proposeEdit(EditProposalSchema.parse({ summary, commands, stagingScenePaths }));
  }
  function take(
    p: { summary: string; clipId: string; takeId: string; label: string },
    payload: ClipPayload,
    stagingScenePaths: string[] = [],
  ) {
    // 提案同时挂载新候选并切换为采用态，保证试看和接受立即可见，旧候选仍保留在片段中供对比回退。
    return propose(
      p.summary,
      [
        { type: 'add_take', clipId: p.clipId, take: { id: p.takeId, label: p.label, payload } },
        { type: 'switch_take', clipId: p.clipId, takeId: p.takeId },
      ],
      stagingScenePaths,
    );
  }
  switch (name) {
    case 'get_editing_guide': {
      const { topic } = VideoToolSchemas.get_editing_guide.input.parse(input);
      return VideoToolSchemas.get_editing_guide.output.parse(getEditingGuide(topic));
    }
    case 'get_work_outline': {
      const { clips } = editor.domain.resolve(work);
      const resolved = new Map(clips.map((c) => [c.clipId, c.range]));
      const pendingCardCount = editor.log.state.messages
        .flatMap(({ items }) => items)
        .filter((item) => item.kind === 'modification' && item.card.status === 'pending').length;
      return VideoToolSchemas.get_work_outline.output.parse({
        workId: work.metadata.id,
        title: work.metadata.title,
        aspectRatio: work.aspectRatio,
        fps: work.fps,
        totalDurationTicks: clips.reduce((end, clip) => Math.max(end, clip.range.endTick), 0),
        visualTheme: work.visualTheme,
        ...(work.audioMix && { audioMix: work.audioMix }),
        pronunciationDict: work.pronunciationDict,
        pendingCardCount,
        tracks: work.tracks.map((t) => ({
          id: t.id,
          kind: t.kind,
          title: t.title,
          clips: t.clips.map((c) => ({
            id: c.id,
            title: c.title,
            range: resolved.get(c.id) ?? c.range,
            locked: c.locks.locked,
          })),
        })),
      });
    }
    case 'list_assets': {
      VideoToolSchemas.list_assets.input.parse(input);
      const speechEngine = services.speechEngine?.() ?? {
        provider: 'system',
        label: process.platform === 'darwin' ? 'macOS 系统语音' : '未配置外部配音服务',
        configured: process.platform === 'darwin',
      };
      return VideoToolSchemas.list_assets.output.parse({
        assets: work.assets,
        speechEngine,
      });
    }
    case 'inspect_clip': {
      const { clipId } = VideoToolSchemas.inspect_clip.input.parse(input);
      const clip = work.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
      if (!clip) throw new Error('片段不存在');
      const active = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
      const asset =
        active?.kind === 'media' ? work.assets.find((a) => a.id === active.assetId) : undefined;
      const clicks =
        asset?.location.kind === 'archived'
          ? (
              await captureEventsForPath(editor.repo.directory, asset.location.path, {
                signal: request,
              })
            ).clicks
          : [];
      return VideoToolSchemas.inspect_clip.output.parse({ clip, clicks });
    }
    case 'query_provenance':
      return editor.repo.index.queryProvenance(VideoToolSchemas[name].input.parse(input));
    case 'inspect_frames': {
      const args = VideoToolSchemas[name].input.parse(input);
      // 指定卡片时必须检查该卡投影，暂未接通时不能退回正式作品冒充结果。
      if (args.cardId !== undefined) throw new Error('inspect_frames 的修改卡抽帧尚未接通');
      const job = queue.enqueue({ kind: 'inspect_frames', title: '抽取指定帧' }, async (signal) =>
        VideoToolSchemas[name].output.parse(
          await inspector.inspect(work, args, signal, editor.repo.directory),
        ),
      );
      // 断线时撤出排队任务，运行中的离屏检查沿同一个队列取消入口释放资源。
      const cancel = () => queue.cancel(job.id);
      request.addEventListener('abort', cancel, { once: true });
      try {
        if (request.aborted) cancel();
        return await job.result;
      } finally {
        request.removeEventListener('abort', cancel);
      }
    }
    // 契约已公开，宿主接通前拒绝执行，避免读取、生成文件或提交修改卡。
    case 'read_custom_scene_source':
    case 'batch_synthesize_narration':
    case 'propose_audio_package':
    case 'propose_scene_template':
    case 'propose_portrait_reflow':
    case 'propose_silent_pacing':
    case 'propose_trim_capture_idles':
      throw new Error(`视频工具 ${name} 尚未接通`);
    case 'propose_timeline_edit':
      return proposeEdit(VideoToolSchemas[name].input.parse(input));
    case 'propose_effect': {
      const { summary, edit } = VideoToolSchemas[name].input.parse(input);
      return propose(summary, [
        edit.kind === 'effect'
          ? { type: 'add_effect', clipId: edit.clipId, effect: edit.effect }
          : { type: 'add_transition', transition: edit.transition },
      ]);
    }
    case 'propose_primitive_scene': {
      const p = VideoToolSchemas[name].input.parse(input);
      return take(p, p.scene);
    }
    case 'propose_custom_scene': {
      const p = VideoToolSchemas.propose_custom_scene.input.parse(input);
      const stagingPath = nextStagingPath(editor.repo.directory, p.fileName);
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
        const timeSec =
          work.fps.numerator > 0 ? (45 * work.fps.denominator) / work.fps.numerator : 0;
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
      }
      const fullPath = workPath(editor.repo.directory, stagingPath);
      createFileAtomic(fullPath, p.code);
      try {
        const payload: ClipPayload = {
          kind: 'custom_scene',
          path: stagingPath,
          runtime: p.runtime,
          props: p.props,
        };
        if (p.clipId) {
          const { card } = take(
            { summary: p.summary, clipId: p.clipId, takeId: p.takeId, label: p.label },
            payload,
            [stagingPath],
          );
          return VideoToolSchemas.propose_custom_scene.output.parse({ stagingPath, card });
        }
        const track = p.trackId
          ? work.tracks.find((t) => t.id === p.trackId)
          : work.tracks.find((t) => t.kind === 'main');
        if (!track) throw new Error('目标轨道不存在');
        const end = track.clips.reduce((acc, c) => Math.max(acc, c.range.endTick), 0);
        const startTick = p.startTick ?? end;
        const durationTicks = p.durationTicks ?? 300_000;
        const { card } = propose(
          p.summary,
          [
            {
              type: 'add_clip',
              trackId: track.id,
              clip: {
                id: randomUUID(),
                title: p.clipTitle ?? p.label,
                takes: [{ id: p.takeId, label: p.label, payload }],
                activeTakeId: p.takeId,
                range: { startTick, endTick: startTick + durationTicks },
              },
            },
          ],
          [stagingPath],
        );
        return VideoToolSchemas.propose_custom_scene.output.parse({ stagingPath, card });
      } catch (error) {
        try {
          if (existsSync(fullPath)) unlinkSync(fullPath);
        } catch {
          // 清理失败时不掩盖原始错误。
        }
        throw error;
      }
    }
    case 'propose_narration': {
      const p = VideoToolSchemas[name].input.parse(input);
      return take(p, p.narration);
    }
    case 'synthesize_narration': {
      const p = VideoToolSchemas.synthesize_narration.input.parse(input);
      const job = queue.enqueue(
        { kind: 'generate', title: `合成旁白配音 ${p.clipId}` },
        async (signal) => {
          if (editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
          if (p.profileId !== undefined && !services.narrationOptions)
            throw new Error('找不到指定的语音配置档');
          const { options, synthesizer } = services.narrationOptions?.(p, signal) ?? {
            options: { voice: p.voice ?? services.defaultVoiceKey?.(), signal },
            synthesizer: services.speechSynthesizer?.(signal),
          };
          return VideoToolSchemas.synthesize_narration.output.parse(
            await synthesizeNarrationDraft(
              editor,
              p.clipId,
              {
                ...options,
                summary: p.summary,
                text: p.text,
                takeLabel: p.takeLabel,
                ...(p.speed !== undefined && { speed: p.speed }),
                ...(p.retimeStrategy && { retimeStrategy: p.retimeStrategy }),
              },
              synthesizer,
            ),
          );
        },
      );
      const cancel = () => queue.cancel(job.id);
      request.addEventListener('abort', cancel, { once: true });
      try {
        if (request.aborted) cancel();
        return await job.result;
      } finally {
        request.removeEventListener('abort', cancel);
      }
    }
    case 'preflight_export': {
      const { aspectRatios } = VideoToolSchemas.preflight_export.input.parse(input);
      return VideoToolSchemas.preflight_export.output.parse(
        await runExportPreflight(
          work,
          editor.repo.directory,
          aspectRatios ?? [work.aspectRatio],
          request,
        ),
      );
    }
    case 'export_subtitles': {
      const { format, outputPath, bilingual } =
        VideoToolSchemas.export_subtitles.input.parse(input);
      const target = confinedExportPath(
        editor.repo.directory,
        outputPath,
        work.metadata.title,
        format,
      );
      const written = exportSubtitles(work, editor.repo.directory, format, target, { bilingual });
      const cueCount = work.tracks
        .filter((t) => t.kind === 'voice')
        .flatMap((t) => t.clips)
        .filter((clip) => {
          const payload = clip.takes.find((item) => item.id === clip.activeTakeId)?.payload;
          return payload?.kind === 'narration' && payload.text.trim().length > 0;
        }).length;
      return VideoToolSchemas.export_subtitles.output.parse({
        outputPath: written,
        format,
        cueCount,
      });
    }
    case 'export_video': {
      const { preset: requestedPreset, outputPath } =
        VideoToolSchemas.export_video.input.parse(input);
      const preset: ExportPreset = requestedPreset ??
        services.defaultExportPreset?.() ?? {
          aspectRatio: work.aspectRatio,
          widthPx: work.aspectRatio === '9:16' ? 1080 : 1920,
          heightPx: work.aspectRatio === '9:16' ? 1920 : 1080,
          fps: work.fps,
          format: 'mp4',
        };
      const preflight = await runExportPreflight(
        work,
        editor.repo.directory,
        [preset.aspectRatio],
        request,
      );
      if (!preflight.ok) {
        const reasons = preflight.issues
          .filter((i) => i.severity === 'error')
          .map((i) => i.message)
          .join('；');
        throw new Error('导出预检未通过，请先修复阻断项：' + (reasons || '存在未知错误'));
      }
      if (!services.exportWork) throw new Error('导出编码器尚未接通');
      const target = confinedExportPath(
        editor.repo.directory,
        outputPath,
        work.metadata.title,
        'mp4',
      );
      services.saveExportSnapshot?.('导出 ' + work.metadata.title);
      const runExport = services.exportWork;
      const job = queue.enqueue(
        { kind: 'export', title: `导出成片 ${work.metadata.title}` },
        (signal, progress) =>
          runExport(work, preset, target, signal, progress, editor.repo.directory),
      );
      const cancel = () => queue.cancel(job.id);
      request.addEventListener('abort', cancel, { once: true });
      try {
        if (request.aborted) cancel();
        const written = await job.result;
        return VideoToolSchemas.export_video.output.parse({ outputPath: written, preflight });
      } finally {
        request.removeEventListener('abort', cancel);
      }
    }
  }
}
