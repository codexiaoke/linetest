import { z } from 'zod';
import { IdSchema, StagingScenePathSchema } from '../../shared/fields.js';
import { TickSchema } from '../../shared/time.js';
import { hasVariableReference } from '../../shared/variables-schema.js';
import { TimelineEditInputSchema } from '../../work/commands.js';
import { VariableClipSchema } from '../../work/modification-card.js';
import { CustomSceneRuntimeSchema } from '../../work/payload.js';
import { AutoEditBranches } from './auto-edit.js';
import {
  AssetInventory,
  ClipDetails,
  clipInspectionInput,
  inspectAssetTool,
  ProvenanceQuery,
  SceneSource,
  searchAssetsTool,
  singleClipInspectionOutput,
} from './inspection.js';
import { ExportBranches, MediaBranches } from './media-export.js';
import {
  BatchNarration,
  NarrationSynthesisInput,
  NarrationText,
  SingleNarration,
} from './narration.js';
import { getWorkOutlineTool, requestFromUserTool } from './outline.js';
import { IMAGE_INPUT_NOTICE, PreviewBranches } from './preview.js';
import { SceneBranches } from './scene.js';
import { TemplateToolSchemas } from './templates.js';
import {
  clickZoomReceipt,
  ExportPreflightIssueSchema,
  ExportPreflightSchema,
  LayoutIssueSchema,
  MediaPluginPublicSummarySchema,
  originalAudioWarnings,
  proposalOptions,
  proposedCard,
  safeSceneFileName,
  SceneTemplateIdSchema,
  SfxPresetIdSchema,
  type ExportPreflight,
  type ExportPreflightIssue,
  type MediaPluginPublicSummary,
  type SceneTemplateId,
  type SfxPresetId,
} from './shared.js';

export { BuiltinDirectorToolSchemas, type BuiltinDirectorToolName } from './builtin.js';
export { TemplateToolSchemas };

export {
  AssetInventory,
  AutoEditBranches,
  BatchNarration,
  ClipDetails,
  ExportBranches,
  ExportPreflightIssueSchema,
  ExportPreflightSchema,
  IMAGE_INPUT_NOTICE,
  LayoutIssueSchema,
  MediaBranches,
  MediaPluginPublicSummarySchema,
  NarrationSynthesisInput,
  NarrationText,
  PreviewBranches,
  ProvenanceQuery,
  SceneBranches,
  SceneSource,
  SceneTemplateIdSchema,
  SfxPresetIdSchema,
  SingleNarration,
  type ExportPreflight,
  type ExportPreflightIssue,
  type MediaPluginPublicSummary,
  type SceneTemplateId,
  type SfxPresetId,
};

const skillFile = z.string().regex(/^[^/\\\0]+\.md$/u, '请传 references 目录中的 Markdown 文件名');
const skillRequest = z
  .strictObject({
    name: IdSchema.optional(),
    file: skillFile.optional(),
    items: z
      .array(z.strictObject({ name: IdSchema, file: skillFile.optional() }))
      .min(1)
      .max(12)
      .optional(),
  })
  .refine((p) => !p.items || (!p.name && !p.file), '批读 items 时请将 name 和 file 放入对应条目')
  .refine((p) => !p.file || p.name, '读取参考文件时请同时传 name 和 file');

/** 当前会话注册的全部核心工具。联合分支在宿主执行前严格校验。 */
export const VideoToolSchemas = {
  request_from_user: requestFromUserTool,
  get_work_outline: getWorkOutlineTool,
  ...TemplateToolSchemas,
  inspect_clip: {
    description: '用大纲的 clipId/clipIds(≤32) 查片段，path 读源码，或按 source 查出处。',
    input: z.union(
      [SceneSource.input, clipInspectionInput, z.strictObject({ source: IdSchema.optional() })],
      {
        error:
          '请单独传 path 读源码，传 clipId/clipIds 查看片段，或只传 source（可省略）查出处；按片段过滤来源请传 includeProvenance: true',
      },
    ),
    output: z.union([
      SceneSource.output,
      singleClipInspectionOutput,
      z.strictObject({ clips: z.array(singleClipInspectionOutput) }),
      ProvenanceQuery.output,
    ]),
  },
  preview: {
    description:
      'frames 按全局帧号抽帧，禁传 clipId。storyboard 抽胶片（2–16 张，strategy=review 查切点与静止），video 小样≤30秒。仅待审传 cardId。',
    input: z
      .discriminatedUnion('mode', [
        PreviewBranches.frames.input.safeExtend({ mode: z.literal('frames') }),
        PreviewBranches.storyboard.input.safeExtend({ mode: z.literal('storyboard') }),
        PreviewBranches.video.input.safeExtend({ mode: z.literal('video') }),
      ])
      .refine((v) => !v.cardId || !v.planId, 'cardId 与 planId 只能指定一个'),
    output: z.union([
      PreviewBranches.frames.output,
      PreviewBranches.storyboard.output,
      PreviewBranches.video.output,
    ]),
  },
  inspect_asset: inspectAssetTool,
  search_assets: searchAssetsTool,
  read_skill: {
    description: '列技能或读 name、file；批读传 items:[{name,file?}]。',
    input: skillRequest,
    output: z.strictObject({ markdown: z.string() }),
  },
  propose_timeline_edit: {
    description:
      '时间轴修改卡：片段增删移裁拆、轨道、候选、挂靠、位置、特效、转场、主题、混音、读音词典（新建自定义画面直接用 propose_custom_scene，勿先建空占位）。',
    input: TimelineEditInputSchema.safeExtend(proposalOptions),
    output: proposedCard.extend({
      originalAudioWarnings,
      audioWarnings: z.array(z.string()).optional(),
      variableClips: z.array(VariableClipSchema).optional(),
      anchorWarnings: z.array(z.string()).optional(),
      ...clickZoomReceipt,
    }),
  },
  propose_scene: {
    description: 'primitive 加原语，template 套画件，refresh_templates 仅更新旧版模板。',
    input: z.discriminatedUnion('kind', [
      SceneBranches.primitive.input.safeExtend({ kind: z.literal('primitive') }),
      SceneBranches.template.input.safeExtend({ kind: z.literal('template') }),
      SceneBranches.refresh_templates.input.safeExtend({ kind: z.literal('refresh_templates') }),
    ]),
    output: z.union([
      SceneBranches.primitive.output,
      SceneBranches.template.output,
      SceneBranches.refresh_templates.output,
    ]),
  },
  propose_custom_scene: {
    description:
      '确定性画面卡：纸卡/文档/界面首选 html，另有 canvas2d、three、svg。fileName 不带目录，如 scene.ts。clipId 加候选或 trackId+startTick 新建。',
    input: z.strictObject({
      summary: IdSchema,
      clipId: IdSchema.optional(),
      trackId: IdSchema.optional(),
      clipTitle: z.string().trim().min(1).optional(),
      startTick: TickSchema.nonnegative().optional(),
      durationTicks: TickSchema.positive().optional(),
      takeId: IdSchema,
      label: IdSchema,
      fileName: safeSceneFileName,
      runtime: CustomSceneRuntimeSchema.default('svg'),
      clickSound: z.boolean().default(true).describe('html 按点击自动配音效'),
      code: z.string().min(1),
      props: z
        .record(z.string(), z.json())
        .refine((p) => !hasVariableReference(p), '只有模板画面的 props 可以引用作品变量')
        .default({})
        .describe('纯 JSON 参数；不支持作品变量 {{var}} 引用，请直接传字面值'),
      ...proposalOptions,
    }),
    output: z.strictObject({
      stagingPath: StagingScenePathSchema,
      card: proposedCard.shape.card,
      diagnostics: z.array(z.strictObject({ code: z.string(), message: z.string() })).optional(),
    }),
  },
  propose_narration: {
    description:
      'text 只改已有旁白，新建先用时间轴 add_clip。align 对齐词，synthesize 配音。批量禁传 text、takeLabel。',
    input: z.discriminatedUnion('mode', [
      NarrationText.input.extend({ mode: z.literal('text') }),
      z.strictObject({
        mode: z.literal('align'),
        clipId: IdSchema,
        detectSilences: z.boolean().optional(),
        ...proposalOptions,
      }),
      NarrationSynthesisInput,
    ]),
    output: z.union([NarrationText.output, SingleNarration.output, BatchNarration.output]),
  },
  propose_auto_edit: {
    description:
      '一键剪辑：talking_head_cut 口播精剪，vlog_montage 实拍踩点，portrait_reflow 竖屏重排，silent_pacing 静音排时，trim_capture_idles 录屏去停顿，audio_package 底乐音效闪避，storyboard_draft 风格粗剪。',
    input: z.discriminatedUnion('kind', [
      AutoEditBranches.talking_head_cut.input.safeExtend({ kind: z.literal('talking_head_cut') }),
      AutoEditBranches.vlog_montage.input.safeExtend({ kind: z.literal('vlog_montage') }),
      AutoEditBranches.portrait_reflow.input.safeExtend({ kind: z.literal('portrait_reflow') }),
      AutoEditBranches.silent_pacing.input.safeExtend({ kind: z.literal('silent_pacing') }),
      AutoEditBranches.trim_capture_idles.input.safeExtend({
        kind: z.literal('trim_capture_idles'),
      }),
      AutoEditBranches.audio_package.input.safeExtend({ kind: z.literal('audio_package') }),
      AutoEditBranches.storyboard_draft.input.safeExtend({ kind: z.literal('storyboard_draft') }),
    ]),
    output: z.union([
      AutoEditBranches.talking_head_cut.output,
      AutoEditBranches.vlog_montage.output,
      AutoEditBranches.portrait_reflow.output,
      AutoEditBranches.silent_pacing.output,
      AutoEditBranches.trim_capture_idles.output,
      AutoEditBranches.audio_package.output,
      AutoEditBranches.storyboard_draft.output,
    ]),
  },
  add_media: {
    description:
      'local 取授权目录或本地库素材，plugin 导入，generate 按 prompt 生图。传 clipId 或 trackId+startTick 同步入轨。',
    input: z.discriminatedUnion('source', [
      MediaBranches.local.input.safeExtend({ source: z.literal('local') }),
      MediaBranches.plugin.input.safeExtend({ source: z.literal('plugin') }),
      MediaBranches.generate.input.safeExtend({ source: z.literal('generate') }),
    ]),
    output: z.union([
      MediaBranches.local.output,
      MediaBranches.plugin.output,
      MediaBranches.generate.output,
    ]),
  },
  withdraw_change_card: {
    description: '说明原因撤回修改卡。待审卡直接撤回，已接受卡生成待审撤销卡，用户接受才撤销。',
    input: z.strictObject({
      cardId: IdSchema,
      reason: z.string().trim().min(1, '撤回原因不能为空').max(400),
    }),
    output: z.strictObject({
      cardId: IdSchema,
      shortId: z.string().min(1),
      status: z.enum(['withdrawn', 'pending']),
      undoOfCardId: IdSchema.optional(),
      reason: z.string().min(1),
    }),
  },
  export: {
    description:
      'preflight 预检。仅按用户要求导出：subtitles 字幕 SRT/VTT，video 成片 MP4（aspectRatio/resolution 可直接传顶层；layer=overlay 透明包装 MOV ProRes 4444，无声，默认无字幕），两者可传 cutId 出精华版。cover 封面省略 atTick 只列候选，publish_text 写发布文案。',
    input: z.discriminatedUnion('kind', [
      ExportBranches.preflight.input.safeExtend({ kind: z.literal('preflight') }),
      ExportBranches.subtitles.input.safeExtend({ kind: z.literal('subtitles') }),
      ExportBranches.video.input.safeExtend({ kind: z.literal('video') }),
      ExportBranches.cover.input.safeExtend({ kind: z.literal('cover') }),
      ExportBranches.publish_text.input.safeExtend({ kind: z.literal('publish_text') }),
    ]),
    output: z.union([
      ExportBranches.preflight.output,
      ExportBranches.subtitles.output,
      ExportBranches.video.output,
      ExportBranches.cover.output,
      ExportBranches.publish_text.output,
    ]),
  },
} as const;

/** 工具名称仅限随当前作品会话注入的清单。 */
export type VideoToolName = keyof typeof VideoToolSchemas;
/** 按工具名称取得校验后的入参。 */
export type VideoToolInput<Name extends VideoToolName> = z.infer<
  (typeof VideoToolSchemas)[Name]['input']
>;
/** 按工具名称取得校验后的出参。 */
export type VideoToolOutput<Name extends VideoToolName> = z.infer<
  (typeof VideoToolSchemas)[Name]['output']
>;
