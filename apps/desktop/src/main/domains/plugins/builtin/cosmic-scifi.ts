import type { PluginStatusSummary } from '@linetest/contracts';
import { COSMIC_SCIFI_PACK_PLUGIN_ID } from '../plugin-ids.js';

/** 构造内置宇宙科幻原语包的只读状态摘要。 */
export function summarizeCosmicScifiPack(): PluginStatusSummary {
  return {
    id: COSMIC_SCIFI_PACK_PLUGIN_ID,
    name: '宇宙科幻原语包',
    kind: 'scene_pack',
    description: '成片运行时内置的宇宙科幻原语包。',
    enabled: true,
    configured: true,
    publicSettings: {},
    hasSecret: false,
    tools: [],
  };
}
