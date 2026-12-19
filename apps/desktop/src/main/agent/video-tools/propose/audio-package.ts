import { randomUUID } from 'node:crypto';
import {
  BGM_PRESET_CATALOG,
  ClipSchema,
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
import type { EditDraft, TimelineOp } from './edit-draft.js';

type AudioOp = Extract<TimelineOp, { op: 'set_audio' }>;
type Bgm = NonNullable<AudioOp['bgm']>;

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
  style: Bgm,
) {
  const { id, label, assetId, range, loop } = input;
  if (style.trackId && !draft.work.tracks.some((t) => t.id === style.trackId && t.kind === 'audio'))
    throw new Error('找不到目标音频轨道：' + style.trackId);
  const trackId = draft.allocate('audio', range, style.trackId);
  const duration = range.endTick - range.startTick;
  const gain = {
    id: randomUUID(),
    kind: 'gain',
    gainDb: style.gainDb ?? 0,
    range: { startTick: 0, endTick: duration },
    ...(style.fadeInSec !== undefined && {
      fadeInTicks: Math.min(duration, secToTicks(style.fadeInSec)),
    }),
    ...(style.fadeOutSec !== undefined && {
      fadeOutTicks: Math.min(duration, secToTicks(style.fadeOutSec)),
    }),
  };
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
      style.gainDb !== undefined || style.fadeInSec !== undefined || style.fadeOutSec !== undefined
        ? [gain]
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
  if (!bgm.assetId && !bgm.presetId)
    throw new Error(
      '底乐请在 bgm 中二选一指定 presetId（内置预设，如 "pulse_investigation"）或 assetId（作品已登记音频素材）',
    );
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

/** 音效和底乐可能共用音轨，清空仅移除明确标记的底乐，避免误删录音及微音效。 */
function clearBgm(draft: EditDraft) {
  for (const track of draft.work.tracks.filter((t) => t.kind === 'audio')) {
    for (const clip of track.clips.filter(
      (c) =>
        c.id.startsWith('bgm-') ||
        track.id === 'bgm' ||
        /^(BGM|背景音乐|底乐)$/iu.test(track.title),
    )) {
      draft.add({ type: 'remove_clip', clipId: clip.id, closeGap: false });
    }
  }
}

/** 先确定本次混音的片尾，避免后续短音效拉长底乐。 */
export function setAudio(draft: EditDraft, { bgm, sfx, ducking }: AudioOp) {
  if (bgm === null) clearBgm(draft);
  const workEnd = timelineDuration(resolveTimeline(draft.work));
  if (bgm) {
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
