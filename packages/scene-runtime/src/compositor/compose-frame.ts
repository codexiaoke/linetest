import type { FrameIndex } from '@linetest/contracts';
import type { CustomSceneSources } from '../custom-scene/custom-scene.js';
import { evalFrame, type ShutterSample } from './eval-frame.js';
import type {
  EvaluatedFrame,
  FrameViewport,
  LayoutIssue,
  MediaClicks,
  MediaSource,
  PreparedWorkScenes,
} from '../core/frame-types.js';
import { inspectFrameLayout } from '../audit/layout-inspector.js';
import {
  renderFrameToHtml,
  type MediaFrameImages,
  type SurfaceFrameImages,
} from './render-html.js';
import type { ScenePackRegistry } from '../packs/scene-packs.js';

/** 单帧纯合成输入：供实时预览与离屏导出/质检共用同一合成入口，不执行任何 I/O 或异步解码。 */
export interface ComposeFrameInput {
  readonly prepared: PreparedWorkScenes;
  readonly frameIndex: FrameIndex;
  readonly sample?: ShutterSample | undefined;
  readonly viewport: FrameViewport;
  readonly mediaClicks?: MediaClicks;
  readonly customScenes?: CustomSceneSources;
  /**
   * 已解码素材的真实宽高表（可附带时长或帧率）。
   * 合并时对每个 ID 采用无原型对象与 `Object.hasOwn` 做浅合并 `{ ...existing, ...size }`，
   * 既保留 `prepared.mediaSources` 已有的 `durationTicks`/`fps`，又允许解码结果覆盖真实宽高及显式携带的字段。
   */
  readonly mediaSizes?: Readonly<Record<string, MediaSource>>;
  readonly mediaFrames?: MediaFrameImages;
  readonly surfaceFrames?: SurfaceFrameImages;
  readonly scenePacks?: ScenePackRegistry;
  /**
   * 是否在调用 `renderFrameToHtml` 前将 `frameIndex` 与 `tick` 固定为 0（默认 `false`）。
   * `renderFrameToHtml` 仅在生成 SVG 内部 `<defs>` 命名空间 ID 前缀（`hashStableSeed(JSON.stringify(frame))`）时使用这两个字段，
   * 不影响任何图形坐标、颜色或成片像素。
   * 导出与离屏抽检传 `true` 可让连续静止帧输出逐字节一致的 HTML 以复用截图缓存；
   * 预览默认 `false` 保持原有行为；返回的 `frame` 与 `issues` 始终保留真实帧号与刻度。
   */
  readonly normalizeTimeMetadata?: boolean;
}

/** 单帧纯合成结果：统一产出最终求值帧、独立 SVG HTML 字符串与布局质检结果。 */
export interface ComposedFrame {
  readonly frame: EvaluatedFrame;
  readonly html: string;
  readonly issues: LayoutIssue[];
}

/**
 * 将已解码素材的真实宽高安全浅合并至准备态的 `mediaSources`：
 * - 使用 `Object.create(null)` 与 `Object.hasOwn` 规避原型链属性冲突；
 * - 同素材 ID 按 `{ ...existing, ...size }` 合并，保留 `prepared.mediaSources` 已有的 `durationTicks`/`fps`；
 * - 若 `mediaSizes` 未提供或为空则直接返回原准备态，不产生多余拷贝。
 */
export function mergeMediaSources(
  prepared: PreparedWorkScenes,
  mediaSizes?: Readonly<Record<string, MediaSource>>,
): PreparedWorkScenes {
  if (!mediaSizes) return prepared;
  const entries = Object.entries(mediaSizes);
  if (entries.length === 0) return prepared;
  const merged: Record<string, MediaSource> = Object.assign(
    Object.create(null),
    prepared.mediaSources,
  );
  for (const [id, size] of entries) {
    const existing = Object.hasOwn(prepared.mediaSources, id)
      ? prepared.mediaSources[id]
      : undefined;
    merged[id] = existing ? { ...existing, ...size } : { ...size };
  }
  return { ...prepared, mediaSources: merged };
}

/**
 * 预览与导出共用的纯函数单帧合成入口：
 * 1. 先按统一浅合并规则（`Object.create(null)` + `Object.hasOwn` + `{ ...existing, ...size }`）合并 `mediaSizes`；
 * 2. 以绝对帧号执行确定性 `evalFrame` 求值；
 * 3. 按 `normalizeTimeMetadata` 决定是否固定 SVG 内部命名空间哈希所依赖的 `frameIndex`/`tick` 为 0，再调用 `renderFrameToHtml`；
 * 4. 对真实求值帧执行 `inspectFrameLayout` 质检。
 * 全程纯计算、无副作用、不修改任何输入对象，乱序重复调用结果逐字节一致。
 * 非法帧号或视口尺寸将透传 `evalFrame` 抛出的 `RangeError`。
 */
export function composeFrame(input: ComposeFrameInput): ComposedFrame {
  const prepared = mergeMediaSources(input.prepared, input.mediaSizes);
  const frame = evalFrame(
    prepared,
    input.frameIndex,
    input.viewport,
    input.mediaClicks ?? {},
    input.customScenes ?? {},
    input.scenePacks,
    input.sample,
  );
  // frameIndex、tick 与表面时间字段仅参与 SVG 内部 <defs> ID 前缀计算，不影响像素；
  // 导出置 0 以便连续静止帧复用截图缓存，且在离屏就地挂载表面画布时保持外层 SVG DOM 稳定复用。
  const htmlFrame = input.normalizeTimeMetadata
    ? {
        ...frame,
        frameIndex: 0,
        tick: 0,
        layers: frame.layers.map((layer) =>
          layer.surface
            ? {
                ...layer,
                surface: {
                  ...layer.surface,
                  frameIndex: 0,
                  localFrame: 0,
                  progress: 0,
                  timeSec: 0,
                },
              }
            : layer,
        ),
      }
    : frame;
  const html = renderFrameToHtml(htmlFrame, input.mediaFrames ?? {}, input.surfaceFrames ?? {});
  const issues = inspectFrameLayout(frame);
  return { frame, html, issues };
}
