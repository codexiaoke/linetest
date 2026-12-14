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
import { availableAudioTrack } from '../audio-track-planning.js';
import { synthesizeBgmPreset } from '../bgm-synth.js';
import { synthesizeSfxPreset } from '../sfx-synth.js';
import type { ToolContext } from './tool-context.js';

type AudioPackageInput = ReturnType<typeof AutoEditBranches.audio_package.input.parse>;

/** 同卡排布音频，按解析后的占用区间选轨。界面点击只铺到镜头结尾，不能把作品拖长。 */
export function planAudioPackage(
  work: WorkDocument,
  clips: ResolvedTimeline['clips'],
  input: Pick<AudioPackageInput, 'bgm' | 'bgmSegments' | 'sfx' | 'audioMix'>,
  workEnd = clips.reduce((end, { range }) => Math.max(end, range.endTick), 0),
) {
  const trackPlan = { ...work, tracks: [...work.tracks] };
  const commands: ProposedCommand[] = [];
  const audioDrafts = new Map<string, Buffer>();
  const assetsByDigest = new Map<string, string>();
  const occupied: { trackId: string; range: TickRange }[] = [...clips];

  function draftId({ wav, sha256 }: { wav: Buffer; sha256: string }) {
    const existing = assetsByDigest.get(sha256);
    if (existing) return existing;
    const id = `audio-package-draft-${randomUUID()}-${sha256}`;
    assetsByDigest.set(sha256, id);
    audioDrafts.set(id, wav);
    return id;
  }

  function addAudio(
    assetId: string,
    range: TickRange,
    label: string,
    loop: boolean,
    {
      trackId: preferredId,
      gainDb,
      fadeInTicks,
      fadeOutTicks,
    }: Pick<
      NonNullable<AudioPackageInput['bgm']>,
      'trackId' | 'gainDb' | 'fadeInTicks' | 'fadeOutTicks'
    >,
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
        gainDb === undefined && fadeInTicks === undefined && fadeOutTicks === undefined
          ? []
          : [
              {
                id: randomUUID(),
                kind: 'gain',
                gainDb: gainDb ?? 0,
                ...(fadeInTicks !== undefined && { fadeInTicks }),
                ...(fadeOutTicks !== undefined && { fadeOutTicks }),
                range: { startTick: 0, endTick: range.endTick - range.startTick },
              },
            ],
    });
    commands.push({ type: 'add_clip', trackId: track.id, clip });
    // 计划内后放的音效也要避开已安排的底乐和音效，保持调用方指定的起点。
    occupied.push({ trackId: track.id, range });
  }

  // 同一首歌换增益或留白后再入场时只合成一次。登记素材沿用原 ID 和授权，不写草稿。
  const music = new Map<string, ReturnType<typeof synthesizeBgmPreset>>();
  for (const part of input.bgm ? [input.bgm] : (input.bgmSegments ?? [])) {
    let assetId: string;
    let durationTicks: number | undefined;
    let label = '背景音乐';
    if (part.presetId) {
      const preset = music.get(part.presetId) ?? synthesizeBgmPreset(part.presetId);
      music.set(part.presetId, preset);
      assetId = draftId(preset);
      durationTicks = preset.durationTicks;
      label = BGM_PRESET_CATALOG.find(({ id }) => id === part.presetId)?.label ?? label;
    } else {
      const asset = work.assets.find(({ id }) => id === part.assetId);
      if (asset?.kind !== 'audio') throw new Error('底乐必须使用当前作品已登记的音频素材');
      assetId = asset.id;
      durationTicks = asset.durationTicks;
      label = asset.location.path.split(/[\\/]/).at(-1) || label;
    }
    // 整片模式沿用片尾，空作品且未探测到素材时长时与普通素材入轨一样默认四秒。
    const startTick = 'startTick' in part ? part.startTick : 0;
    const limit =
      'endTick' in part ? part.endTick : workEnd || durationTicks || 4 * TICKS_PER_SECOND;
    const loop = 'loop' in part ? part.loop : part.loopToEnd;
    const endTick = !loop && durationTicks ? Math.min(limit, startTick + durationTicks) : limit;
    addAudio(assetId, { startTick, endTick }, label, loop, part);
  }
  const effects = new Map<string, ReturnType<typeof synthesizeSfxPreset>>();
  for (const cue of input.sfx ?? []) {
    const { sfxId, startTick } = cue;
    const effect = effects.get(sfxId) ?? synthesizeSfxPreset(sfxId);
    effects.set(sfxId, effect);
    const end = startTick + effect.durationTicks;
    addAudio(
      draftId(effect),
      { startTick, endTick: startTick < workEnd ? Math.min(end, workEnd) : end },
      '音效 · ' + effect.meta.label,
      false,
      cue,
    );
  }
  if (input.audioMix) commands.push({ type: 'set_audio_mix', audioMix: input.audioMix });
  return { commands, audioDrafts };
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
