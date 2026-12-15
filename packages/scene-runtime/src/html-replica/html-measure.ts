import type { HtmlLayout } from '@linetest/contracts';
import { scrollDestination, type HtmlLayoutProbe } from './html-layout.js';
import { intersection } from '../core/geometry.js';
import type { Box } from '../core/frame-types.js';

function box(element: Element): Box {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x, y, width, height };
}

function visible(element: Element, root: Element): boolean {
  if (getComputedStyle(element).visibility !== 'visible') return false;
  for (
    let parent: Element | null = element;
    parent && parent !== root;
    parent = parent.parentElement
  ) {
    const style = getComputedStyle(parent);
    if (style.opacity === '0' || style.contentVisibility === 'hidden') return false;
  }
  return true;
}

// 只遵循视觉层次：背景完全透明且没有文字或图像的空壳不遮挡其下方内容。
function paintsContent(element: Element): boolean {
  const style = getComputedStyle(element);
  // Chromium 会保留透明色的 RGB 分量，广色域颜色则以斜杠分隔透明度。
  const transparent = /^rgba\(.*,[ ]*0\)$|\/\s*0\)$/;
  return (
    !transparent.test(style.backgroundColor) ||
    style.backgroundImage !== 'none' ||
    element.matches('img,svg,input,textarea,select,canvas') ||
    (!transparent.test(style.color) &&
      [...element.childNodes].some(
        (child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim(),
      ))
  );
}

function occluder(element: Element, root: Element, shadow: ShadowRoot, rect: Box) {
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  for (const item of shadow.elementsFromPoint(x, y)) {
    if (!root.contains(item) || !visible(item, root)) continue;
    if (element.contains(item) || item.contains(element)) break;
    if (paintsContent(item)) {
      return item.closest('[data-lt-id]')?.getAttribute('data-lt-id')?.trim() || item.localName;
    }
  }
}

function collectAncestorClips(
  element: Element,
  root: Element,
  scrollIds: ReadonlySet<string>,
): { ancestors: string[]; clips: HtmlLayout['nodes'][number]['clips'] } {
  const ancestors: string[] = [];
  const clips: HtmlLayout['nodes'][number]['clips'] = [];
  let clip: Box | undefined;
  for (
    let parent = element.parentElement;
    parent && parent !== root;
    parent = parent.parentElement
  ) {
    const name = parent.getAttribute('data-lt-id');
    if (name?.trim()) ancestors.push(name);
    // 内部行框随列表内容移动，列表自己的裁切口保持不动。跨越滚动边界后另算交集。
    if (clip && name && scrollIds.has(name)) {
      clips.push({ ...clip, scrollId: name });
      clip = undefined;
    }
    const style = getComputedStyle(parent);
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const bounds = box(parent);
    clip = clip ? (intersection(clip, bounds) ?? { x: 0, y: 0, width: 0, height: 0 }) : bounds;
  }
  if (clip) clips.push(clip);
  return { ancestors, clips };
}

function measureNode(
  element: Element,
  root: Element,
  scrollIds: ReadonlySet<string>,
): HtmlLayout['nodes'][number] | undefined {
  const id = element.getAttribute('data-lt-id');
  if (!id?.trim() || !visible(element, root)) return;
  const rect = box(element);
  if (!rect.width || !rect.height) return;
  const { ancestors, clips } = collectAncestorClips(element, root, scrollIds);
  const scaleY =
    element instanceof HTMLElement && element.offsetHeight ? rect.height / element.offsetHeight : 1;
  return {
    id,
    ...rect,
    ancestors,
    clips,
    scaleY,
    singleChild: element.childElementCount === 1,
    clientTop: element.clientTop,
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  };
}

function hasDirectOrInlineText(el: Element): boolean {
  return [...el.childNodes].some(
    (child) =>
      Boolean(child.textContent?.trim()) &&
      (child.nodeType === Node.TEXT_NODE ||
        (child instanceof HTMLElement && getComputedStyle(child).display === 'inline')),
  );
}

function isEllipsisTruncatedSingleLine(el: Element): boolean {
  if (el.scrollHeight > el.clientHeight) return false;
  const style = getComputedStyle(el);
  return (
    style.whiteSpace === 'nowrap' &&
    style.overflowX === 'hidden' &&
    style.textOverflow === 'ellipsis'
  );
}

function overflowingText(root: Element): string[] {
  const ids = new Set<string>();
  for (const el of root.querySelectorAll('*')) {
    const overflows = el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight;
    if (!el.clientWidth || !el.clientHeight || !overflows) continue;
    // 列表本身的滚动范围不是截字；检查直接文本与嵌套在行内标签中的文案。
    if (!hasDirectOrInlineText(el) || !visible(el, root)) continue;
    if (isEllipsisTruncatedSingleLine(el)) continue;
    ids.add(
      el.closest('[data-lt-id]')?.getAttribute('data-lt-id')?.trim() ||
        el.id.trim() ||
        el.localName,
    );
  }
  return [...ids];
}

function enablePointerEventsForProbe(content: Element): void {
  // 只改临时测量树，让不接收点击的遮罩也出现在按绘制顺序返回的命中栈里。
  const ignored = [...content.querySelectorAll('*')].filter(
    (el) => getComputedStyle(el).pointerEvents === 'none',
  );
  for (const el of ignored) {
    if (el instanceof HTMLElement || el instanceof SVGElement) {
      el.style.setProperty('pointer-events', 'auto', 'important');
    }
  }
}

function measurePostScrollOcclusion(params: {
  readonly scrolls: HtmlLayoutProbe['scrolls'];
  readonly nodes: ReadonlyMap<string, HtmlLayout['nodes'][number]>;
  readonly elements: ReadonlyMap<string, Element>;
  readonly root: Element;
  readonly shadow: ShadowRoot;
}): void {
  const { scrolls, nodes, elements, root, shadow } = params;
  // 仍在同一次离屏准备内。只移动列表内容层，记录滚动到位后点击时的遮挡。
  for (const { id, target, align } of scrolls) {
    const container = nodes.get(id);
    const item = nodes.get(target);
    const child = elements.get(id)?.firstElementChild;
    if (
      !container?.singleChild ||
      !item?.ancestors.includes(id) ||
      !(child instanceof HTMLElement)
    ) {
      continue;
    }
    child.style.setProperty('top', -scrollDestination(container, item, align) + 'px', 'important');
  }
  if (!scrolls.length) return;
  for (const [id, node] of nodes) {
    const el = elements.get(id);
    if (!el || !scrolls.some((s) => node.ancestors.includes(s.id))) continue;
    const front = occluder(el, root, shadow, box(el));
    if (front) node.coveredAfterScroll = front;
  }
}

/**
 * 仅在离屏准备阶段调用。临时影子树与已提交帧隔离，镜头为单位变换，光标不参与命中。
 * 等内嵌图和字体排版稳定后一次性读出像素，成功或失败均移除测量树。
 */
export async function measureHtmlLayout({ svg, scrolls }: HtmlLayoutProbe): Promise<HtmlLayout> {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;opacity:0;z-index:2147483647';
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = svg;
  const root = shadow.querySelector<HTMLElement>('[data-lt-scene]');
  const content = root?.querySelector('[data-lt-content]');
  if (!root || !content) throw new Error('没有可测量的界面');
  root.inert = false;
  document.body.append(host);
  try {
    await Promise.all(
      [...root.querySelectorAll('img')].map((image) => image.decode().catch(() => {})),
    );
    await document.fonts.ready;
    enablePointerEventsForProbe(content);
    const scrollIds = new Set(scrolls.map((s) => s.id));
    const elements = new Map<string, Element>();
    const nodes = new Map<string, HtmlLayout['nodes'][number]>();
    for (const element of content.querySelectorAll('[data-lt-id]')) {
      const node = measureNode(element, root, scrollIds);
      if (!node) continue;
      const front = occluder(element, root, shadow, node);
      if (front) node.coveredBy = front;
      elements.set(node.id, element);
      nodes.set(node.id, node);
    }
    const overflow = overflowingText(content);
    measurePostScrollOcclusion({ scrolls, nodes, elements, root, shadow });
    return { nodes: [...nodes.values()], overflow };
  } finally {
    host.remove();
  }
}
