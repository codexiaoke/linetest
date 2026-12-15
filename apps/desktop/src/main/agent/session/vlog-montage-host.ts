import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import {
  EditProposalSchema,
  type AssetRecord,
  type BgmPresetId,
  type WorkDocument,
} from '@linetest/contracts';
import { analyzeVlogMontage, planVlogMontage } from '@linetest/core';
import {
  placeOverlays,
  placementSummary,
  type PlacementRequests,
} from '../../domains/media/index.js';
import { synthesizeBgmPreset, synthesizeSfxPreset } from '../../domains/speech/index.js';
import type { WorkEditor } from '../../domains/work/index.js';
import { workPath } from '../../infra/acp-policy.js';
import { createFileAtomic } from '../../infra/atomic-fs.js';
import { discardUnownedStagingFiles } from '../video-tools/tool-context.js';
import {
  buildMontageInput,
  materializeOverlays,
  materializeSfx,
  resolvePresetAsset,
  type MontageAnalysis,
  type MontageMode,
  type PresetAssetContext,
} from './vlog-montage-assets.js';

/** 只用当前作品与可选镜头、节拍缓存计算剪辑摘要，不合成音频或生成暂存文件。 */
export function previewVlogMontage(
  work: WorkDocument,
  analysis: MontageAnalysis,
  rawOptions: unknown,
) {
  return analyzeVlogMontage(work, buildMontageInput(work, analysis, rawOptions));
}

interface PrepareMontageOptions {
  readonly editor: WorkEditor;
  readonly analysis: MontageAnalysis;
  readonly rawOptions: unknown;
  readonly mode: MontageMode;
  readonly work?: WorkDocument | undefined;
}

function prepareMontage(opts: PrepareMontageOptions) {
  const { editor, analysis, rawOptions, mode, work = editor.repo.work } = opts;
  const input = buildMontageInput(work, analysis, rawOptions);
  const { options } = input;
  const presetCtx: PresetAssetContext = {
    work,
    mode,
    audioDrafts: new Map<string, Buffer>(),
    audioFiles: new Map<string, Buffer>(),
    drafts: [],
    presets: new Map<string, AssetRecord>(),
  };
  const bgmAsset = (id: BgmPresetId) =>
    resolvePresetAsset(presetCtx, 'bgm-' + id + '.wav', () => synthesizeBgmPreset(id));
  if (input.bgm && options.bgmPresetId) {
    input.bgm = {
      ...input.bgm,
      asset: bgmAsset(options.bgmPresetId),
      registerAsset: mode === 'direct',
    };
  }
  if (options.includeOceanAmbience) {
    input.ambience = {
      asset: bgmAsset('ocean_ambience'),
      label: '海浪环境音',
      registerAsset: mode === 'direct',
    };
  }
  // 草稿只在规划视图中登记。WorkEditor 依据片段中的草稿 ID 管理 WAV 和接受时的正式素材登记。
  const planningWork = presetCtx.drafts.length
    ? { ...work, assets: [...work.assets, ...presetCtx.drafts] }
    : work;
  const plan = planVlogMontage(planningWork, { ...input, idFactory: randomUUID });
  materializeSfx({
    editor,
    work,
    plan,
    presetAsset: (id) =>
      resolvePresetAsset(presetCtx, 'sfx-' + id + '.wav', () => synthesizeSfxPreset(id)),
    mode,
  });
  const requests: PlacementRequests = new Map();
  const scenes = materializeOverlays({ editor, work, plan, options, mode, requests });
  return {
    plan,
    audioDrafts: presetCtx.audioDrafts,
    audioFiles: presetCtx.audioFiles,
    scenes,
    requests,
  };
}

export interface ProposeVlogMontageCardInput {
  readonly editor: WorkEditor;
  readonly analysis: MontageAnalysis;
  readonly rawOptions: unknown;
  readonly summary: string;
  readonly supersedesCardId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly prefix?: ReturnType<WorkEditor['proposalBase']> | undefined;
}

/** 以一张卡托管全部暂存音频与模板。卡尚未接管的文件在制卡失败时由调用方回收。 */
export async function proposeVlogMontageCard(input: ProposeVlogMontageCardInput) {
  const { editor, analysis, rawOptions, summary, supersedesCardId, signal } = input;
  const prefix = input.prefix ?? editor.proposalBase({ supersedesCardId });
  if (supersedesCardId !== undefined) editor.resolveOpenCard(supersedesCardId, 'supersede');
  const base = editor.repo.work;
  const { plan, audioDrafts, scenes, requests } = prepareMontage({
    editor,
    analysis,
    rawOptions,
    mode: 'card',
    work: prefix.work,
  });
  const placements = await placeOverlays(editor, plan.commands, requests, {
    analysis,
    signal,
    base: prefix.work,
  });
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
  analysis: MontageAnalysis,
  rawOptions: unknown,
) {
  if (editor.view().status !== 'base') throw new Error('请先结束修改卡试看再应用剪辑');
  const { repo } = editor;
  if (repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
  const before = repo.work;
  const { plan, audioFiles, scenes } = prepareMontage({
    editor,
    analysis,
    rawOptions,
    mode: 'direct',
  });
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
