import type { HtmlLayout } from '@linetest/contracts';
import { maskProbeMedia } from '../core/inline-media.js';
import { intersection } from '../core/geometry.js';
import type { Box, LayoutIssue, Point } from '../core/frame-types.js';
import { cameraStyle, localPoint, screenPoint, type ViewTransform } from './html-camera.js';
import { frameLayout, type HtmlCamera, type HtmlLayoutProbe } from './html-layout.js';
import { fontName } from '../compositor/render-html.js';
import {
  compileCustomSceneModule,
  freezeCustomSceneContext,
  parseCustomSceneElementBoxes,
  type CompiledCustomSceneModule,
  type CustomSceneContext,
  type CustomSceneElementBox,
  type CustomSceneResult,
  type HtmlScenePointerContext,
} from '../custom-scene/custom-scene.js';
import { escapeMarkup } from '../core/escape-markup.js';
import type { HtmlSceneDiagnostic } from './html-css.js';
import { normalizeCustomSceneHtml } from './html-sanitizer.js';
import {
  frameUi,
  interactionStyles,
  parsePointerPath,
  pointerClicks,
  renderPointer,
  type HtmlPointerStyle,
  type HtmlSceneClick,
  type HtmlSceneHighlight,
  type HtmlSceneUi,
} from './ui-replica.js';

/** HTML 画面求值需用片段 ID 隔离样式。时长以秒计，未指定时由总帧数和帧率推导。 */
export interface HtmlSceneContext extends CustomSceneContext {
  readonly clipId: string;
  readonly durationSec?: number;
  /** 片段原点和当前帧实际字幕框使用画布输出像素，仅供宿主审计，不向作者脚本暴露。 */
  readonly origin?: Point;
  /** 仅供宿主在截图对照时取全景，不传给作者模块。 */
  readonly ignoreCamera?: boolean | undefined;
  readonly subtitleBands?: readonly Box[];
}

/** 宿主传入 renderFrame 的只读参数，已补齐秒数、工具库和当前帧的交互状态。 */
export type HtmlSceneRenderContext = ReturnType<typeof freezeCustomSceneContext> & {
  readonly clipId: string;
  readonly durationSec: number;
  readonly ui: HtmlSceneUi;
};

/** 作者的 renderFrame 也可直接返回 HTML 字符串。坐标镜头可直接传 motion.cameraSequence 的结果，无需测量。 */
export interface HtmlSceneFrame {
  readonly html: string;
  readonly css?: string;
  readonly camera?: HtmlCamera;
  readonly highlights?: readonly HtmlSceneHighlight[];
  /** 交互指针样式：竖屏默认 touch（移动端触控光圈），横屏默认 cursor，也可显式覆盖。 */
  readonly pointerStyle?: HtmlPointerStyle;
  /** 仅显式 false 声明透明叠层，宿主外壳不着色，构图检查只采样前景。 */
  readonly opaqueBackdrop?: boolean;
  /** 片段内的前景像素框，优先于同帧 measureElements(ctx)。透明叠层用 [] 声明空帧。 */
  readonly elements?: readonly CustomSceneElementBox[];
}

/** 可直接合成的宿主 SVG 片段，附带本帧的净化与清晰度提示。 */
export interface HtmlSceneResult extends CustomSceneResult {
  /** 仅透传显式的透明声明，旧界面沿用原有布局探测和合成结果。 */
  readonly opaqueBackdrop?: boolean;
  readonly diagnostics: readonly HtmlSceneDiagnostic[];
  readonly probe?: HtmlLayoutProbe;
  readonly issues: LayoutIssue[];
}

function sceneSteps(
  { pointerPath }: CompiledCustomSceneModule,
  { width, height, durationSec, props }: HtmlScenePointerContext,
) {
  const input = Object.freeze({ width, height, durationSec, props: Object.freeze({ ...props }) });
  return parsePointerPath(pointerPath?.(input), durationSec);
}

/** 仅求值静态光标路径供排布点击音效，不调用 renderFrame。无路径时返回冻结的空表，编译错误向调用方传递。 */
export function evaluateHtmlScenePointerClicks(
  jsSource: string,
  ctx: HtmlScenePointerContext,
): readonly HtmlSceneClick[] {
  return pointerClicks(sceneSteps(compileCustomSceneModule(jsSource, 'html'), ctx));
}

function resolvePointerStyle(
  explicit: HtmlPointerStyle | undefined,
  width: number,
  height: number,
): HtmlPointerStyle {
  return explicit ?? (height > width ? 'touch' : 'cursor');
}

function cameraLayer(view: ViewTransform | undefined, content: string): string {
  return `<div data-lt-camera="" style="position:relative;${cameraStyle(view)}">${content}</div>`;
}

function scopedStyles(clipId: string, css: string, interactions: string): string {
  // 片段 ID 允许引号与尖括号等字符，样式原始文本和 HTML 属性必须分别编码。
  const id = clipId.replace(
    /[^\p{L}\p{N}_-]/gu,
    (ch) => '\\' + ch.codePointAt(0)?.toString(16) + ' ',
  );
  // 作者写的 *、div 等通用选择器只触达作者内容，不会重排宿主镜头和光标。
  const author = css ? `@scope ([data-lt-content]){${css}}` : '';
  const force =
    ':scope,*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}';
  return `<style>@scope ([data-lt-scene="${id}"]){${author}${interactions}${force}}</style>`;
}

/** 渲染和测量复用本帧的沙箱模块和只读上下文，显式空帧也不再调用测量入口。 */
function renderHtmlFrame(mod: CompiledCustomSceneModule, input: HtmlSceneRenderContext) {
  const raw = mod.renderFrame(input);
  const result = typeof raw === 'string' ? { html: raw } : (raw as Partial<HtmlSceneFrame> | null);
  const {
    html,
    css,
    highlights,
    pointerStyle,
    elements: boxes,
    camera,
    opaqueBackdrop,
  } = result ?? {};
  if (typeof html !== 'string') throw new Error('HTML 画面必须返回字符串或 { html } 对象');
  const clean = normalizeCustomSceneHtml(html, typeof css === 'string' ? css : '');
  const elements = parseCustomSceneElementBoxes(boxes ?? mod.measureElements?.(input));
  const transparent = opaqueBackdrop === false;
  const hidden = transparent && elements?.length === 0;
  const resolvedPointerStyle =
    pointerStyle === 'cursor' || pointerStyle === 'touch' ? pointerStyle : undefined;
  return {
    clean,
    highlights,
    pointerStyle: resolvedPointerStyle,
    camera,
    elements,
    transparent,
    hidden,
  };
}

/** 两端只核对播放实际需要的几何，纯坐标镜头或页面动画不应使航点缓存失效。 */
export function htmlPlaybackLayoutKey(probe: HtmlLayoutProbe): string {
  const current = probe.required ? probe.svg + JSON.stringify(probe.scrolls) : '';
  return probe.arrival
    ? JSON.stringify([current, probe.arrival.svg, probe.arrival.scrolls])
    : current;
}

// 坐标步没有操作对象。目标步的到达点与正在前往的下一目标都要留在取景内。
function operatedTargets(steps: ReturnType<typeof sceneSteps>, time: number) {
  const ids = new Set<string>();
  const previous = steps.findLast((step) => step.at <= time);
  if (!previous) return ids;
  if (previous.target) ids.add(previous.target);
  const next = steps.find((step) => step.at > time);
  if (previous.at < time && next?.target) ids.add(next.target);
  for (const { target, at, click } of steps)
    if (click && target && at <= time && time - at <= 1.5) ids.add(target);
  return ids;
}

function sampleScene(jsSource: string, ctx: HtmlSceneContext, layout?: HtmlLayout | null) {
  const { subtitleBands = [], origin = { x: 0, y: 0 }, ignoreCamera, ...scene } = ctx;
  const frame = freezeCustomSceneContext(scene);
  const durationSec =
    ctx.durationSec ?? (ctx.totalFrames * ctx.fps.denominator) / ctx.fps.numerator;
  const size = { width: frame.width, height: frame.height, props: frame.props, durationSec };
  const mod = compileCustomSceneModule(jsSource, 'html');
  const steps = sceneSteps(mod, size);
  const geometry = frameLayout(layout, frame.timeSec, { width: frame.width, height: frame.height });
  const ui = frameUi(pointerClicks(steps), frame.timeSec, geometry.scrollTo);
  const input: HtmlSceneRenderContext = Object.freeze({
    ...frame,
    clipId: ctx.clipId,
    durationSec,
    ui,
  });
  const { clean, highlights, pointerStyle, camera, elements, transparent, hidden } =
    renderHtmlFrame(mod, input);
  // 透明导出时即便作者用 :scope 指定背景，也不能给宿主容器铺色。
  const background = transparent ? ';background:transparent!important' : '';
  const previous = steps.findLast((step) => step.at <= frame.timeSec);
  // 显式空帧在合成时隐藏整个外壳，不应对其中的残留文字报警。
  const localBands = hidden
    ? []
    : subtitleBands.flatMap((band) => {
        const hit = intersection(band, { ...origin, width: ctx.width, height: ctx.height });
        return hit ? [{ ...hit, x: hit.x - origin.x, y: hit.y - origin.y }] : [];
      });
  const resolved = geometry.resolve(
    ignoreCamera ? undefined : camera,
    previous?.target,
    ctx.clipId,
    {
      html: clean.html,
      subtitleBands: localBands,
      operated: operatedTargets(steps, frame.timeSec),
    },
  );
  // 阻断首个子元素与镜头层的外边距折叠，保持测量和推近的变换原点一致。
  const content = `<div data-lt-content="" style="display:flow-root;width:100%;height:100%${background}">${clean.html}</div>`;
  const { anchors, effects } = interactionStyles(clean.html, highlights, ui, frame.timeSec);
  const envelope = (styles: string, view: ViewTransform | undefined, pointer: string) =>
    `<foreignObject width="${frame.width}" height="${frame.height}">` +
    `<div xmlns="http://www.w3.org/1999/xhtml" inert="" data-lt-scene="${escapeMarkup(ctx.clipId)}" ` +
    `style="position:relative;width:100%;height:100%;contain:strict;overflow:hidden;anchor-scope:all${background}">` +
    `${scopedStyles(ctx.clipId, clean.css, anchors + styles + geometry.scrollStyles())}${cameraLayer(view, content + pointer)}</div></foreignObject>`;
  // 测量只用未推近的净化界面，光标、波纹和镜头变化不改变布局缓存键。
  const probe =
    layout === undefined
      ? {
          required: resolved.required || localBands.length > 0,
          scrolls: resolved.scrolls,
          svg: maskProbeMedia(
            `<svg xmlns="http://www.w3.org/2000/svg" width="${frame.width}" height="${frame.height}" style="all:initial;display:block;font-family:${escapeMarkup(fontName(scene.theme.fontFamily))},sans-serif">${envelope('', undefined, '')}</svg>`,
          ),
        }
      : undefined;
  return {
    frame,
    size,
    steps,
    previous,
    resolved,
    envelope,
    effects,
    clean,
    probe,
    pointerStyle,
    elements,
    transparent,
    hidden,
  };
}

// 片段时间可落在两帧之间。秒数与进度取精确时刻，数组下标与帧号仍取整数。
function arrivalScene(
  source: string,
  ctx: HtmlSceneContext,
  at: number,
  layout: HtmlLayout | null | undefined,
) {
  const phase = (at * ctx.fps.numerator) / ctx.fps.denominator;
  const localFrame = Math.floor(phase + 1e-9);
  const context = {
    ...ctx,
    frameIndex: ctx.frameIndex - ctx.localFrame + localFrame,
    localFrame,
    timeSec: at,
    progress: ctx.totalFrames <= 1 ? 1 : Math.min(1, phase / (ctx.totalFrames - 1)),
    subtitleBands: [],
  };
  return sampleScene(source, context, layout && { nodes: layout.arrivalNodes ?? [], overflow: [] });
}

// 先还原到达时的屏幕点，再逆变换至当前镜头内，避免点击后的推近和滚动带走光标。
function pointerStart(
  current: ReturnType<typeof sampleScene>,
  arrival: ReturnType<typeof sampleScene> | undefined,
) {
  if (!arrival || arrival.probe || !arrival.previous) return;
  const { pointerBox: box, view: from } = arrival.resolved;
  const to = current.resolved.view;
  // 到达时缺席的目标沿用该步的坐标回退，之后才出现的同名元素不能重新接管光标。
  const x = box ? box.x + box.width / 2 : arrival.previous.x * arrival.size.width;
  const y = box ? box.y + box.height / 2 : arrival.previous.y * arrival.size.height;
  return localPoint(to, screenPoint(from, { x, y }));
}

function pointerAudit(
  { resolved, hidden, frame }: ReturnType<typeof sampleScene>,
  layout: HtmlLayout | null | undefined,
) {
  if (!layout || hidden) return;
  return {
    anchor: resolved.anchor,
    view: resolved.view,
    offscreen() {
      const message = `片段 ${Number(frame.timeSec.toFixed(3))} 秒，光标不在画面里。镜头推近时要把光标和它要去的目标一起框进来；目标还没出现时，让光标停在原处等它出现，不要先移走。`;
      resolved.issues.push({ kind: 'pointer_offscreen', elementIds: ['pointer'], message });
      resolved.diagnostics.push({ code: 'pointer_offscreen', message });
    },
  };
}

/**
 * 在词法沙箱求值纯帧模块，先净化作者内容，再由宿主构造 foreignObject。
 * 生成的外壳已可信，不能再交给只接受静态 SVG 的净化器。缺少有效 HTML 时抛错。
 */
export function evaluateHtmlCustomScene(
  jsSource: string,
  ctx: HtmlSceneContext,
  layout?: HtmlLayout | null,
  hidePointer?: boolean,
): HtmlSceneResult {
  const current = sampleScene(jsSource, ctx, layout);
  const { frame, previous, resolved, probe, elements, transparent } = current;
  const arrival =
    !hidePointer && previous?.target && previous.at < frame.timeSec && layout !== null
      ? arrivalScene(jsSource, ctx, previous.at, layout)
      : undefined;
  const pointer = hidePointer
    ? ''
    : renderPointer(current.steps, frame.timeSec, current.size, {
        style: resolvePointerStyle(current.pointerStyle, frame.width, frame.height),
        start: pointerStart(current, arrival),
        audit: pointerAudit(current, layout),
      });
  const svg = current.envelope(current.effects, resolved.view, pointer);
  return {
    svg,
    diagnostics: [...current.clean.diagnostics, ...resolved.diagnostics],
    issues: current.hidden ? [] : resolved.issues,
    ...(probe && { probe: arrival?.probe ? { ...probe, arrival: arrival.probe } : probe }),
    ...(transparent && { opaqueBackdrop: false }),
    ...(elements && (transparent || elements.length) ? { elements } : {}),
  };
}
