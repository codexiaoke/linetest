import { z } from 'zod';
import { SessionConfigItemSchema } from './acp.js';
import { IdSchema } from './fields.js';
import { SpeechProfileSchema } from './speech.js';
import { AspectRatioSchema, RationalFpsSchema } from './time.js';

/** 全局外观偏好，系统选项由主进程解析为当前实际主题。 */
export const UiThemeSchema = z.enum(['dark', 'light', 'system']);
/**
 * ACP 智能体权限与修改卡审批档位（任何档位均严守定稿锁与作品目录边界红线）：
 * - approval_required：修改卡与敏感权限均需手动确认（默认）；
 * - auto_accept_edits：无定稿锁冲突的修改卡由宿主自动接受落盘（可撤销），命令权限仍需确认；
 * - auto：自动接受未锁定修改卡并自动放行常规工具权限；
 * - full_access：除定稿锁与路径红线外全部自动放行，适合端到端自动成片。
 */
export const AgentPermissionModeSchema = z.enum([
  'approval_required',
  'auto_accept_edits',
  'auto',
  'full_access',
]);
/** ACP 智能体权限档位类型。 */
export type AgentPermissionMode = z.infer<typeof AgentPermissionModeSchema>;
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

/** 成片的画幅、编码与混音设置，与工作台界面外观无关。 */
export const ExportPresetSchema = z.strictObject({
  aspectRatio: AspectRatioSchema,
  heightPx: z.int().positive(),
  widthPx: z.int().positive(),
  fps: RationalFpsSchema,
  format: z.literal('mp4'),
  /** 由调用方显式开启，缺省沿用原混音响度。 */
  normalizeLoudness: z.boolean().optional(),
  /** 响度归一化目标，单位为 LUFS；开启归一化且缺省时使用 -16 LUFS。 */
  targetLufs: z.number().min(-30).max(-6).optional(),
  /** 缺省优先尝试纯画布直出 VideoFrame，运行时负责检查能否使用。 */
  preferFastCanvasEncode: z.boolean().optional(),
});
/** 生成 ACP 通道配置缓存键，区分预设与同 ID 自定义命令。 */
export function agentCacheKey(agent: {
  readonly id: string;
  readonly command: string;
  readonly args: readonly string[];
}): string {
  return [agent.id, agent.command, ...agent.args].join('\u0000');
}

/** 仅保存在本机配置文件；插件参数和语音配置档可含凭据，禁止进入作品和快照。 */
export const AppConfigSchema = z.strictObject({
  uiTheme: UiThemeSchema.default('dark'),
  agentPermissionMode: AgentPermissionModeSchema.default('approval_required'),
  recentWorks: z.array(RecentWorkEntrySchema).default([]),
  recentCourses: z.array(RecentWorkEntrySchema).default([]),
  /** 用户显式指定的 FFmpeg 路径，是否为纯 LGPL 构建由宿主检查。 */
  ffmpegPath: z.string().min(1).optional(),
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
  speechProfiles: z.array(SpeechProfileSchema).default([]),
  activeSpeechProfileId: IdSchema.nullable().default(null),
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
