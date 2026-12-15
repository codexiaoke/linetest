import {
  EditProposalSchema,
  VoiceInputSchema,
  WorkDocumentSchema,
  type AppConfig,
  type DesktopRequest,
  type WorkDocument,
} from '@linetest/contracts';
import type { SpeechPlugin } from '@linetest/plugin-sdk';
import { ingestGeneratedMedia } from '../domains/media/index.js';
import { OPENAI_SPEECH_PLUGIN_ID } from '../domains/plugins/index.js';
import {
  alignVoiceClipWithAsr,
  prepareVoiceInput,
  transcriptToNarrationWords,
} from '../domains/speech/index.js';
import { saveRecordedVoiceClip } from '../domains/work/index.js';
import type { OpenWork, WorkbenchHostContext } from './types.js';

/** 延迟处理后必须仍指向原作品，任务取消、关闭或磁盘异常都禁止落盘。 */
export function assertWorkStillOpen(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  signal: AbortSignal,
): void {
  signal.throwIfAborted();
  if (ctx.closed || ctx.current !== current) throw new Error('原作品已关闭');
  if (current.editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
}

/** 构造词级语音对齐回调；导演侧调用仅允许使用已配置的本地识别服务。 */
export function createVoiceAligner(
  ctx: WorkbenchHostContext,
  work: WorkDocument,
  source: 'user' | 'director',
): SpeechPlugin['align'] {
  return async (audio, signal) => {
    // 读取录音期间可能切换驱动，必须在实际转写前检查，不能把导演请求当作用户同意。
    if (source === 'director') {
      const config = ctx.speechRecognition.summary();
      if (!config.configured) throw new Error('请先配置语音识别服务');
      if (config.driver !== 'mcp') throw new Error('这段口播需要发到云端识别，需先请用户确认');
    }
    const transcript = await ctx.speechRecognition.transcribe(
      { kind: 'bytes', filename: audio.filename, bytes: audio.bytes },
      { pronunciationDict: work.pronunciationDict },
      signal,
    );
    return transcriptToNarrationWords(transcript);
  };
}

function buildRoughCutProposal(
  alignment: Awaited<ReturnType<typeof alignVoiceClipWithAsr>>,
  assetId: string,
) {
  const aligned = alignment.commands.find((command) => command.type === 'add_take');
  const alignedWordEnd =
    aligned?.take.payload.kind === 'narration'
      ? (aligned.take.payload.words.at(-1)?.endTick ?? 0)
      : 0;
  // 原规划仅检查旧候选；当前新增的完整对齐版本也要保留全部词锚。
  const commands = (alignment.roughCutCommands ?? [])
    .filter(
      (command) =>
        command.type !== 'trim_clip' ||
        command.range.endTick - command.range.startTick >= alignedWordEnd,
    )
    .map((command) =>
      command.type === 'add_take' && command.take.payload.kind === 'narration'
        ? {
            ...command,
            take: {
              ...command.take,
              payload: { ...command.take.payload, assetId },
            },
          }
        : command,
    );
  return EditProposalSchema.parse({ summary: '去除口播长静音', commands });
}

/** 对口播片段发起 ASR 词级对齐与长静音粗剪提案，双版本均以待审修改卡落地。 */
export async function alignVoiceClip(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  clipId: string,
): Promise<void> {
  const { editor, media } = current;
  const { repo } = editor;
  const before = repo.work;
  const signal = AbortSignal.any([media.signal, ctx.shutdown.signal]);
  const alignment = await alignVoiceClipWithAsr({
    work: before,
    directory: repo.directory,
    clipId,
    aligner: createVoiceAligner(ctx, before, 'user'),
    signal,
    detectSilences: true,
  });
  await ctx.sequence(async () => {
    const check = () => {
      assertWorkStillOpen(ctx, current, signal);
      if (before !== repo.work) throw new Error('识别期间作品已修改，请重新发起口播对齐');
    };
    check();
    const transcript = EditProposalSchema.parse({
      summary: '对齐口播转写',
      commands: alignment.commands,
    });
    if (!alignment.roughCutMedia || !alignment.roughCutCommands) {
      editor.propose(transcript, { requireReview: true });
      if (alignment.roughCutWarning) {
        editor.log.add('system', { kind: 'text', text: alignment.roughCutWarning });
      }
      return;
    }
    const rough = alignment.roughCutMedia;
    const ingested = await ingestGeneratedMedia(repo.directory, before, rough.media, {
      origin: rough.asset,
    });
    try {
      check();
      // 入库去重可能复用另一个素材 ID，修改卡必须引用实际登记项。
      const proposal = buildRoughCutProposal(alignment, ingested.asset.id);
      editor.domain.propose(
        WorkDocumentSchema.parse(editor.domain.apply(before, ingested.commands)),
        proposal,
      );
      // 只登记供预览使用的派生录音，两种版本的时间轴改动都留在待审卡。
      editor.command(ingested.commands);
      editor.propose(transcript, { requireReview: true });
      editor.propose(proposal, { requireReview: true });
    } catch (error) {
      if (!repo.work.assets.some((asset) => asset.location.path === ingested.asset.location.path)) {
        ingested.discard?.();
      }
      throw error;
    }
  });
}

/** 保存自录口播片段，若开启自动对齐且已配置识别服务则顺延发起词级对齐。 */
export async function saveRecordedVoice(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  req: Extract<DesktopRequest, { type: 'save_recorded_voice' }>,
): Promise<void> {
  const { editor } = current;
  const { clipId } = saveRecordedVoiceClip(editor, req);
  // 仅在当前语音识别后端（本地 MCP 或云端 OpenAI 兼容插件）已配置时自动发起词级对齐。
  if (!req.autoAlign || !ctx.speechRecognition.summary().configured) return;
  try {
    await alignVoiceClip(ctx, current, clipId);
  } catch {
    // 录音已经提交，转写失败可以从现有旁白再次发起。
    if (ctx.current === current && !ctx.closed) {
      editor.log.add('system', {
        kind: 'text',
        text: '录音已保存，自动语音对齐失败。可选择该片段后重试。',
      });
    }
  }
}

/** 语音指令不入库。核对端点、原子保存授权与发起请求之间不挂起，避免换服务后错发。 */
export async function recognizeVoiceInput(
  ctx: WorkbenchHostContext,
  raw: unknown,
): Promise<string> {
  const input = VoiceInputSchema.parse(raw);
  const current = ctx.current;
  if (!current || ctx.closed || current.editor.repo.work.metadata.id !== input.workId) {
    throw new Error('作品已切换，请重新录音');
  }
  if (current.editor.log.state.activeConversationId !== input.conversationId) {
    throw new Error('对话已切换，请重新录音');
  }
  if (ctx.voiceInput) throw new Error('正在识别上一段语音');
  const audio = prepareVoiceInput(input, ctx.speechRecognition);
  if (input.cloud?.consent === 'always') {
    ctx.writeConfig({ ...ctx.preferences, voiceCloudConsent: input.cloud.endpointId });
    ctx.broadcast();
  }
  const cancel = new AbortController();
  const signal = AbortSignal.any([
    cancel.signal,
    current.media.signal,
    AbortSignal.timeout(300_000),
  ]);
  const pending = ctx.speechRecognition.transcribe(
    { kind: 'voice', configDir: ctx.config.configDir, ...audio },
    {},
    signal,
  );
  ctx.voiceInput = { requestId: input.requestId, cancel, pending };
  try {
    const result = await pending;
    signal.throwIfAborted();
    if (
      current !== ctx.current ||
      current.editor.log.state.activeConversationId !== input.conversationId
    ) {
      throw new Error('对话已切换，请重新录音');
    }
    const text = result.segments
      .map((segment) => segment.text)
      .join(' ')
      .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, '')
      .trim();
    if (!text) throw new Error('没有识别到语音');
    return text;
  } finally {
    ctx.voiceInput = undefined;
  }
}

/** 两个入口共用同一次原子写入。落盘成功后再更新服务，换地址或停用时一并撤销语音授权。 */
export function saveSpeechRecognitionConfig(
  ctx: WorkbenchHostContext,
  speechRecognition: AppConfig['speechRecognition'],
  cloud?: { enabled: boolean; settings: Record<string, string> },
): void {
  const previous = ctx.preferences;
  const next = { ...previous, speechRecognition };
  if (cloud) {
    const id = OPENAI_SPEECH_PLUGIN_ID;
    next.plugins = ctx.pluginHost.mergeSettings(id, cloud.enabled, cloud.settings);
    if (
      !cloud.enabled ||
      previous.plugins[id]?.settings.baseUrl !== next.plugins[id]?.settings.baseUrl
    ) {
      delete next.voiceCloudConsent;
    }
  }
  ctx.writeConfig(next);
  if (cloud) ctx.pluginHost.reload(next.plugins);
  if (
    (cloud && speechRecognition.driver === 'openai_plugin') ||
    JSON.stringify(previous.speechRecognition) !== JSON.stringify(speechRecognition)
  ) {
    ctx.speechRecognition.onConfigChanged();
    ctx.current?.analysis.configChanged();
  }
  ctx.broadcast();
}

/** 更换语音配置后立即同步未决方案的配音基线，恢复配置也能解除过期提示。 */
export function refreshSpeechPlans(ctx: WorkbenchHostContext): void {
  const editor = ctx.current?.editor;
  if (editor && !editor.repo.requiresReopen) editor.refreshPlans();
  ctx.broadcast();
}
