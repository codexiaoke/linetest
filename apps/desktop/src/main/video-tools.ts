import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { basename, extname, join } from 'node:path';
import {
  BGM_PRESET_CATALOG,
  ClipSchema,
  createMediaClip,
  DIRECTOR_PACK_CATALOG,
  EditProposalSchema,
  findDirectorPack,
  formatShortCardId,
  isPrincipleTemplateId,
  mediaTrackKind,
  SCENE_TEMPLATE_RUNTIME_VERSION,
  TICKS_PER_SECOND,
  validatePrincipleTemplateProps,
  VideoToolSchemas,
  WorkDocumentSchema,
  type AssetRecord,
  type ClipPayload,
  type EditingGuideTopic,
  type EditProposal,
  type ExportPreset,
  type MediaPluginPublicSummary,
  type ProposedCommand,
  type SceneTemplateId,
  type SpeechProfileSummary,
  type TickRange,
  type VideoToolInput,
  type VideoToolName,
  type VideoToolOutput,
  type WorkDocument,
  type WorkCommand,
} from '@linetest/contracts';
import type { PluginMedia } from '@linetest/plugin-sdk';
import { buildSilentPacingCommands, planPortraitReflow } from '@linetest/core';
import { compileCustomSceneModule, evaluateCustomScene } from '@linetest/scene-runtime';
import { workPath } from './acp-policy.js';
import {
  allocateAgentPreviewMp4,
  planPreviewClipWindow,
  planStoryboardSamples,
  writeAgentPreviewImage,
} from './agent-preview.js';
import { ingestGeneratedMedia } from './asset-ingest.js';
import { createFileAtomic } from './atomic-fs.js';
import { synthesizeBgmPreset } from './bgm-synth.js';
import { planCaptureIdleTrim } from './capture-edit.js';
import { captureEventsForPath } from './capture-events.js';
import { transpileCustomSceneSource } from './custom-scene-compiler.js';
import { getEditingGuide } from './editing-guide.js';
import { safeExportTitle } from './export-path.js';
import { runExportPreflight } from './export-preflight.js';
import {
  BATCH_NARRATION_SENTENCE_TIMEOUT_MS,
  EXPORT_STALL_TIMEOUT_MS,
  type JobQueue,
} from './job-queue.js';
import { encodeInspectionImage } from './offscreen-renderer.js';
import { mergePortraitWarnings, samplePortraitLayoutWarnings } from './portrait-layout-audit.js';
import type { FrameInspectorPort } from './ports.js';
import { buildSceneTemplate } from './scene-templates.js';
import { synthesizeSfxPreset } from './sfx-synth.js';
import { collectSubtitleCues, exportSubtitles } from './subtitle-exporter.js';
import { auditWorkSceneTemplates, formatOutdatedTemplatesNotice } from './template-versioning.js';
import {
  batchSynthesizeNarrationDraft,
  synthesizeNarrationDraft,
  type GenerateNarrationOptions,
  type TtsSynthesizer,
} from './tts-service.js';
import type { WorkEditor } from './work-editor.js';
import { isDraftNarrationAsset } from './work-index-db.js';

type DirectorFrameInspector = FrameInspectorPort & {
  inspect(
    ...args: [
      ...Parameters<FrameInspectorPort['inspect']>,
      stagedSources?: ReadonlyMap<string, string>,
    ]
  ): ReturnType<FrameInspectorPort['inspect']>;
};

/** 视频工具按调用读取宿主当前的指南、配音、素材插件和导出服务。 */
export interface VideoToolServices {
  getGuide?: (topic: EditingGuideTopic) => ReturnType<typeof getEditingGuide>;
  speechEngine?: () => { provider: string; label: string; configured: boolean };
  speechProfiles?: () => { profiles: SpeechProfileSummary[]; activeProfileId: string | null };
  mediaPlugins?: () => {
    mediaSources: MediaPluginPublicSummary[];
    generativePlugins: MediaPluginPublicSummary[];
  };
  fetchPluginMedia?: (
    pluginId: string,
    itemId: string,
    signal: AbortSignal,
  ) => Promise<PluginMedia>;
  generatePluginImage?: (
    pluginId: string | undefined,
    prompt: string,
    signal: AbortSignal,
  ) => Promise<PluginMedia>;
  encodeThumbnail?: (
    bytes: Uint8Array,
    filename: string,
  ) => Promise<{ mimeType: 'image/png' | 'image/jpeg'; data: string }>;
  onMediaIngested?: (asset: AssetRecord) => void;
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
  /** 可选：覆盖批量/单句配音的单句超时上限（毫秒），默认 120 秒。 */
  narrationSentenceTimeoutMs?: number;
  defaultExportPreset?: () => ExportPreset;
  saveExportSnapshot?: (label: string) => void;
  exportWork?: (
    work: WorkDocument,
    preset: ExportPreset,
    path: string | undefined,
    signal: AbortSignal,
    progress: (fraction: number) => void,
    workDirectory: string,
    options?: {
      clipWindow?: { startFrame: number; endFrame: number; includeAudio?: boolean };
      stagedSources?: ReadonlyMap<string, string>;
      heartbeat?: () => void;
    },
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
function nextStagingPath(editor: WorkEditor, fileName: string): string {
  const { directory, index } = editor.repo;
  const owned = new Set(index.pendingCards().flatMap((card) => card.stagingScenePaths));
  const staging = workPath(directory, 'scenes/.staging');
  let path = `scenes/.staging/${fileName}`;
  const ext = extname(fileName);
  const stem = fileName.slice(0, fileName.length - ext.length);
  while (owned.has(path) || lstatSync(join(staging, basename(path)), { throwIfNoEntry: false })) {
    path = `scenes/.staging/${stem}-${randomUUID().slice(0, 6)}${ext}`;
  }
  return path;
}

/** 逐级固定目录与文件身份。Linux 由父目录描述符寻址，macOS 由内核拒绝路径中任何一级软链接。 */
function readSceneSource(directory: string, path: string) {
  const components = path.split('/');
  const maxBytes = 2 * 1024 * 1024;
  // Darwin 的 O_NOFOLLOW_ANY 来自 macOS SDK，覆盖末端检查且不能与 O_NOFOLLOW 同用。
  const noFollow = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW;
  const flags = constants.O_RDONLY | noFollow | constants.O_NONBLOCK;
  const opened: { fd: number; full: string; directory: boolean }[] = [];
  const pathStat = (full: string) => {
    if (!lstatSync(full, { throwIfNoEntry: false }))
      throw new Error('自定义画面文件不存在：' + path);
    if (realpathSync.native(full) !== full) throw new Error('作品路径包含链接或越界');
    return lstatSync(full, { bigint: true });
  };
  const check = (fd: number, expected: ReturnType<typeof pathStat>, isDirectory: boolean) => {
    const actual = fstatSync(fd, { bigint: true });
    if (actual.dev !== expected.dev || actual.ino !== expected.ino)
      throw new Error('读取期间自定义画面路径已变化，请重试');
    if (isDirectory ? !actual.isDirectory() : !actual.isFile() || actual.nlink !== 1n)
      throw new Error('只能读取作品内的独立源码文件');
    if (!isDirectory && actual.size > BigInt(maxBytes)) throw new Error('自定义画面源码超过 2 MiB');
    return actual;
  };
  const open = (full: string, isDirectory: boolean, component?: string) => {
    const before = pathStat(full);
    const parent = opened.at(-1);
    const lookup =
      process.platform === 'linux' && parent && component
        ? `/proc/self/fd/${parent.fd}/${component}`
        : full;
    const fd = openSync(lookup, flags | (isDirectory ? constants.O_DIRECTORY : 0));
    opened.push({ fd, full, directory: isDirectory });
    check(fd, before, isDirectory);
    return fd;
  };
  const recheck = () => {
    for (const entry of opened) check(entry.fd, pathStat(entry.full), entry.directory);
  };
  try {
    open(directory, true);
    let full = directory;
    for (const component of components.slice(0, -1)) {
      full = join(full, component);
      open(full, true, component);
    }
    const name = basename(path);
    const file = join(full, name);
    const fd = open(file, false, name);
    recheck();
    const size = Number(check(fd, pathStat(file), false).size);
    const bytes = Buffer.alloc(size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    recheck();
    if (length !== size || fstatSync(fd).size !== size)
      throw new Error('读取期间源码大小已变化，请重试');
    return bytes.toString('utf8', 0, length);
  } finally {
    for (const { fd } of opened.reverse()) closeSync(fd);
  }
}

/** 生成片段当前采用候选的极简内容摘要（不超过 48 字），供大纲一次看全片。 */
function clipOutlinePreview(payload: ClipPayload | undefined): string | undefined {
  if (!payload) return undefined;
  switch (payload.kind) {
    case 'narration': {
      const compact = payload.text.replace(/\s+/g, ' ').trim();
      return compact.length > 48 ? compact.slice(0, 47) + '…' : compact || undefined;
    }
    case 'custom_scene':
      return `${payload.runtime ?? 'svg'}: ${payload.path}`;
    case 'primitive_scene': {
      const kinds = [...new Set(payload.objects.map((o) => o.kind))];
      return kinds.length ? kinds.slice(0, 3).join(', ') : 'empty_primitive_scene';
    }
    case 'media':
      return `${payload.stream}: ${payload.assetId}`;
  }
}

/** 优先使用指定音轨，区间被占用时选择同类空闲轨。 */
export function availableAudioTrack(
  work: WorkDocument,
  clips: readonly { trackId: string; range: TickRange }[],
  kind: 'audio' | 'voice',
  range: TickRange,
  preferredId?: string,
) {
  const occupied = new Set(
    clips
      .filter(
        ({ range: other }) => other.startTick < range.endTick && range.startTick < other.endTick,
      )
      .map(({ trackId }) => trackId),
  );
  return (
    work.tracks.find(
      ({ id, kind: type }) => id === preferredId && type === kind && !occupied.has(id),
    ) ?? work.tracks.find(({ id, kind: type }) => type === kind && !occupied.has(id))
  );
}

function proposeAudioPackage(editor: WorkEditor, input: VideoToolInput<'propose_audio_package'>) {
  if (input.supersedesCardId !== undefined) {
    editor.resolveOpenCard(input.supersedesCardId, 'supersede');
  }
  const work = editor.repo.work;
  const timeline = editor.domain.resolve(work);
  const workEnd = timeline.clips.reduce((end, { range }) => Math.max(end, range.endTick), 0);
  const trackPlan = { ...work, tracks: [...work.tracks] };
  const commands: WorkCommand[] = [];
  const audioDrafts = new Map<string, Buffer>();
  const assetsByDigest = new Map<string, string>();
  function addAudio(
    { wav, sha256 }: { wav: Buffer; sha256: string },
    range: TickRange,
    label: string,
    loop: boolean,
    preferredId?: string,
    gainDb?: number,
  ) {
    if (preferredId && !work.tracks.some(({ id, kind }) => preferredId === id && kind === 'audio'))
      throw new Error('找不到目标音频轨道：' + preferredId);
    let track = availableAudioTrack(trackPlan, occupied, 'audio', range, preferredId);
    if (!track) {
      track = { id: randomUUID(), kind: 'audio', title: label, clips: [] };
      trackPlan.tracks.push(track);
      commands.push({
        type: 'add_track',
        track: { id: track.id, kind: track.kind, title: track.title },
      });
    }
    let assetId = assetsByDigest.get(sha256);
    if (!assetId) {
      assetId = `audio-package-draft-${randomUUID()}-${sha256}`;
      assetsByDigest.set(sha256, assetId);
      audioDrafts.set(assetId, wav);
    }
    const clip = ClipSchema.parse({
      id: randomUUID(),
      title: label,
      range,
      activeTakeId: 'original',
      takes: [
        {
          id: 'original',
          label,
          payload: {
            kind: 'media',
            assetId,
            stream: 'audio',
            ...(loop && { playback: { mode: 'play', speed: 1, reverse: false, loop } }),
          },
        },
      ],
      effects:
        gainDb === undefined
          ? []
          : [
              {
                id: randomUUID(),
                kind: 'gain',
                gainDb,
                range: { startTick: 0, endTick: range.endTick - range.startTick },
              },
            ],
    });
    commands.push({ type: 'add_clip', trackId: track.id, clip });
    // 计划内后放的音效也要避开已安排的底乐和音效，保持调用方指定的起点。
    occupied.push({ trackId: track.id, range });
  }

  const occupied: { trackId: string; range: TickRange }[] = [...timeline.clips];
  if (input.bgm) {
    const { presetId, trackId, loopToEnd, gainDb } = input.bgm;
    const music = synthesizeBgmPreset(presetId);
    const label = BGM_PRESET_CATALOG.find(({ id }) => id === presetId)?.label ?? '背景音乐';
    const limit = workEnd || music.durationTicks;
    const endTick = loopToEnd ? limit : Math.min(limit, music.durationTicks);
    addAudio(music, { startTick: 0, endTick }, label, loopToEnd, trackId, gainDb);
  }
  const effects = new Map<string, ReturnType<typeof synthesizeSfxPreset>>();
  for (const { sfxId, startTick, trackId, gainDb } of input.sfx ?? []) {
    const effect = effects.get(sfxId) ?? synthesizeSfxPreset(sfxId);
    effects.set(sfxId, effect);
    const end = startTick + effect.durationTicks;
    addAudio(
      effect,
      { startTick, endTick: startTick < workEnd ? Math.min(end, workEnd) : end },
      '音效 · ' + effect.meta.label,
      false,
      trackId,
      gainDb,
    );
  }
  if (input.audioMix) commands.push({ type: 'set_audio_mix', audioMix: input.audioMix });
  return {
    card: editor.propose(EditProposalSchema.parse({ summary: input.summary, commands }), {
      audioDrafts,
      supersedesCardId: input.supersedesCardId,
    }),
  };
}

/** ACP 工具只通过本作品的读取、提案与受限导出入口，所有协议入参及出参在 socket 两端独立校验。 */
export async function videoTool(
  editor: WorkEditor,
  queue: JobQueue,
  inspector: DirectorFrameInspector,
  name: VideoToolName,
  input: unknown,
  request: AbortSignal,
  services: VideoToolServices = {},
) {
  request.throwIfAborted();
  const work = editor.repo.work;
  function proposeEdit(proposal: EditProposal, supersedesCardId?: string) {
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
    return { card: editor.propose(proposal, { supersedesCardId }) };
  }
  function propose(
    summary: string,
    commands: unknown[],
    stagingScenePaths: string[] = [],
    supersedesCardId?: string,
  ) {
    return proposeEdit(
      EditProposalSchema.parse({ summary, commands, stagingScenePaths }),
      supersedesCardId,
    );
  }
  function take(
    p: {
      summary: string;
      clipId: string;
      takeId: string;
      label: string;
      supersedesCardId?: string | undefined;
    },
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
      p.supersedesCardId,
    );
  }
  switch (name) {
    case 'get_editing_guide': {
      const { topic } = VideoToolSchemas.get_editing_guide.input.parse(input);
      return VideoToolSchemas.get_editing_guide.output.parse(
        (services.getGuide ?? getEditingGuide)(topic),
      );
    }
    case 'list_director_packs': {
      VideoToolSchemas.list_director_packs.input.parse(input);
      return VideoToolSchemas.list_director_packs.output.parse({
        packs: [...DIRECTOR_PACK_CATALOG],
      });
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
          clips: t.clips.map((c) => {
            const active = c.takes.find((item) => item.id === c.activeTakeId);
            const preview = clipOutlinePreview(active?.payload);
            return {
              id: c.id,
              title: c.title,
              range: resolved.get(c.id) ?? c.range,
              locked: c.locks.locked,
              ...(active ? { kind: active.payload.kind, activeTakeLabel: active.label } : {}),
              takeCount: c.takes.length,
              ...(preview ? { preview } : {}),
            };
          }),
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
      const speech = services.speechProfiles?.();
      const plugins = services.mediaPlugins?.();
      return VideoToolSchemas.list_assets.output.parse({
        assets: work.assets,
        speechEngine,
        speechProfiles: speech?.profiles ?? [],
        activeSpeechProfileId: speech?.activeProfileId ?? null,
        mediaSources: plugins?.mediaSources ?? [],
        generativePlugins: plugins?.generativePlugins ?? [],
      });
    }
    case 'inspect_clip': {
      const { clipId, includeAllTakes, includeWords } =
        VideoToolSchemas.inspect_clip.input.parse(input);
      const rawClip = work.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
      if (!rawClip) throw new Error('片段不存在');
      const activeTakeObj = rawClip.takes.find((t) => t.id === rawClip.activeTakeId);
      const active = activeTakeObj?.payload;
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
      const wordCount = active?.kind === 'narration' ? active.words.length : undefined;
      const stripWords = (t: (typeof rawClip.takes)[number]) =>
        !includeWords && t.payload.kind === 'narration' && t.payload.words.length > 0
          ? { ...t, payload: { ...t.payload, words: [] } }
          : t;
      const takes =
        includeAllTakes || !activeTakeObj
          ? rawClip.takes.map(stripWords)
          : [stripWords(activeTakeObj)];
      const otherTakes = includeAllTakes
        ? undefined
        : rawClip.takes
            .filter((t) => t.id !== rawClip.activeTakeId)
            .map((t) => ({ id: t.id, label: t.label, kind: t.payload.kind }));
      return VideoToolSchemas.inspect_clip.output.parse({
        clip: { ...rawClip, takes },
        clicks,
        ...(otherTakes && otherTakes.length > 0 ? { otherTakes } : {}),
        ...(wordCount !== undefined ? { wordCount } : {}),
      });
    }
    case 'query_provenance':
      return editor.repo.index.queryProvenance(VideoToolSchemas[name].input.parse(input));
    case 'inspect_frames': {
      const args = VideoToolSchemas[name].input.parse(input);
      const job = queue.enqueue({ kind: 'inspect_frames', title: '抽取指定帧' }, async (signal) => {
        const preview = args.cardId === undefined ? undefined : editor.previewCard(args.cardId);
        const targetWork = preview?.work ?? work;
        const inspected = await inspector.inspect(
          targetWork,
          args,
          signal,
          editor.repo.directory,
          preview?.stagedSources,
        );
        const templateAudit = auditWorkSceneTemplates(
          targetWork,
          editor.repo.directory,
          preview?.stagedSources ? { stagedSources: preview.stagedSources } : {},
        );
        const templateNotice =
          templateAudit.outdated.length > 0
            ? formatOutdatedTemplatesNotice(templateAudit.outdated)
            : undefined;
        return VideoToolSchemas[name].output.parse({
          ...inspected,
          ...(templateNotice ? { templateNotice } : {}),
        });
      });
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
    case 'inspect_storyboard': {
      const args = VideoToolSchemas.inspect_storyboard.input.parse(input);
      const job = queue.enqueue(
        { kind: 'inspect_frames', title: '抽检动态分镜胶片' },
        async (signal) => {
          const preview = args.cardId === undefined ? undefined : editor.previewCard(args.cardId);
          const targetWork = preview?.work ?? work;
          const aspectRatio = args.aspectRatio ?? targetWork.aspectRatio;
          const resolved = editor.domain.resolve(targetWork);
          const { mode, samples } = planStoryboardSamples(targetWork, resolved, args);
          const inspected = await inspector.inspect(
            targetWork,
            {
              frameIndices: samples.map((s) => s.frameIndex),
              aspectRatio,
              ...(args.cardId ? { cardId: args.cardId } : {}),
            },
            signal,
            editor.repo.directory,
            preview?.stagedSources,
          );
          const sheetImage = inspected.contactSheet ?? inspected.frames[0]?.image;
          const previewPath = sheetImage
            ? writeAgentPreviewImage(editor.repo.directory, mode, sheetImage)
            : undefined;
          const issuesByFrame = new Map(
            inspected.frames.map((frame) => [frame.frameIndex, frame.issues]),
          );
          return VideoToolSchemas.inspect_storyboard.output.parse({
            mode,
            aspectRatio,
            ...(previewPath ? { previewPath } : {}),
            frames: samples.map((sample) => ({
              frameIndex: sample.frameIndex,
              timeSec: sample.timeSec,
              ...(sample.clipId ? { clipId: sample.clipId } : {}),
              ...(sample.clipTitle ? { clipTitle: sample.clipTitle } : {}),
              issues: issuesByFrame.get(sample.frameIndex) ?? [],
            })),
            ...(!args.saveOnly && sheetImage ? { contactSheet: sheetImage } : {}),
          });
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
    case 'render_preview_clip': {
      const args = VideoToolSchemas.render_preview_clip.input.parse(input);
      if (!services.exportWork) throw new Error('预览视频编码器尚未接通');
      const runExport = services.exportWork;
      const job = queue.enqueue(
        { kind: 'inspect_frames', title: '渲染临时动态预览片' },
        async (signal, progress) => {
          const preview = args.cardId === undefined ? undefined : editor.previewCard(args.cardId);
          const targetWork = preview?.work ?? work;
          const resolved = editor.domain.resolve(targetWork);
          const plan = planPreviewClipWindow(targetWork, resolved, args);
          const { relativePath, fullPath } = allocateAgentPreviewMp4(
            editor.repo.directory,
            args.clipId ? 'clip' : 'preview',
          );
          const preset: ExportPreset = {
            aspectRatio: plan.aspectRatio,
            widthPx: plan.widthPx,
            heightPx: plan.heightPx,
            fps: { numerator: plan.fps, denominator: 1 },
            format: 'mp4',
            preferFastCanvasEncode: true,
          };
          const written = await runExport(
            targetWork,
            preset,
            fullPath,
            signal,
            progress,
            editor.repo.directory,
            {
              clipWindow: {
                startFrame: plan.startFrame,
                endFrame: plan.endFrame,
                includeAudio: args.includeAudio,
              },
              ...(preview?.stagedSources ? { stagedSources: preview.stagedSources } : {}),
            },
          );
          const sizeBytes = Math.max(1, statSync(written).size);
          return VideoToolSchemas.render_preview_clip.output.parse({
            previewPath: relativePath,
            mimeType: 'video/mp4',
            aspectRatio: plan.aspectRatio,
            startSec: plan.startSec,
            endSec: plan.endSec,
            durationSec: plan.durationSec,
            widthPx: plan.widthPx,
            heightPx: plan.heightPx,
            fps: plan.fps,
            hasAudio: args.includeAudio,
            sizeBytes,
          });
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
    case 'read_custom_scene_source': {
      const { path } = VideoToolSchemas[name].input.parse(input);
      return VideoToolSchemas[name].output.parse({
        path,
        source: readSceneSource(editor.repo.directory, path),
      });
    }
    case 'propose_audio_package':
      return VideoToolSchemas[name].output.parse(
        proposeAudioPackage(editor, VideoToolSchemas[name].input.parse(input)),
      );
    case 'propose_portrait_reflow': {
      const { summary, clipIds, defaultFit, supersedesCardId } =
        VideoToolSchemas[name].input.parse(input);
      if (supersedesCardId !== undefined) editor.resolveOpenCard(supersedesCardId, 'supersede');
      const clips = work.tracks.flatMap((track) => track.clips);
      const known = new Set(clips.map(({ id }) => id));
      const missing = clipIds?.filter((id) => !known.has(id));
      if (missing?.length) throw new Error('找不到竖屏重排片段：' + missing.join('、'));
      const { commands, warnings } = planPortraitReflow(work, {
        ...(clipIds && { clipIds }),
        ...(defaultFit && { defaultFit }),
      });
      if (!commands.length) {
        const locked = warnings
          .filter(({ reason }) => reason === 'manual_check')
          .map(({ clipId }) => clipId);
        const reason = locked.length
          ? '片段已定稿锁定：' + locked.join('、')
          : '所选片段已满足竖屏构图，无需调整';
        throw new Error(`${reason}（warningCount: ${warnings.length}）`);
      }
      const projected = editor.domain.apply(work, commands);
      const frameWarnings = await samplePortraitLayoutWarnings(
        projected,
        editor.repo.directory,
        clipIds,
      );
      request.throwIfAborted();
      const mergedWarnings = mergePortraitWarnings(warnings, frameWarnings);
      return VideoToolSchemas[name].output.parse({
        ...propose(summary ?? '竖屏布局重排', commands, [], supersedesCardId),
        warningCount: mergedWarnings.length,
      });
    }
    case 'propose_silent_pacing': {
      const { summary, cpm, supersedesCardId } = VideoToolSchemas[name].input.parse(input);
      if (supersedesCardId !== undefined) editor.resolveOpenCard(supersedesCardId, 'supersede');
      const commands = buildSilentPacingCommands(work, cpm);
      if (!commands.length) throw new Error('没有需要调整时长的静音台词');
      return VideoToolSchemas[name].output.parse({
        ...propose(summary ?? '调整静音台词阅读时长', commands, [], supersedesCardId),
        updatedClipCount: commands.length,
      });
    }
    case 'propose_trim_capture_idles': {
      const { summary, clipId, supersedesCardId } = VideoToolSchemas[name].input.parse(input);
      if (supersedesCardId !== undefined) editor.resolveOpenCard(supersedesCardId, 'supersede');
      const { commands, trimmedSpanCount } = await planCaptureIdleTrim(editor, clipId, request);
      if (editor.repo.work !== work) throw new Error('读取等待区间时作品已更新，请重试');
      request.throwIfAborted();
      if (!commands.length) throw new Error('当前录屏取段中没有可裁剪的等待区间');
      return VideoToolSchemas[name].output.parse({
        ...propose(summary ?? '裁剪录屏等待区间', commands, [], supersedesCardId),
        trimmedSpanCount,
      });
    }
    case 'withdraw_change_card': {
      const { cardId, reason } = VideoToolSchemas.withdraw_change_card.input.parse(input);
      const withdrawn = editor.withdraw(cardId, reason);
      return VideoToolSchemas.withdraw_change_card.output.parse({
        cardId: withdrawn.cardId,
        shortId: formatShortCardId(withdrawn.cardId),
        status: 'withdrawn',
        reason: withdrawn.withdrawnReason ?? reason,
      });
    }
    case 'propose_timeline_edit': {
      const { supersedesCardId, ...proposal } = VideoToolSchemas[name].input.parse(input);
      return proposeEdit(proposal, supersedesCardId);
    }
    case 'propose_effect': {
      const { summary, edit, supersedesCardId } = VideoToolSchemas[name].input.parse(input);
      return propose(
        summary,
        [
          edit.kind === 'effect'
            ? { type: 'add_effect', clipId: edit.clipId, effect: edit.effect }
            : { type: 'add_transition', transition: edit.transition },
        ],
        [],
        supersedesCardId,
      );
    }
    case 'propose_primitive_scene': {
      const p = VideoToolSchemas[name].input.parse(input);
      return take(p, p.scene);
    }
    case 'propose_scene_template':
    case 'propose_custom_scene': {
      let sceneInput = input;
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
          ...rest
        } = parsedTemplate.data;
        const { meta, code, defaultProps } = buildSceneTemplate(templateId, customProps);
        resolvedTemplateId = meta.id;
        let resolvedTakeId =
          takeId ?? (rest.clipId ? `template-${meta.id}-${randomUUID().slice(0, 8)}` : 'original');
        if (!takeId && rest.clipId) {
          const existingClip = work.tracks
            .flatMap((t) => t.clips)
            .find((c) => c.id === rest.clipId);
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
            throw new Error(
              `目标片段${clipLabel}已被定稿锁锁定，无法原位替换为模板，请先解锁后再操作`,
            );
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
        p.startTick ??
        track?.clips.reduce((end, clip) => Math.max(end, clip.range.endTick), 0) ??
        0;
      const range = { startTick, endTick: startTick + (p.durationTicks ?? 300_000) };
      if (name === 'propose_scene_template' && !p.clipId && track)
        editor.assertTemplateSlot(track.id, range);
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
                },
              },
            ],
            stagingScenePaths: [stagingPath],
          }),
          {
            ...(name === 'propose_scene_template' && track.kind === 'main'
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
    case 'propose_refresh_scene_templates': {
      const p = VideoToolSchemas.propose_refresh_scene_templates.input.parse(input);
      if (p.supersedesCardId !== undefined) editor.resolveOpenCard(p.supersedesCardId, 'supersede');
      const audit = auditWorkSceneTemplates(
        work,
        editor.repo.directory,
        p.clipIds ? { clipIds: p.clipIds } : {},
      );

      type RefreshOutput = VideoToolOutput<'propose_refresh_scene_templates'>;
      const skippedClips: RefreshOutput['skippedClips'] = [];
      const unidentifiedClips: RefreshOutput['unidentifiedClips'] = audit.unidentified.map(
        (item) => ({
          clipId: item.clipId,
          clipTitle: item.clipTitle,
          path: item.path,
          message: item.reason,
        }),
      );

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
        const { meta, code, defaultProps } = buildSceneTemplate(
          item.templateId,
          item.payload.props,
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
        const owned = new Set(
          editor.repo.index.pendingCards().flatMap((card) => card.stagingScenePaths),
        );
        for (let i = 0; i < writtenFullPaths.length; i++) {
          const full = writtenFullPaths[i];
          const rel = stagingScenePaths[i];
          if (!full || !rel || owned.has(rel)) continue;
          try {
            if (existsSync(full)) unlinkSync(full);
          } catch {
            // 清理失败时不掩盖原始错误。
          }
        }
        throw error;
      }
    }
    case 'propose_storyboard_draft': {
      const p = VideoToolSchemas.propose_storyboard_draft.input.parse(input);
      if (p.supersedesCardId !== undefined) editor.resolveOpenCard(p.supersedesCardId, 'supersede');
      const pack = findDirectorPack(p.packId);
      if (!pack) throw new Error('未知导演风格套件：' + p.packId);

      const resolved = editor.domain.resolve(work);
      const trackPlan = { ...work, tracks: [...work.tracks] };
      const occupied: { clipId: string; trackId: string; range: TickRange }[] = resolved.clips.map(
        ({ clipId, trackId, range }) => ({ clipId, trackId, range }),
      );
      const commands: ProposedCommand[] = [];
      const stagingScenePaths: string[] = [];
      const writtenFullPaths: string[] = [];
      const audioDrafts = new Map<string, Buffer>();
      const createdMainClipIds: string[] = [];
      const createdVoiceClipIds: string[] = [];

      const targetAspect = p.aspectRatio ?? work.aspectRatio;
      if (targetAspect !== work.aspectRatio) {
        commands.push({ type: 'set_aspect_ratio', aspectRatio: targetAspect });
      }
      commands.push({ type: 'set_visual_theme', visualTheme: pack.visualTheme });
      if (p.pronunciationDict?.length) {
        commands.push({ type: 'set_pronunciation_dict', rules: p.pronunciationDict });
      }

      let mainTrack = trackPlan.tracks.find((t) => t.kind === 'main');
      if (!mainTrack) {
        mainTrack = { id: randomUUID(), kind: 'main', title: '主画', clips: [] };
        trackPlan.tracks.push(mainTrack);
        commands.push({
          type: 'add_track',
          track: { id: mainTrack.id, kind: 'main', title: mainTrack.title },
        });
      }
      const needsVoice = p.scenes.some((scene) => Boolean(scene.narration));
      let voiceTrack = needsVoice ? trackPlan.tracks.find((t) => t.kind === 'voice') : undefined;
      if (needsVoice && !voiceTrack) {
        voiceTrack = { id: randomUUID(), kind: 'voice', title: '旁白', clips: [] };
        trackPlan.tracks.push(voiceTrack);
        commands.push({
          type: 'add_track',
          track: { id: voiceTrack.id, kind: 'voice', title: voiceTrack.title },
        });
      }

      const mainEnd = occupied
        .filter((clip) => clip.trackId === mainTrack.id)
        .reduce((end, clip) => Math.max(end, clip.range.endTick), 0);
      const voiceEnd = voiceTrack
        ? occupied
            .filter((clip) => clip.trackId === voiceTrack.id)
            .reduce((end, clip) => Math.max(end, clip.range.endTick), 0)
        : 0;
      const baseStartTick = Math.max(mainEnd, voiceEnd);
      let cursor = baseStartTick;
      let prevMainClipId: string | undefined;
      let prevDurationTicks = 0;

      try {
        for (const scene of p.scenes) {
          let durationTicks: number;
          if (scene.durationSec !== undefined) {
            durationTicks = Math.round(scene.durationSec * TICKS_PER_SECOND);
          } else if (scene.narration) {
            const readableChars = scene.narration.replace(/\*\*|\s+/g, '').length;
            const estSec = Math.max(
              2.5,
              Math.min(14, (readableChars / pack.pacing.silentReadingCpm) * 60 + 0.6),
            );
            durationTicks = Math.round(estSec * TICKS_PER_SECOND);
          } else if (scene.visual.kind === 'template') {
            durationTicks = buildSceneTemplate(scene.visual.templateId).meta.durationTicks;
          } else {
            durationTicks = Math.round(pack.pacing.beatSeconds * TICKS_PER_SECOND);
          }

          const range: TickRange = { startTick: cursor, endTick: cursor + durationTicks };
          const mainClipId = randomUUID();
          let payload: ClipPayload;
          let takeLabel = scene.title;

          if (scene.visual.kind === 'template') {
            const { meta, code, defaultProps } = buildSceneTemplate(
              scene.visual.templateId,
              scene.visual.props,
            );
            const stagingPath = nextStagingPath(
              editor,
              `${meta.id}-${randomUUID().slice(0, 8)}.ts`,
            );
            const transpiled = transpileCustomSceneSource(code, stagingPath, meta.runtime);
            compileCustomSceneModule(transpiled, meta.runtime);
            const fullPath = workPath(editor.repo.directory, stagingPath);
            createFileAtomic(fullPath, code);
            writtenFullPaths.push(fullPath);
            stagingScenePaths.push(stagingPath);
            takeLabel = meta.label;
            payload = {
              kind: 'custom_scene',
              path: stagingPath,
              runtime: meta.runtime,
              templateId: meta.id,
              props: defaultProps,
            };
          } else {
            payload = scene.visual.scene;
          }

          commands.push({
            type: 'add_clip',
            trackId: mainTrack.id,
            clip: ClipSchema.parse({
              id: mainClipId,
              title: scene.title,
              activeTakeId: 'original',
              range,
              takes: [{ id: 'original', label: takeLabel, payload }],
            }),
          });
          createdMainClipIds.push(mainClipId);
          occupied.push({ clipId: mainClipId, trackId: mainTrack.id, range });

          if (scene.narration && voiceTrack) {
            const voiceClipId = randomUUID();
            commands.push({
              type: 'add_clip',
              trackId: voiceTrack.id,
              clip: ClipSchema.parse({
                id: voiceClipId,
                title: scene.title,
                activeTakeId: 'original',
                range,
                takes: [
                  {
                    id: 'original',
                    label: '初稿台词',
                    payload: {
                      kind: 'narration',
                      text: scene.narration,
                      words: [],
                      ...(scene.secondaryNarration
                        ? { secondaryText: scene.secondaryNarration }
                        : {}),
                    },
                  },
                ],
              }),
            });
            createdVoiceClipIds.push(voiceClipId);
            occupied.push({ clipId: voiceClipId, trackId: voiceTrack.id, range });
          }

          if (
            prevMainClipId &&
            pack.preferredTransition.type !== 'cut' &&
            pack.preferredTransition.durationTicks > 0
          ) {
            const maxSafeDur = Math.floor(Math.min(prevDurationTicks, durationTicks) / 3);
            const transitionDuration = Math.min(pack.preferredTransition.durationTicks, maxSafeDur);
            if (transitionDuration >= 6000) {
              commands.push({
                type: 'add_transition',
                transition: {
                  id: randomUUID(),
                  fromClipId: prevMainClipId,
                  toClipId: mainClipId,
                  kind: pack.preferredTransition.type,
                  durationTicks: transitionDuration,
                },
              });
            }
          }

          prevMainClipId = mainClipId;
          prevDurationTicks = durationTicks;
          cursor += durationTicks;
        }

        if (p.includeBgm && cursor > baseStartTick) {
          const bgm = synthesizeBgmPreset(pack.audioPackage.bgmPresetId);
          const bgmRange: TickRange = { startTick: baseStartTick, endTick: cursor };
          const bgmLabel =
            BGM_PRESET_CATALOG.find(({ id }) => id === pack.audioPackage.bgmPresetId)?.label ??
            '底乐';
          let audioTrack = availableAudioTrack(trackPlan, occupied, 'audio', bgmRange);
          if (!audioTrack) {
            audioTrack = { id: randomUUID(), kind: 'audio', title: bgmLabel, clips: [] };
            trackPlan.tracks.push(audioTrack);
            commands.push({
              type: 'add_track',
              track: { id: audioTrack.id, kind: 'audio', title: audioTrack.title },
            });
          }
          const draftAssetId = `audio-package-draft-${randomUUID()}-${bgm.sha256}`;
          audioDrafts.set(draftAssetId, bgm.wav);
          const bgmDuration = bgmRange.endTick - bgmRange.startTick;
          const fadeIn = Math.min(30_000, Math.floor(bgmDuration / 4));
          const fadeOut = Math.min(45_000, Math.floor(bgmDuration / 3));
          commands.push({
            type: 'add_clip',
            trackId: audioTrack.id,
            clip: ClipSchema.parse({
              id: randomUUID(),
              title: bgmLabel,
              activeTakeId: 'original',
              range: bgmRange,
              takes: [
                {
                  id: 'original',
                  label: bgmLabel,
                  payload: {
                    kind: 'media',
                    assetId: draftAssetId,
                    stream: 'audio',
                    playback: { mode: 'play', speed: 1, reverse: false, loop: true },
                  },
                },
              ],
              effects: [
                {
                  id: randomUUID(),
                  kind: 'gain',
                  range: { startTick: 0, endTick: bgmDuration },
                  gainDb: pack.audioPackage.bgmGainDb,
                  ...(fadeIn > 0 ? { fadeInTicks: fadeIn } : {}),
                  ...(fadeOut > 0 ? { fadeOutTicks: fadeOut } : {}),
                },
              ],
            }),
          });
          commands.push({
            type: 'set_audio_mix',
            audioMix: {
              duckingEnabled: pack.audioPackage.duckingEnabled,
              duckingGainDb: pack.audioPackage.duckingGainDb,
            },
          });
        }

        const card = editor.propose(
          EditProposalSchema.parse({ summary: p.summary, commands, stagingScenePaths }),
          {
            ...(audioDrafts.size ? { audioDrafts } : {}),
            supersedesCardId: p.supersedesCardId,
          },
        );
        return VideoToolSchemas.propose_storyboard_draft.output.parse({
          packId: p.packId,
          card,
          createdMainClipIds,
          createdVoiceClipIds,
          totalDurationTicks: cursor,
          stagingScenePaths,
        });
      } catch (error) {
        const owned = new Set(
          editor.repo.index.pendingCards().flatMap((card) => card.stagingScenePaths),
        );
        for (let i = 0; i < writtenFullPaths.length; i++) {
          const rel = stagingScenePaths[i];
          const full = writtenFullPaths[i];
          try {
            if (rel && full && !owned.has(rel) && existsSync(full)) unlinkSync(full);
          } catch {
            // 清理失败不掩盖原始错误。
          }
        }
        throw error;
      }
    }
    case 'import_media_asset':
    case 'generate_image_asset': {
      const isGenerate = name === 'generate_image_asset';
      const parsed = isGenerate
        ? VideoToolSchemas.generate_image_asset.input.parse(input)
        : VideoToolSchemas.import_media_asset.input.parse(input);

      // 拉取或生成前先验证用户指定的目标片段或轨道是否存在及定稿锁，避免浪费外部调用或污染资产表。
      if (parsed.clipId) {
        const targetTrack = work.tracks.find((t) => t.clips.some((c) => c.id === parsed.clipId));
        const targetClip = targetTrack?.clips.find((c) => c.id === parsed.clipId);
        if (!targetTrack || !targetClip) throw new Error('找不到目标片段：' + parsed.clipId);
        if (targetClip.locks.locked || targetClip.locks.elementIds.length > 0)
          throw new Error('目标片段已定稿，无法替换：' + parsed.clipId);
        if (isGenerate && (targetTrack.kind === 'audio' || targetTrack.kind === 'voice'))
          throw new Error('生成图片需要目标画面片段');
      }
      if (parsed.trackId) {
        const targetTrack = work.tracks.find((t) => t.id === parsed.trackId);
        if (!targetTrack) throw new Error('找不到目标轨道：' + parsed.trackId);
        if (isGenerate && (targetTrack.kind === 'audio' || targetTrack.kind === 'voice'))
          throw new Error('生成图片不能插入音频或人声轨');
      }

      const wantsPlacement = Boolean(
        parsed.clipId ||
        parsed.trackId ||
        parsed.startTick !== undefined ||
        parsed.durationTicks !== undefined ||
        parsed.clipTitle ||
        parsed.takeId ||
        parsed.takeLabel ||
        parsed.summary,
      );

      let media: PluginMedia;
      if (isGenerate) {
        if (!services.generatePluginImage)
          throw new Error('尚未接入图片生成服务，请在「设置 → 扩展插件」中启用并配置');
        const genInput = parsed as VideoToolInput<'generate_image_asset'>;
        media = await services.generatePluginImage(genInput.pluginId, genInput.prompt, request);
      } else {
        if (!services.fetchPluginMedia)
          throw new Error('尚未接入素材源拉取服务，请在「设置 → 扩展插件」中启用并配置');
        const impInput = parsed as VideoToolInput<'import_media_asset'>;
        media = await services.fetchPluginMedia(impInput.pluginId, impInput.itemId, request);
      }
      request.throwIfAborted();

      const currentWork = editor.repo.work;
      const ingested = await ingestGeneratedMedia(editor.repo.directory, currentWork, media);
      try {
        request.throwIfAborted();
        if (editor.repo.work !== currentWork) throw new Error('素材归档期间作品已修改，请重试');
        const withAsset = ingested.commands.length
          ? WorkDocumentSchema.parse(editor.domain.apply(currentWork, ingested.commands))
          : currentWork;

        let proposal: EditProposal | undefined;
        if (wantsPlacement) {
          const defaultTitle = isGenerate ? '生成图片' : '引入素材';
          const defaultSummary = parsed.clipId
            ? isGenerate
              ? '为片段添加生成图片候选'
              : '为片段添加素材候选'
            : isGenerate
              ? '将生成图片加入时间轴'
              : '将素材加入时间轴';
          const commands: ProposedCommand[] = [];
          if (parsed.clipId) {
            const targetTrack = withAsset.tracks.find((t) =>
              t.clips.some((c) => c.id === parsed.clipId),
            );
            if (!targetTrack) throw new Error('找不到目标片段：' + parsed.clipId);
            if (ingested.asset.kind === 'audio' && targetTrack.kind !== 'audio')
              throw new Error('音频素材只能替换音频轨上的片段');
            if (
              ingested.asset.kind !== 'audio' &&
              (targetTrack.kind === 'audio' || targetTrack.kind === 'voice')
            )
              throw new Error('画面素材需要目标画面片段');
            const takeId = parsed.takeId ?? randomUUID();
            const label = parsed.takeLabel ?? parsed.clipTitle ?? defaultTitle;
            const takeDraft = createMediaClip(ingested.asset, label, 0, randomUUID(), takeId)
              .takes[0];
            if (!takeDraft) throw new Error('无法构建素材候选');
            commands.push(
              { type: 'add_take', clipId: parsed.clipId, take: takeDraft },
              { type: 'switch_take', clipId: parsed.clipId, takeId },
            );
          } else {
            const defaultKind = mediaTrackKind(ingested.asset.kind);
            if (!defaultKind)
              throw new Error('当前素材类型暂不支持直接入轨：' + ingested.asset.kind);
            const targetTrack = parsed.trackId
              ? withAsset.tracks.find((t) => t.id === parsed.trackId)
              : withAsset.tracks.find((t) => t.kind === defaultKind);
            if (parsed.trackId && !targetTrack)
              throw new Error('找不到目标轨道：' + parsed.trackId);
            if (targetTrack) {
              if (ingested.asset.kind === 'audio' && targetTrack.kind !== 'audio')
                throw new Error('音频素材只能插入音频轨');
              if (
                ingested.asset.kind !== 'audio' &&
                (targetTrack.kind === 'audio' || targetTrack.kind === 'voice')
              )
                throw new Error('画面素材只能插入画面轨道');
            }
            const startTick =
              parsed.startTick ??
              (targetTrack
                ? editor.domain
                    .resolve(withAsset)
                    .clips.reduce(
                      (end, clip) =>
                        clip.trackId === targetTrack.id ? Math.max(end, clip.range.endTick) : end,
                      0,
                    )
                : 0);
            const title = parsed.clipTitle ?? defaultTitle;
            const takeId = parsed.takeId ?? randomUUID();
            const rawClip = createMediaClip(ingested.asset, title, startTick, randomUUID(), takeId);
            const clip =
              parsed.durationTicks !== undefined || parsed.takeLabel
                ? ClipSchema.parse({
                    ...rawClip,
                    range:
                      parsed.durationTicks !== undefined
                        ? { startTick, endTick: startTick + parsed.durationTicks }
                        : rawClip.range,
                    takes: rawClip.takes.map((item, idx) =>
                      idx === 0 && parsed.takeLabel ? { ...item, label: parsed.takeLabel } : item,
                    ),
                  })
                : rawClip;
            if (targetTrack) {
              commands.push({ type: 'add_clip', trackId: targetTrack.id, clip });
            } else {
              const newTrackId = randomUUID();
              commands.push(
                {
                  type: 'add_track',
                  track: {
                    id: newTrackId,
                    kind: defaultKind,
                    title: defaultKind === 'audio' ? '素材音频' : '素材画面',
                  },
                },
                { type: 'add_clip', trackId: newTrackId, clip },
              );
            }
          }
          proposal = EditProposalSchema.parse({
            summary: parsed.summary ?? defaultSummary,
            commands,
          });
          // 先在内存投影验证提案合法性，失败时不污染资产表并回收归档文件。
          editor.domain.propose(withAsset, proposal);
        }

        if (ingested.commands.length) editor.command(ingested.commands);
        services.onMediaIngested?.(ingested.asset);
        const card = proposal ? editor.propose(proposal) : undefined;
        const deduplicated = ingested.commands.length === 0;
        const archivedPath = ingested.asset.location.path;

        if (isGenerate) {
          const fallbackMime = /\.jpe?g$/i.test(media.filename) ? 'image/jpeg' : 'image/png';
          const thumbnail = services.encodeThumbnail
            ? await services.encodeThumbnail(media.bytes, media.filename)
            : await encodeInspectionImage(media.bytes, 640, fallbackMime);
          return VideoToolSchemas.generate_image_asset.output.parse({
            assetId: ingested.asset.id,
            path: archivedPath,
            deduplicated,
            thumbnail,
            ...(card ? { card } : {}),
          });
        }
        return VideoToolSchemas.import_media_asset.output.parse({
          assetId: ingested.asset.id,
          kind: ingested.asset.kind,
          path: archivedPath,
          ...(ingested.asset.durationTicks !== undefined
            ? { durationTicks: ingested.asset.durationTicks }
            : {}),
          deduplicated,
          ...(card ? { card } : {}),
        });
      } catch (error) {
        if (
          !editor.repo.work.assets.some(
            (asset) => asset.location.path === ingested.asset.location.path,
          )
        ) {
          ingested.discard?.();
        }
        throw error;
      }
    }
    case 'propose_narration': {
      const p = VideoToolSchemas[name].input.parse(input);
      return take(p, p.narration);
    }
    case 'batch_synthesize_narration':
    case 'synthesize_narration': {
      const p = VideoToolSchemas[name].input.parse(input);
      const isSingle = 'clipId' in p;
      const sentenceTimeoutMs =
        services.narrationSentenceTimeoutMs ?? BATCH_NARRATION_SENTENCE_TIMEOUT_MS;
      // 队列无进展看门狗略宽于单句超时，确保单句卡死时由单句超时先触发并保留已完成句子的修改卡。
      const stallTimeoutMs = sentenceTimeoutMs + 15_000;
      const job = queue.enqueue(
        {
          kind: 'generate',
          title: isSingle ? `合成旁白配音 ${p.clipId}` : '批量合成旁白配音',
        },
        async (signal, progress, heartbeat) => {
          if (editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
          if (p.profileId !== undefined && !services.narrationOptions)
            throw new Error('找不到指定的语音配置档');
          const { options, synthesizer } = services.narrationOptions?.(p, signal) ?? {
            options: { voice: p.voice ?? services.defaultVoiceKey?.(), signal },
            synthesizer: services.speechSynthesizer?.(signal),
          };
          const synthOptions = {
            ...options,
            signal: options.signal ? AbortSignal.any([options.signal, signal]) : signal,
            sentenceTimeoutMs: options.sentenceTimeoutMs ?? sentenceTimeoutMs,
            summary: p.summary,
            ...(p.speed !== undefined && { speed: p.speed }),
            ...(p.retimeStrategy && { retimeStrategy: p.retimeStrategy }),
            ...(p.supersedesCardId !== undefined && { supersedesCardId: p.supersedesCardId }),
          };
          return isSingle
            ? VideoToolSchemas.synthesize_narration.output.parse(
                await synthesizeNarrationDraft(
                  editor,
                  p.clipId,
                  {
                    ...synthOptions,
                    text: p.text,
                    takeLabel: p.takeLabel,
                    onSentenceComplete: heartbeat,
                  },
                  synthesizer,
                ),
              )
            : VideoToolSchemas.batch_synthesize_narration.output.parse(
                await batchSynthesizeNarrationDraft(
                  editor,
                  {
                    ...synthOptions,
                    clipIds: p.clipIds,
                    syncVisualTrack: p.syncVisualTrack,
                    onProgress: progress,
                    onHeartbeat: heartbeat,
                  },
                  synthesizer,
                ),
              );
        },
        undefined,
        {
          timeout: { kind: 'stall', ms: stallTimeoutMs },
          timeoutMessage: (policy) => {
            const duration =
              policy.ms >= 1000
                ? `${Math.max(1, Math.round(policy.ms / 1000))} 秒`
                : `${policy.ms} 毫秒`;
            return isSingle ? `语音合成 ${duration}无进展` : `批量配音 ${duration}无进展`;
          },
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
      const cueCount = collectSubtitleCues(work, { bilingual }).length;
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
        (signal, progress, heartbeat) =>
          runExport(work, preset, target, signal, progress, editor.repo.directory, { heartbeat }),
        (path) => path,
        { timeout: { kind: 'stall', ms: EXPORT_STALL_TIMEOUT_MS } },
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
