import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import {
  EditProposalSchema,
  type AssetRecord,
  type ClipPayload,
  type EditProposal,
  type ExportPreset,
  type MediaPluginPublicSummary,
  type ProposedCommand,
  type SpeechProfileSummary,
  type VideoToolInput,
  type VideoToolOutput,
  type WorkDocument,
} from '@linetest/contracts';
import type { PluginMedia, SpeechPlugin } from '@linetest/plugin-sdk';
import { workPath } from '../acp-policy.js';
import type { DirectorSkillsLoader } from '../skills-loader.js';
import { safeExportTitle } from '../export-path.js';
import type { OverlayExport } from '../overlay-export.js';
import type { JobQueue } from '../job-queue.js';
import type { FrameInspectorPort } from '../ports.js';
import type { GenerateNarrationOptions, TtsSynthesizer } from '../tts-service.js';
import type { AnalysisSourceHost } from '../asset-analysis-source.js';
import type { AssetAnalysisService } from '../asset-analysis-service.js';
import type { ProposalBase } from '../card-plans.js';
import type { PreviewAudioResolver, WorkEditor } from '../work-editor.js';
import type { AuthorizedFolderRecord, ScannedAuthorizedFolder } from '../authorized-folders.js';
import { isDraftNarrationAsset, type VideoVoice } from '../work-index-db.js';

/** 导演抽帧检查器额外接受待审卡暂存源码，使智能体可在接受前检查投影画面。 */
export type DirectorFrameInspector = FrameInspectorPort & {
  inspect(
    ...args: [
      ...Parameters<FrameInspectorPort['inspect']>,
      stagedSources?: ReadonlyMap<string, string>,
      analysis?: Pick<AssetAnalysisService, 'understanding'>,
    ]
  ): ReturnType<FrameInspectorPort['inspect']>;
};

/** 视频工具按调用读取宿主当前的指南、配音、素材插件和导出服务。 */
export interface VideoToolServices {
  /** 导演只能提交请求，具体动作由创作者经工作台确认。 */
  requestFromUser?: (
    input: VideoToolInput<'request_from_user'>,
  ) => VideoToolOutput<'request_from_user'>;
  analysis?: AssetAnalysisService;
  /** 导演没有逐素材云端发送权限，音频只交给已配置的本地识别服务。 */
  alignLocalVoice?: SpeechPlugin['align'];
  mediaSession?: AnalysisSourceHost['mediaSession'];
  ffmpegPath?: string | undefined;
  skills?: Pick<DirectorSkillsLoader, 'readSkill'>;
  speechEngine?: () => { provider: string; label: string; configured: boolean };
  speechProfiles?: () => { profiles: SpeechProfileSummary[]; activeProfileId: string | null };
  mediaPlugins?: () => {
    mediaSources: MediaPluginPublicSummary[];
    generativePlugins: MediaPluginPublicSummary[];
  };
  authorizedFolders?: () => ScannedAuthorizedFolder[];
  resolveAuthorizedFile?: (
    folderId: string,
    relativePath: string,
  ) => { folder: AuthorizedFolderRecord; absolutePath: string; relativePath: string };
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
      /** 导演未指定文件名时，在成片刷盘后独占发布并返回实际路径。 */
      exclusive?: boolean;
      overlay?: OverlayExport;
      cutId?: string;
      clipWindow?: { startFrame: number; endFrame: number; includeAudio?: boolean };
      resolvePreviewAudio?: PreviewAudioResolver;
      stagedSources?: ReadonlyMap<string, string>;
      heartbeat?: () => void;
    },
  ) => Promise<string>;
}

interface PlacementAudio {
  audioDrafts: ReadonlyMap<string, Buffer>;
  videoVoices?: VideoVoice[];
}

/** 制卡规划使用本次投影，异步步骤始终对照 base.accepted 检查正式作品是否变化。 */
export interface ToolContext {
  readonly editor: WorkEditor;
  readonly queue: JobQueue;
  readonly inspector: DirectorFrameInspector;
  readonly request: AbortSignal;
  readonly services: VideoToolServices;
  readonly work: WorkDocument;
  readonly base: ProposalBase;
  /** 提交已校验的提案；待审配音素材只能由专用配音卡带入。 */
  proposeEdit(
    proposal: EditProposal,
    supersedesCardId?: string,
    audio?: PlacementAudio,
  ): ReturnType<typeof proposeCard>;
  /** 由摘要与命令组装提案并提交。 */
  propose(
    summary: string,
    commands: unknown[],
    stagingScenePaths?: string[],
    supersedesCardId?: string,
  ): ReturnType<typeof proposeCard>;
  /** 挂载新候选并切换为采用态，旧候选保留在片段中供对比回退。 */
  take(
    p: {
      summary: string;
      clipId: string;
      takeId: string;
      label: string;
      supersedesCardId?: string | undefined;
    },
    payload: ClipPayload,
  ): ReturnType<typeof proposeCard>;
}

/** 同卡切换采用态，保证试看与接受看到同一候选；其他关联命令由具体提案追加。 */
export function takeCommands(
  clipId: string,
  id: string,
  label: string,
  payload: ClipPayload,
): ProposedCommand[] {
  return [
    { type: 'add_take', clipId, take: { id, label, payload } },
    { type: 'switch_take', clipId, takeId: id },
  ];
}

function proposeCard(
  editor: WorkEditor,
  base: ProposalBase,
  proposal: EditProposal,
  supersedesCardId?: string,
  audio?: PlacementAudio,
) {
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
        !base.accepted.assets.some(({ id }) => id === payload.assetId)
      )
        throw new Error('请先审阅并接受该录音的配音修改卡');
    }
  }
  return { card: editor.propose(proposal, { base, supersedesCardId, ...audio }) };
}

/** 为一次工具调用固定作品引用并绑定提案辅助函数。 */
export function createToolContext(
  editor: WorkEditor,
  queue: JobQueue,
  inspector: DirectorFrameInspector,
  request: AbortSignal,
  services: VideoToolServices,
  base: ProposalBase,
): ToolContext {
  const proposeEdit: ToolContext['proposeEdit'] = (proposal, supersedesCardId, audio) => {
    request.throwIfAborted();
    return proposeCard(editor, base, proposal, supersedesCardId, audio);
  };
  const propose = (
    summary: string,
    commands: unknown[],
    stagingScenePaths: string[] = [],
    supersedesCardId?: string,
  ) =>
    proposeEdit(
      EditProposalSchema.parse({ summary, commands, stagingScenePaths }),
      supersedesCardId,
    );
  return {
    editor,
    queue,
    inspector,
    request,
    services,
    base,
    work: base.work,
    proposeEdit,
    propose,
    take: (p, payload) =>
      propose(
        p.summary,
        takeCommands(p.clipId, p.takeId, p.label, payload),
        [],
        p.supersedesCardId,
      ),
  };
}

/** 等待工具入队的任务结果；工具请求中止（如 ACP 断线）时经队列取消入口撤出或停止任务。 */
export async function awaitToolJob<T>(
  { queue, request }: Pick<ToolContext, 'queue' | 'request'>,
  job: { id: string; result: Promise<T> },
): Promise<T> {
  const cancel = () => queue.cancel(job.id);
  request.addEventListener('abort', cancel, { once: true });
  try {
    if (request.aborted) cancel();
    return await job.result;
  } finally {
    request.removeEventListener('abort', cancel);
  }
}

/** 对外只按登记类型投影位置；跨平台打开作品时也同时识别两种分隔符。 */
export function directorAssetPath({ location }: AssetRecord) {
  return location.kind === 'external'
    ? { path: location.path.split(/[\\/]/).at(-1) || '未命名素材', external: true as const }
    : { path: location.path };
}

/** 限制智能体请求的导出路径必须落在当前作品 `exports/` 目录内，防止越界写入。 */
export function confinedExportPath(
  directory: string,
  requested: string | undefined,
  fallbackBase: string,
  ext: string,
  cutTitle?: string,
): string {
  mkdirSync(workPath(directory, 'exports'), { recursive: true });
  // 分开限长，避免长作品名挤掉精华版后缀，覆盖同名完整版。四字节字符也留足扩展名空间。
  const suffix = cutTitle ? '-' + [...safeExportTitle(cutTitle)].slice(0, 20).join('') : '';
  const rawName = requested
    ? basename(requested.trim())
    : `${safeExportTitle(fallbackBase)}${suffix}.${ext}`;
  const normalized = extname(rawName).toLowerCase() === `.${ext}` ? rawName : `${rawName}.${ext}`;
  const cleanName = normalized.replace(/[\\/:*?"<>|]+/g, '-').trim();
  if (!cleanName || cleanName === `.${ext}`) throw new Error('导出文件名无效');
  return workPath(directory, `exports/${cleanName}`);
}

/** 在 `scenes/.staging/` 中分配一个不与现有暂存文件冲突的安全相对路径。 */
export function nextStagingPath(editor: WorkEditor, fileName: string): string {
  const { directory, index } = editor.repo;
  const owned = new Set(index.pendingCards().flatMap((card) => card.stagingScenePaths));
  const staging = workPath(directory, 'scenes/.staging');
  let path = `scenes/.staging/${fileName}`;
  const ext = extname(fileName);
  const stem = fileName.slice(0, fileName.length - ext.length);
  // 返修常沿用原文件名。接受时暂存名会直接转为正式名，须提前避开已有候选。
  while (
    owned.has(path) ||
    lstatSync(join(staging, basename(path)), { throwIfNoEntry: false }) ||
    lstatSync(join(directory, 'scenes', basename(path)), { throwIfNoEntry: false })
  ) {
    path = `scenes/.staging/${stem}-${randomUUID().slice(0, 6)}${ext}`;
  }
  return path;
}

/**
 * 制卡失败后回收本次写入的暂存源码。仍被某张待审卡持有的路径保留（自动接受失败时卡已保存，可继续审阅）。
 * `relativePaths[i]` 与 `fullPaths[i]` 一一对应；清理失败不掩盖原始错误。
 */
export function discardUnownedStagingFiles(
  editor: WorkEditor,
  relativePaths: readonly string[],
  fullPaths: readonly string[],
) {
  const owned = new Set(editor.repo.index.pendingCards().flatMap((card) => card.stagingScenePaths));
  for (let i = 0; i < fullPaths.length; i++) {
    const rel = relativePaths[i];
    const full = fullPaths[i];
    try {
      if (rel && full && !owned.has(rel) && existsSync(full)) unlinkSync(full);
    } catch {
      // 清理失败时不掩盖原始错误。
    }
  }
}
