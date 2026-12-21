import { z } from 'zod';
import { IdSchema } from '../shared/fields.js';
import { AspectRatioSchema, FrameIndexSchema } from '../shared/time.js';

/** 仅把合成器产出的完整帧交给隔离的光栅化器，不接受文件路径或任意窗口参数。 */
export const FilmPreviewRequestSchema = z.strictObject({
  aspectRatio: AspectRatioSchema,
  svg: z.string().startsWith('<svg class="linetest-frame"').endsWith('</svg>'),
});
export type FilmPreviewRequest = z.infer<typeof FilmPreviewRequestSchema>;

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

const clippedRect = layoutRect.extend({
  ancestors: z.array(IdSchema),
  clips: z.array(layoutRect.extend({ scrollId: IdSchema.optional() })),
});

const overflowAxis = z.strictObject({
  scroll: z.int().positive(),
  client: z.int().positive(),
  clipped: z.boolean(),
});

const layoutNodes = z.array(
  clippedRect.extend({
    id: IdSchema,
    // 与作者整体运镜分离，比较元素自身在定位容器中的盒子。
    localBox: layoutRect.optional(),
    inputRevision: z.int().nonnegative().optional(),
    scaleY: z.number().positive(),
    clientHeight: z.number().nonnegative(),
    scrollHeight: z.number().nonnegative(),
    clientTop: z.number(),
    singleChild: z.boolean(),
    coveredBy: IdSchema.optional(),
    coveredAfterScroll: IdSchema.optional(),
  }),
);

/** 离屏测得的镜头变换前 CSS 像素。只传文字节点序号，诊断文案由求值端从本帧净化稿取得。 */
export const HtmlLayoutSchema = z.strictObject({
  nodes: layoutNodes,
  // 仅逐帧体检在绑定前补入，不写回离屏缓存，单帧预览仍提示所有出画节点。
  scan: z.strictObject({ moved: z.array(IdSchema), edited: z.array(IdSchema) }).optional(),
  /** 只记录作者元素自身的三维放大，宿主镜头与到达帧均不参与当前帧的清晰度建议。 */
  blurry3dScale: z.literal(true).optional(),
  /** 最近目标航点在到达时刻的盒子，和当前帧分开，避免滚动与镜头重复变换。 */
  arrivalNodes: layoutNodes.optional(),
  /** 每行只回传字形范围和定位信息，旧测量快照没有行框时跳过字幕审计。 */
  textBoxes: z
    .array(
      clippedRect.extend({
        selector: IdSchema,
        textIndex: z.int().nonnegative(),
        opacity: z.number().min(0).max(1).optional(),
        // 元素序号路径区分相同选择器的兄弟与无 ID 的祖先，不传正文。
        owner: IdSchema.optional(),
        lineage: z.array(z.int().nonnegative()).optional(),
        coveredBy: IdSchema.optional(),
      }),
    )
    .optional(),
  overflow: z.array(
    z.strictObject({
      id: IdSchema,
      selector: IdSchema,
      textIndex: z.int().nonnegative(),
      x: overflowAxis.optional(),
      y: overflowAxis.optional(),
    }),
  ),
});
export type HtmlLayout = z.infer<typeof HtmlLayoutSchema>;

/** 净化界面与滚动目标的 SHA-256，用于识别已过期的预览响应。 */
export const HtmlLayoutResponseSchema = z.strictObject({
  digest: z.hash('sha256'),
  layout: HtmlLayoutSchema,
});
export type HtmlLayoutResponse = z.infer<typeof HtmlLayoutResponseSchema>;
