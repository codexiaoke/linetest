import { randomUUID } from 'node:crypto';
import {
  AutoEditBranches,
  BGM_PRESET_CATALOG,
  ClipSchema,
  EditProposalSchema,
  TICKS_PER_SECOND,
  type ProposedCommand,
  type ResolvedTimeline,
  type TickRange,
  type WorkDocument,
} from '@linetest/contracts';
import {
  availableAudioTrack,
  synthesizeBgmPreset,
  synthesizeSfxPreset,
} from '../../../domains/speech/index.js';
import type { ToolContext } from '../tool-context.js';

type AudioPackageInput = ReturnType<typeof AutoEditBranches.audio_package.input.parse>;
type AudioPlacementStyle = Pick<
  NonNullable<AudioPackageInput['bgm']>,
  'trackId' | 'gainDb' | 'fadeInTicks' | 'fadeOutTicks'
>;

interface AudioPlannerState {
  readonly work: WorkDocument;
  readonly trackPlan: WorkDocument;
  readonly commands: ProposedCommand[];
  readonly audioDrafts: Map<string, Buffer>;
  readonly assetsByDigest: Map<string, string>;
  readonly occupied: { trackId: string; range: TickRange }[];
}

function getOrCreateDraftId(
  state: AudioPlannerState,
  audio: { wav: Buffer; sha256: string },
): string {
  const existing = state.assetsByDigest.get(audio.sha256);
  if (existing) return existing;
  const id = `audio-package-draft-${randomUUID()}-${audio.sha256}`;
  state.assetsByDigest.set(audio.sha256, id);
  state.audioDrafts.set(id, audio.wav);
  return id;
}

interface AddAudioClipInput {
  readonly assetId: string;
  readonly range: TickRange;
  readonly label: string;
  readonly loop: boolean;
  readonly style: AudioPlacementStyle;
}

function buildAudioGainEffects(style: AudioPlacementStyle, range: TickRange) {
  const { gainDb, fadeInTicks, fadeOutTicks } = style;
  if (gainDb === undefined && fadeInTicks === undefined && fadeOutTicks === undefined) return [];
  return [
    {
      id: randomUUID(),
      kind: 'gain' as const,
      gainDb: gainDb ?? 0,
      ...(fadeInTicks !== undefined && { fadeInTicks }),
      ...(fadeOutTicks !== undefined && { fadeOutTicks }),
      range: { startTick: 0, endTick: range.endTick - range.startTick },
    },
  ];
}

function appendAudioClip(state: AudioPlannerState, item: AddAudioClipInput) {
  const { assetId, range, label, loop, style } = item;
  const preferredId = style.trackId;
  if (
    preferredId &&
    !state.work.tracks.some(({ id, kind }) => preferredId === id && kind === 'audio')
  ) {
    throw new Error('找不到目标音频轨道：' + preferredId);
  }
  let track = availableAudioTrack({
    work: state.trackPlan,
    clips: state.occupied,
    kind: 'audio',
    range,
    preferredId,
  });
  if (!track) {
    track = { id: randomUUID(), kind: 'audio', title: label, clips: [] };
    state.trackPlan.tracks.push(track);
    state.commands.push({
      type: 'add_track',
      track: { id: track.id, kind: track.kind, title: track.title },
    });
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
    effects: buildAudioGainEffects(style, range),
  });
  state.commands.push({ type: 'add_clip', trackId: track.id, clip });
  // 计划内后放的音效也要避开已安排的底乐和音效，保持调用方指定的起点。
  state.occupied.push({ trackId: track.id, range });
}

type BgmPart =
  NonNullable<AudioPackageInput['bgm']> | NonNullable<AudioPackageInput['bgmSegments']>[number];

function resolveBgmPartAsset(
  state: AudioPlannerState,
  part: BgmPart,
  cache: Map<string, ReturnType<typeof synthesizeBgmPreset>>,
) {
  if (part.presetId) {
    const preset = cache.get(part.presetId) ?? synthesizeBgmPreset(part.presetId);
    cache.set(part.presetId, preset);
    return {
      assetId: getOrCreateDraftId(state, preset),
      durationTicks: preset.durationTicks,
      label: BGM_PRESET_CATALOG.find(({ id }) => id === part.presetId)?.label ?? '背景音乐',
    };
  }
  const asset = state.work.assets.find(({ id }) => id === part.assetId);
  if (asset?.kind !== 'audio') throw new Error('底乐必须使用当前作品已登记的音频素材');
  return {
    assetId: asset.id,
    durationTicks: asset.durationTicks,
    label: asset.location.path.split(/[\\/]/).at(-1) || '背景音乐',
  };
}

function addBgmParts(state: AudioPlannerState, parts: readonly BgmPart[], workEnd: number) {
  // 同一首歌换增益或留白后再入场时只合成一次。登记素材沿用原 ID 和授权，不写草稿。
  const music = new Map<string, ReturnType<typeof synthesizeBgmPreset>>();
  for (const part of parts) {
    const { assetId, durationTicks, label } = resolveBgmPartAsset(state, part, music);
    // 整片模式沿用片尾，空作品且未探测到素材时长时与普通素材入轨一样默认四秒。
    const startTick = 'startTick' in part ? part.startTick : 0;
    const limit =
      'endTick' in part ? part.endTick : workEnd || durationTicks || 4 * TICKS_PER_SECOND;
    const loop = 'loop' in part ? part.loop : part.loopToEnd;
    const endTick = !loop && durationTicks ? Math.min(limit, startTick + durationTicks) : limit;
    appendAudioClip(state, { assetId, range: { startTick, endTick }, label, loop, style: part });
  }
}

function addSfxCues(
  state: AudioPlannerState,
  cues: NonNullable<AudioPackageInput['sfx']>,
  workEnd: number,
) {
  const effects = new Map<string, ReturnType<typeof synthesizeSfxPreset>>();
  for (const cue of cues) {
    const { sfxId, startTick } = cue;
    const effect = effects.get(sfxId) ?? synthesizeSfxPreset(sfxId);
    effects.set(sfxId, effect);
    const end = startTick + effect.durationTicks;
    appendAudioClip(state, {
      assetId: getOrCreateDraftId(state, effect),
      range: { startTick, endTick: startTick < workEnd ? Math.min(end, workEnd) : end },
      label: '音效 · ' + effect.meta.label,
      loop: false,
      style: cue,
    });
  }
}

/** 同卡排布音频，按解析后的占用区间选轨。界面点击只铺到镜头结尾，不能把作品拖长。 */
export function planAudioPackage(
  work: WorkDocument,
  clips: ResolvedTimeline['clips'],
  input: Pick<AudioPackageInput, 'bgm' | 'bgmSegments' | 'sfx' | 'audioMix'>,
  workEnd = clips.reduce((end, { range }) => Math.max(end, range.endTick), 0),
) {
  const state: AudioPlannerState = {
    work,
    trackPlan: { ...work, tracks: [...work.tracks] },
    commands: [],
    audioDrafts: new Map(),
    assetsByDigest: new Map(),
    occupied: [...clips],
  };
  const bgmParts = input.bgm ? [input.bgm] : (input.bgmSegments ?? []);
  addBgmParts(state, bgmParts, workEnd);
  if (input.sfx?.length) addSfxCues(state, input.sfx, workEnd);
  if (input.audioMix) state.commands.push({ type: 'set_audio_mix', audioMix: input.audioMix });
  return { commands: state.commands, audioDrafts: state.audioDrafts };
}

/** 底乐、微音效与闪避一键包装：待审 WAV 暂存随卡生命周期管理，接受前不登记素材。 */
export function proposeAudioPackage({ editor, base, work }: ToolContext, input: AudioPackageInput) {
  if (input.supersedesCardId !== undefined) {
    editor.resolveOpenCard(input.supersedesCardId, 'supersede');
  }
  const { commands, audioDrafts } = planAudioPackage(
    work,
    editor.domain.resolve(work).clips,
    input,
  );
  return {
    card: editor.propose(EditProposalSchema.parse({ summary: input.summary, commands }), {
      base,
      audioDrafts,
      supersedesCardId: input.supersedesCardId,
    }),
  };
}
