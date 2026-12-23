import { randomUUID } from 'node:crypto';
import {
  ClipSchema,
  EditProposalSchema,
  type VideoToolInput,
  type WorkCommand,
} from '@linetest/contracts';
import { resolveTrackAppendTick, secToTicks, ticksToSec } from '@linetest/core';
import {
  alignVoiceClipWithAsr,
  batchSynthesizeNarrationDraft,
  synthesizeNarrationDraft,
} from '../../../domains/speech/index.js';
import { sessionCards, type ProposalBase } from '../../../domains/work/index.js';
import type { WorkEditorProposalPort } from '../../../infra/editor-ports.js';
import { BATCH_NARRATION_SENTENCE_TIMEOUT_MS } from '../../../infra/job-queue.js';
import { awaitToolJob, takeCommands, type ToolContext } from '../tool-context.js';
import { assertProductionAllowed } from '../production-gate.js';
import { EditDraft } from './edit-draft.js';

type Input = VideoToolInput<'speak_narration'>;
type Item = NonNullable<Input['items']>[number];

async function align(ctx: ToolContext, input: Input) {
  const { editor, services, request, work } = ctx;
  if (!services.alignLocalVoice) throw new Error('请先配置语音识别服务');
  const clipIds = [
    ...new Set([...(input.clipIds ?? []), ...(input.items ?? []).map((i) => i.clipId)]),
  ];
  if (!clipIds.length || clipIds.includes(undefined)) throw new Error('对齐录音请指定已有旁白片段');
  const commands: WorkCommand[] = [];
  const pauses: string[] = [];
  for (const clipId of clipIds) {
    if (!clipId) throw new Error('缺少旁白片段');
    ctx.base.assertCanGenerate();
    const result = await alignVoiceClipWithAsr({
      work,
      directory: editor.repo.directory,
      clipId,
      aligner: services.alignLocalVoice,
      signal: request,
      detectSilences: input.detectSilences === true,
      narrationWordsOnly: true,
    });
    request.throwIfAborted();
    if (editor.repo.work !== ctx.base.accepted)
      throw new Error('识别期间作品已修改，请重新发起口播对齐');
    commands.push(...result.commands);
    for (const { startTick, endTick } of result.silences)
      pauses.push(ticksToSec(startTick).toFixed(2) + '–' + ticksToSec(endTick).toFixed(2) + ' 秒');
  }
  const summary =
    (input.summary ?? '对齐口播词时间') +
    (pauses.length ? '，片段内长停顿：' + pauses.join('、') + '（未裁剪）' : '');
  const card = editor.propose(EditProposalSchema.parse({ summary, commands }), {
    requireReview: true,
    base: ctx.base,
    supersedesCardId: input.supersedesCardId,
  });
  return { card, clipIds };
}

function writeItem(draft: EditDraft, item: Item, synthesize: boolean): string {
  const { clipId, text, secondaryText, title } = item;
  const payload = { kind: 'narration' as const, text, secondaryText, words: [] };
  if (clipId) {
    const { track, clip } = draft.target(clipId);
    if (
      track.kind !== 'voice' ||
      clip.takes.find((t) => t.id === clip.activeTakeId)?.payload.kind !== 'narration'
    )
      throw new Error('请选择人声轨上的旁白片段');
    draft.adjust(
      clipId,
      item,
      item.durationSec === undefined ? undefined : secToTicks(item.durationSec),
    );
    if (!synthesize) draft.add(...takeCommands(clipId, randomUUID(), title ?? '修改文稿', payload));
    return clipId;
  }
  const duration = secToTicks(
    item.durationSec ??
      Math.max(
        1,
        (Array.from(text.replace(/\s/gu, '')).length * 60) / (draft.work.silentReadingCpm ?? 240),
      ),
  );
  const startTick =
    item.atSec === undefined
      ? Math.max(
          0,
          ...draft.work.tracks
            .filter((t) => t.kind === 'voice')
            .map((t) => resolveTrackAppendTick(draft.work, t.id)),
        )
      : secToTicks(item.atSec);
  const range = { startTick, endTick: startTick + duration };
  const trackId = draft.allocate('voice', range);
  const id = randomUUID();
  const clip = ClipSchema.parse({
    id,
    title: title ?? Array.from(text).slice(0, 24).join(''),
    range,
    activeTakeId: 'script',
    takes: [{ id: 'script', label: '文稿', payload }],
  });
  draft.add({ type: 'add_clip', trackId, clip });
  return id;
}

function prepare(ctx: ToolContext, input: Input, synthesize: boolean) {
  const draft = new EditDraft(ctx.work);
  const items = new Map<string, Item>();
  for (const item of input.items ?? []) {
    if (item.clipId && items.has(item.clipId)) throw new Error('同一批旁白请勿重复修改同一片段');
    items.set(writeItem(draft, item, synthesize), item);
  }
  const clipIds = [...new Set([...items.keys(), ...(input.clipIds ?? [])])];
  return { draft, items, clipIds };
}

type Script = ReturnType<typeof prepare>;

/** 合成服务在文稿投影上排时，只在最终提交时合并文稿与音频。基线必须来自真实原作，新增片段没有旧稿可核验。 */
function narrationEditor(
  ctx: ToolContext,
  { draft, items }: Script,
): WorkEditorProposalPort<ProposalBase> {
  const { editor } = ctx;
  return {
    repo: editor.repo,
    domain: editor.domain,
    view: () => editor.view(),
    command: (...args) => editor.command(...args),
    proposalBase: (options) => editor.proposalBase(options),
    resolveOpenCard: (...args) => editor.resolveOpenCard(...args),
    propose(proposal, options) {
      const commands = proposal.commands;
      for (const command of commands) {
        if (command.type !== 'add_take' || command.take.payload.kind !== 'narration') continue;
        const item = items.get(command.clipId);
        if (item?.secondaryText !== undefined)
          command.take.payload.secondaryText = item.secondaryText;
        if (item?.title) command.take.label = item.title;
      }
      const narrationClipIds =
        options?.narrationClipIds?.filter((id) => !items.has(id) || items.get(id)?.clipId) ?? [];
      return editor.propose(
        EditProposalSchema.parse({ ...proposal, commands: [...draft.commands, ...commands] }),
        { ...options, base: ctx.base, narrationClipIds },
      );
    },
  };
}

function voiceSettings(input: Input, { clipIds, items }: Script) {
  const voices = new Set(clipIds.map((id) => items.get(id)?.voice ?? input.voice));
  const pitches = new Set(clipIds.map((id) => items.get(id)?.pitch ?? input.pitch));
  if (voices.size > 1 || pitches.size > 1)
    throw new Error('同一批旁白请使用相同音色和音调，请按音色或音调分批调用 speak_narration');
  return { ...input, voice: [...voices][0] ?? input.voice, pitch: [...pitches][0] ?? input.pitch };
}

function overrides(p: Input) {
  return {
    ...(p.speed !== undefined && { speed: p.speed }),
    ...(p.emotion && { emotion: p.emotion }),
    ...(p.pitch !== undefined && { pitch: p.pitch }),
    ...(p.retimeStrategy && { retimeStrategy: p.retimeStrategy }),
  };
}

function config(ctx: ToolContext, input: Input, script: Script, signal: AbortSignal) {
  const { services, editor } = ctx;
  const p = voiceSettings(input, script);
  if (p.profileId && !services.narrationOptions) throw new Error('找不到指定的语音配置档');
  const { options, synthesizer } = services.narrationOptions?.(p, signal) ?? {
    options: { voice: p.voice ?? services.defaultVoiceKey?.(), signal },
    synthesizer: services.speechSynthesizer?.(signal),
  };
  const review = {
    cards: () => sessionCards(editor.log.state.messages),
    preview: (id: string) => editor.previewCard(id).work,
    generation: (id: string) => editor.repo.index.cardConditions(id)?.narration?.generation,
  };
  const changed =
    script.draft.commands.length ||
    [...script.items.values()].some((i) => i.secondaryText !== undefined || i.title);
  return {
    synthesizer,
    options: {
      ...options,
      base: { ...ctx.base, work: script.draft.work },
      ...(!changed && { review }),
      profileId: p.profileId,
      signal: options.signal ? AbortSignal.any([options.signal, signal]) : signal,
      sentenceTimeoutMs:
        options.sentenceTimeoutMs ??
        services.narrationSentenceTimeoutMs ??
        BATCH_NARRATION_SENTENCE_TIMEOUT_MS,
      summary: p.summary,
      supersedesCardId: p.supersedesCardId,
      ...overrides(p),
    },
  };
}

async function synthesize(
  ctx: ToolContext,
  input: Input,
  script: Script,
  callbacks: { signal: AbortSignal; progress: (n: number) => void; heartbeat: () => void },
) {
  const { clipIds, items } = script;
  const { signal, progress, heartbeat } = callbacks;
  if (ctx.editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
  const { options, synthesizer } = config(ctx, input, script, signal);
  const editor = narrationEditor(ctx, script);
  const single =
    clipIds.length === 1 && input.syncVisualTrack === undefined ? clipIds[0] : undefined;
  if (single) {
    const item = items.get(single);
    const result = await synthesizeNarrationDraft(
      editor,
      single,
      {
        ...options,
        text: item?.text,
        onSentenceComplete: heartbeat,
        ...(item?.speed !== undefined && { speed: item.speed }),
        ...(item?.emotion && { emotion: item.emotion }),
      },
      synthesizer,
    );
    return {
      card: result.card,
      clipIds,
      ...(result.audioAssetId && {
        synthesizedClipIds: clipIds,
        durationSecByClip: { [single]: ticksToSec(result.durationTicks) },
      }),
      ...(result.message && { message: result.message }),
    };
  }
  const entries = [...items];
  const result = await batchSynthesizeNarrationDraft(
    editor,
    {
      ...options,
      clipIds: clipIds.length ? clipIds : undefined,
      textsByClip: entries.length
        ? Object.fromEntries(entries.map(([id, i]) => [id, i.text]))
        : undefined,
      speedsByClip: Object.fromEntries(
        entries.flatMap(([id, i]) => (i.speed === undefined ? [] : [[id, i.speed]])),
      ),
      emotionsByClip: Object.fromEntries(
        entries.flatMap(([id, i]) => (i.emotion ? [[id, i.emotion]] : [])),
      ),
      ...(input.syncVisualTrack !== undefined && { syncVisualTrack: input.syncVisualTrack }),
      onProgress: progress,
      onHeartbeat: heartbeat,
    },
    synthesizer,
  );
  return batchOutput(result, clipIds);
}

function batchOutput(
  result: Awaited<ReturnType<typeof batchSynthesizeNarrationDraft>>,
  clipIds: string[],
) {
  const { card, synthesizedClipIds, visualSynced, clampedMainClips, failedClips, message } = result;
  return {
    card,
    clipIds: clipIds.length ? clipIds : synthesizedClipIds,
    synthesizedClipIds,
    visualSynced,
    durationSecByClip: Object.fromEntries(
      Object.entries(result.durationByClip).map(([id, ticks]) => [id, ticksToSec(ticks)]),
    ),
    ...(clampedMainClips && { clampedMainClips }),
    ...(failedClips && { failedClips }),
    ...(message && {
      message: message.replace(
        'propose_scene({ kind: "template", clipId })',
        'write_scene({ templateId, clipId })',
      ),
    }),
  };
}

/** 每句超时先于队列停滞超时，允许合成服务返回已完成的句子。主动取消始终放弃整卡。 */
export async function speakNarrationTool(ctx: ToolContext, input: Input) {
  if (input.alignOnly) return align(ctx, input);
  const configured = Boolean(ctx.services.speechEngine?.()?.configured);
  const enabled = input.synthesize ?? configured;
  if (enabled) assertProductionAllowed(ctx.editor);
  const script = prepare(ctx, input, enabled);
  if (!enabled) {
    if (!script.draft.commands.length) throw new Error('请传入旁白文稿 items 或配置配音引擎');
    const { card } = ctx.propose(
      input.summary ?? '编辑旁白文稿',
      script.draft.commands,
      [],
      input.supersedesCardId,
    );
    return {
      card,
      clipIds: script.clipIds,
      ...(!configured && { message: '当前未配置配音引擎，仅提交旁白文稿。' }),
    };
  }
  const timeout = ctx.services.narrationSentenceTimeoutMs ?? BATCH_NARRATION_SENTENCE_TIMEOUT_MS;
  const job = ctx.queue.enqueue(
    { kind: 'generate', title: '合成旁白配音' },
    (signal, progress, heartbeat) =>
      synthesize(ctx, input, script, { signal, progress, heartbeat }),
    undefined,
    { timeout: { kind: 'stall', ms: timeout + 15000 } },
  );
  return awaitToolJob(ctx, job);
}
