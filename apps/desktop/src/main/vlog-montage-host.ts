import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import {
  BGM_PRESET_CATALOG,
  ClipSchema,
  CustomSceneSchema,
  EditProposalSchema,
  VlogMontageOptionsSchema,
  type AssetRecord,
  type BgmPresetId,
  SFX_PRESET_CATALOG,
  type SfxPresetId,
  type VlogMontageOptions,
  type WorkDocument,
} from '@linetest/contracts';
import {
  analyzeVlogMontage,
  planVlogMontage,
  type PlannedVlogOverlay,
  type VlogMontageAnalysisInput,
} from '@linetest/core';
import { workPath } from './acp-policy.js';
import type { AssetAnalysisService } from './asset-analysis-service.js';
import { availableAudioTrack } from './audio-track-planning.js';
import { synthesizeSfxPreset } from './sfx-synth.js';
import { createFileAtomic } from './atomic-fs.js';
import { bgmPresetBeatTicks, synthesizeBgmPreset } from './bgm-synth.js';
import { transpileCustomSceneSource } from './custom-scene-compiler.js';
import { placeOverlays, placementSummary, type PlacementRequests } from './overlay-placement.js';
import { buildSceneTemplate } from './scene-templates.js';
import { discardUnownedStagingFiles, nextStagingPath } from './video-tools/tool-context.js';
import type { WorkEditor } from './work-editor.js';

type Analysis = Pick<AssetAnalysisService, 'understanding'> | undefined;
type Mode = 'card' | 'direct';

function musicInput(work: WorkDocument, analysis: Analysis, options: VlogMontageOptions) {
  if (options.bgmAssetId) {
    const asset = work.assets.find(({ id }) => id === options.bgmAssetId);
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
  if (!options.bgmPresetId) return;
  const preset = BGM_PRESET_CATALOG.find(({ id }) => id === options.bgmPresetId);
  if (!preset) throw new Error('找不到底乐预设');
  return {
    label: preset.label,
    durationTicks: preset.durationTicks,
    ...bgmPresetBeatTicks(preset.id, preset.durationTicks),
  };
}

function montageInput(
  work: WorkDocument,
  analysis: Analysis,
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

/** 只用当前作品与可选镜头、节拍缓存计算剪辑摘要，不合成音频或生成暂存文件。 */
export function previewVlogMontage(work: WorkDocument, analysis: Analysis, rawOptions: unknown) {
  return analyzeVlogMontage(work, montageInput(work, analysis, rawOptions));
}

function materializeOverlays(
  editor: WorkEditor,
  work: WorkDocument,
  plan: ReturnType<typeof planVlogMontage>,
  options: VlogMontageOptions,
  mode: Mode,
  requests: PlacementRequests,
) {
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
  const tracks = new Map<PlannedVlogOverlay['trackSlot'], string>();
  const captionsTrack = plan.overlays.some((o) => o.trackSlot === 'captions')
    ? options.overlayTrackId
    : undefined;
  const slotTitles = { captions: 'Vlog 包装', frame: '取景框', letterbox: '宽银幕黑边' };
  for (const overlay of plan.overlays) {
    const slot = overlay.trackSlot;
    let trackId = tracks.get(slot);
    if (!trackId) {
      const preferred = slot === 'captions' ? options.overlayTrackId : undefined;
      const track = work.tracks.find(
        (t) =>
          t.kind === 'overlay' &&
          !occupied.has(t.id) &&
          (preferred ? t.id === preferred : t.id !== captionsTrack),
      );
      if (preferred && !track) throw new Error('指定的叠加轨不存在或目标区间已占用（含定稿片段）');
      trackId = track?.id ?? randomUUID();
      if (!track)
        plan.commands.push({
          type: 'add_track',
          track: {
            id: trackId,
            kind: 'overlay',
            title: slotTitles[slot],
          },
        });
      tracks.set(slot, trackId);
      occupied.add(trackId);
    }
    const props = CustomSceneSchema.shape.props.parse(overlay.props);
    const { code, defaultProps } = buildSceneTemplate(overlay.templateId, props);
    const filename = `vlog-${overlay.templateId}-${randomUUID().slice(0, 8)}-${scenes.size}.ts`;
    const path = mode === 'card' ? nextStagingPath(editor, filename) : 'scenes/' + filename;
    const compiled = transpileCustomSceneSource(code, path, 'canvas2d');
    if (
      overlay.templateId === 'overlay_vlog_title' ||
      overlay.templateId === 'overlay_location_stamp'
    )
      requests.set(path, { compiled, explicit: props.placement !== undefined });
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

function materializeSfx(
  editor: WorkEditor,
  work: WorkDocument,
  plan: ReturnType<typeof planVlogMontage>,
  presetAsset: (id: SfxPresetId) => AssetRecord,
  mode: Mode,
) {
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
    let track = availableAudioTrack(trackPlan, occupied, 'audio', range);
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

function prepareMontage(
  editor: WorkEditor,
  analysis: Analysis,
  rawOptions: unknown,
  mode: Mode,
  work = editor.repo.work,
) {
  const input = montageInput(work, analysis, rawOptions);
  const { options } = input;
  const audioDrafts = new Map<string, Buffer>();
  const audioFiles = new Map<string, Buffer>();
  const drafts: AssetRecord[] = [];
  const presets = new Map<string, AssetRecord>();
  function presetAsset(
    filename: string,
    synthesize: () => Pick<
      ReturnType<typeof synthesizeBgmPreset>,
      'wav' | 'sha256' | 'durationTicks'
    >,
  ) {
    const prepared = presets.get(filename);
    if (prepared) return prepared;
    const audio = synthesize();
    const existing = work.assets.find((a) => a.sha256 === audio.sha256);
    if (existing && existing.kind !== 'audio') throw new Error('预设音频指纹已被非音频素材占用');
    const path = 'assets/' + filename;
    if (
      !existing &&
      mode === 'direct' &&
      work.assets.some((a) => a.location.kind === 'archived' && a.location.path === path)
    )
      throw new Error('预设音频归档路径已由其他素材登记');
    const asset: AssetRecord = existing ?? {
      id: mode === 'card' ? `audio-package-draft-${randomUUID()}-${audio.sha256}` : randomUUID(),
      kind: 'audio',
      sha256: audio.sha256,
      durationTicks: audio.durationTicks,
      licenseStatus: 'owned',
      location: { kind: 'archived', path },
    };
    if (!existing && mode === 'card') {
      drafts.push(asset);
      audioDrafts.set(asset.id, audio.wav);
    } else if (mode === 'direct' && asset.location.kind === 'archived') {
      audioFiles.set(asset.location.path, audio.wav);
    }
    presets.set(filename, asset);
    return asset;
  }
  function bgmAsset(id: BgmPresetId) {
    return presetAsset('bgm-' + id + '.wav', () => synthesizeBgmPreset(id));
  }
  if (input.bgm && options.bgmPresetId)
    input.bgm = {
      ...input.bgm,
      asset: bgmAsset(options.bgmPresetId),
      registerAsset: mode === 'direct',
    };
  if (options.includeOceanAmbience)
    input.ambience = {
      asset: bgmAsset('ocean_ambience'),
      label: '海浪环境音',
      registerAsset: mode === 'direct',
    };
  // 草稿只在规划视图中登记。WorkEditor 依据片段中的草稿 ID 管理 WAV 和接受时的正式素材登记。
  const planningWork = drafts.length ? { ...work, assets: [...work.assets, ...drafts] } : work;
  const plan = planVlogMontage(planningWork, { ...input, idFactory: randomUUID });
  materializeSfx(
    editor,
    work,
    plan,
    (id) => presetAsset('sfx-' + id + '.wav', () => synthesizeSfxPreset(id)),
    mode,
  );
  const requests: PlacementRequests = new Map();
  const scenes = materializeOverlays(editor, work, plan, options, mode, requests);
  return { plan, audioDrafts, audioFiles, scenes, requests };
}

/** 以一张卡托管全部暂存音频与模板。卡尚未接管的文件在制卡失败时由调用方回收。 */
export async function proposeVlogMontageCard(
  editor: WorkEditor,
  analysis: Analysis,
  rawOptions: unknown,
  summary: string,
  supersedesCardId?: string,
  signal?: AbortSignal,
  prefix = editor.proposalBase({ supersedesCardId }),
) {
  if (supersedesCardId !== undefined) editor.resolveOpenCard(supersedesCardId, 'supersede');
  const base = editor.repo.work;
  const { plan, audioDrafts, scenes, requests } = prepareMontage(
    editor,
    analysis,
    rawOptions,
    'card',
    prefix.work,
  );
  const placements = await placeOverlays(
    editor,
    plan.commands,
    requests,
    analysis,
    signal,
    prefix.work,
  );
  signal?.throwIfAborted();
  if (editor.repo.work !== base) throw new Error('包装选位期间作品已修改，请重试');
  const stagingScenePaths = [...scenes.keys()];
  const proposal = EditProposalSchema.parse({
    summary: placementSummary(summary, placements),
    commands: plan.commands,
    stagingScenePaths,
  });
  const created: string[] = [];
  try {
    for (const [path, code] of scenes) {
      const full = workPath(editor.repo.directory, path);
      createFileAtomic(full, code);
      created.push(full);
    }
    const card = editor.propose(proposal, { base: prefix, audioDrafts, supersedesCardId });
    return { card, ...plan.summary, ...(placements.length && { placements }) };
  } catch (error) {
    discardUnownedStagingFiles(editor, stagingScenePaths, created);
    throw error;
  }
}

/** 创作者直接应用时整批过锁后才写资源，一次清单提交对应一个可撤销步骤。 */
export function applyVlogMontageDirect(
  editor: WorkEditor,
  analysis: Analysis,
  rawOptions: unknown,
) {
  if (editor.view().status !== 'base') throw new Error('请先结束修改卡试看再应用剪辑');
  const { repo } = editor;
  if (repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
  const before = repo.work;
  const { plan, audioFiles, scenes } = prepareMontage(editor, analysis, rawOptions, 'direct');
  const created: string[] = [];
  try {
    editor.command(plan.commands, () => {
      for (const [path, content] of [...audioFiles, ...scenes]) {
        const full = workPath(repo.directory, path);
        const existing = lstatSync(full, { throwIfNoEntry: false });
        if (existing) {
          const bytes = typeof content === 'string' ? Buffer.from(content) : content;
          if (
            !existing.isFile() ||
            existing.nlink !== 1 ||
            existing.size !== bytes.length ||
            !readFileSync(full).equals(bytes)
          )
            throw new Error('归档文件内容与预期不符');
        } else {
          createFileAtomic(full, content);
          created.push(full);
        }
      }
    });
  } catch (error) {
    // 仓库在清单原子替换后即更新 work，早于索引同步。只有替换前的失败才回收本批新建原件。
    if (repo.work === before) for (const path of created) unlinkSync(path);
    throw error;
  }
  return plan.summary;
}
