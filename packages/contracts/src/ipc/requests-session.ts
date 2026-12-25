import { z } from 'zod';
import {
  CanvasSelectionContextSchema,
  MAX_PROMPT_ATTACHMENTS,
  MAX_PROMPT_REFERENCES,
  MAX_PROMPT_SKILLS,
  PromptAttachmentSchema,
  PromptReferenceSchema,
} from '../agent/acp.js';
import {
  AgentPermissionModeSchema,
  BuiltinDirectorConfigSchema,
  BuiltinDirectorRoutingSchema,
  BuiltinProviderAccountSchema,
  WebResearchConfigSchema,
  DesktopPrefsSchema,
  PreferredAgentSchema,
  SafeExternalUrlSchema,
  SafeHttpsUrlSchema,
  UiThemeSchema,
} from '../agent/config.js';
import { LocalModelCapabilitySchema } from '../media/local-models.js';
import { SpeechRecognitionConfigSchema } from '../media/recognition.js';
import { SpeechProfileSchema } from '../media/speech.js';
import { IdSchema } from '../shared/fields.js';
import { FrameIndexSchema, TickRangeSchema, TickSchema } from '../shared/time.js';
import { WorkCommandSchema, type WorkCommand } from '../work/commands.js';
import { WORK_AND_MEDIA_REQUESTS } from './requests-work.js';
import { TEMPLATE_REQUESTS } from './requests-templates.js';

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

const voiceScope = { workId: IdSchema, conversationId: IdSchema.optional() };
const voiceNoteScope = {
  ...voiceScope,
  previewId: IdSchema.optional(),
  direct: z.literal(true).optional(),
};

// 保存、探测和拉取模型列表均允许复用主进程已有密钥，渲染层无需取回明文。
const providerRequest = {
  provider: BuiltinProviderAccountSchema,
  preserveSecret: z.boolean().optional(),
};

/** 复制作品可能沿用 ID，同一目录也可能已重建；首句必须同时命中两者。 */
export const WorkTargetSchema = z.strictObject({ workDirectory: IdSchema, workId: IdSchema });
/** 首句因作品已切换被拒绝的原因。异常过桥只剩文字，界面据此确认原文没有送出。 */
export const PROMPT_TARGET_CHANGED = '作品已切换，新建作品时填写的创作要求未发送。';

const promptFields = {
  text: z.string(),
  selection: CanvasSelectionContextSchema.optional(),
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
};

const SESSION_AND_SETTINGS_REQUESTS = [
  // 体检参数、路径及引导时间由主进程确定，渲染端只表达操作意图。
  z.strictObject({ type: z.literal('run_environment_preflight') }),
  z.strictObject({ type: z.literal('complete_onboarding') }),
  // 用户须明确同意模型许可，实际镜像和校验值由宿主按模型 ID 查找。
  z.strictObject({
    type: z.literal('download_local_model'),
    modelId: IdSchema,
    acceptedLicense: z.literal(true),
  }),
  z.strictObject({ type: z.literal('pause_local_model_download'), modelId: IdSchema }),
  z.strictObject({ type: z.literal('cancel_local_model_download'), modelId: IdSchema }),
  // 导入路径只能由主进程原生目录选择框提供，渲染层不得指定任意本机路径。
  z.strictObject({
    type: z.literal('import_local_model_directory'),
    capability: LocalModelCapabilitySchema.optional(),
  }),
  z.strictObject({ type: z.literal('delete_local_model'), modelId: IdSchema }),
  z.strictObject({
    type: z.literal('choose_models_directory'),
    migrateExisting: z.boolean().default(true),
  }),
  // 复用凭据只传授权的账户和目标，密钥不经过渲染进程。
  z.strictObject({
    type: z.literal('reuse_provider_key_for_speech'),
    providerAccountId: IdSchema,
    target: z.enum(['tts', 'asr']),
    profileId: IdSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('save_speech_profile'),
    profile: SpeechProfileSchema,
    preserveSecret: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal('delete_speech_profile'), profileId: IdSchema }),
  z.strictObject({ type: z.literal('set_active_speech_profile'), profileId: IdSchema.nullable() }),
  z
    .strictObject({
      type: z.literal('save_speech_recognition'),
      config: SpeechRecognitionConfigSchema,
      cloud: z
        .strictObject({ apiKey: z.string(), baseUrl: z.string(), asrModel: z.string() })
        .optional(),
    })
    .refine((request) => !request.cloud || request.config.driver === 'openai_plugin'),
  z.strictObject({ type: z.literal('test_speech_recognition') }),
  z.strictObject({ type: z.literal('revoke_voice_cloud_consent') }),
  z.strictObject({ type: z.literal('cancel_voice_input'), requestId: IdSchema }),
  z.strictObject({
    type: z.literal('save_recorded_voice'),
    wavBase64: z.string().min(1),
    startTick: TickSchema.nonnegative(),
    clipId: IdSchema.optional(),
    trackId: IdSchema.optional(),
    text: z.string().optional(),
    autoAlign: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal('command'), command: reviewCommandSchema }),
  z.strictObject({ type: z.literal('commands'), commands: z.array(reviewCommandSchema).min(1) }),
  z.strictObject({ type: z.literal('undo') }),
  z.strictObject({ type: z.literal('redo') }),
  z
    .strictObject({
      type: z.literal('review_plan'),
      planId: IdSchema,
      action: z.enum(['preview', 'end_preview', 'accept']),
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
    ...promptFields,
    expectedWork: WorkTargetSchema.optional(),
  }),
  // 排队只冻结本次输入，引用和语音批注等到实际发送时再按作品现状解析。
  z.strictObject({ type: z.literal('queue_prompt'), ...promptFields }),
  z.strictObject({ type: z.literal('remove_queued_prompt'), id: IdSchema }),
  // 仅纯文字可改为插话，避免无声丢失附件、技能、引用、选区和语音批注。
  z.strictObject({ type: z.literal('steer_queued_prompt'), id: IdSchema }),
  z.strictObject({ type: z.literal('send_queued_prompt'), id: IdSchema }),
  z.strictObject({ type: z.literal('remove_authorized_folder'), folderId: IdSchema }),
  z.strictObject({
    type: z.literal('start_assistant'),
    ...voiceScope,
    target: IdSchema,
    task: z.string().trim().min(1).max(64000),
    directorTask: z.string().trim().min(1).max(64000).optional(),
  }),
  z.strictObject({
    type: z.literal('continue_assistant'),
    workId: IdSchema,
    conversationId: IdSchema,
    // 接收方与上下文只从宿主已保存的上轮记录解析。
    previousId: IdSchema,
    task: z.string().trim().min(1).max(64000),
  }),
  z.strictObject({ type: z.literal('stop_assistant'), ...voiceScope, taskId: IdSchema }),
  z.strictObject({ type: z.literal('cancel_prompt') }),
  z.strictObject({ type: z.literal('steer_prompt'), text: z.string().min(1) }),
  z.strictObject({ type: z.literal('compact_session') }),
  z.strictObject({ type: z.literal('cancel_background_work'), workDirectory: IdSchema }),
  z.strictObject({ type: z.literal('reset_session'), clearHistory: z.boolean().default(true) }),
  z.strictObject({ type: z.literal('create_conversation') }),
  z.strictObject({ type: z.literal('select_conversation'), conversationId: IdSchema }),
  z.strictObject({ type: z.literal('delete_conversation'), conversationId: IdSchema }),
  z.strictObject({
    type: z.literal('configure_plugin'),
    pluginId: IdSchema,
    enabled: z.boolean(),
    settings: z.record(z.string(), z.string()).default({}),
  }),
  z.discriminatedUnion('action', [
    z.strictObject({
      type: z.literal('user_request_response'),
      requestId: IdSchema,
      action: z.enum(['pick', 'consent', 'approve', 'decline']),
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
    agent: PreferredAgentSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('refresh_agent_catalog'),
    agent: PreferredAgentSchema.optional(),
  }),
  z.strictObject({ type: z.literal('set_export_loudness'), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('set_ui_theme'), uiTheme: UiThemeSchema }),
  z.strictObject({ type: z.literal('set_desktop_prefs'), desktopPrefs: DesktopPrefsSchema }),
  z.strictObject({ type: z.literal('check_for_updates') }),
  z.strictObject({ type: z.literal('refresh_analysis_cache') }),
  z.strictObject({ type: z.literal('clear_analysis_cache') }),
  z.strictObject({ type: z.literal('open_update_download'), url: SafeHttpsUrlSchema.optional() }),
  z.strictObject({ type: z.literal('open_external_url'), url: SafeExternalUrlSchema }),
  z.strictObject({ type: z.literal('reload_director_skills') }),
  z.strictObject({ type: z.literal('save_builtin_director'), config: BuiltinDirectorConfigSchema }),
  z.strictObject({ type: z.literal('test_builtin_director'), config: BuiltinDirectorConfigSchema }),
  z.strictObject({ type: z.literal('save_builtin_provider'), ...providerRequest }),
  z.strictObject({ type: z.literal('delete_builtin_provider'), providerId: IdSchema }),
  z.strictObject({
    type: z.literal('test_builtin_provider'),
    ...providerRequest,
    modelId: IdSchema.optional(),
  }),
  z.strictObject({ type: z.literal('fetch_builtin_provider_models'), ...providerRequest }),
  z.strictObject({
    type: z.literal('save_builtin_routing'),
    routing: BuiltinDirectorRoutingSchema,
  }),
  z.strictObject({ type: z.literal('save_web_research_config'), config: WebResearchConfigSchema }),
  z.strictObject({ type: z.literal('accept_builtin_disclosure') }),
  z.strictObject({ type: z.literal('reveal_builtin_notices') }),
  z.strictObject({ type: z.literal('open_skills_directory') }),
  z.strictObject({ type: z.literal('set_agent_permission_mode'), mode: AgentPermissionModeSchema }),
  z.strictObject({
    type: z.literal('set_preferred_agent'),
    preferredAgent: PreferredAgentSchema.nullable(),
  }),
  z.strictObject({ type: z.literal('prepare_agent_adapter'), agentId: IdSchema }),
] as const;

/** 渲染进程通过固定结构化请求发起用户操作；审校命令与修改卡拥有不同的入口。 */
export const DesktopRequestSchema = z.discriminatedUnion('type', [
  ...WORK_AND_MEDIA_REQUESTS,
  ...TEMPLATE_REQUESTS,
  ...SESSION_AND_SETTINGS_REQUESTS,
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
          | 'choose_models_directory'
          | 'save_speech_profile'
          | 'save_speech_recognition'
          | 'save_builtin_provider'
          | 'test_builtin_provider'
          | 'fetch_builtin_provider_models'
          | 'save_builtin_routing'
          | 'save_web_research_config'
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
