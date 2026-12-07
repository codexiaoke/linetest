import { z } from 'zod';
import { SessionConfigItemSchema } from './acp.js';
import { IdSchema } from './fields.js';
import { AspectRatioSchema, RationalFpsSchema } from './time.js';

/** 全局外观偏好，系统选项由主进程解析为当前实际主题。 */
export const UiThemeSchema = z.enum(['dark', 'light', 'system']);
/** 本机 ACP 适配器的标识、可执行文件和独立参数，可单独发送到工作台。 */
export const PreferredAgentSchema = z.strictObject({
  id: IdSchema,
  command: IdSchema,
  args: z.array(z.string()).default([]),
});
/** 已填充参数列表的 ACP 启动偏好。 */
export type PreferredAgent = z.infer<typeof PreferredAgentSchema>;
/** 首页展示的最近打开或创建过的作品摘要。 */
export const RecentWorkEntrySchema = z.strictObject({
  path: IdSchema,
  title: IdSchema,
  aspectRatio: AspectRatioSchema.optional(),
  updatedAt: z.string().min(1).optional(),
});
/** 单条最近作品记录。 */
export type RecentWorkEntry = z.infer<typeof RecentWorkEntrySchema>;
/** 主进程按此顺序自动探测；工作台选择同一预设后持久化完全相同的命令与参数。 */
export const AGENT_PRESETS = [
  { id: 'codex', command: 'codex-acp', args: [] },
  { id: 'pi', command: 'pi-acp', args: [] },
  { id: 'claude', command: 'claude-agent-acp', args: [] },
  { id: 'opencode', command: 'opencode', args: ['acp'] },
  { id: 'gemini', command: 'gemini', args: ['--acp'] },
] satisfies PreferredAgent[];

/** 导出分辨率、帧率与画幅，与界面外观无关。 */
export const ExportPresetSchema = z.strictObject({
  aspectRatio: AspectRatioSchema,
  heightPx: z.int().positive(),
  widthPx: z.int().positive(),
  fps: RationalFpsSchema,
  format: z.literal('mp4'),
});
/** 生成 ACP 通道配置缓存键，区分预设与同 ID 自定义命令。 */
export function agentCacheKey(agent: {
  readonly id: string;
  readonly command: string;
  readonly args: readonly string[];
}): string {
  return [agent.id, agent.command, ...agent.args].join('\u0000');
}

/** 仅保存在本机配置文件；插件参数可含凭据，禁止进入作品和工作台快照。 */
export const AppConfigSchema = z.strictObject({
  uiTheme: UiThemeSchema.default('dark'),
  recentWorks: z.array(RecentWorkEntrySchema).default([]),
  preferredAgent: PreferredAgentSchema.nullable().default(null),
  /** 按通道缓存最近一次协商到的模型与思考深度配置，启动时立即可见并自动恢复上次选择。 */
  agentConfigCache: z.record(z.string(), z.array(SessionConfigItemSchema)).default({}),
  plugins: z
    .record(
      IdSchema,
      z.strictObject({
        enabled: z.boolean(),
        settings: z.record(z.string(), z.json()).default({}),
      }),
    )
    .default({}),
  defaultExportPreset: ExportPresetSchema.default((): ExportPreset => ({
    aspectRatio: '16:9',
    widthPx: 1920,
    heightPx: 1080,
    fps: { numerator: 30, denominator: 1 },
    format: 'mp4',
  })),
});
/** 应用偏好经过校验及默认值填充后的表示。 */
export type AppConfig = z.infer<typeof AppConfigSchema>;
/** 工作台界面外观偏好。 */
export type UiTheme = z.infer<typeof UiThemeSchema>;
/** 成片编码任务的默认设置。 */
export type ExportPreset = z.infer<typeof ExportPresetSchema>;
