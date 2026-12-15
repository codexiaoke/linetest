import { randomUUID } from 'node:crypto';
import {
  BGM_PRESET_CATALOG,
  ClipSchema,
  CustomSceneSchema,
  SFX_PRESET_CATALOG,
  VlogMontageOptionsSchema,
  type AssetRecord,
  type SfxPresetId,
  type VlogMontageOptions,
  type WorkDocument,
} from '@linetest/contracts';
import type { PlannedVlogOverlay, VlogMontageAnalysisInput, planVlogMontage } from '@linetest/core';
import type { AssetAnalysisService, PlacementRequests } from '../../domains/media/index.js';
import {
  availableAudioTrack,
  bgmPresetBeatTicks,
  type synthesizeBgmPreset,
} from '../../domains/speech/index.js';
import { buildSceneTemplate } from '../../domains/templates/index.js';
import type { WorkEditor } from '../../domains/work/index.js';
import { transpileCustomSceneSource } from '../../infra/media/custom-scene-compiler.js';
import { nextStagingPath } from '../video-tools/tool-context.js';

export type MontageAnalysis = Pick<AssetAnalysisService, 'understanding'> | undefined;
export type MontageMode = 'card' | 'direct';

function assetMusicInput(work: WorkDocument, analysis: MontageAnalysis, bgmAssetId: string) {
  const asset = work.assets.find(({ id }) => id === bgmAssetId);
  if (asset?.kind !== 'audio') throw new Error('请选择当前作品已登记的音乐素材');
  const cached = analysis?.understanding(asset.id);
  const durationTicks = asset.durationTicks ?? cached?.durationTicks;
  if (!durationTicks) throw new Error('无法确定音乐素材时长');
  const audio = cached?.audio;
  return {
    asset,
    durationTicks,
    label: asset.location.path,
    ...(audio?.hasAudio && audio.bpm !== undefined && { bpm: audio.bpm }),
    ...(audio?.hasAudio && audio.beats && { beats: audio.beats }),
  };
}

function musicInput(work: WorkDocument, analysis: MontageAnalysis, options: VlogMontageOptions) {
  if (options.bgmAssetId) return assetMusicInput(work, analysis, options.bgmAssetId);
  if (!options.bgmPresetId) return;
  const preset = BGM_PRESET_CATALOG.find(({ id }) => id === options.bgmPresetId);
  if (!preset) throw new Error('找不到底乐预设');
  return {
    label: preset.label,
    durationTicks: preset.durationTicks,
    ...bgmPresetBeatTicks(preset.id, preset.durationTicks),
  };
}

export function buildMontageInput(
  work: WorkDocument,
  analysis: MontageAnalysis,
  rawOptions: unknown,
): VlogMontageAnalysisInput {
  const options = VlogMontageOptionsSchema.parse(rawOptions);
  const clips = options.clips.map((spec) => {
    const asset = work.assets.find(({ id }) => id === spec.assetId);
    if (asset?.kind !== 'video') throw new Error('请选择当前作品已登记的视频素材');
    const understanding = analysis?.understanding(asset.id);
    return { spec, asset, ...(understanding && { understanding }) };
  });
  const bgm = musicInput(work, analysis, options);
  return { clips, options, ...(bgm && { bgm }) };
}

export interface PresetAssetContext {
  readonly work: WorkDocument;
  readonly mode: MontageMode;
  readonly audioDrafts: Map<string, Buffer>;
  readonly audioFiles: Map<string, Buffer>;
  readonly drafts: AssetRecord[];
  readonly presets: Map<string, AssetRecord>;
}

export function resolvePresetAsset(
  ctx: PresetAssetContext,
  filename: string,
  synthesize: () => Pick<
    ReturnType<typeof synthesizeBgmPreset>,
    'wav' | 'sha256' | 'durationTicks'
  >,
): AssetRecord {
  const prepared = ctx.presets.get(filename);
  if (prepared) return prepared;
  const audio = synthesize();
  const existing = ctx.work.assets.find((a) => a.sha256 === audio.sha256);
  if (existing && existing.kind !== 'audio') throw new Error('预设音频指纹已被非音频素材占用');
  const path = 'assets/' + filename;
  if (
    !existing &&
    ctx.mode === 'direct' &&
    ctx.work.assets.some((a) => a.location.kind === 'archived' && a.location.path === path)
  ) {
    throw new Error('预设音频归档路径已由其他素材登记');
  }
  const asset: AssetRecord = existing ?? {
    id: ctx.mode === 'card' ? `audio-package-draft-${randomUUID()}-${audio.sha256}` : randomUUID(),
    kind: 'audio',
    sha256: audio.sha256,
    durationTicks: audio.durationTicks,
    licenseStatus: 'owned',
    location: { kind: 'archived', path },
  };
  if (!existing && ctx.mode === 'card') {
    ctx.drafts.push(asset);
    ctx.audioDrafts.set(asset.id, audio.wav);
  } else if (ctx.mode === 'direct' && asset.location.kind === 'archived') {
    ctx.audioFiles.set(asset.location.path, audio.wav);
  }
  ctx.presets.set(filename, asset);
  return asset;
}

const SLOT_TITLES: Record<PlannedVlogOverlay['trackSlot'], string> = {
  captions: 'Vlog 包装',
  frame: '取景框',
  letterbox: '宽银幕黑边',
};

function resolveOverlayTrackId(
  slot: PlannedVlogOverlay['trackSlot'],
  work: WorkDocument,
  plan: ReturnType<typeof planVlogMontage>,
  state: {
    occupied: Set<string>;
    tracks: Map<PlannedVlogOverlay['trackSlot'], string>;
    preferredCaptionsTrack: string | undefined;
    captionsTrack: string | undefined;
  },
): string {
  const existing = state.tracks.get(slot);
  if (existing) return existing;
  const preferred = slot === 'captions' ? state.preferredCaptionsTrack : undefined;
  const track = work.tracks.find(
    (t) =>
      t.kind === 'overlay' &&
      !state.occupied.has(t.id) &&
      (preferred ? t.id === preferred : t.id !== state.captionsTrack),
  );
  if (preferred && !track) throw new Error('指定的叠加轨不存在或目标区间已占用（含定稿片段）');
  const trackId = track?.id ?? randomUUID();
  if (!track) {
    plan.commands.push({
      type: 'add_track',
      track: { id: trackId, kind: 'overlay', title: SLOT_TITLES[slot] },
    });
  }
  state.tracks.set(slot, trackId);
  state.occupied.add(trackId);
  return trackId;
}

export interface MaterializeOverlaysInput {
  readonly editor: WorkEditor;
  readonly work: WorkDocument;
  readonly plan: ReturnType<typeof planVlogMontage>;
  readonly options: VlogMontageOptions;
  readonly mode: MontageMode;
  readonly requests: PlacementRequests;
}

export function materializeOverlays(input: MaterializeOverlaysInput): Map<string, string> {
  const { editor, work, plan, options, mode, requests } = input;
  const scenes = new Map<string, string>();
  if (!plan.overlays.length) return scenes;
  const occupied = new Set(
    editor.domain
      .resolve(work)
      .clips.filter(
        ({ range }) =>
          range.startTick < plan.summary.endTick && range.endTick > plan.summary.startTick,
      )
      .map(({ trackId }) => trackId),
  );
  const trackState = {
    occupied,
    tracks: new Map<PlannedVlogOverlay['trackSlot'], string>(),
    preferredCaptionsTrack: options.overlayTrackId,
    captionsTrack: plan.overlays.some((o) => o.trackSlot === 'captions')
      ? options.overlayTrackId
      : undefined,
  };
  for (const overlay of plan.overlays) {
    const trackId = resolveOverlayTrackId(overlay.trackSlot, work, plan, trackState);
    const props = CustomSceneSchema.shape.props.parse(overlay.props);
    const { code, defaultProps } = buildSceneTemplate(overlay.templateId, props);
    const filename = `vlog-${overlay.templateId}-${randomUUID().slice(0, 8)}-${scenes.size}.ts`;
    const path = mode === 'card' ? nextStagingPath(editor, filename) : 'scenes/' + filename;
    const compiled = transpileCustomSceneSource(code, path, 'canvas2d');
    if (
      overlay.templateId === 'overlay_vlog_title' ||
      overlay.templateId === 'overlay_location_stamp'
    ) {
      requests.set(path, { compiled, explicit: props.placement !== undefined });
    }
    scenes.set(path, code);
    plan.commands.push({
      type: 'add_clip',
      trackId,
      clip: ClipSchema.parse({
        id: randomUUID(),
        title: overlay.title,
        range: overlay.range,
        activeTakeId: 'original',
        takes: [
          {
            id: 'original',
            label: overlay.title,
            payload: {
              kind: 'custom_scene',
              path,
              runtime: 'canvas2d',
              templateId: overlay.templateId,
              props: defaultProps,
            },
          },
        ],
      }),
    });
  }
  return scenes;
}

export interface MaterializeSfxInput {
  readonly editor: WorkEditor;
  readonly work: WorkDocument;
  readonly plan: ReturnType<typeof planVlogMontage>;
  readonly presetAsset: (id: SfxPresetId) => AssetRecord;
  readonly mode: MontageMode;
}

export function materializeSfx(input: MaterializeSfxInput): void {
  const { editor, work, plan, presetAsset, mode } = input;
  if (!plan.sfx.length) return;
  const trackPlan = { ...work, tracks: [...work.tracks] };
  const occupied = editor.domain
    .resolve(work)
    .clips.map(({ trackId, range }) => ({ trackId, range }));
  const registered = new Set(work.assets.map((a) => a.id));
  for (const cmd of plan.commands) {
    if (cmd.type === 'add_clip') occupied.push({ trackId: cmd.trackId, range: cmd.clip.range });
    if (cmd.type === 'register_asset') registered.add(cmd.asset.id);
  }
  for (const { sfxId, atTick, gainDb, label } of plan.sfx) {
    const asset = presetAsset(sfxId);
    // 旧素材可只有指纹没有时长，相同指纹的内置 WAV 仍按预设原长裁切。
    const preset = SFX_PRESET_CATALOG.find((p) => p.id === sfxId);
    if (!preset) throw new Error('找不到转场音效预设');
    const endTick = Math.min(atTick + preset.durationTicks, plan.summary.endTick);
    const range = { startTick: atTick, endTick };
    const sourceRange = { startTick: 0, endTick: endTick - atTick };
    if (mode === 'direct' && !registered.has(asset.id)) {
      plan.commands.push({ type: 'register_asset', asset });
      registered.add(asset.id);
    }
    let track = availableAudioTrack({ work: trackPlan, clips: occupied, kind: 'audio', range });
    if (!track) {
      track = { id: randomUUID(), kind: 'audio', title: '转场音效', clips: [] };
      trackPlan.tracks.push(track);
      plan.commands.push({
        type: 'add_track',
        track: { id: track.id, kind: track.kind, title: track.title },
      });
    }
    plan.commands.push({
      type: 'add_clip',
      trackId: track.id,
      clip: ClipSchema.parse({
        id: randomUUID(),
        title: label,
        range,
        activeTakeId: 'original',
        takes: [
          {
            id: 'original',
            label,
            payload: { kind: 'media', stream: 'audio', assetId: asset.id, sourceRange },
          },
        ],
        effects: [{ id: randomUUID(), kind: 'gain', range: sourceRange, gainDb }],
      }),
    });
    occupied.push({ trackId: track.id, range });
  }
}
