import { randomUUID } from 'node:crypto';
import {
  BGM_PRESET_CATALOG,
  ClipSchema,
  type EffectSpec,
  type SfxPresetId,
  type TickRange,
  type VideoToolInput,
} from '@linetest/contracts';
import {
  planInlineTransition,
  resolveTimeline,
  secToTicks,
  timelineDuration,
} from '@linetest/core';
import {
  presetLicense,
  synthesizeBgmPreset,
  synthesizeSfxPreset,
} from '../../../domains/speech/index.js';
import { pendingAudioPath } from '../../../infra/media/draft-audio.js';
import { isMusicClip } from '../music-clip.js';
import type { EditDraft, TimelineOp } from './edit-draft.js';

type AudioOp = Extract<TimelineOp, { op: 'set_audio' }>;
type Bgm = NonNullable<AudioOp['bgm']>;
type AudioClipStyle = Bgm & { readonly pan?: number | [number, number] | undefined };

/** 同卡按 WAV 指纹复用。草稿登记只供本地推演，待审文件由编辑器统一写入、回收与转正。 */
function draftAudio(
  draft: EditDraft,
  audio: { sha256: string; wav: Buffer; durationTicks: number },
) {
  const existing = draft.work.assets.find((a) => a.sha256 === audio.sha256);
  if (existing) {
    if (existing.kind !== 'audio') throw new Error('音频指纹与其他素材冲突');
    return existing.id;
  }
  const id = 'audio-package-draft-' + randomUUID() + '-' + audio.sha256;
  const path = pendingAudioPath(id);
  if (!path) throw new Error('待审音频标识无效');
  draft.audioDrafts.set(id, audio.wav);
  draft.work = {
    ...draft.work,
    assets: [
      ...draft.work.assets,
      {
        id,
        sha256: audio.sha256,
        durationTicks: audio.durationTicks,
        kind: 'audio',
        location: { kind: 'archived', path },
        ...presetLicense(audio.sha256),
      },
    ],
  };
  return id;
}

type Gain = Extract<EffectSpec, { kind: 'gain' }>;

// 新旧底乐共用相同的时长上限。更新保留效果 ID 和未指定的参数，零秒表示取消淡化。
function gainEffect(range: TickRange, style: AudioClipStyle, previous?: Gain): Gain {
  const duration = range.endTick - range.startTick;
  return {
    id: previous?.id ?? randomUUID(),
    kind: 'gain',
    range: { startTick: 0, endTick: duration },
    ...previous,
    gainDb: style.gainDb ?? previous?.gainDb ?? 0,
    ...(style.fadeInSec !== undefined && {
      fadeInTicks: Math.min(duration, secToTicks(style.fadeInSec)),
    }),
    ...(style.fadeOutSec !== undefined && {
      fadeOutTicks: Math.min(duration, secToTicks(style.fadeOutSec)),
    }),
    ...(style.pan !== undefined && { pan: style.pan }),
  };
}

function appendAudio(
  draft: EditDraft,
  input: {
    id: string;
    label: string;
    assetId: string;
    range: TickRange;
    sourceRange?: TickRange;
    loop: boolean;
  },
  style: AudioClipStyle,
) {
  const { id, label, assetId, range, loop } = input;
  if (style.trackId && !draft.work.tracks.some((t) => t.id === style.trackId && t.kind === 'audio'))
    throw new Error('找不到目标音频轨道：' + style.trackId);
  const trackId = draft.allocate('audio', range, style.trackId);
  const clip = ClipSchema.parse({
    id,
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
          ...(input.sourceRange && { sourceRange: input.sourceRange }),
          ...(loop && { playback: { mode: 'play', speed: 1, reverse: false, loop } }),
        },
      },
    ],
    effects:
      style.gainDb !== undefined ||
      style.fadeInSec !== undefined ||
      style.fadeOutSec !== undefined ||
      style.pan !== undefined
        ? [gainEffect(range, style)]
        : [],
  });
  draft.add({ type: 'add_clip', trackId, clip });
}

/** 峰值早于可用前奏时只裁掉片头外的采样，保留原文件与指纹。默认仍按起点插入。 */
export function addSound(
  draft: EditDraft,
  cue: {
    sfxId: SfxPresetId;
    align?: 'start' | 'peak' | undefined;
    startTick: number;
    gainDb?: number | undefined;
    pan?: number | [number, number] | undefined;
    trackId?: string | undefined;
  },
  workEnd: number,
  prefix = '',
) {
  const effect = synthesizeSfxPreset(cue.sfxId);
  const onset = cue.startTick - (cue.align === 'peak' ? effect.meta.peakTick : 0);
  const startTick = Math.max(0, onset);
  const end = onset + effect.durationTicks;
  const endTick = startTick < workEnd ? Math.min(end, workEnd) : end;
  appendAudio(
    draft,
    {
      id: prefix + randomUUID(),
      label: '音效 · ' + effect.meta.label,
      assetId: draftAudio(draft, effect),
      range: { startTick, endTick },
      ...(onset < 0 && { sourceRange: { startTick: -onset, endTick: endTick - onset } }),
      loop: false,
    },
    cue,
  );
}

function musicAsset(draft: EditDraft, bgm: Bgm) {
  if (bgm.assetId && bgm.presetId)
    throw new Error('底乐只能指定一种素材或预设，bgm.presetId 与 bgm.assetId 不能同时填写');
  if (bgm.presetId) {
    const preset = synthesizeBgmPreset(bgm.presetId);
    return {
      assetId: draftAudio(draft, preset),
      duration: preset.durationTicks,
      label: BGM_PRESET_CATALOG.find((a) => a.id === bgm.presetId)?.label ?? '背景音乐',
    };
  }
  const asset = draft.work.assets.find((a) => a.id === bgm.assetId);
  if (asset?.kind !== 'audio') throw new Error('底乐必须使用当前作品已登记的音频素材');
  return { assetId: asset.id, duration: asset.durationTicks, label: '背景音乐' };
}

/** 清空和调整沿用同一识别规则，保护共用音轨的录音和音效。 */
function musicClips(draft: EditDraft) {
  return draft.work.tracks.flatMap((track) =>
    track.clips.filter((clip) => isMusicClip(track, clip.id)),
  );
}

function adjustMusic(draft: EditDraft, bgm: Bgm) {
  const clips = musicClips(draft);
  if (!clips.length) throw new Error('作品里还没有底乐，请在 bgm 里指定 presetId 或 assetId');
  if (
    bgm.startSec !== undefined ||
    bgm.endSec !== undefined ||
    bgm.trackId !== undefined ||
    bgm.loopToEnd !== undefined
  )
    throw new Error('调整已有底乐只支持 gainDb、fadeInSec、fadeOutSec');
  // 挂靠会改变作品中的先后顺序。首尾相同时按轨道顺序只选一条。
  const ranges = new Map(resolveTimeline(draft.work).clips.map((c) => [c.clipId, c.range]));
  const timed = clips.map((clip) => ({ clip, range: ranges.get(clip.id) ?? clip.range }));
  const first = timed.reduce((a, b) => (b.range.startTick < a.range.startTick ? b : a));
  const last = timed.reduce((a, b) => (b.range.endTick > a.range.endTick ? b : a));
  for (const item of timed) {
    const { clip, range } = item;
    const fadeInSec = item === first ? bgm.fadeInSec : undefined;
    const fadeOutSec = item === last ? bgm.fadeOutSec : undefined;
    if (bgm.gainDb === undefined && fadeInSec === undefined && fadeOutSec === undefined) continue;
    const previous = clip.effects.find((effect) => effect.kind === 'gain');
    draft.add({
      type: previous ? 'update_effect' : 'add_effect',
      clipId: clip.id,
      effect: gainEffect(range, { gainDb: bgm.gainDb, fadeInSec, fadeOutSec }, previous),
    });
  }
}

function appendMusic(draft: EditDraft, bgm: Bgm, workEnd: number) {
  const { assetId, duration, label } = musicAsset(draft, bgm);
  const startTick = secToTicks(bgm.startSec ?? 0);
  const limit =
    bgm.endSec === undefined
      ? workEnd || startTick + (duration ?? secToTicks(4))
      : secToTicks(bgm.endSec);
  const loop = bgm.loopToEnd ?? true;
  const endTick = !loop && duration ? Math.min(limit, startTick + duration) : limit;
  appendAudio(
    draft,
    { id: 'bgm-' + randomUUID(), label, assetId, range: { startTick, endTick }, loop },
    bgm,
  );
}

/** 先确定本次混音的片尾，避免后续短音效拉长底乐。 */
export function setAudio(draft: EditDraft, { bgm, sfx, ducking }: AudioOp) {
  if (bgm === null) {
    for (const clip of musicClips(draft))
      draft.add({ type: 'remove_clip', clipId: clip.id, closeGap: false });
  }
  const workEnd = timelineDuration(resolveTimeline(draft.work));
  if (bgm && !bgm.assetId && !bgm.presetId) adjustMusic(draft, bgm);
  else if (bgm) appendMusic(draft, bgm, workEnd);
  for (const cue of sfx ?? [])
    addSound(draft, { ...cue, startTick: secToTicks(cue.atSec) }, workEnd);
  if (ducking !== undefined) setDucking(draft, ducking);
}

function setDucking(draft: EditDraft, ducking: NonNullable<AudioOp['ducking']>) {
  const enabled = typeof ducking === 'boolean' ? ducking : ducking.enabled;
  const gain = typeof ducking === 'boolean' ? undefined : ducking.gainDb;
  if (gain !== undefined && gain < -24) throw new Error('人声闪避增益范围为 -24 ~ 0 dB');
  draft.add({
    type: 'set_audio_mix',
    audioMix: { duckingEnabled: enabled, duckingGainDb: gain ?? -9 },
  });
}

/** 先让后镜进入投影，再配对前镜。没有相邻切点时不单独留下音效。 */
export function transitionIn(
  draft: EditDraft,
  toClipId: string,
  input: VideoToolInput<'write_scene'>['transitionIn'] | null,
) {
  if (input === undefined) return;
  if (input === null) {
    for (const t of draft.work.transitions.filter((t) => t.toClipId === toClipId))
      draft.add({ type: 'remove_transition', transitionId: t.id });
    return;
  }
  const { kind, durationSec, direction, easing, audioLeadSec, soundAssetId, fromClipId, sfx } =
    input;
  const plan = planInlineTransition(draft.work, {
    kind,
    toClipId,
    idFactory: randomUUID,
    ...(durationSec !== undefined && { durationSec }),
    ...(direction && { direction }),
    ...(easing && { easing }),
    ...(audioLeadSec !== undefined && { audioLeadSec }),
    ...(soundAssetId && { soundAssetId }),
    ...(fromClipId && { fromClipId }),
  });
  draft.add(...plan.commands);
  if (sfx && plan.sfxPeakTick !== undefined)
    addSound(
      draft,
      { sfxId: sfx, startTick: plan.sfxPeakTick, align: 'peak' },
      timelineDuration(resolveTimeline(draft.work)),
    );
}
