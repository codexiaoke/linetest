/**
 * 旁白配音与排时公开门面：
 * 聚合归档校验、逐句对齐、排时策略、单句与批量配音草稿能力，对外保持稳定的导入路径。
 */
export {
  TTS_ASSET_PREFIX,
  archiveNarrationDraft,
  narrationSettingsHash,
  readNarrationDraft,
  type GenerateNarrationOptions,
  type NarrationSynthesizer,
  type TtsSynthesizer,
} from './narration-archive.js';
export {
  assertNarrationAnchorsPreserved,
  draftNarrationTargets,
  withNarrationDrafts,
} from './narration-drafts-domain.js';
export {
  narrationCommands,
  retimeNarration,
  type RetimeNarrationOptions,
} from './narration-retime.js';
export {
  generateNarration,
  synthesizeNarrationDraft,
  synthesizeNarrationDraft as proposeNarration,
  type NarrationDraftOptions,
} from './narration-draft.js';
export {
  batchSynthesizeNarrationDraft,
  type BatchNarrationFailure,
  type BatchNarrationOptions,
} from './narration-batch.js';
