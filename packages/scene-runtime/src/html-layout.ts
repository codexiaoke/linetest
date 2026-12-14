import type { HtmlLayout } from '@linetest/contracts';
import type { HtmlSceneDiagnostic } from './html-css.js';
import type { Box, LayoutIssue } from './frame-types.js';
import type { CameraPosition } from './motion-toolkit.js';
import { intersection } from './geometry.js';
import { clamp, sampleEase } from './math-sampling.js';
import { isTarget, type HtmlSceneUi } from './ui-replica.js';

/** 目标镜头单边留白为视口比例，省略倍率时在验收过的三倍清晰度范围内自适应。 */
export type HtmlCamera =
  CameraPosition | { readonly target: string; readonly zoom?: number; readonly padding?: number };

/** 仅由未绑定几何快照的求值生成，供宿主准备。净化标记不携带光标和镜头运动。 */
export interface HtmlLayoutProbe {
  readonly svg: string;
  readonly required: boolean;
  readonly scrolls: readonly { id: string; target: string; align: 'start' | 'center' | 'end' }[];
}

type NodeBox = HtmlLayout['nodes'][number];
type Size = { width: number; height: number };
type Problem = HtmlSceneDiagnostic & { elementIds: string[] };

// 准备阶段在滚动终点检查遮挡，抽帧时用同一目标偏移做缓动。
export function scrollDestination(container: NodeBox, item: NodeBox, align: string) {
  const factor = align === 'start' ? 0 : align === 'end' ? 1 : 0.5;
  // DOM 矩形已包含祖先缩放；top、滚动高度、边框与可见高度使用容器局部 CSS 像素。
  const top = (item.y - container.y) / container.scaleY - container.clientTop;
  const dest = top - (container.clientHeight - item.height / container.scaleY) * factor;
  return clamp(dest, 0, Math.max(0, container.scrollHeight - container.clientHeight));
}

/** 只在本次求值内记住滚动请求；没有可变 scrollTop，倒放和跨帧跳转都重新按秒数计算。 */
export function frameLayout(layout: HtmlLayout | null | undefined, timeSec: number, size: Size) {
  const nodes = new Map(layout?.nodes.map((item) => [item.id, item]));
  const offsets = new Map<string, number>();
  const scrolls = new Map<string, HtmlLayoutProbe['scrolls'][number]>();
  const problems: Problem[] = [];
  const report = (code: Problem['code'], id: string, text: string) => {
    problems.push({
      code,
      elementIds: [id],
      message: `片段 ${Number(timeSec.toFixed(3))} 秒，「${id}」${text}`,
    });
  };
  const scrollTo: HtmlSceneUi['scrollTo'] = (id, target, options) => {
    if (!isTarget(id) || !isTarget(target)) return 0;
    const { at, duration, align = 'center' } = options;
    if (!Number.isFinite(at) || !Number.isFinite(duration) || duration < 0) return 0;
    if (align !== 'start' && align !== 'center' && align !== 'end') return 0;
    scrolls.set(id, { id, target, align });
    const container = nodes.get(id),
      item = nodes.get(target);
    let offset = 0;
    if (container?.singleChild && item?.ancestors.includes(id)) {
      const dest = scrollDestination(container, item, align);
      const t =
        duration > 0 ? sampleEase('smooth', (timeSec - at) / duration) : Number(timeSec >= at);
      offset = Math.round(dest * t * 64) / 64;
    } else if (layout)
      report('scroll_target', target, `无法在「${id}」中定位，请用一个内容层包住全部滚动项`);
    offsets.set(id, offset);
    return offset;
  };
  const scrollStyles = () =>
    Array.from(
      offsets,
      ([id, px]) =>
        `[data-lt-id="${id}"]{overflow:hidden!important}[data-lt-id="${id}"]>:only-child{position:relative!important;top:${-px}px!important}`,
    ).join('');
  // 各列表写入的 top 是局部值。目标和内部裁切框都按所属列表的实际缩放换算到镜头空间。
  function movement(id: string) {
    return (offsets.get(id) ?? 0) * (nodes.get(id)?.scaleY ?? 1);
  }
  function displacement(node: NodeBox) {
    return node.ancestors.reduce((sum, id) => sum + movement(id), 0);
  }
  function moved(node: NodeBox) {
    const dy = displacement(node);
    const box = dy ? { ...node, y: node.y - dy } : node;
    let visible: Box | null = box;
    for (const clip of node.clips) {
      const container = clip.scrollId && nodes.get(clip.scrollId);
      const shift = container ? movement(container.id) + displacement(container) : 0;
      visible = intersection(visible, { ...clip, y: clip.y - shift });
      if (!visible) return;
    }
    return { box, visible };
  }
  function resolve(camera: HtmlCamera | undefined, pointer: string | undefined, clipId: string) {
    const { target, zoom, padding, x, y } = (camera ?? {}) as Partial<{
      target: string;
      zoom: number;
      padding: number;
      x: number;
      y: number;
    }>;
    const required = target !== undefined || offsets.size > 0;
    const found = isTarget(target) ? nodes.get(target) : undefined;
    const targetBox = found && moved(found);
    const focus = targetBox?.box;
    let centerX = Number.isFinite(x) ? clamp(x ?? 0.5) : 0.5;
    let centerY = Number.isFinite(y) ? clamp(y ?? 0.5) : 0.5;
    let scale = typeof zoom === 'number' && Number.isFinite(zoom) ? zoom : 1;
    if (layout === null) {
      report(
        'layout_unavailable',
        clipId,
        required ? '界面测量不可用，已保留全景' : '界面测量不可用，已跳过内部排版检查',
      );
      if (required) {
        centerX = centerY = 0.5;
        scale = 1;
      }
    }
    if (target !== undefined) {
      if (!focus || !intersection(targetBox.visible, { x: 0, y: 0, ...size })) {
        if (layout)
          report(
            'camera_target',
            isTarget(target) ? target : clipId,
            '镜头目标不存在或不可见，已保留全景',
          );
        centerX = centerY = 0.5;
        scale = 1;
      } else {
        centerX = (focus.x + focus.width / 2) / size.width;
        centerY = (focus.y + focus.height / 2) / size.height;
        const margin =
          typeof padding === 'number' && Number.isFinite(padding) ? clamp(padding, 0, 0.49) : 0.1;
        const fit =
          (1 - 2 * margin) * Math.min(size.width / focus.width, size.height / focus.height);
        scale = clamp(typeof zoom === 'number' && Number.isFinite(zoom) ? zoom : fit, 1, 3);
      }
    }
    // 先量化倍率再算位移，排版审计与实际镜头使用完全相同的可见边界。
    scale = Math.max(1, Math.round(scale * 2000) / 2000);
    const dx = Math.round(size.width * (0.5 - centerX * scale) * 16) / 16;
    const dy = Math.round(size.height * (0.5 - centerY * scale) * 16) / 16;
    const transform = `translate(${dx}px,${dy}px) scale(${scale})`;
    for (const id of layout?.overflow ?? [])
      if (!offsets.has(id)) report('text_truncated', id, '文字被裁切或超出容器');
    for (const node of nodes.values()) {
      const box = moved(node)?.box;
      if (!box) continue;
      if (outside(box, dx, dy, scale, size))
        report('outside_safe_area', node.id, '在当前镜头下出画');
      const coveredBy = box === node ? node.coveredBy : node.coveredAfterScroll;
      if (node.id === pointer && coveredBy)
        report('overlap', node.id, `光标目标被「${coveredBy}」遮挡`);
    }
    const issues: LayoutIssue[] = problems.map(({ code, message, elementIds }) => ({
      kind: code === 'overlap' || code === 'text_truncated' ? code : 'outside_safe_area',
      message,
      elementIds,
    }));
    return {
      required,
      scrolls: [...scrolls.values()],
      transform,
      issues,
      diagnostics: problems.map(({ code, message }) => ({ code, message })),
    };
  }
  return { scrollTo, scrollStyles, resolve };
}

function outside(box: Box, dx: number, dy: number, scale: number, size: Size) {
  const x = dx + box.x * scale,
    y = dy + box.y * scale;
  return (
    x < -0.5 ||
    y < -0.5 ||
    x + box.width * scale > size.width + 0.5 ||
    y + box.height * scale > size.height + 0.5
  );
}
