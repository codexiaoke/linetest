import { z } from 'zod';
import {
  haveUniqueIds,
  IdSchema,
  PublishedScenePathSchema,
  StagingScenePathSchema,
} from '../shared/fields.js';
import { FrameIndexSchema, TickRangeSchema, TickSchema } from '../shared/time.js';
import { PrimitiveSceneSchema } from './scene.js';
import { TemplateIdSchema } from '../templates/scene-template-meta.js';

/** 媒体只引用指纹表；取段、变速与定格均保留原件，定格按源帧索引寻址。 */
export const MediaPayloadSchema = z
  .strictObject({
    kind: z.literal('media'),
    assetId: IdSchema,
    stream: z.enum(['visual', 'audio']).default('visual'),
    /** 原声与画面共用取段。旧作品和没有音轨的视频缺省静音，只有宿主可绑定原声归档。 */
    sourceAudio: z
      .discriminatedUnion('mode', [
        z.strictObject({ mode: z.literal('on'), assetId: IdSchema }),
        z.strictObject({ mode: z.literal('off') }),
      ])
      .optional(),
    sourceRange: TickRangeSchema.optional(),
    /** 循环片段入点相对源区间起点的相位，旧作品缺省为零。 */
    loopOffsetTicks: TickSchema.nonnegative().optional(),
    /** 已按登记周期折去的刻度，解码实际周期不同时用来还原总偏移。 */
    loopOffsetCarryTicks: TickSchema.positive().optional(),
    // 缺省取段的线性媒体经裁切后仍沿用初次播放的原点。
    // 整数源区间无法单独表示分数倍速的余量，倒放末端也可能要到探测素材后才确定。
    implicitPlaybackOrigin: z
      .strictObject({
        durationTicks: z.int().positive(),
        offsetTicks: z.int().nonnegative(),
      })
      .refine((origin) => origin.offsetTicks < origin.durationTicks, '裁切入点必须位于原播放窗口内')
      .optional(),
    playback: z
      .discriminatedUnion('mode', [
        z.strictObject({
          mode: z.literal('play'),
          speed: z.number().positive(),
          reverse: z.boolean(),
          loop: z.boolean(),
        }),
        z.strictObject({ mode: z.literal('freeze'), sourceFrame: FrameIndexSchema }),
      ])
      .optional(),
  })
  .refine(({ sourceAudio, stream }) => !sourceAudio || stream === 'visual', {
    path: ['sourceAudio'],
    message: '只有视频画面可以设置原声',
  })
  .refine(
    (payload) =>
      !payload.implicitPlaybackOrigin ||
      (payload.sourceRange !== undefined &&
        payload.playback?.mode !== 'freeze' &&
        !payload.playback?.loop),
    '只有已经裁切的线性媒体可以保留原播放窗口',
  )
  .refine(
    (payload) =>
      payload.loopOffsetTicks === undefined ||
      (payload.playback?.mode === 'play' && payload.playback.loop),
    { path: ['loopOffsetTicks'], message: '只有循环播放可以保留循环相位' },
  )
  .refine(
    ({ loopOffsetTicks, loopOffsetCarryTicks }) =>
      loopOffsetCarryTicks === undefined ||
      (loopOffsetTicks !== undefined &&
        Number.isSafeInteger(loopOffsetTicks + loopOffsetCarryTicks)),
    { path: ['loopOffsetCarryTicks'], message: '循环相位的累计偏移必须是安全整数刻度' },
  );
/** 自定义画面的确定性运行时，html 表示由宿主净化并合成的 HTML/CSS 界面复刻。 */
export const CustomSceneRuntimeSchema = z.enum(['svg', 'canvas2d', 'three', 'html']);
/** 自定义组件可经提案暂存，已保存作品另行拒绝任何暂存路径。 */
export const CustomSceneSchema = z.strictObject({
  kind: z.literal('custom_scene'),
  path: z.union([PublishedScenePathSchema, StagingScenePathSchema]),
  runtime: CustomSceneRuntimeSchema.optional(),
  /** 记录画件来源，缺少本地模板时仍能打开作品，手写画面可省略。 */
  templateId: TemplateIdSchema.optional(),
  /** 素材容器按槽位顺序绑定的下层媒体片段 ID，供跨版本刷新安全同步双画幅变换。 */
  containerMediaClipIds: z.array(IdSchema).min(1).max(2).optional(),
  props: z.record(z.string(), z.json()).default({}),
});
/** 开始及结束刻度相对于旁白片段入点；词 ID 供画面跨版本挂靠。 */
export const NarrationWordSchema = TickRangeSchema.safeExtend({
  id: IdSchema,
  text: z.string().min(1),
});
/** 每个候选保留自身的文本、音频与单调词表，空表用于尚未对齐的旁白。 */
export const NarrationPayloadSchema = z
  .strictObject({
    kind: z.literal('narration'),
    text: z.string(),
    /** 双语字幕的副行，与同一个旁白候选的主行共享时间。 */
    secondaryText: z.string().optional(),
    /** 供字幕渲染高亮的关键词，可与正文中的 `**关键词**` 一起使用。 */
    highlights: z.array(z.string().min(1)).optional(),
    assetId: IdSchema.optional(),
    /** 分离原声按候选保留来源。多部视频可能复用同一份 WAV，音频指纹不能唯一反查原片。 */
    sourceVideoId: IdSchema.optional(),
    /** 原录音内的半开取段；词时间仍相对于片段入点。 */
    sourceRange: TickRangeSchema.optional(),
    words: z
      .array(NarrationWordSchema)
      .refine(haveUniqueIds)
      .refine(
        (words) =>
          words.every(
            (word, index) => index === 0 || (words[index - 1]?.endTick ?? 0) <= word.startTick,
          ),
        '旁白词必须按时间排序且不能重叠',
      ),
  })
  .refine(({ sourceVideoId, sourceRange }) => !sourceVideoId || !!sourceRange, {
    path: ['sourceVideoId'],
    message: '分离原声必须保留原片取段',
  })
  .refine(({ sourceRange, assetId }) => sourceRange === undefined || assetId !== undefined, {
    path: ['sourceRange'],
    message: '旁白取段必须关联录音素材',
  });
/** 媒体、原语、自定义组件与旁白共享候选的时间轴身份。 */
export const ClipPayloadSchema = z.discriminatedUnion('kind', [
  MediaPayloadSchema,
  PrimitiveSceneSchema,
  CustomSceneSchema,
  NarrationPayloadSchema,
]);
/** 语义候选负载，不含准备缓存或 DOM 对象。 */
export type ClipPayload = z.infer<typeof ClipPayloadSchema>;
/** 词级旁白与可选关联音频。 */
export type NarrationPayload = z.infer<typeof NarrationPayloadSchema>;
/** 改词、重配和换录音都必须一起失效旧素材、原片区间和视频来源，避免新声音沿用旧出处。 */
export function withoutNarrationAudio(payload: NarrationPayload): NarrationPayload {
  const next = { ...payload };
  delete next.assetId;
  delete next.sourceRange;
  delete next.sourceVideoId;
  return next;
}

/** 带稳定语义 ID 的单词时间。 */
export type NarrationWord = z.infer<typeof NarrationWordSchema>;

/** 带取段与时间映射的原始素材引用。 */
export type MediaPayload = z.infer<typeof MediaPayloadSchema>;

/** 自定义画面渲染运行时标识。 */
export type CustomSceneRuntime = z.infer<typeof CustomSceneRuntimeSchema>;
/** 在作品正式或暂存目录中寻址的纯帧组件。 */
export type CustomScene = z.infer<typeof CustomSceneSchema>;
