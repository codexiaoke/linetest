import {
  compileCustomSceneModule,
  freezeCustomSceneContext,
  parseCustomSceneElementBoxes,
  type CompiledCustomSceneModule,
  type CustomSceneContext,
  type CustomSceneElementBox,
  type CustomSceneResult,
  type HtmlScenePointerContext,
} from './custom-scene.js';
import { escapeMarkup } from './escape-markup.js';
import type { HtmlSceneDiagnostic } from './html-css.js';
import { sanitizeCustomSceneHtml } from './html-sanitizer.js';
import { clamp } from './math-sampling.js';
import {
  frameUi,
  interactionStyles,
  parsePointerPath,
  pointerClicks,
  renderPointer,
  type HtmlSceneClick,
  type HtmlSceneHighlight,
  type HtmlSceneUi,
} from './ui-replica.js';

/** 界面求值需用片段 ID 隔离样式。时长以秒计，未指定时由总帧数和帧率推导。 */
export interface HtmlSceneContext extends CustomSceneContext {
  readonly clipId: string;
  readonly durationSec?: number;
}

/** 宿主传入 renderFrame 的只读参数，已补齐秒数、工具库和当前帧的交互状态。 */
export type HtmlSceneRenderContext = ReturnType<typeof freezeCustomSceneContext> & {
  readonly clipId: string;
  readonly durationSec: number;
  readonly ui: HtmlSceneUi;
};

/** 作者的 renderFrame 也可直接返回 HTML 字符串。镜头中心为归一化坐标。 */
export interface HtmlSceneFrame {
  readonly html: string;
  readonly css?: string;
  readonly camera?: { readonly x: number; readonly y: number; readonly zoom: number };
  readonly highlights?: readonly HtmlSceneHighlight[];
  readonly elements?: readonly CustomSceneElementBox[];
}

/** 可直接合成的宿主 SVG 片段，附带本帧的净化与清晰度提示。 */
export interface HtmlSceneResult extends CustomSceneResult {
  readonly diagnostics: readonly HtmlSceneDiagnostic[];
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

function cameraLayer(camera: unknown, size: HtmlScenePointerContext, content: string): string {
  const { x, y, zoom } = (camera ?? {}) as Partial<NonNullable<HtmlSceneFrame['camera']>>;
  // 先量化倍率再计算平移，保证焦点在输出像素网格上。禁止 will-change 和三维合成，推近时重新栅格化文字。
  const scale =
    typeof zoom === 'number' && Number.isFinite(zoom)
      ? Math.max(1, Math.round(zoom * 2000) / 2000)
      : 1;
  const translate = (center: unknown, length: number) => {
    const position = typeof center === 'number' && Number.isFinite(center) ? clamp(center) : 0.5;
    return Math.round(length * (0.5 - position * scale) * 16) / 16;
  };
  const dx = translate(x, size.width);
  const dy = translate(y, size.height);
  const transform = `translate(${dx}px,${dy}px) scale(${scale})`;
  return `<div data-lt-camera="" style="position:relative;width:100%;height:100%;transform-origin:0 0;transform:${transform}">${content}</div>`;
}

function scopedStyles(clipId: string, css: string, interactions: string): string {
  // 片段 ID 允许引号与尖括号等字符，样式原始文本和 HTML 属性必须分别编码。
  const id = clipId.replace(
    /[^\p{L}\p{N}_-]/gu,
    (ch) => '\\' + ch.codePointAt(0)?.toString(16) + ' ',
  );
  // 作者写的 *、div 等通用选择器只触达界面，不会重排宿主镜头和光标。
  const author = css ? `@scope ([data-lt-content]){${css}}` : '';
  const force =
    ':scope,*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important;will-change:auto!important}';
  return `<style>@scope ([data-lt-scene="${id}"]){${author}${interactions}${force}}</style>`;
}

/**
 * 在词法沙箱求值纯帧模块，先净化作者内容，再由宿主构造 foreignObject。
 * 生成的外壳已可信，不能再交给只接受静态 SVG 的净化器。缺少有效 HTML 时抛错。
 */
export function evaluateHtmlCustomScene(jsSource: string, ctx: HtmlSceneContext): HtmlSceneResult {
  const frame = freezeCustomSceneContext(ctx);
  const durationSec =
    ctx.durationSec ?? (ctx.totalFrames * ctx.fps.denominator) / ctx.fps.numerator;
  const size = { width: frame.width, height: frame.height, props: frame.props, durationSec };
  const mod = compileCustomSceneModule(jsSource, 'html');
  const steps = sceneSteps(mod, size);
  const ui = frameUi(pointerClicks(steps), frame.timeSec);
  const input: HtmlSceneRenderContext = Object.freeze({
    ...frame,
    clipId: ctx.clipId,
    durationSec,
    ui,
  });
  const raw = mod.renderFrame(input);
  const result = typeof raw === 'string' ? { html: raw } : (raw as Partial<HtmlSceneFrame> | null);
  const { html, css, highlights, elements: boxes, camera: lens } = result ?? {};
  if (typeof html !== 'string') throw new Error('界面复刻必须返回 HTML 字符串或 { html } 对象');
  const clean = sanitizeCustomSceneHtml(html, typeof css === 'string' ? css : '');
  const elements = parseCustomSceneElementBoxes(boxes);
  const styles = scopedStyles(
    ctx.clipId,
    clean.css,
    interactionStyles(clean.html, highlights, ui, frame.timeSec),
  );
  const content = `<div data-lt-content="" style="width:100%;height:100%">${clean.html}</div>`;
  const camera = cameraLayer(lens, size, content + renderPointer(steps, frame.timeSec, size));
  const svg =
    `<foreignObject width="${frame.width}" height="${frame.height}">` +
    `<div xmlns="http://www.w3.org/1999/xhtml" inert="" data-lt-scene="${escapeMarkup(ctx.clipId)}" ` +
    'style="position:relative;width:100%;height:100%;contain:strict;overflow:hidden;anchor-scope:all">' +
    `${styles}${camera}</div></foreignObject>`;
  return { svg, diagnostics: clean.diagnostics, ...(elements?.length ? { elements } : {}) };
}
