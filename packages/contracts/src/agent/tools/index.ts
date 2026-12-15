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
export { TemplateToolSchemas } from './templates.js';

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
  .strictObject({ name: IdSchema.optional(), file: skillFile.optional() })
  .refine((p) => !p.file || p.name, '读取参考文件时请同时传 name 和 file');

/** 当前会话注册的全部核心工具。联合分支在宿主执行前严格校验。 */
export const VideoToolSchemas = {
  request_from_user: requestFromUserTool,
  get_work_outline: getWorkOutlineTool,
  inspect_clip: {
    description:
      '查片段细节（三选一）：传 clipId/clipIds(≤32) 看候选、锁与点击（可选 includeWords/AllTakes/Source/Provenance）；传 path 读 scenes/ 源码；否则按 source 查出处。',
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
      '看画面：frames 抽帧查排版；storyboard 抽胶片（sampleCount 2-16，strategy=review 抓每幕落点+切点+静止/PPT体检）；video 渲染≤30秒小样。传 cardId 看待审效果。',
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
    description:
      '读取导演技能。不传参数列出技能目录；传 name 读技能正文；同时传 file 读该技能的参考文件。',
    input: skillRequest,
    output: z.strictObject({ markdown: z.string() }),
  },
  propose_timeline_edit: {
    description:
      '用结构化命令修改时间轴：片段增删移裁拆、轨道、候选、挂靠、位置、特效、转场、成片主题、混音和读音词典，生成待审修改卡。',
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
    description:
      '画面修改卡：primitive 原语加候选；template 套用舞台/原理/实拍包装（clipId 原位替换或 startTick/anchor 插入）；refresh_templates 刷新旧版模板。',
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
      '提交确定性画面代码并生成修改卡。runtime：html（纸卡/文档/界面首选）、canvas2d、three、svg；fileName 填纯文件名如 scene-01.ts（勿含目录）；传 clipId 加候选或 trackId+startTick 新建。',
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
        .default({}),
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
      '旁白修改卡：text 改文案/双语/词时间；align 用识别给已有音频对词时间与停顿；synthesize 合成配音（单 clipId 可带新 text；多句或 syncVisualTrack 批量合成并同步伸缩画面）。',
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
      '一键剪辑：talking_head_cut 口播精剪，vlog_montage 实拍踩点 Vlog，portrait_reflow 竖屏重排，silent_pacing 静音排时，trim_capture_idles 录屏去停顿，audio_package 底乐音效闪避，storyboard_draft 风格套件粗剪。',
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
      '加素材进作品：source=local 从授权目录或本地库直取，plugin 从插件导入，generate 按 prompt 生图；传 clipId 或 trackId+startTick 同步入轨。',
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
    description:
      '撤回修改卡并写明原因。对待审卡直接撤回（status=withdrawn），不会生效；对已接受的卡生成一张待审的撤销卡（status=pending），用户接受后才真正撤销。',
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
      'kind=preflight 做导出前预检；subtitles 导出 SRT 或 VTT 字幕；video 导出 MP4，加 layer=overlay 只导出透明包装层（ProRes 4444 MOV，无声，字幕默认不含）；video、subtitles 传 cutId 按精华版导出；cover 出封面图，不传 atTick 只返回候选时刻；publish_text 写发布文案文件。用户没有要求导出文件时不要导出。',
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
