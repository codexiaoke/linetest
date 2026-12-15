import { IdSchema } from '@linetest/contracts';
import { z } from 'zod';
import { PluginError } from './errors.js';

/** 当前 Linetest Plugin SDK 公开契约版本（遵循 SemVer 主次版本兼容语义）。 */
export const SDK_API_VERSION = '1.0.0';

const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const API_RANGE_PATTERN = /^\^?(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?$/;

/** 插件可扩展的四大稳定槽位类型。 */
export const PluginSlotKindSchema = z.enum([
  'media_source',
  'generative_media',
  'speech',
  'scene_pack',
]);
export type PluginSlotKind = z.infer<typeof PluginSlotKindSchema>;

/** 插件必须显式声明的最小权限集合，供宿主授权提示与安全审计使用。 */
export const PluginPermissionSchema = z.enum([
  'network',
  'read_authorized_dir',
  'media_generate',
  'speech_remote',
  'scene_render',
]);
export type PluginPermission = z.infer<typeof PluginPermissionSchema>;

/** 声明式按需激活事件：避免所有扩展在应用启动时无条件加载。 */
export const PluginActivationEventSchema = z.union([
  z.enum(['onStartup', 'onMediaSearch', 'onSpeech', 'onScenePack', 'onTool:*']),
  z.string().regex(/^onTool:[A-Za-z0-9_-]{1,64}$/, '工具激活事件必须形如 onTool:<toolName>'),
]);
export type PluginActivationEvent = z.infer<typeof PluginActivationEventSchema>;

/** 插件贡献点清单：静态声明提供的槽位、工具名、原语包或语音驱动。 */
export const PluginContributesSchema = z.strictObject({
  slots: z.array(PluginSlotKindSchema).min(1),
  tools: z.array(IdSchema).optional(),
  scenePacks: z.array(IdSchema).optional(),
  speechDrivers: z.array(IdSchema).optional(),
});
export type PluginContributes = z.infer<typeof PluginContributesSchema>;

/** 外部与内置插件共享的声明式清单契约。 */
export const PluginManifestSchema = z.strictObject({
  id: IdSchema,
  name: z.string().trim().min(1).max(80),
  version: z.string().regex(SEMVER_PATTERN, '插件 version 必须符合 SemVer 格式（如 1.0.0）'),
  apiVersion: z.string().regex(API_RANGE_PATTERN, 'apiVersion 必须形如 ^1.0 或 1.0.0'),
  description: z.string().trim().min(1).max(300),
  author: z.string().trim().min(1).max(80).optional(),
  license: z.string().trim().min(1).max(40).optional(),
  permissions: z.array(PluginPermissionSchema).default([]),
  activationEvents: z.array(PluginActivationEventSchema).min(1),
  contributes: PluginContributesSchema,
});
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

function parseMajorMinor(raw: string): readonly [number, number] | undefined {
  const match = API_RANGE_PATTERN.exec(raw.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2])];
}

/**
 * 校验插件声明的 `apiVersion` 是否与当前宿主 SDK 兼容：
 * 主版本号必须一致，且宿主次版本号不低于插件要求。
 */
export function isCompatibleApiVersion(
  required: string,
  hostVersion: string = SDK_API_VERSION,
): boolean {
  const req = parseMajorMinor(required);
  const host = parseMajorMinor(hostVersion);
  if (!req || !host) return false;
  return req[0] === host[0] && host[1] >= req[1];
}

/** 校验并规范化插件清单，失败时抛出带标准错误码的 PluginError。 */
export function validatePluginManifest(
  raw: unknown,
  hostVersion: string = SDK_API_VERSION,
): PluginManifest {
  const parsed = PluginManifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new PluginError('MANIFEST_INVALID', '插件清单格式不合法', { cause: parsed.error });
  }
  const manifest = parsed.data;
  if (!isCompatibleApiVersion(manifest.apiVersion, hostVersion)) {
    throw new PluginError(
      'API_INCOMPATIBLE',
      `插件 ${manifest.id} 要求 SDK ${manifest.apiVersion}，与当前宿主 ${hostVersion} 不兼容`,
      { pluginId: manifest.id },
    );
  }
  return manifest;
}
