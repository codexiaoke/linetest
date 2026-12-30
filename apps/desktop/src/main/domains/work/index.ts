export {
  addAuthorizedFolder,
  authorizedFoldersStamp,
  classifyLocalFile,
  isSupportedDocumentFile,
  listAuthorizedFolders,
  referenceFolder,
  readLocalDocumentFile,
  removeAuthorizedFolder,
  resolveAuthorizedFile,
  scanAuthorizedFolder,
  summarizeAuthorizedFolders,
  type AuthorizedFolderRecord,
  type ScannedAuthorizedFolder,
} from './cards/authorized-folders.js';
export { isSafeLocalRelativePath } from '../../infra/local-path-policy.js';
export { authorizeUserMessagePaths } from './cards/user-message-paths.js';
export { sessionCards, type ProposalBase } from './cards/card-plans.js';
export { cardChangedRangesSec, diffChangedRangesSec } from './cards/changed-ranges.js';
export { AUTO_ACCEPT_FAILURE_REASON } from './editor/card-propose.js';
export {
  insertBgmPreset,
  insertSceneTemplate,
  insertSfxPreset,
  saveRecordedVoiceAsset,
  saveRecordedVoiceClip,
} from './cards/work-inserts.js';
export { workInterruptionReasons } from './cards/work-interruption.js';
export {
  TALKING_HEAD_REPLACEMENT_PREFIX,
  WorkEditor,
  type PreviewAudioResolver,
  type WorkEditorOptions,
} from './editor/work-editor.js';
export { courseEpisodeDirectory } from './storage/course-repository.js';
export {
  CourseService,
  listSiblingCourseEpisodeWorks,
  type SiblingCourseEpisodeWork,
} from './storage/course-service.js';
export { COVER_IMAGE_EXTENSIONS, ProjectCoverService } from './storage/project-cover.js';
export {
  AgentTranscriptRecordSchema,
  type AgentTranscriptRecord,
} from './storage/transcript-storage.js';
export { SessionLog, type ToolCallPatch } from './storage/session-log.js';
export {
  isDraftNarrationAsset,
  voiceExtractDraftId,
  type VideoVoice,
} from './storage/work-index-db.js';
export { WorkRepository } from './storage/work-repository.js';
