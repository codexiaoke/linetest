import {
  ClipSchema,
  type AssetRecord,
  type AssetUnderstanding,
  type Clip,
  type ClipPayload,
  type EffectSpec,
  type TickRange,
  type Track,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveClipRanges } from '../timeline/timeline-resolver.js';
import {
  analyzeTranscript,
  type TalkingHeadCutOptions,
  type TalkingHeadSegment,
} from './talking-head-analysis.js';
import { planReplacementPlacement, replacementSource } from './talking-head-replacement.js';

export {
  analyzeTalkingHeadTranscript,
  type TalkingHeadCutOptions,
  type TalkingHeadSegment,
} from './talking-head-analysis.js';
export { talkingHeadReplacementBaseline } from './talking-head-replacement.js';

/** 调用方传入 ID 分配器；同样的输入与 ID 序列生成完全相同的时间轴。 */
export type TalkingHeadCutParams = {
  videoAsset: AssetRecord;
  understanding: AssetUnderstanding;
  options?: TalkingHeadCutOptions;
  idFactory: () => string;
} & (
  | { registerVoiceAsset: true; voiceAsset: AssetRecord }
  | {
      registerVoiceAsset?: false;
      voiceAsset: Pick<AssetRecord, 'id' | 'durationTicks'> & Partial<Pick<AssetRecord, 'kind'>>;
    }
);

function validateMediaConsistency(params: TalkingHeadCutParams): void {
  const { videoAsset, voiceAsset, understanding } = params;
  if (
    videoAsset.kind !== 'video' ||
    (voiceAsset.kind !== undefined && voiceAsset.kind !== 'audio') ||
    understanding.kind !== 'video' ||
    understanding.sha256 !== videoAsset.sha256
  ) {
    throw new Error('口播精剪需要同一视频的转写和对应原声音频');
  }
}

function validateCutInputs(work: WorkDocument, params: TalkingHeadCutParams) {
  validateMediaConsistency(params);
  const { options = {} } = params;
  if (options.replaceClipId !== undefined && options.startTick !== undefined) {
    throw new Error('替换原片时不能再指定 startTick');
  }
  const scale = options.punchInScale ?? 1.08;
  if (!Number.isFinite(scale) || scale < 1.03 || scale > 1.2) {
    throw new Error('跳剪推近比例须在 1.03 至 1.20 之间');
  }
  const findTrack = (kind: 'main' | 'voice', id?: string) =>
    work.tracks.find((t) => t.kind === kind && (id === undefined || t.id === id));
  const main = findTrack('main', options.mainTrackId);
  const voice = findTrack('voice', options.voiceTrackId);
  if (!main || (options.voiceTrackId !== undefined && !voice)) {
    throw new Error('未找到指定的主画面轨或人声轨');
  }
  return { scale, main, voice };
}

function assertPlacementFree(
  occupied: readonly { clip: Clip; range: TickRange }[],
  startTick: number,
  editedDurationTicks: number,
): void {
  const endTick = startTick + editedDurationTicks;
  if (!Number.isSafeInteger(startTick) || startTick < 0 || !Number.isSafeInteger(endTick)) {
    throw new Error('口播落点超出时间轴范围');
  }
  for (const { clip, range } of occupied) {
    if (range.startTick < endTick && startTick < range.endTick) {
      throw new Error(
        clip.locks.locked || clip.locks.elementIds.length
          ? '口播落点与定稿锁定片段冲突：' + clip.title
          : '主画面轨或人声轨的目标区间已占用',
      );
    }
  }
}

function appendTaggedClip(
  commands: WorkCommand[],
  idFactory: () => string,
  spec: {
    trackId: string;
    title: string;
    range: TickRange;
    payload: ClipPayload;
    effects?: EffectSpec[];
  },
): string {
  const id = idFactory();
  const takeId = idFactory();
  commands.push({
    type: 'add_clip',
    trackId: spec.trackId,
    clip: ClipSchema.parse({
      id,
      title: spec.title,
      range: spec.range,
      effects: spec.effects ?? [],
      activeTakeId: takeId,
      takes: [{ id: takeId, label: '原声精剪', payload: spec.payload }],
    }),
  });
  return id;
}

function punchInEffects(
  punchIn: boolean,
  duration: number,
  scale: number,
  idFactory: () => string,
): EffectSpec[] {
  if (!punchIn) return [];
  return [
    {
      kind: 'zoom',
      id: idFactory(),
      range: { startTick: 0, endTick: duration },
      region: { x: 0.25, y: 0.12, width: 0.5, height: 0.5 },
      scale,
      enterFraction: 0,
      exitFraction: 0,
    },
  ];
}

function buildSegmentClipCommands(
  keptSegments: readonly TalkingHeadSegment[],
  ctx: {
    startTick: number;
    mainTrackId: string;
    voiceTrackId: string;
    scale: number;
    params: TalkingHeadCutParams;
    commands: WorkCommand[];
  },
): { createdMainClipIds: string[]; createdVoiceClipIds: string[] } {
  const { videoAsset, voiceAsset, idFactory } = ctx.params;
  const maxSourceEnd = Math.min(
    videoAsset.durationTicks ?? Infinity,
    voiceAsset.durationTicks ?? Infinity,
  );
  const createdMainClipIds: string[] = [];
  const createdVoiceClipIds: string[] = [];
  let cursor = ctx.startTick;

  for (const { sourceRange, text, words, punchIn } of keptSegments) {
    if (sourceRange.endTick > maxSourceEnd) throw new Error('所选口播语段超出视频或原声音频时长');
    const duration = sourceRange.endTick - sourceRange.startTick;
    const range = { startTick: cursor, endTick: cursor + duration };
    createdMainClipIds.push(
      appendTaggedClip(ctx.commands, idFactory, {
        trackId: ctx.mainTrackId,
        title: text,
        range,
        payload: { kind: 'media', stream: 'visual', assetId: videoAsset.id, sourceRange },
        effects: punchInEffects(punchIn, duration, ctx.scale, idFactory),
      }),
    );
    createdVoiceClipIds.push(
      appendTaggedClip(ctx.commands, idFactory, {
        trackId: ctx.voiceTrackId,
        title: text,
        range,
        payload: {
          kind: 'narration',
          text,
          assetId: voiceAsset.id,
          sourceVideoId: videoAsset.id,
          sourceRange,
          words: words.map((w) => ({
            id: idFactory(),
            text: w.text,
            startTick: w.startTick - sourceRange.startTick,
            endTick: w.endTick - sourceRange.startTick,
          })),
        },
      }),
    );
    cursor = range.endTick;
  }
  return { createdMainClipIds, createdVoiceClipIds };
}

function collectTrackOccupied(
  main: Track,
  voice: Track | undefined,
  ranges: ReadonlyMap<string, TickRange>,
) {
  return [...main.clips, ...(voice?.clips ?? [])].flatMap((clip) => {
    const range = ranges.get(clip.id);
    return range ? [{ clip, range }] : [];
  });
}

function appendSetupCommands(
  work: WorkDocument,
  params: TalkingHeadCutParams,
  voice: Track | undefined,
  commands: WorkCommand[],
): string {
  const voiceTrackId = voice?.id ?? params.idFactory();
  if (params.registerVoiceAsset) {
    commands.push({ type: 'register_asset', asset: params.voiceAsset });
  }
  if (!voice) {
    commands.push({ type: 'add_track', track: { id: voiceTrackId, title: '人声', kind: 'voice' } });
  }
  if (params.options?.subtitleStyle !== undefined) {
    commands.push({
      type: 'set_visual_theme',
      visualTheme: { ...work.visualTheme, subtitleStyle: params.options.subtitleStyle },
    });
  }
  return voiceTrackId;
}

/** 先验证音画共同空位，再组装等长的主画与旁白；新声轨和可选登记均在同一批命令中。 */
export function planTalkingHeadCut(work: WorkDocument, params: TalkingHeadCutParams) {
  const { videoAsset, understanding, options = {} } = params;
  const { scale, main, voice } = validateCutInputs(work, params);
  const resolved = resolveClipRanges(work);
  const source =
    options.replaceClipId === undefined
      ? undefined
      : replacementSource(main, options.replaceClipId, videoAsset.id, resolved);
  const { keptSegments, summary: stats } = analyzeTranscript(
    understanding,
    options,
    source?.payload.sourceRange,
  );
  if (!keptSegments.length) throw new Error('没有可保留的口播语段，请调整选句或去词选项');
  const replacement =
    source && planReplacementPlacement(work, source, resolved, stats.editedDurationTicks);
  const occupied = collectTrackOccupied(main, voice, replacement?.ranges ?? resolved.ranges);
  const startTick =
    source?.range.startTick ??
    options.startTick ??
    occupied.reduce((end, c) => Math.max(end, c.range.endTick), 0);
  assertPlacementFree(occupied, startTick, stats.editedDurationTicks);

  const commands: WorkCommand[] = replacement?.commands ?? [];
  const voiceTrackId = appendSetupCommands(work, params, voice, commands);
  const { createdMainClipIds, createdVoiceClipIds } = buildSegmentClipCommands(keptSegments, {
    startTick,
    mainTrackId: main.id,
    voiceTrackId,
    scale,
    params,
    commands,
  });
  return {
    commands,
    summary: { ...stats, createdMainClipIds, createdVoiceClipIds, ...replacement?.summary },
  };
}
