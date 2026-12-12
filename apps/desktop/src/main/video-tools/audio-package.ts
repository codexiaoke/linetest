import { randomUUID } from 'node:crypto';
import {
  AutoEditBranches,
  BGM_PRESET_CATALOG,
  ClipSchema,
  EditProposalSchema,
  type ProposedCommand,
  type ResolvedTimeline,
  type TickRange,
  type WorkDocument,
} from '@linetest/contracts';
import { availableAudioTrack } from '../audio-track-planning.js';
import { synthesizeBgmPreset } from '../bgm-synth.js';
import { synthesizeSfxPreset } from '../sfx-synth.js';
import type { WorkEditor } from '../work-editor.js';

type AudioPackageInput = ReturnType<typeof AutoEditBranches.audio_package.input.parse>;

/** 同卡排布音频，按解析后的占用区间选轨。界面点击只铺到镜头结尾，不能把作品拖长。 */
export function planAudioPackage(
  work: WorkDocument,
  clips: ResolvedTimeline['clips'],
  input: Pick<AudioPackageInput, 'bgm' | 'sfx' | 'audioMix'>,
  workEnd = clips.reduce((end, { range }) => Math.max(end, range.endTick), 0),
) {
  const trackPlan = { ...work, tracks: [...work.tracks] };
  const commands: ProposedCommand[] = [];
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

  const occupied: { trackId: string; range: TickRange }[] = [...clips];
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
  return { commands, audioDrafts };
}

/** 底乐、微音效与闪避一键包装：待审 WAV 暂存随卡生命周期管理，接受前不登记素材。 */
export function proposeAudioPackage(editor: WorkEditor, input: AudioPackageInput) {
  if (input.supersedesCardId !== undefined) {
    editor.resolveOpenCard(input.supersedesCardId, 'supersede');
  }
  const work = editor.repo.work;
  const { commands, audioDrafts } = planAudioPackage(
    work,
    editor.domain.resolve(work).clips,
    input,
  );
  return {
    card: editor.propose(EditProposalSchema.parse({ summary: input.summary, commands }), {
      audioDrafts,
      supersedesCardId: input.supersedesCardId,
    }),
  };
}
