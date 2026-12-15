import { z } from 'zod';
import { AssetAnalysisStatusSchema, type AssetUnderstandingDetail } from './analysis.js';
import {
  AcpSessionSchema,
  CanvasSelectionContextSchema,
  SessionConfigItemSchema,
  PromptAttachmentSchema,
  PromptReferenceSchema,
  MAX_PROMPT_ATTACHMENTS,
  MAX_PROMPT_REFERENCES,
  MAX_PROMPT_SKILLS,
} from './acp.js';
import { CaptureStateSchema, type CaptureEvents, type CaptureWindow } from './capture.js';
import { WorkCommandSchema, type WorkCommand } from './commands.js';
import { PortraitReflowWarningSchema } from './composition.js';
import {
  AgentChannelAvailabilitySchema,
  AgentPermissionModeSchema,
  BuiltinDirectorConfigSchema,
  BuiltinDirectorSummarySchema,
  type BuiltinProviderCatalog,
  DEFAULT_DESKTOP_PREFS,
  DesktopPrefsSchema,
  ExportPresetSchema,
  PreferredAgentSchema,
  RecentWorkEntrySchema,
  SafeExternalUrlSchema,
  SafeHttpsUrlSchema,
  UiThemeSchema,
} from './config.js';
import { CourseSnapshotSchema, CourseStyleTemplateSchema } from './course.js';
import { IdSchema, SafeRelativeDirSchema } from './fields.js';
import { AssetRecordSchema } from './provenance.js';
import type { SceneTemplateCategory } from './principle-templates.js';
import { freezeTree } from './readonly-tree.js';
import {
  DEFAULT_SPEECH_RECOGNITION_SUMMARY,
  SpeechRecognitionConfigSchema,
  SpeechRecognitionSummarySchema,
} from './recognition.js';
import {
  BgmPresetIdSchema,
  SpeechFailureSchema,
  SpeechProfileSchema,
  SpeechProfileSummarySchema,
} from './speech.js';
import {
  AspectRatioSchema,
  FrameIndexSchema,
  TICKS_PER_SECOND,
  TickSchema,
  TickRangeSchema,
  type AspectRatio,
} from './time.js';
import {
  SceneTemplateIdSchema,
  SfxPresetIdSchema,
  type ExportPreflight,
  type SceneTemplateId,
  type SfxPresetId,
} from './tools.js';
import { ProjectedWorkSchema, WorkDocumentSchema } from './work.js';

export {
  ExportPreflightIssueSchema,
  ExportPreflightSchema,
  SceneTemplateIdSchema,
  SfxPresetIdSchema,
  type ExportPreflight,
  type ExportPreflightIssue,
  type SceneTemplateId,
  type SfxPresetId,
} from './tools.js';

/** 命名的整片历史版本快照摘要，供界面查看与回退。 */
export const WorkSnapshotEntrySchema = z.strictObject({
  id: IdSchema,
  label: IdSchema,
  createdAt: z.iso.datetime(),
});
/** 单条历史作品快照摘要。 */
export type WorkSnapshotEntry = z.infer<typeof WorkSnapshotEntrySchema>;

/** 仅用于工作台视频预览的只读自定义媒体协议名，地址只允许携带登记素材 ID。 */
export const LINETEST_MEDIA_SCHEME = 'linetest-media' as const;

/**
 * 720p 视频预览代理的帧映射索引（v2）。
 * 数组下标为代理帧号，值为原件显示时间的整数刻度（单位 1/60,000 秒）；代理视频以首帧刻度为零点。
 * 同时固化原件像素宽高，供预览布局与放大倍率计算保持与原件一致。
 */
export const VideoProxyIndexSchema = z.strictObject({
  version: z.literal(2),
  sourceSha256: AssetRecordSchema.shape.sha256,
  /** 代理视频文件自身的 SHA-256（64 位小写十六进制）；旧版索引缺省时触发升级重新生成。 */
  proxySha256: AssetRecordSchema.shape.sha256.optional(),
  proxySizeBytes: z.int().positive(),
  sourceWidthPx: z.int().positive(),
  sourceHeightPx: z.int().positive(),
  ticksPerSecond: z.literal(TICKS_PER_SECOND),
  /** 登记时长无法描述画面尾部时另存实测视频终点。 */
  sourceVideoEndTick: TickSchema.positive().optional(),
  /** 可变帧率视频优先按实测末帧时长计算覆盖区间。 */
  lastFrameDurationTicks: TickSchema.positive().optional(),
  sourceFrameTicks: z
    .array(z.int())
    .min(1)
    .refine(
      (ticks) => ticks.every((tick, index) => index === 0 || tick > (ticks[index - 1] ?? tick)),
      '代理帧映射刻度必须严格递增',
    ),
});
/** 720p 预览代理帧映射与原件分辨率索引。 */
export type VideoProxyIndex = z.infer<typeof VideoProxyIndexSchema>;

/** 渲染进程在视频代理触发永久解码失败时向主进程上报复核的结构化载荷。 */
export const ProxyDecodeFailureReportSchema = z.strictObject({
  assetId: IdSchema,
  sourceSha256: AssetRecordSchema.shape.sha256,
});
/** 代理解码失败上报载荷。 */
export type ProxyDecodeFailureReport = z.infer<typeof ProxyDecodeFailureReportSchema>;

/** 单个视频素材在当前打开作品中的预览代理状态；仅携带轻量摘要，大帧表按需经只读桥读取。 */
export const VideoProxyStateSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('pending'),
    sourceSha256: AssetRecordSchema.shape.sha256,
  }),
  z.strictObject({
    status: z.literal('ready'),
    sourceSha256: AssetRecordSchema.shape.sha256,
    sourceWidthPx: z.int().positive(),
    sourceHeightPx: z.int().positive(),
    frameCount: z.int().positive(),
  }),
  z.strictObject({
    status: z.literal('unavailable'),
    sourceSha256: AssetRecordSchema.shape.sha256,
    reason: z.string().min(1),
  }),
  z.strictObject({
    status: z.literal('failed'),
    sourceSha256: AssetRecordSchema.shape.sha256,
    reason: z.string().min(1),
  }),
]);
/** 视频素材预览代理状态。 */
export type VideoProxyState = z.infer<typeof VideoProxyStateSchema>;

/** 后台任务按状态携带进度、结果或失败原因；导出任务保留对应作品快照身份。 */
export const JobRecordSchema = z.strictObject({
  id: IdSchema,
  kind: z.enum(['ingest', 'prepare', 'generate', 'inspect_frames', 'export']),
  title: IdSchema,
  snapshotId: IdSchema.optional(),
  state: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('queued') }),
    z.strictObject({ status: z.literal('running'), progress: z.number().min(0).max(1) }),
    z.strictObject({ status: z.literal('completed'), outputPath: IdSchema.optional() }),
    z.strictObject({ status: z.literal('failed'), message: IdSchema }),
    z.strictObject({ status: z.literal('cancelled') }),
  ]),
});
/** 主进程展开的绝对刻度与左闭右开帧区间；失去语义目标的引用保留给创作者复核。 */
export const ResolvedTimelineSchema = z.strictObject({
  clips: z.array(
    z
      .strictObject({
        clipId: IdSchema,
        trackId: IdSchema,
        range: TickRangeSchema,
        startFrame: FrameIndexSchema,
        endFrame: FrameIndexSchema,
      })
      .refine((clip) => clip.endFrame >= clip.startFrame, '结束帧早于开始帧'),
  ),
  unresolved: z.array(
    z.strictObject({ clipId: IdSchema, targetClipId: IdSchema, cueId: IdSchema }),
  ),
});
/** 暴露给工作台设置页的插件非敏感状态摘要；严禁包含 apiKey 等凭据明文。 */
export const PluginStatusSummarySchema = z.strictObject({
  id: IdSchema,
  name: IdSchema,
  kind: z.enum(['media_source', 'generative_media', 'speech', 'scene_pack']),
  description: z.string(),
  enabled: z.boolean(),
  configured: z.boolean(),
  publicSettings: z.record(z.string(), z.string()).default({}),
  hasSecret: z.boolean().default(false),
  tools: z.array(IdSchema).default([]),
});
/** 单个插件的安全摘要类型。 */
export type PluginStatusSummary = z.infer<typeof PluginStatusSummarySchema>;

/** 内置 3D / Canvas 2D 场景模板元数据目录，供左侧元素库分组展示与主进程生成代码复用。 */
export const SCENE_TEMPLATE_CATALOG = [
  {
    id: 'three_hero_stage',
    category: 'stage',
    label: '3D 泛光舞台',
    description: 'Three.js PBR 金属几何体 + 能量光环 + 粒子星河 + UnrealBloom 泛光',
    runtime: 'three',
    durationTicks: 300_000,
  },
  {
    id: 'canvas_blueprint_orbit',
    category: 'stage',
    label: '蓝图粒子动效',
    description: 'Canvas 2D 工程制图网格 + 3D 线框投影 + 坐标 HUD 与动态标题',
    runtime: 'canvas2d',
    durationTicks: 240_000,
  },
  {
    id: 'canvas_corkboard_stage',
    category: 'stage',
    label: '软木板天平舞台',
    description: 'Canvas 2D 暖木射灯软木板 + 物理阻尼木质天平跷跷板，适合取舍对比与故事叙事',
    runtime: 'canvas2d',
    durationTicks: 240_000,
  },
  {
    id: 'canvas_wish_pond_stage',
    category: 'stage',
    label: '星夜许愿池舞台',
    description: 'Canvas 2D 2.5D 星月夜空 + 暖光路灯 + 喷泉许愿池与图标陈列架，适合开场引入',
    runtime: 'canvas2d',
    durationTicks: 240_000,
  },
  {
    id: 'canvas_chapter_title',
    category: 'stage',
    label: '动效章节片头',
    description: 'Canvas 2D 矢量图标徽章 + 弹性标题展开 + 底部字幕净空，适合开场钩子与章节转折',
    runtime: 'canvas2d',
    durationTicks: 180_000,
  },
  {
    id: 'canvas_metric_hero',
    category: 'stage',
    label: '核心数据反差卡',
    description: 'Canvas 2D 前后指标并排反差对比 + 进度条与涨幅胶囊，横竖屏自适应',
    runtime: 'canvas2d',
    durationTicks: 240_000,
  },
  {
    id: 'canvas_flow_pipeline',
    category: 'stage',
    label: '四步链路流光图',
    description: 'Canvas 2D 四节点矢量图标卡片 + 动态光脉冲连线，适合架构与流程拆解',
    runtime: 'canvas2d',
    durationTicks: 240_000,
  },
  {
    id: 'principle_token_stream',
    category: 'principle',
    label: 'Token 序列流水线',
    description:
      '参数化逐词生成与并行验收动画：前文输入、因果箭头、单步计时、通过/拒绝/补采着色与汇总',
    runtime: 'canvas2d',
    durationTicks: 360_000,
  },
  {
    id: 'principle_formula_stage',
    category: 'principle',
    label: '公式推演舞台',
    description:
      '参数化大字号公式舞台：支持上下标渲染、逐项点亮、引线注释与最终结论高亮，横竖屏自适应',
    runtime: 'canvas2d',
    durationTicks: 300_000,
  },
  {
    id: 'principle_matrix_grid',
    category: 'principle',
    label: '矩阵与掩码网格',
    description:
      '参数化正方格矩阵与掩码演示：支持因果掩码、分区框选着色、按行/列/对角/分区逐步点亮与图例',
    runtime: 'canvas2d',
    durationTicks: 360_000,
  },
  {
    id: 'principle_distribution_compare',
    category: 'principle',
    label: '分布对比与残差',
    description:
      '参数化概率分布对比与残差归一化：支持并排柱状/堆叠比例条、高亮注释与 max(0, a−b) 归一化动画',
    runtime: 'canvas2d',
    durationTicks: 360_000,
  },
  {
    id: 'principle_param_sweep',
    category: 'principle',
    label: '参数扫描曲线',
    description:
      '参数化多曲线扫描与最优点标注：按路径长度平滑描线、实时游标大字读数、区间带与横竖屏自适应',
    runtime: 'canvas2d',
    durationTicks: 360_000,
  },
  {
    id: 'principle_timeline_bars',
    category: 'principle',
    label: '时间线与甘特对比',
    description:
      '参数化多泳道执行时序与上下同比例尺对比：自动算总时长与加速比、防溢出段标、时间游标与横竖屏适配',
    runtime: 'canvas2d',
    durationTicks: 360_000,
  },
  {
    id: 'overlay_keyword_pop',
    category: 'overlay',
    label: '关键词跳字弹卡',
    description: '在实拍画面边缘弹出关键词、徽章和简短标注',
    runtime: 'canvas2d',
    durationTicks: 150_000,
  },
  {
    id: 'overlay_talking_callout',
    category: 'overlay',
    label: '口播侧边要点卡',
    description: '在人物身侧随口播节奏逐条展示要点',
    runtime: 'canvas2d',
    durationTicks: 300_000,
  },
  {
    id: 'overlay_vlog_title',
    category: 'overlay',
    label: 'Vlog 电影片名',
    description: '在实拍片头叠加电影片名、副标与章节信息',
    runtime: 'canvas2d',
    durationTicks: 4 * TICKS_PER_SECOND,
  },
  {
    id: 'overlay_location_stamp',
    category: 'overlay',
    label: '旅行地点邮戳',
    description: '用细竖线标出拍摄地点、时间和沿途注记',
    runtime: 'canvas2d',
    durationTicks: 3.5 * TICKS_PER_SECOND,
  },
  {
    id: 'overlay_letterbox_caption',
    category: 'overlay',
    label: '宽银幕电影黑边',
    description: '沿画面上下边缘升起黑边，可在下沿标注胶片、短句和日期',
    runtime: 'canvas2d',
    durationTicks: 5 * TICKS_PER_SECOND,
  },
  {
    id: 'overlay_camera_rec',
    category: 'overlay',
    label: '复古电影机取景框',
    description: '叠加取景角标、录制时间码和曝光参数',
    runtime: 'canvas2d',
    durationTicks: 4 * TICKS_PER_SECOND,
  },
  {
    id: 'overlay_polaroid_note',
    category: 'overlay',
    label: '拍立得手帐便签',
    description: '在画面留白处贴上旅行手记和日期',
    runtime: 'canvas2d',
    durationTicks: 3.5 * TICKS_PER_SECOND,
  },
  {
    id: 'overlay_chapter_card',
    category: 'overlay',
    label: '电影章节转场卡',
    description: '用章节号、细金线和片名标出旅程转场',
    runtime: 'canvas2d',
    durationTicks: 3 * TICKS_PER_SECOND,
  },
] as const satisfies readonly {
  readonly id: SceneTemplateId;
  readonly category: SceneTemplateCategory;
  readonly label: string;
  readonly description: string;
  readonly runtime: 'three' | 'canvas2d';
  readonly durationTicks: number;
}[];

/** 内置程序化微音效目录，统一 16-bit 48kHz PCM WAV 合成与音轨混音导出。 */
export const SFX_PRESET_CATALOG = [
  {
    id: 'pop',
    label: '弹出气泡',
    description: '轻快弹性上滑音，适合卡片、贴纸与角色弹入',
    durationTicks: 10_800,
  },
  {
    id: 'whoosh',
    label: '切场风声',
    description: '柔和滤波扫频，适合推拉转场与大卡片滑入',
    durationTicks: 21_600,
  },
  {
    id: 'ding',
    label: '灵光叮声',
    description: '清脆泛音钟声，适合灵感灯泡、重点揭晓与结论点亮',
    durationTicks: 33_000,
  },
  {
    id: 'check',
    label: '任务打勾',
    description: '清亮上行双音，适合待办勾选、通过验收与状态确认',
    durationTicks: 16_800,
  },
  {
    id: 'type',
    label: '轻快敲键',
    description: '短促木质击键声，适合打字机文字与代码步进',
    durationTicks: 7_200,
  },
  {
    id: 'click',
    label: '鼠标点击',
    description: '鼠标按下和弹起的短促双响',
    durationTicks: 4_800,
  },
  {
    id: 'swoosh',
    label: '荧光笔扫过',
    description: '高频柔和擦划声，适合荧光笔高亮、花括号与下划线绘制',
    durationTicks: 18_000,
  },
  {
    id: 'stamp',
    label: '印章落印',
    description: '低频扎实闷击，适合印章盖下与关键结论定锤',
    durationTicks: 13_200,
  },
  {
    id: 'chime',
    label: '收尾和弦',
    description: '温暖大三和弦铃音，适合章节收束与片尾总结',
    durationTicks: 48_000,
  },
  {
    id: 'marker',
    label: '荧光笔划过',
    description: '笔尖擦过纸面，适合圈画文档重点',
    durationTicks: 19_200,
  },
  {
    id: 'paper_flip',
    label: '纸卡翻动',
    description: '纸页翻起后轻落桌面，适合档案与白板卡片切换',
    durationTicks: 16_800,
  },
  {
    id: 'impact',
    label: '低音冲击',
    description: '低音迅速下潜，适合开场、数字落下与重大转折',
    durationTicks: 33_000,
  },
  {
    id: 'riser',
    label: '悬念上扬',
    description: '气流与和声渐强，适合揭晓前蓄势',
    durationTicks: 57_000,
  },
  {
    id: 'alert',
    label: '风控警报',
    description: '两声短促提示，适合异常标红与风险提醒',
    durationTicks: 25_200,
  },
  {
    id: 'glitch',
    label: '数字故障',
    description: '断续电子噪点，适合信号中断与异常切换',
    durationTicks: 14_400,
  },
  {
    id: 'bubble',
    label: '消息气泡',
    description: '水滴双音弹起，适合聊天消息出现',
    durationTicks: 12_000,
  },
  {
    id: 'shutter',
    label: '快门定格',
    description: '机械快门开合，适合截图与证据定格',
    durationTicks: 10_800,
  },
] as const satisfies readonly {
  readonly id: SfxPresetId;
  readonly label: string;
  readonly description: string;
  readonly durationTicks: number;
}[];

/** 软件更新可来自 GitHub Releases 或用户配置的通用 HTTPS 更新源。 */
export const AppUpdateSourceSchema = z.enum(['github', 'generic']);
/** 本次软件更新检查所使用的来源。 */
export type AppUpdateSource = z.infer<typeof AppUpdateSourceSchema>;

/** 软件更新检查各阶段的快照，下载和发布页地址仅在发现更新时提供。 */
export const AppUpdateStateSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('idle') }),
  z.strictObject({ status: z.literal('checking'), checkedAt: z.string().optional() }),
  z.strictObject({
    status: z.literal('up_to_date'),
    checkedAt: z.string(),
    source: AppUpdateSourceSchema,
    latestVersion: z.string().min(1),
  }),
  z.strictObject({
    status: z.literal('available'),
    checkedAt: z.string(),
    source: AppUpdateSourceSchema,
    latestVersion: z.string().min(1),
    publishedAt: z.string().optional(),
    releaseNotes: z.string().optional(),
    downloadUrl: SafeHttpsUrlSchema,
    releasePageUrl: SafeHttpsUrlSchema.optional(),
    canAutoInstall: z.boolean(),
  }),
  z.strictObject({
    status: z.literal('error'),
    checkedAt: z.string(),
    message: z.string().min(1),
  }),
]);
/** 按状态区分的应用更新检查结果。 */
export type AppUpdateState = z.infer<typeof AppUpdateStateSchema>;

/** 输入框 `/` 菜单可用的导演技能摘要（内置题材、专项能力与用户自定义技能）。 */
export const DirectorSkillSummarySchema = z.strictObject({
  id: IdSchema,
  label: z.string().trim().min(1),
  description: z.string().trim().min(1),
  category: z.enum(['genre', 'capability', 'custom']),
});
export type DirectorSkillSummary = z.infer<typeof DirectorSkillSummarySchema>;

/** 作品级授权素材目录摘要（不向渲染进程暴露宿主绝对路径）。 */
export const AuthorizedFolderSummarySchema = z.strictObject({
  id: IdSchema,
  name: z.string().trim().min(1),
  mediaCount: z.int().nonnegative(),
  docCount: z.int().nonnegative(),
  source: z.enum(['work', 'library']).default('work'),
});
export type AuthorizedFolderSummary = z.infer<typeof AuthorizedFolderSummarySchema>;

/** 输入框选文件/拖入文件或文件夹后的标准化接收结果。 */
export const ComposerIntakeResultSchema = z.strictObject({
  assets: z
    .array(
      z.strictObject({
        assetId: IdSchema,
        label: z.string().min(1),
        kind: z.enum(['video', 'image', 'audio']),
      }),
    )
    .default([]),
  documents: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        text: z.string().min(1),
        bytes: z.int().nonnegative(),
      }),
    )
    .default([]),
  folders: z.array(AuthorizedFolderSummarySchema).default([]),
  skipped: z.array(z.string()).default([]),
});
export type ComposerIntakeResult = z.infer<typeof ComposerIntakeResultSchema>;

/** 导演技能热加载的目录、覆盖主题、自定义技能与最近刷新结果。 */
export const DirectorSkillsStateSchema = z.strictObject({
  overridesDir: z.string(),
  overriddenTopics: z.array(z.string().min(1)).default([]),
  customSkills: z.array(z.string().min(1)).default([]),
  availableSkills: z.array(DirectorSkillSummarySchema).optional(),
  lastReloadedAt: z.string().min(1).nullable().default(null),
  errors: z.array(z.string()).default([]),
});
/** 已填充默认值的导演技能热加载状态。 */
export type DirectorSkillsState = z.infer<typeof DirectorSkillsStateSchema>;

/** 空工作台、正式作品与待审投影互斥；解析后的时间轴始终对应当前展示的作品。 */
export const WorkbenchSnapshotSchema = z
  .strictObject({
    /** 桌面应用的当前版本，与作品文件版本独立。 */
    appVersion: z.string().min(1).default('0.1.0'),
    /** 主进程持久化的桌面生命周期偏好。 */
    desktopPrefs: DesktopPrefsSchema.default(DEFAULT_DESKTOP_PREFS),
    /** 当前的应用更新检查状态。 */
    updateState: AppUpdateStateSchema.default({ status: 'idle' }),
    /** 当前的导演技能热加载状态。 */
    skillsState: DirectorSkillsStateSchema.default(() =>
      DirectorSkillsStateSchema.parse({ overridesDir: '' }),
    ),
    /** 当前作品已授权给导演浏览与按需导入的本地素材文件夹列表。 */
    authorizedFolders: z.array(AuthorizedFolderSummarySchema).optional(),
    view: z.discriminatedUnion('status', [
      z.strictObject({ status: z.literal('empty') }),
      z.strictObject({
        status: z.literal('base'),
        workDirectory: IdSchema.optional(),
        work: WorkDocumentSchema,
        timeline: ResolvedTimelineSchema,
      }),
      z
        .strictObject({
          status: z.literal('preview'),
          /** 试看可能比正式作品长，发语音批注前据此提示只有试看才存在的区间。 */
          baseDurationTicks: TickSchema.nonnegative().optional(),
          cardId: IdSchema.optional(),
          planId: IdSchema.optional(),
          workDirectory: IdSchema.optional(),
          work: ProjectedWorkSchema,
          timeline: ResolvedTimelineSchema,
        })
        .refine((v) => !!v.cardId !== !!v.planId, '试看须指定一张卡或一个方案'),
    ]),
    capture: CaptureStateSchema.default({ status: 'idle' }),
    // 悬浮窗以开拍时的播放头定位提词。入轨结果供工作台精确选中刚保存的片段。
    captureInsertAtTick: TickSchema.nonnegative().optional(),
    lastCapturedClipId: IdSchema.optional(),
    captureError: z.string().optional(),
    snapshots: z.array(WorkSnapshotEntrySchema).default([]),
    recentWorks: z.array(RecentWorkEntrySchema).default([]),
    /** 课程可单独打开，尚未选课节时工作台仍可展示课程总览。 */
    course: CourseSnapshotSchema.nullable().default(null),
    recentCourses: z.array(RecentWorkEntrySchema).default([]),
    /** 宿主解析后的默认作品库目录（未配置偏好时回退为 ~/Movies/Linetest）。 */
    projectsDirectory: z.string().default(''),
    ffmpegPath: z.string().nullable().default(null),
    /** 只下发对话框需要的响度偏好，旧预设未记录时推荐开启。 */
    normalizeLoudness: z.boolean().default(true),
    /** 本机跨作品分析缓存的文件总字节数，尚未统计时省略。 */
    analysisCacheBytes: z.int().nonnegative().optional(),
    // 每次跨课节定位有独立回执，打开设置后返回也不会重复定位。
    pendingSeekTick: TickSchema.nonnegative().optional(),
    pendingSeekId: IdSchema.optional(),
    /** 竖屏自动重排留下的待复核条目。 */
    portraitWarnings: z.array(PortraitReflowWarningSchema).default([]),
    /** 最近一次多选或拖入时跳过的文件数，不含目录和文件名。 */
    importNotice: z.string().optional(),
    /** 正式登记素材的后台分析进度；旧快照缺省为空。 */
    assetAnalysis: z.record(IdSchema, AssetAnalysisStatusSchema).default({}),
    /** 当前打开作品中各视频素材的 720p 预览代理状态，键为已登记素材 ID。 */
    videoProxies: z.record(IdSchema, VideoProxyStateSchema).default({}),
    undoCount: z.int().nonnegative(),
    redoCount: z.int().nonnegative(),
    session: AcpSessionSchema,
    preferredAgent: PreferredAgentSchema.nullable().default(null),
    builtinDirector: BuiltinDirectorSummarySchema.optional(),
    builtinDisclosureAccepted: z.literal(true).optional(),
    agentPermissionMode: AgentPermissionModeSchema.default('approval_required'),
    detectedAgents: z.array(PreferredAgentSchema).default([]),
    /** 各预设 ACP 通道的本机 CLI 与适配器就绪诊断（含内置接管与待一键准备状态）。 */
    agentAvailability: z.array(AgentChannelAvailabilitySchema).default([]),
    /** 各本机 ACP 通道的本地缓存配置（模型、思考深度与高级选项），供选择器 0ms 瞬切浏览。 */
    agentConfigs: z.record(z.string(), z.array(SessionConfigItemSchema)).default({}),
    /** 主进程 PluginHost 管理的扩展插件非敏感状态与公开配置。 */
    plugins: z.array(PluginStatusSummarySchema).default([]),
    /** 语音配置只以公开摘要跨进程下发。 */
    speechProfiles: z.array(SpeechProfileSummarySchema).default([]),
    activeSpeechProfileId: IdSchema.nullable().default(null),
    /** 旧版 mcp_speech 插件配置自动迁移失败时的只读告警（绝不含凭据）。 */
    speechMigrationWarning: z.string().optional(),
    /** 语音识别后端的脱敏公开摘要与最近一次连接测试状态，绝不含密钥明文。 */
    speechRecognition: SpeechRecognitionSummarySchema.default(DEFAULT_SPEECH_RECOGNITION_SUMMARY),
    jobs: z.array(JobRecordSchema),
    /** 作品或课程封面发生变化时递增，供首页与课程总览即时刷新缩略图缓存。 */
    coverRevision: z.int().nonnegative().default(0),
    /** 当前打开的作品是否已设置自定义封面，供工具栏菜单决定是否展示恢复默认首帧。 */
    currentWorkHasCustomCover: z.boolean().default(false),
    uiTheme: z.enum(['dark', 'light']),
  })
  .transform(freezeTree);
/** 渲染进程收到的深只读快照。 */
export type WorkbenchSnapshot = z.infer<typeof WorkbenchSnapshotSchema>;
/** 与当前展示作品配对的绝对时间轴视图。 */
export type ResolvedTimeline = z.infer<typeof ResolvedTimelineSchema>;
/** 一项可观察的后台任务。 */
export type JobRecord = z.infer<typeof JobRecordSchema>;

/** 封面归属类型：单集作品或系列课程。 */
export const ProjectCoverKindSchema = z.enum(['work', 'course']);
/** 封面归属类型。 */
export type ProjectCoverKind = z.infer<typeof ProjectCoverKindSchema>;

/** 首页与课程总览展示的封面载荷：来源区分创作者自定义图片与自动抽取的默认首帧。 */
export const ProjectCoverSchema = z.strictObject({
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  bytes: z.instanceof(Uint8Array),
  source: z.enum(['custom', 'first_frame']),
});
/** 解析后的项目封面二进制与来源。 */
export type ProjectCover = z.infer<typeof ProjectCoverSchema>;

/** 媒体窄桥只传输登记素材的二进制内容及其受支持的类型。 */
export const AssetBinarySchema = z.strictObject({
  mimeType: z.enum([
    'image/png',
    'image/jpeg',
    'image/webp',
    'video/mp4',
    'video/quicktime',
    'video/webm',
    'audio/wav',
    'audio/mpeg',
    'audio/mp4',
    'audio/aac',
    'audio/ogg',
  ]),
  bytes: z.instanceof(Uint8Array),
});

// 工作台允许审校与时间轴高频微调命令；变量/精华版/画幅/主题/原语改写与新自定义画面仍须经导演修改卡审阅。
const workbenchDirectCommands = new Set<WorkCommand['type']>([
  'lock_clip',
  'unlock_clip',
  'switch_take',
  'add_annotation',
  'update_annotation',
  'update_asset',
  'move_clip',
  'trim_clip',
  'split_clip',
  'remove_clip',
  'add_clip',
  'set_anchor',
  'add_track',
  'remove_track',
  'set_track_audio',
  'add_transition',
  'update_transition',
  'remove_transition',
  'add_effect',
]);
const reviewCommandSchema = WorkCommandSchema.refine(
  (c) => workbenchDirectCommands.has(c.type),
  '此编辑须通过导演修改卡审阅',
);

// 首次发送前作品可能尚无对话，缺省只能匹配同样未创建对话的空态。
const voiceScope = { workId: IdSchema, conversationId: IdSchema.optional() };
const voiceNoteScope = {
  ...voiceScope,
  /** 按下时冻结单卡或方案 ID。仅在同一试看里允许直接引用超出正式片尾的位置。 */
  previewId: IdSchema.optional(),
  direct: z.literal(true).optional(),
};

/** 渲染进程通过固定结构化请求发起用户操作；审校命令与修改卡拥有不同的入口。 */
export const DesktopRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('retry_asset_analysis'), assetId: IdSchema }),
  z.strictObject({ type: z.literal('transcribe_asset'), assetId: IdSchema }),
  /** 拖入内置透明包装、原理模板或 3D 舞台到作品 scenes/ 并插入时间轴片段。 */
  z.strictObject({
    type: z.literal('insert_scene_template'),
    templateId: SceneTemplateIdSchema,
    startTick: TickSchema.nonnegative(),
    trackId: IdSchema.optional(),
    newTrack: z.boolean().optional(),
  }),
  /** 拖入内置氛围底乐：确定性合成归档 WAV 并插入音频轨。 */
  z.strictObject({
    type: z.literal('insert_bgm_preset'),
    presetId: BgmPresetIdSchema,
    startTick: TickSchema.nonnegative().optional(),
    trackId: IdSchema.optional(),
    loopToEnd: z.boolean().optional(),
  }),
  /** 拖入内置微音效：确定性合成归档 WAV 并插入音频轨。 */
  z.strictObject({
    type: z.literal('insert_sfx'),
    sfxId: SfxPresetIdSchema,
    startTick: TickSchema.nonnegative(),
    trackId: IdSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('create_work'),
    directory: IdSchema.optional(),
    /** 设为 true 且未显式指定目录时，自动在默认作品库下创建唯一子目录，免去系统目录弹框。 */
    useDefaultLibrary: z.boolean().optional(),
    title: IdSchema,
    aspectRatio: AspectRatioSchema.optional(),
  }),
  z.strictObject({ type: z.literal('open_work'), directory: IdSchema.optional() }),
  z.strictObject({ type: z.literal('close_work') }),
  z.strictObject({
    type: z.literal('create_course'),
    directory: IdSchema.optional(),
    title: IdSchema,
    description: z.string().optional(),
    styleTemplate: CourseStyleTemplateSchema.optional(),
  }),
  z.strictObject({ type: z.literal('open_course'), directory: IdSchema.optional() }),
  z.strictObject({ type: z.literal('close_course') }),
  z.strictObject({
    type: z.literal('create_course_episode'),
    title: IdSchema,
    relativeDir: SafeRelativeDirSchema.optional(),
    summary: z.string().optional(),
    inheritStyle: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('open_course_episode'),
    episodeId: IdSchema,
    /** 跨集出处跳转在目标课节的时间轴中定位，单位为 Tick。 */
    seekToTick: TickSchema.nonnegative().optional(),
  }),
  /** 缺省课节 ID 时，两种风格操作都以当前课节为目标。 */
  z.strictObject({ type: z.literal('apply_course_style'), episodeId: IdSchema.optional() }),
  z.strictObject({ type: z.literal('scan_course_provenance') }),
  z.strictObject({
    type: z.literal('save_course_style_template'),
    episodeId: IdSchema.optional(),
  }),
  z.strictObject({ type: z.literal('remove_recent_course'), path: IdSchema }),
  /** 弹出系统目录选择框更改默认作品库位置，拒绝系统临时目录后原子写入偏好。 */
  z.strictObject({ type: z.literal('choose_projects_directory') }),
  z.strictObject({ type: z.literal('set_ffmpeg_path'), path: z.string().nullable() }),
  z.strictObject({
    type: z.literal('start_capture'),
    windowId: z.int().positive(),
    pid: z.int().positive().optional(),
    countdownSeconds: z.int().min(0).max(5).default(3),
    autoCursor: z.boolean().default(true),
    autoZoom: z.boolean().default(false),
    windowTitle: IdSchema,
    insertAtTick: TickSchema.nonnegative().optional(),
  }),
  z.strictObject({
    type: z.literal('stop_capture'),
    autoCursor: z.boolean().optional(),
    autoZoom: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal('cancel_capture') }),
  z.strictObject({ type: z.literal('retake_capture') }),
  z.strictObject({ type: z.literal('remove_recent_work'), path: IdSchema }),
  /** 为单集作品或系列课程设置自定义封面；缺省 filePath 时由宿主弹出本地图片选择器。 */
  z.strictObject({
    type: z.literal('set_project_cover'),
    kind: ProjectCoverKindSchema,
    directory: IdSchema,
    filePath: IdSchema.optional(),
  }),
  /** 移除单集作品或系列课程的自定义封面，恢复使用默认第一帧。 */
  z.strictObject({
    type: z.literal('clear_project_cover'),
    kind: ProjectCoverKindSchema,
    directory: IdSchema,
  }),
  /** 将当前打开作品的指定帧渲染并保存为该作品的自定义封面。 */
  z.strictObject({
    type: z.literal('set_work_cover_frame'),
    frameIndex: FrameIndexSchema,
  }),
  z.strictObject({ type: z.literal('create_snapshot'), label: IdSchema }),
  z.strictObject({ type: z.literal('restore_snapshot'), snapshotId: IdSchema }),
  z.strictObject({
    type: z.literal('start_export'),
    preset: ExportPresetSchema.optional(),
    outputPath: IdSchema.optional(),
  }),
  /** 按当前作品已完成的导出任务 ID 在系统文件管理器中定位导出的成片文件。 */
  z.strictObject({
    type: z.literal('reveal_exported_file'),
    jobId: IdSchema,
  }),
  z
    .strictObject({
      type: z.literal('import_asset'),
      filePath: IdSchema.optional(),
      /** 从文件管理器拖入的一批本地文件，仅入库。 */
      filePaths: z.array(IdSchema).min(1).optional(),
      insertAtTick: TickSchema.nonnegative().optional(),
      trackId: IdSchema.optional(),
    })
    .refine(
      (req) => !req.filePaths || (!req.filePath && req.insertAtTick === undefined && !req.trackId),
      '批量导入只支持添加到素材库',
    ),
  /** 完整语音配置由设置页单向提交给主进程，凭据由本机配置保存。 */
  z.strictObject({
    type: z.literal('save_speech_profile'),
    profile: SpeechProfileSchema,
    preserveSecret: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal('delete_speech_profile'), profileId: IdSchema }),
  z.strictObject({ type: z.literal('set_active_speech_profile'), profileId: IdSchema.nullable() }),
  /** 识别方式与可选云端参数一次写入。凭据仍只存入 plugins.openai_speech，省略 cloud 不改原配置。 */
  z
    .strictObject({
      type: z.literal('save_speech_recognition'),
      config: SpeechRecognitionConfigSchema,
      cloud: z
        .strictObject({ apiKey: z.string(), baseUrl: z.string(), asrModel: z.string() })
        .optional(),
    })
    .refine((request) => !request.cloud || request.config.driver === 'openai_plugin'),
  /** 只测试已保存的服务：本机查询工具列表，云端 GET /models，均不发送录音。 */
  z.strictObject({ type: z.literal('test_speech_recognition') }),
  z.strictObject({ type: z.literal('revoke_voice_cloud_consent') }),
  z.strictObject({ type: z.literal('cancel_voice_input'), requestId: IdSchema }),
  /** 录音请求携带 WAV 数据和作品绝对起点，素材归档与自动对齐由主进程处理。 */
  z.strictObject({
    type: z.literal('save_recorded_voice'),
    wavBase64: z.string().min(1),
    startTick: TickSchema.nonnegative(),
    clipId: IdSchema.optional(),
    trackId: IdSchema.optional(),
    text: z.string().optional(),
    autoAlign: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('export_subtitles'),
    format: z.enum(['srt', 'vtt']).default('srt'),
    outputPath: IdSchema.optional(),
    bilingual: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal('cancel_job'), jobId: IdSchema }),
  z.strictObject({ type: z.literal('command'), command: reviewCommandSchema }),
  // 批量定稿也要逐项核对权限，整组原子提交。
  z.strictObject({ type: z.literal('commands'), commands: z.array(reviewCommandSchema).min(1) }),
  z.strictObject({ type: z.literal('undo') }),
  z.strictObject({ type: z.literal('redo') }),
  z
    .strictObject({
      type: z.literal('review_plan'),
      planId: IdSchema,
      action: z.enum(['preview', 'end_preview', 'accept']),
      // 快照发出后有卡追加、被取代或退出审阅时，不能悄悄接受另一组卡。
      cardIds: z.array(IdSchema).min(1).optional(),
      reviewVersion: z.hash('sha256').optional(),
    })
    .refine((v) => v.action === 'end_preview' || !!v.cardIds, '请核对待审卡号')
    .refine((v) => v.action !== 'accept' || !!v.reviewVersion, '缺少方案版本，请重新审阅'),
  z
    .strictObject({
      type: z.literal('review_card'),
      cardId: IdSchema,
      action: z.enum(['preview', 'end_preview', 'accept', 'reject', 'undo']),
      reviewVersion: z.hash('sha256').optional(),
      /** 逐张接受散卡时，宿主只允许本批已成功的连续步骤推进正式作品。 */
      acceptedBefore: z.array(IdSchema).optional(),
    })
    .refine((v) => v.action !== 'accept' || !!v.reviewVersion, '缺少修改卡版本，请重新审阅'),
  z.strictObject({
    type: z.literal('tune_card'),
    cardId: IdSchema,
    paramId: IdSchema,
    value: z.union([z.string(), z.number(), z.boolean()]),
  }),
  z.strictObject({
    type: z.literal('send_prompt'),
    text: z.string(),
    selection: CanvasSelectionContextSchema.optional(),
    /** 仅边看边说提交位置；正文取发送时的指令，由宿主生成待办批注和引用。 */
    voiceNote: z
      .union([
        z.strictObject({
          ...voiceNoteScope,
          frameIndex: FrameIndexSchema,
          region: CanvasSelectionContextSchema.shape.region,
        }),
        z.strictObject({ ...voiceNoteScope, range: TickRangeSchema }),
      ])
      .optional(),
    references: z.array(PromptReferenceSchema).max(MAX_PROMPT_REFERENCES).optional(),
    skills: z.array(IdSchema).max(MAX_PROMPT_SKILLS).optional(),
    attachments: z.array(PromptAttachmentSchema).max(MAX_PROMPT_ATTACHMENTS).optional(),
  }),
  z.strictObject({
    type: z.literal('remove_authorized_folder'),
    folderId: IdSchema,
  }),
  z.strictObject({ type: z.literal('cancel_prompt') }),
  z.strictObject({
    type: z.literal('reset_session'),
    clearHistory: z.boolean().default(true),
  }),
  z.strictObject({ type: z.literal('create_conversation') }),
  z.strictObject({ type: z.literal('select_conversation'), conversationId: IdSchema }),
  z.strictObject({ type: z.literal('delete_conversation'), conversationId: IdSchema }),
  z.strictObject({
    type: z.literal('configure_plugin'),
    pluginId: IdSchema,
    enabled: z.boolean(),
    settings: z.record(z.string(), z.string()).default({}),
  }),
  /** 素材范围由宿主持有的请求卡决定，界面不能自带路径或改写同意名单。 */
  z.discriminatedUnion('action', [
    z.strictObject({
      type: z.literal('user_request_response'),
      requestId: IdSchema,
      action: z.enum(['pick', 'consent', 'decline']),
    }),
    z.strictObject({
      type: z.literal('user_request_response'),
      requestId: IdSchema,
      action: z.literal('recorded'),
      wavBase64: z.string().min(1),
    }),
    z.strictObject({
      type: z.literal('user_request_response'),
      requestId: IdSchema,
      action: z.literal('submit_form'),
      answers: z.record(z.string(), z.array(z.string())),
      pickFiles: z.boolean().optional(),
    }),
  ]),
  z.strictObject({
    type: z.literal('permission_response'),
    requestId: IdSchema,
    optionId: IdSchema.nullable(),
  }),
  z.strictObject({
    type: z.literal('clarification_response'),
    requestId: IdSchema,
    answers: z.record(IdSchema, z.union([z.string(), z.array(z.string())])).nullable(),
  }),
  z.strictObject({
    type: z.literal('set_session_config'),
    id: IdSchema,
    value: IdSchema,
    /** 目标通道与当前活跃通道不同时，原子切换通道并在本地缓存与新会话中同步应用此选项。 */
    agent: PreferredAgentSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('refresh_agent_catalog'),
    agent: PreferredAgentSchema.optional(),
  }),
  z.strictObject({ type: z.literal('set_export_loudness'), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('set_ui_theme'), uiTheme: UiThemeSchema }),
  /** 保存全局托盘、系统通知及更新检查偏好。 */
  z.strictObject({ type: z.literal('set_desktop_prefs'), desktopPrefs: DesktopPrefsSchema }),
  /** 手动检查应用更新。 */
  z.strictObject({ type: z.literal('check_for_updates') }),
  /** 只操作配置目录内专用的分析缓存，渲染端不得指定路径。 */
  z.strictObject({ type: z.literal('refresh_analysis_cache') }),
  z.strictObject({ type: z.literal('clear_analysis_cache') }),
  /** 只打开当前可用更新中宿主已校验的地址，省略地址时使用下载链接。 */
  z.strictObject({ type: z.literal('open_update_download'), url: SafeHttpsUrlSchema.optional() }),
  /** 在系统默认浏览器或邮件客户端中打开外部安全链接（如 AI 回复中的参考资料超链接）。 */
  z.strictObject({ type: z.literal('open_external_url'), url: SafeExternalUrlSchema }),
  /** 重新读取本机导演技能及主题覆盖。 */
  z.strictObject({ type: z.literal('reload_director_skills') }),
  /** 空 Key 只允许沿用同一厂商与同一地址的既有凭据。 */
  z.strictObject({ type: z.literal('save_builtin_director'), config: BuiltinDirectorConfigSchema }),
  z.strictObject({ type: z.literal('test_builtin_director'), config: BuiltinDirectorConfigSchema }),
  z.strictObject({ type: z.literal('accept_builtin_disclosure') }),
  z.strictObject({ type: z.literal('reveal_builtin_notices') }),
  /** 在系统文件管理器中打开本机导演技能目录。 */
  z.strictObject({ type: z.literal('open_skills_directory') }),
  z.strictObject({
    type: z.literal('set_agent_permission_mode'),
    mode: AgentPermissionModeSchema,
  }),
  z.strictObject({
    type: z.literal('set_preferred_agent'),
    preferredAgent: PreferredAgentSchema.nullable(),
  }),
  /** 为已安装本机 CLI 但缺少适配器的通道（如 Claude）在应用私有目录按需准备 ACP 适配器。 */
  z.strictObject({
    type: z.literal('prepare_agent_adapter'),
    agentId: IdSchema,
  }),
]);
/** 窄桥可发送的用户请求。 */
export type DesktopRequest =
  | z.infer<typeof DesktopRequestSchema>
  | Extract<
      z.input<typeof DesktopRequestSchema>,
      {
        type:
          | 'export_subtitles'
          | 'start_capture'
          | 'reset_session'
          | 'configure_plugin'
          | 'save_speech_profile'
          | 'save_speech_recognition'
          | 'set_desktop_prefs';
      }
    >;
/** 待发送的审片意见只冻结位置，不提前写入批注。 */
export type VoiceNoteTarget = NonNullable<
  Extract<DesktopRequest, { type: 'send_prompt' }>['voiceNote']
>;

/** 语音指令在采集端固定为 16 kHz 单声道 PCM16，最多一分钟。 */
export const VOICE_INPUT_SECONDS = 60;
export const VOICE_INPUT_SAMPLE_RATE = 16_000;
/** 仅传本次录音与所确认的端点，服务地址、认证信息由宿主读取。 */
export const VoiceInputSchema = z.strictObject({
  requestId: IdSchema,
  ...voiceScope,
  bytes: z
    .instanceof(Uint8Array)
    .refine(
      (bytes) =>
        bytes.byteLength > 44 &&
        bytes.byteLength <= 44 + 2 * VOICE_INPUT_SAMPLE_RATE * VOICE_INPUT_SECONDS,
      '录音为空或超过时长上限',
    ),
  cloud: z
    .strictObject({
      endpointId: z.hash('sha256'),
      consent: z.enum(['once', 'always']).optional(),
    })
    .optional(),
});
/** 识别请求与时间轴、素材入库分离。 */
export type VoiceInput = z.infer<typeof VoiceInputSchema>;

/** 预加载层只暴露结构化请求与只读订阅；调用方卸载时须调用订阅返回的清理函数。 */
export interface DesktopBridgeApi {
  /** 设置页单次读取随包模型目录；随包文件缺失或损坏时返回 null。 */
  readBuiltinProviderCatalog?(): Promise<BuiltinProviderCatalog | null>;
  /** 仅能解析系统实际交付的文件，脚本构造的 File 没有本地路径。 */
  getPathForFile?(file: File): string;
  /** 枚举可单独采集的窗口，权限错误原样传回。 */
  listCaptureWindows?(): Promise<CaptureWindow[]>;
  /** 仅凭登记素材 ID 读取当前作品内的点击和静止区间。 */
  readCaptureEvents?(assetId: string): Promise<CaptureEvents>;
  /** 只按当前作品登记 ID 读取，失效引用或不可读的文件会被拒绝。 */
  readAsset?(assetId: string): Promise<{ mimeType: string; bytes: Uint8Array }>;
  /** 读取登记素材的镜头与句段；展开详情时可同时取回关键帧。 */
  readAssetUnderstanding?(
    assetId: string,
    includeKeyframes?: boolean,
  ): Promise<AssetUnderstandingDetail>;
  /** 读取当前作品已就绪视频代理的 v2 帧映射与原件分辨率索引；未就绪或失效时拒绝。 */
  readVideoProxyIndex?(assetId: string): Promise<VideoProxyIndex>;
  /** 渲染进程遇到代理永久解码失败时通知主进程强制复核代理指纹；无效或过期上报静默忽略。 */
  reportProxyDecodeFailure?(report: ProxyDecodeFailureReport): Promise<void>;
  /** 读取已登记作品或课程的封面（优先自定义封面，缺省抽取第一帧；空作品返回 null）。 */
  readProjectCover?(kind: ProjectCoverKind, directory: string): Promise<ProjectCover | null>;
  /** 读取并编译当前作品引用的自定义画面纯 JS 源码，仅限 `scenes/` 与试看暂存区。 */
  readCustomScene?(scenePath: string): Promise<string>;
  /** 预览只能按当前片段的候选和作品帧号取固化几何数据，不能指定测量标记或源码。 */
  readHtmlLayout?(request: HtmlLayoutRequest): Promise<HtmlLayout | null>;
  /** 读取当前作品引用的自定义画面原始源码文本（保留 TypeScript 注释与格式），供工作台代码弹框查看。 */
  readCustomSceneSource?(scenePath: string): Promise<string>;
  /** 导出前执行素材完整性、授权状态、自定义画面与关键帧排版预检。 */
  preflightExport?(aspectRatios?: AspectRatio[]): Promise<ExportPreflight>;
  /** 语音指令识别只返回转写正文，不发送对话。 */
  recognizeVoice?(input: VoiceInput): Promise<string>;
  /** 试听指定本机语音配置档的一句示例音频，只返回 WAV 或宿主归类的失败原因。 */
  previewSpeechProfile?(
    profileId: string,
    sampleText?: string,
  ): Promise<{ mimeType: 'audio/wav'; bytes: Uint8Array } | z.infer<typeof SpeechFailureSchema>>;
  /** 试听内置微音效或氛围底乐预设的确定性 WAV 音频，无需先插入时间轴。 */
  previewAudioPreset?(
    kind: 'sfx' | 'bgm',
    presetId: string,
  ): Promise<{ mimeType: 'audio/wav'; bytes: Uint8Array }>;
  /** 输入框直投文件/文件夹或打开原生选择器：媒体入库、文件夹授权、文稿提取文本。 */
  intakeComposerFiles?(input?: {
    paths?: string[];
    mode?: 'files' | 'folder';
  }): Promise<ComposerIntakeResult>;
  /** 将输入框粘贴的参考图转为当前作品正式图片素材，返回素材 ID 与显示名。 */
  savePastedImageAsset?(input: {
    name: string;
    mimeType: 'image/png' | 'image/jpeg';
    data: string;
  }): Promise<{ assetId: string; label: string }>;
  getSnapshot(): Promise<WorkbenchSnapshot>;
  dispatch(request: DesktopRequest): Promise<void>;
  subscribeSnapshot(listener: (snapshot: WorkbenchSnapshot) => void): () => void;
}

/** 工作台按当前投影片段请求界面坐标，使用当前画幅的 1080p 视口。 */
export const HtmlLayoutQuerySchema = z.strictObject({
  clipId: IdSchema,
  takeId: IdSchema,
  frameIndex: FrameIndexSchema,
});
/** 预加载桥在写入渲染缓存前核对本帧摘要。主进程只接收候选和帧号，自行计算摘要。 */
export const HtmlLayoutRequestSchema = HtmlLayoutQuerySchema.extend({ digest: z.hash('sha256') });
export type HtmlLayoutRequest = z.infer<typeof HtmlLayoutRequestSchema>;
const layoutRect = z.strictObject({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});
/** 离屏测得的镜头变换前 CSS 像素。只返回坐标、容器关系和排版信号，不传 DOM 或界面文本。 */
export const HtmlLayoutSchema = z.strictObject({
  nodes: z.array(
    layoutRect.extend({
      id: IdSchema,
      ancestors: z.array(IdSchema),
      // 每个裁切框只随外层列表移动，内部同移的裁切边界可预先相交。
      clips: z.array(layoutRect.extend({ scrollId: IdSchema.optional() })),
      scaleY: z.number().positive(),
      clientHeight: z.number().nonnegative(),
      scrollHeight: z.number().nonnegative(),
      clientTop: z.number(),
      singleChild: z.boolean(),
      coveredBy: IdSchema.optional(),
      coveredAfterScroll: IdSchema.optional(),
    }),
  ),
  overflow: z.array(IdSchema),
});
export type HtmlLayout = z.infer<typeof HtmlLayoutSchema>;

/** 净化界面与滚动目标的 SHA-256，用于识别已过期的预览响应。 */
export const HtmlLayoutResponseSchema = z.strictObject({
  digest: z.hash('sha256'),
  layout: HtmlLayoutSchema,
});
export type HtmlLayoutResponse = z.infer<typeof HtmlLayoutResponseSchema>;
