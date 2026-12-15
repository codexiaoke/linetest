import { z } from 'zod';
import { SessionConfigItemSchema } from './acp.js';
import { IdSchema } from '../shared/fields.js';
import {
  DEFAULT_SPEECH_RECOGNITION_CONFIG,
  SpeechRecognitionConfigSchema,
} from '../media/recognition.js';
import { SpeechProfileSchema } from '../media/speech.js';
import { AspectRatioSchema, RationalFpsSchema } from '../shared/time.js';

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

/** 内置通道只允许宿主解析到随包入口，不参与本机 PATH 搜索。 */
export const BUILTIN_DIRECTOR: PreferredAgent = { id: 'builtin', command: 'pi-acp', args: [] };

/** 随包 Pi 对话模型的公开目录，供设置页展示；不包含认证配置或接口地址。 */
export const BuiltinProviderCatalogSchema = z.strictObject({
  piVersion: z.string().min(1),
  generatedAt: z.iso.datetime(),
  providers: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        name: z.string().min(1),
        group: z.enum(['domestic', 'international']),
        models: z
          .array(
            z.strictObject({
              id: z.string().min(1),
              name: z.string().min(1),
              supportsImages: z.boolean(),
              contextWindow: z.int().positive(),
              reasoning: z.boolean(),
            }),
          )
          .min(1),
      }),
    )
    .min(1),
});
/** 设置页可读取的目录版本与模型能力。 */
export type BuiltinProviderCatalog = z.infer<typeof BuiltinProviderCatalogSchema>;

/** 仅接受无凭据、查询串和片段的接口根地址；本地服务可使用明文 HTTP。 */
const modelEndpoint = z
  .string()
  .trim()
  .refine((value) => {
    const url = URL.parse(value);
    return (
      url &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !/[\s\\$]/u.test(value) &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    );
  }, '请输入有效的 HTTPS 接口地址，本机服务可使用 HTTP');

/** 保存与连接测试使用同一配置约束；自定义地址必填，目录成员由宿主核验。 */
const builtinDirectorFields = z.strictObject({
  provider: z.string().trim().min(1).max(128),
  supportsImages: z.boolean().optional(),
  model: z.string().trim().min(1).max(256),
  baseUrl: modelEndpoint.optional(),
  apiKey: z
    .string()
    .trim()
    .min(1)
    .max(8192)
    .regex(/^[^\s\p{Cc}]+$/u)
    .optional(),
});
/** 自定义厂商须提供根地址；原生厂商的接口与图片能力来自目录。 */
export const BuiltinDirectorConfigSchema = builtinDirectorFields.refine(
  (value) =>
    value.provider === 'openai_compatible'
      ? Boolean(value.baseUrl)
      : value.baseUrl === undefined && value.supportsImages === undefined,
  { message: '请检查所选厂商的接口地址', path: ['baseUrl'] },
);
/** 主进程持有的内置导演模型配置，严禁向渲染进程回传此对象。 */
export type BuiltinDirectorConfig = z.infer<typeof BuiltinDirectorConfigSchema>;
/** 快照只展示公开的连接参数和 Key 配置状态。 */
export const BuiltinDirectorSummarySchema = builtinDirectorFields.omit({ apiKey: true }).extend({
  apiKeyConfigured: z.boolean(),
  supportsImages: z.boolean(),
});

/** 就绪的 ACP 通道实际采用的适配器来源：系统 PATH、应用私有目录托管、应用内置或 CLI 原生内置 ACP。 */
export const AgentAdapterSourceSchema = z.enum(['system', 'managed', 'bundled', 'native']);
/** ACP 适配器来源枚举。 */
export type AgentAdapterSource = z.infer<typeof AgentAdapterSourceSchema>;

/** 单个预设 ACP 通道的本机 CLI 与适配器就绪诊断，供设置页精准提示而非笼统报找不到命令。 */
export const AgentChannelAvailabilitySchema = z.strictObject({
  id: IdSchema,
  agent: PreferredAgentSchema,
  /** 对应本机 CLI 命令名（如 codex / pi / claude / opencode / gemini）。 */
  cliCommand: IdSchema,
  /** 本机是否检测到该 CLI 本体。 */
  cliInstalled: z.boolean(),
  /** ready 可直接连接；needs_adapter 已有本机 CLI 但缺少适配器；missing_cli 未检测到本机 CLI。内置导演另诊断缺少随包文件或模型 Key。 */
  status: z.enum(['ready', 'needs_adapter', 'missing_cli', 'missing_bundle', 'missing_key']),
  /** 就绪时生效的适配器来源。 */
  adapterSource: AgentAdapterSourceSchema.optional(),
  /** 处于 needs_adapter 时是否支持由应用私有目录一键准备适配器。 */
  canPrepareAdapter: z.boolean().default(false),
  /** 是否正在应用私有目录准备适配器。 */
  preparing: z.boolean().default(false),
  /** 最近一次准备适配器失败时的错误摘要。 */
  prepareError: z.string().optional(),
});
/** 预设 ACP 通道的只读诊断摘要。 */
export type AgentChannelAvailability = z.infer<typeof AgentChannelAvailabilitySchema>;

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

/** 外部浏览器跳转仅允许不含控制字符或内嵌凭据的 http(s) 与 mailto 链接，严禁 file/javascript 等本地或脚本协议。 */
export const SafeExternalUrlSchema = z.string().refine((val) => {
  if (/[\s\\\p{Cc}]/u.test(val)) return false;
  try {
    const url = new URL(val);
    if (url.protocol === 'mailto:') return val.length > 'mailto:'.length;
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    return /^https?:\/\/[^/]/iu.test(val) && !url.username && !url.password;
  } catch {
    return false;
  }
}, '仅允许打开 http(s) 或 mailto 外部链接');

/** 更新源、发布页和下载地址仅允许使用不含内嵌凭据的 HTTPS URL。 */
export const SafeHttpsUrlSchema = z.string().refine((val) => {
  try {
    const url = new URL(val);
    return (
      /^https:\/\/[^/]/iu.test(val) &&
      !/[\s\\]/u.test(val) &&
      url.protocol === 'https:' &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}, '请输入不含账号或密码的 HTTPS 地址');

/** 系统通知总开关及导演事件、导出完成、发现更新的分类开关。 */
export const DesktopNotificationPrefsSchema = z.strictObject({
  enabled: z.boolean().default(true),
  onDirectorEvent: z.boolean().default(true),
  onExportDone: z.boolean().default(true),
  onUpdateAvailable: z.boolean().default(true),
});
/** 已填充默认值的桌面通知偏好。 */
export type DesktopNotificationPrefs = z.infer<typeof DesktopNotificationPrefsSchema>;

/** 应用更新支持稳定版和测试版两个渠道。 */
export const UpdateChannelSchema = z.enum(['stable', 'beta']);
/** 用户选择的应用更新渠道。 */
export type UpdateChannel = z.infer<typeof UpdateChannelSchema>;

/** 应用更新检查偏好，空地址使用 GitHub Releases，自定义 HTTPS 地址使用通用更新源。 */
export const DesktopUpdatePrefsSchema = z.strictObject({
  autoCheck: z.boolean().default(true),
  channel: UpdateChannelSchema.default('stable'),
  feedUrl: SafeHttpsUrlSchema.nullable().default(null),
});
/** 已填充默认值的应用更新偏好。 */
export type DesktopUpdatePrefs = z.infer<typeof DesktopUpdatePrefsSchema>;

/** 桌面生命周期偏好，关闭主窗时默认保留菜单栏托盘。 */
export const DesktopPrefsSchema = z.strictObject({
  closeToTray: z.boolean().default(true),
  notifications: DesktopNotificationPrefsSchema.default(() =>
    DesktopNotificationPrefsSchema.parse({}),
  ),
  updates: DesktopUpdatePrefsSchema.default(() => DesktopUpdatePrefsSchema.parse({})),
});
/** 已填充默认值的桌面生命周期偏好。 */
export type DesktopPrefs = z.infer<typeof DesktopPrefsSchema>;

/** 每次生成独立的默认桌面偏好，含可独立修改的通知与更新对象。 */
export function DEFAULT_DESKTOP_PREFS(): DesktopPrefs {
  return DesktopPrefsSchema.parse({});
}

/** 非空且不含空字节的绝对路径，用于持久化本机作品库根目录等磁盘位置。 */
export const AbsolutePathSchema = z
  .string()
  .min(1)
  .refine(
    (val) => !val.includes('\u0000') && (/^\//.test(val) || /^[A-Za-z]:[/\\]/.test(val)),
    '请输入有效的绝对路径',
  );

const TEMPORARY_PROJECT_PATH_PREFIXES = [
  '/tmp/',
  '/private/tmp/',
  '/var/folders/',
  '/private/var/folders/',
] as const;

const TEMPORARY_PROJECT_EXACT_PATHS = new Set(['/tmp', '/private/tmp']);

/**
 * 判断给定路径字符串是否位于常见的系统临时目录（`/tmp`、`/private/tmp`、`/var/folders`、`/private/var/folders`）。
 * 该函数不访问文件系统，供渲染层标记与主进程前置判断共用；主进程另需结合 `realpath` 与 `os.tmpdir()` 做真实路径校验。
 */
export function isTemporaryProjectPath(path: string): boolean {
  if (!path) return false;
  const normalized = path.replace(/\/+/g, '/');
  if (TEMPORARY_PROJECT_EXACT_PATHS.has(normalized)) return true;
  return TEMPORARY_PROJECT_PATH_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/** 仅保存在本机配置文件；插件参数和语音配置档可含凭据，禁止进入作品和快照。 */
export const AppConfigSchema = z.strictObject({
  uiTheme: UiThemeSchema.default('dark'),
  desktopPrefs: DesktopPrefsSchema.default(DEFAULT_DESKTOP_PREFS),
  agentPermissionMode: AgentPermissionModeSchema.default('approval_required'),
  recentWorks: z.array(RecentWorkEntrySchema).default([]),
  recentCourses: z.array(RecentWorkEntrySchema).default([]),
  /** 用户指定的默认作品库根目录（绝对路径）；未设置时由宿主回退至 ~/Movies/Linetest。 */
  projectsDirectory: AbsolutePathSchema.optional(),
  /** 用户显式指定的 FFmpeg 路径，是否为纯 LGPL 构建由宿主检查。 */
  ffmpegPath: z.string().min(1).optional(),
  preferredAgent: PreferredAgentSchema.nullable().default(null),
  /** 区分用户明确选了「自动选择」与从未选择，兼容旧配置缺省。 */
  agentSelectionExplicit: z.boolean().optional(),
  // 旧预设持久化了接口地址。单项失效时保留其余应用偏好。
  builtinDirector: BuiltinDirectorConfigSchema.optional().catch(undefined),
  builtinDisclosureAccepted: z.literal(true).optional(),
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
  /** 语音识别配置；缺省使用 OpenAI 兼容识别，保证老配置无需迁移。 */
  speechRecognition: SpeechRecognitionConfigSchema.default(DEFAULT_SPEECH_RECOGNITION_CONFIG),
  /** 仅对导演语音指令长期同意的识别端点指纹，素材转写仍须逐一确认。 */
  voiceCloudConsent: z.hash('sha256').optional(),
  // 只给应用的默认预设补推荐值，临时试看和显式编码参数仍由调用方决定。
  defaultExportPreset: ExportPresetSchema.extend({
    normalizeLoudness: z.boolean().default(true),
  }).prefault((): ExportPreset => ({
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
