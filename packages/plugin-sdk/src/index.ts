export { AssetRecordSchema, type AssetRecord } from '@linetest/contracts';
export {
  PluginError,
  isPluginError,
  type PluginErrorCode,
  type PluginErrorOptions,
} from './errors.js';
export {
  SDK_API_VERSION,
  PluginActivationEventSchema,
  PluginContributesSchema,
  PluginManifestSchema,
  PluginPermissionSchema,
  PluginSlotKindSchema,
  isCompatibleApiVersion,
  validatePluginManifest,
  type PluginActivationEvent,
  type PluginContributes,
  type PluginManifest,
  type PluginPermission,
  type PluginSlotKind,
} from './manifest.js';
export {
  definePluginModule,
  type PluginContext,
  type PluginDisposable,
  type PluginLogger,
  type PluginModule,
} from './lifecycle.js';
export {
  type GenerativeMediaPlugin,
  type LinetestPlugin,
  type MediaSearchItem,
  type MediaSourcePlugin,
  type PluginMedia,
  type PluginTool,
  type ScenePackPlugin,
  type SpeechPlugin,
} from './plugins.js';
export {
  PluginRegistry,
  type AgentToolDefinition,
  type PluginInvocation,
  type RegisterModuleOptions,
} from './plugin-registry.js';
