import { SpeechProfileSchema } from '@linetest/contracts';
import { z } from 'zod';

// 旧档自身损坏时也必须保留原文件，不能因该驱动已退役而吞掉校验错误。
const legacyProfile = SpeechProfileSchema.extend({ driver: z.literal('system_say') });

type MigrationResult =
  | { readonly status: 'noop'; readonly config: unknown }
  | { readonly status: 'migrated'; readonly config: unknown; readonly warning: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 退役驱动无法通过当前配置契约，必须在校验前清理。只替换指向旧档的默认选择，
 * 保留用户主动清空的默认档，其他字段及非法结构仍交给完整契约校验。
 */
export function migrateRawLegacySystemSayConfig(raw: unknown): MigrationResult {
  const noop = { status: 'noop', config: raw } as const;
  if (!isRecord(raw) || !Array.isArray(raw.speechProfiles)) return noop;
  const profiles: unknown[] = raw.speechProfiles;
  if (!profiles.every(isRecord)) return noop;

  const remaining: Record<string, unknown>[] = [];
  let removedActive = false;
  for (const profile of profiles) {
    if (profile.driver !== legacyProfile.shape.driver.value) {
      remaining.push(profile);
      continue;
    }
    if (!legacyProfile.safeParse(profile).success) return noop;
    if (profile.id === raw.activeSpeechProfileId) removedActive = true;
  }
  if (remaining.length === profiles.length) return noop;
  return {
    status: 'migrated',
    config: {
      ...raw,
      speechProfiles: remaining,
      ...(removedActive && {
        activeSpeechProfileId: remaining.find((profile) => profile.enabled !== false)?.id ?? null,
      }),
    },
    warning: '已移除旧版「系统免费朗读」配置，请在「设置 → 配音」配置真实配音服务。',
  };
}
