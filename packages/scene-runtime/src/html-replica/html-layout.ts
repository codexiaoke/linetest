import type { HtmlLayout } from '@linetest/contracts';
import type { HtmlSceneDiagnostic } from './html-css.js';
import { auditTextPairs } from './html-text.js';
import { sceneTextSnippets } from './html-sanitizer.js';
import type { Box, LayoutIssue } from '../core/frame-types.js';
import { intersection } from '../core/geometry.js';
import { clamp, sampleEase } from '../motion/math-sampling.js';
import { cameraView, screenBox, type ViewTransform } from './html-camera.js';
import { isTarget } from './ui-replica.js';
import type { HtmlCamera, HtmlLayoutProbe, HtmlSceneUi } from './types.js';
export type { HtmlCamera, HtmlLayoutProbe } from './types.js';

type NodeBox = HtmlLayout['nodes'][number];
type Size = { width: number; height: number };
type Problem = HtmlSceneDiagnostic & { elementIds: string[] };
type ReportFn = (code: Problem['code'], id: string | string[], text: string) => void;
type MovedResult = { readonly box: Box; readonly visible: Box };

/** 准备阶段在滚动终点检查遮挡，抽帧时用同一目标偏移做缓动。 */
export function scrollDestination(container: NodeBox, item: NodeBox, align: string) {
  const factor = align === 'start' ? 0 : align === 'end' ? 1 : 0.5;
  // DOM 矩形已包含祖先缩放；top、滚动高度、边框与可见高度使用容器局部 CSS 像素。
  const top = (item.y - container.y) / container.scaleY - container.clientTop;
  const dest = top - (container.clientHeight - item.height / container.scaleY) * factor;
  return clamp(dest, 0, Math.max(0, container.scrollHeight - container.clientHeight));
}

function isValidScrollOptions(at: number, duration: number, align: string): boolean {
  return (
    Number.isFinite(at) &&
    Number.isFinite(duration) &&
    duration >= 0 &&
    (align === 'start' || align === 'center' || align === 'end')
  );
}

function computeMovedNode(
  node: Box & Pick<NodeBox, 'ancestors' | 'clips'>,
  nodes: ReadonlyMap<string, NodeBox>,
  offsets: ReadonlyMap<string, number>,
): MovedResult | undefined {
  const movement = (id: string) => (offsets.get(id) ?? 0) * (nodes.get(id)?.scaleY ?? 1);
  const displacement = (item: Pick<NodeBox, 'ancestors'>) =>
    item.ancestors.reduce((sum, id) => sum + movement(id), 0);
  const dy = displacement(node);
  const box = dy ? { ...node, y: node.y - dy } : node;
  let visible: Box | null = box;
  for (const clip of node.clips) {
    const container = clip.scrollId && nodes.get(clip.scrollId);
    const shift = container ? movement(container.id) + displacement(container) : 0;
    visible = intersection(visible, { ...clip, y: clip.y - shift });
    if (!visible) return undefined;
  }
  return { box, visible };
}

interface CameraResolutionInput {
  readonly camera: HtmlCamera | undefined;
  readonly layout: HtmlLayout | null | undefined;
  readonly size: Size;
  readonly clipId: string;
  readonly required: boolean;
  readonly targetBox: MovedResult | undefined;
  readonly report: ReportFn;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function resolveCameraTransform(input: CameraResolutionInput) {
  const { target, zoom, padding, x, y } = (input.camera ?? {}) as Partial<{
    target: string;
    zoom: number;
    padding: number;
    x: number;
    y: number;
  }>;
  let centerX = clamp(finiteOr(x, 0.5));
  let centerY = clamp(finiteOr(y, 0.5));
  let scale = finiteOr(zoom, 1);
  if (input.layout === null) {
    input.report(
      'layout_unavailable',
      input.clipId,
      input.required ? '界面测量不可用，已保留全景' : '界面测量不可用，已跳过内部排版检查',
    );
    if (input.required) return { centerX: 0.5, centerY: 0.5, scale: 1 };
  }
  if (target === undefined) return { centerX, centerY, scale, tilt: input.camera?.tilt };
  const focus = input.targetBox?.box;
  if (!focus || !intersection(input.targetBox.visible, { x: 0, y: 0, ...input.size })) {
    if (input.layout) {
      input.report(
        'camera_target',
        isTarget(target) ? target : input.clipId,
        '镜头目标不存在或不可见，已保留全景',
      );
    }
    return { centerX: 0.5, centerY: 0.5, scale: 1 };
  }
  centerX = (focus.x + focus.width / 2) / input.size.width;
  centerY = (focus.y + focus.height / 2) / input.size.height;
  const margin = clamp(finiteOr(padding, 0.1), 0, 0.49);
  const fit =
    (1 - 2 * margin) * Math.min(input.size.width / focus.width, input.size.height / focus.height);
  scale = clamp(finiteOr(zoom, fit), 1, 3);
  return { centerX, centerY, scale, tilt: input.camera?.tilt };
}

function outside(box: Box, view: ViewTransform): boolean {
  const { x, y, width, height } = screenBox(view, box);
  return (
    x < -0.5 || y < -0.5 || x + width > view.size.width + 0.5 || y + height > view.size.height + 0.5
  );
}

function describeOverflow(item: HtmlLayout['overflow'][number], snippet?: string) {
  const axis = (direction: string, value: typeof item.x) =>
    value &&
    `${direction}超出 ${value.scroll - value.client}px（${value.scroll} > ${value.client}，${value.clipped ? '容器裁切' : '溢出可见，抽帧核对'}）`;
  const label = item.selector === item.id ? '' : ` ${item.selector}`;
  return (
    label +
    (snippet ? ` “${snippet}” ` : ' ') +
    [axis('横向', item.x), axis('纵向', item.y)].filter(Boolean).join('、')
  );
}

interface LayoutAudit {
  readonly html: string;
  readonly layout: HtmlLayout | null | undefined;
  readonly nodes: ReadonlyMap<string, NodeBox>;
  readonly offsets: ReadonlyMap<string, number>;
  readonly view: ViewTransform;
  readonly pointer: string | undefined;
  readonly operated: ReadonlySet<string>;
  readonly report: ReportFn;
  readonly subtitleBands: readonly Box[];
}

function auditOverflow(
  items: HtmlLayout['overflow'],
  offsets: ReadonlyMap<string, number>,
  snippets: readonly string[],
  report: ReportFn,
) {
  for (const item of items) {
    if (offsets.has(item.id)) continue;
    const kind = item.x?.clipped || item.y?.clipped ? 'text_truncated' : 'text_overflow';
    report(kind, item.id, describeOverflow(item, snippets[item.textIndex]));
  }
}

function auditText(params: LayoutAudit) {
  const { layout, html, offsets, report, subtitleBands } = params;
  if (!layout) return;
  const lines = layout.textBoxes ?? [];
  if (!layout.overflow.length && !lines.length) return;
  const snippets = sceneTextSnippets(html);
  auditOverflow(layout.overflow, offsets, snippets, report);
  const stage = { x: 0, y: 0, ...params.view.size };
  auditTextPairs(
    lines,
    (line) => {
      const rect = computeMovedNode(line, params.nodes, offsets)?.visible;
      return rect && intersection(screenBox(params.view, rect), stage);
    },
    (ids, a, b) =>
      report(
        'text_overlap',
        ids,
        `“${snippets[a] || ids[0]}”和“${snippets[b] || ids[1]}”同时可见并叠在一起。同一个位置换内容时，先让旧内容完全消失，再让新内容出现；两段本来就要同时出现的话，把位置错开。`,
      ),
  );
  auditTextOcclusion(params, lines, snippets);
  if (subtitleBands.length) auditSubtitleOverlap(params, lines, snippets);
}

function auditTextOcclusion(
  { view, nodes, offsets, report }: LayoutAudit,
  lines: NonNullable<HtmlLayout['textBoxes']>,
  snippets: readonly string[],
) {
  const stage = { x: 0, y: 0, ...view.size };
  const hits = new Map<number, { selector: string; coveredBy: string }>();
  for (const line of lines) {
    if (!line.coveredBy || hits.has(line.textIndex)) continue;
    const rect = computeMovedNode(line, nodes, offsets)?.visible;
    if (!rect) continue;
    const projected = screenBox(view, rect);
    if (!intersection(projected, stage)) continue;
    hits.set(line.textIndex, { selector: line.selector, coveredBy: line.coveredBy });
  }
  for (const [index, { selector, coveredBy }] of hits) {
    const snippet = snippets[index];
    report(
      'text_occluded',
      selector,
      (snippet ? ` “${snippet}” ` : ' ') +
        `被「${coveredBy}」遮挡，请错开元素位置避免卡片或文字重叠`,
    );
  }
}

function auditSubtitleOverlap(
  { view, nodes, offsets, subtitleBands, report }: LayoutAudit,
  lines: NonNullable<HtmlLayout['textBoxes']>,
  snippets: readonly string[],
) {
  // 行框先随列表滚动并裁切，再套用与成片一致的量化镜头。每个文字节点只报告最深的一处。
  const hits = new Map<number, { selector: string; depth: number }>();
  for (const line of lines) {
    const rect = computeMovedNode(line, nodes, offsets)?.visible;
    if (!rect) continue;
    const projected = screenBox(view, rect);
    for (const band of subtitleBands) {
      const overlap = intersection(projected, band);
      if (!overlap || overlap.height <= 4 || overlap.width <= 8) continue;
      if (overlap.height > (hits.get(line.textIndex)?.depth ?? 0)) {
        hits.set(line.textIndex, { selector: line.selector, depth: overlap.height });
      }
    }
  }
  for (const [index, { selector, depth }] of hits) {
    const snippet = snippets[index];
    report(
      'text_occluded',
      selector,
      (snippet ? ` “${snippet}” ` : ' ') +
        `与底部字幕区重叠 ${Math.round(depth)}px，请将底部文字上移至画布底部安全线上方`,
    );
  }
}

function auditOutside(params: LayoutAudit, id: string) {
  const scan = params.layout?.scan;
  if (params.operated.has(id) || scan?.edited.includes(id)) {
    params.report(
      'outside_safe_area',
      [id],
      `刚被操作的「${id}」有一部分出了画面。观众正盯着它，镜头要跟住它：缩小推近幅度，或者让镜头跟着它移动。`,
    );
  } else if (scan?.moved.includes(id)) {
    params.report(
      'outside_safe_area',
      [id],
      `正在移动的「${id}」有一部分出了画面。观众的视线跟着它，镜头要跟住它：缩小推近幅度，或者让它在画面里移动。`,
    );
  } else if (!scan) params.report('outside_safe_area', id, '在当前镜头下出画');
}

function auditLayoutNodes(params: LayoutAudit): void {
  auditText(params);
  for (const node of params.nodes.values()) {
    const box = computeMovedNode(node, params.nodes, params.offsets)?.box;
    // 整体飞出舞台时祖先裁切交集已空，仍须检查原盒子。滚动列表内部消失的行不算飞出。
    const candidate =
      box ?? (params.layout?.scan || params.operated.has(node.id) ? node : undefined);
    if (candidate && outside(candidate, params.view)) auditOutside(params, node.id);
    if (!box) continue;
    const coveredBy = box === node ? node.coveredBy : node.coveredAfterScroll;
    if (node.id === params.pointer && coveredBy) {
      params.report('overlap', node.id, `光标目标被「${coveredBy}」遮挡`);
    }
  }
}

function layoutIssue({ code, message, elementIds }: Problem): LayoutIssue {
  const kind =
    code === 'overlap' ||
    code === 'text_overlap' ||
    code === 'pointer_offscreen' ||
    code === 'text_occluded' ||
    code === 'text_truncated' ||
    code === 'text_overflow'
      ? code
      : 'outside_safe_area';
  return { kind, message, elementIds };
}

/** 只在本次求值内记住滚动请求；没有可变 scrollTop，倒放和跨帧跳转都重新按秒数计算。 */
export function frameLayout(layout: HtmlLayout | null | undefined, timeSec: number, size: Size) {
  const nodes = new Map(layout?.nodes.map((item) => [item.id, item]));
  const offsets = new Map<string, number>();
  const scrolls = new Map<string, HtmlLayoutProbe['scrolls'][number]>();
  const problems: Problem[] = [];
  const report: ReportFn = (code, id, text) => {
    problems.push({
      code,
      elementIds: typeof id === 'string' ? [id] : id,
      message: `片段 ${Number(timeSec.toFixed(3))} 秒，${typeof id === 'string' ? '「' + id + '」' : ''}${text}`,
    });
  };
  const scrollTo: HtmlSceneUi['scrollTo'] = (id, target, options) => {
    const { at, duration, align = 'center' } = options;
    if (!isTarget(id) || !isTarget(target) || !isValidScrollOptions(at, duration, align)) return 0;
    scrolls.set(id, { id, target, align });
    const container = nodes.get(id);
    const item = nodes.get(target);
    let offset = 0;
    if (container?.singleChild && item?.ancestors.includes(id)) {
      const dest = scrollDestination(container, item, align);
      const t =
        duration > 0 ? sampleEase('smooth', (timeSec - at) / duration) : Number(timeSec >= at);
      offset = Math.round(dest * t * 64) / 64;
    } else if (layout) {
      report('scroll_target', target, `无法在「${id}」中定位，请用一个内容层包住全部滚动项`);
    }
    offsets.set(id, offset);
    return offset;
  };
  const scrollStyles = () =>
    Array.from(
      offsets,
      ([id, px]) =>
        `[data-lt-id="${id}"]{overflow:hidden!important}[data-lt-id="${id}"]>:only-child{position:relative!important;top:${-px}px!important}`,
    ).join('');
  function resolve(
    camera: HtmlCamera | undefined,
    pointer: string | undefined,
    clipId: string,
    content: { html: string; subtitleBands: readonly Box[]; operated: ReadonlySet<string> },
  ) {
    const target = camera && 'target' in camera ? camera.target : undefined;
    const required = target !== undefined || offsets.size > 0;
    const moved = (id: string | undefined) => {
      const node = isTarget(id) ? nodes.get(id) : undefined;
      return node && computeMovedNode(node, nodes, offsets);
    };
    const raw = resolveCameraTransform({
      camera,
      layout,
      size,
      clipId,
      required,
      targetBox: moved(target),
      report,
    });
    const view = cameraView(size, raw);
    auditLayoutNodes({ layout, ...content, nodes, offsets, view, pointer, report });
    return {
      required,
      view,
      pointerBox: moved(pointer)?.box,
      anchor: (id: string) => moved(id)?.box ?? nodes.get(id),
      scrolls: [...scrolls.values()],
      issues: problems
        .filter(
          (p) =>
            !layout?.scan ||
            !['scroll_target', 'camera_target', 'layout_unavailable'].includes(p.code),
        )
        .map(layoutIssue),
      diagnostics: problems.map(({ code, message }) => ({ code, message })),
    };
  }
  return { scrollTo, scrollStyles, resolve };
}
