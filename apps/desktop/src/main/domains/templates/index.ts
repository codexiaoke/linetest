export * from './registry/index.js';
export * from './thumbnails/index.js';
export {
  assertTemplateSources,
  buildSceneTemplate,
  buildWorkTemplate,
} from './stage/scene-templates.js';
export {
  auditWorkSceneTemplates,
  formatOutdatedTemplatesNotice,
} from './versioning/template-versioning.js';
