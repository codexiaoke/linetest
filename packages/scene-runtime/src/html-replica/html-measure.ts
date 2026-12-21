import type { HtmlLayout } from '@linetest/contracts';
import { scrollDestination, type HtmlLayoutProbe } from './html-layout.js';
import { clipVisibleRect, textOccluder } from './html-occlusion.js';
import { textLineage, textOpacity } from './html-text.js';
import { sceneTextNodes } from './html-sanitizer.js';
import { hashStableSeed } from '../motion/math-sampling.js';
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

// Chromium 会保留透明色的 RGB 分量，广色域颜色则以斜杠分隔透明度。
const transparent = /^rgba\(.*,[ ]*0\)$|\/\s*0\)$/;

// 只遵循视觉层次：背景完全透明且没有文字或图像的空壳不遮挡其下方内容。
function paintsContent(element: Element): boolean {
  const style = getComputedStyle(element);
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
  first: Element | null,
  root: Element,
  scrollIds: ReadonlySet<string>,
): { ancestors: string[]; clips: HtmlLayout['nodes'][number]['clips'] } {
  const ancestors: string[] = [];
  const clips: HtmlLayout['nodes'][number]['clips'] = [];
  let clip: Box | undefined;
  for (let parent = first; parent && parent !== root; parent = parent.parentElement) {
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

// 只比较节点在定位容器内的排版与自身变换，外层整页平移、透视和缩放属于运镜。
function localGeometry(el: Element) {
  if (!(el instanceof HTMLElement)) return;
  const transform = getComputedStyle(el).transform;
  const m = transform === 'none' ? undefined : new DOMMatrixReadOnly(transform);
  const localBox = {
    x: el.offsetLeft + (m?.m41 ?? 0),
    y: el.offsetTop + (m?.m42 ?? 0),
    width: el.offsetWidth * Math.abs(m?.m11 ?? 1),
    height: el.offsetHeight * Math.abs(m?.m22 ?? 1),
  };
  // 等长替换也是输入。只传变更比较值，不把输入内容写进离屏响应。
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)
    return { localBox, inputRevision: hashStableSeed(el.value) };
  if (el.isContentEditable) return { localBox, inputRevision: hashStableSeed(el.textContent) };
  return { localBox };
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
  const { ancestors, clips } = collectAncestorClips(element.parentElement, root, scrollIds);
  const scaleY =
    element instanceof HTMLElement && element.offsetHeight ? rect.height / element.offsetHeight : 1;
  return {
    id,
    ...rect,
    ...localGeometry(element),
    ancestors,
    clips,
    scaleY,
    singleChild: element.childElementCount === 1,
    clientTop: element.clientTop,
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  };
}

function overflowAxis(scroll: number, client: number, overflow: string) {
  // 可见字形的小幅延伸并不截字。真正裁切的轴即使只差一个像素也保留。
  const clipped = overflow !== 'visible';
  if (scroll > client + (clipped ? 0 : 2)) return { scroll, client, clipped };
}

function textSelector(el: Element) {
  const classes = [...el.classList].join('.');
  const suffix = el.id ? '#' + el.id : classes ? '.' + classes : '';
  return el.localName + suffix.slice(0, 64);
}

function textOverflow(el: Element, textIndex: number): HtmlLayout['overflow'][number] | undefined {
  if (!el.clientWidth || !el.clientHeight) return;
  if (el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight) return;
  const style = getComputedStyle(el);
  const ellipsis =
    style.whiteSpace === 'nowrap' &&
    style.overflowX === 'hidden' &&
    style.textOverflow === 'ellipsis';
  const x = ellipsis ? undefined : overflowAxis(el.scrollWidth, el.clientWidth, style.overflowX);
  const y = overflowAxis(el.scrollHeight, el.clientHeight, style.overflowY);
  if (!x && !y) return;
  const selector = textSelector(el);
  const id =
    el.closest('[data-lt-id]')?.getAttribute('data-lt-id')?.trim() || el.id.trim() || selector;
  return { id, selector, textIndex, x, y };
}

function textIndexLookup(svg: string) {
  // 探针中正文之后只有宿主闭合标签；作者不能生成 data-lt-content，故不会误读样式或光标。
  const texts = sceneTextNodes(svg.slice(svg.lastIndexOf('<div data-lt-content=')));
  const indices = new Map<string, number[]>();
  for (let index = texts.length - 1; index >= 0; index--) {
    const text = texts[index];
    if (!text?.trim()) continue;
    const matches = indices.get(text);
    if (matches) matches.push(index);
    else indices.set(text, [index]);
  }
  // Chromium 纠正表格嵌套时会重排文字。按相同文案的出现次序匹配，合并后无法还原的节点不引用别人的文案。
  let unmatched = texts.length;
  return (text: string) => indices.get(text)?.pop() ?? unmatched++;
}

interface MeasureTextInput {
  readonly content: Element;
  readonly root: Element;
  readonly shadow: ShadowRoot;
  readonly scrollIds: ReadonlySet<string>;
  readonly svg: string;
}

interface LineCollectContext {
  readonly parent: Element;
  readonly root: Element;
  readonly shadow: ShadowRoot;
  readonly scrollIds: ReadonlySet<string>;
  readonly stage: Box;
  readonly vectors: readonly Box[];
  readonly textIndex: number;
  readonly range: Range;
}

function collectLineBoxes(
  ctx: LineCollectContext,
  target: NonNullable<HtmlLayout['textBoxes']>,
): void {
  const { parent, root, shadow, scrollIds, stage, textIndex, range } = ctx;
  const opacity = textOpacity(parent, root);
  if (!opacity) return;
  const lineage = textLineage(parent, root);
  const clips = collectAncestorClips(parent, root, scrollIds);
  const scrollable = clips.ancestors.some((id) => scrollIds.has(id));
  const selector = textSelector(parent);
  for (const { x, y, width, height } of range.getClientRects()) {
    const visibleRect = scrollable
      ? undefined
      : clipVisibleRect({ x, y, width, height }, clips.clips, stage);
    const coveredBy = visibleRect
      ? textOccluder({ parent, root, shadow, visibleRect }, ctx.vectors)
      : undefined;
    target.push({
      selector,
      textIndex,
      opacity,
      lineage,
      owner: parent.getAttribute('data-lt-id')?.trim() || undefined,
      x,
      y,
      width,
      height,
      ...clips,
      ...(coveredBy ? { coveredBy } : {}),
    });
  }
}

function measureText({ content, root, shadow, scrollIds, svg }: MeasureTextInput) {
  const overflow: HtmlLayout['overflow'] = [];
  const textBoxes: NonNullable<HtmlLayout['textBoxes']> = [];
  const seen = new Set<Element>();
  const stage = box(root);
  // 图标与文字相离时沿用中线五点；细描边可能命中时补测上下两排。允许溢出的 SVG 不按视口裁剪。
  const vectors = [...content.querySelectorAll('svg')].map((el) =>
    getComputedStyle(el).overflow === 'visible' ? stage : box(el),
  );
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const indexOf = textIndexLookup(svg);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent;
    if (!text?.trim()) continue;
    // 隐藏节点也消耗同文案的序号，空白节点已在净化稿的序号中保留。
    const textIndex = indexOf(text);
    const parent = node.parentElement;
    if (!parent || !visible(parent, root)) continue;
    // 只量实际排字的行，不能让全宽容器的空白部分触发字幕或卡片遮挡。
    range.selectNodeContents(node);
    collectLineBoxes(
      { parent, root, shadow, scrollIds, stage, vectors, textIndex, range },
      textBoxes,
    );
    let el: Element | null = parent;
    while (el && el !== content && getComputedStyle(el).display === 'inline') el = el.parentElement;
    if (!el || el === content || seen.has(el)) continue;
    seen.add(el);
    const issue = textOverflow(el, textIndex);
    if (issue) overflow.push(issue);
  }
  return { overflow, textBoxes };
}

// 计算样式已合并同一 transform 内的变换。取平面两条基向量的长度，排除单纯旋转、Z 平移和 CSS zoom。
function blurry3dScale(transform: string): boolean {
  if (!transform.startsWith('matrix3d(')) return false;
  const m = new DOMMatrixReadOnly(transform);
  if (!(m.m14 || m.m24 || m.m34 || m.m13 || m.m23 || m.m31 || m.m32)) return false;
  // Chromium 输出矩阵只有约六位有效数字，避免刚好 1.05 的旋转因舍入误报。
  const scale = Math.max(Math.hypot(m.m11, m.m12, m.m13), Math.hypot(m.m21, m.m22, m.m23));
  return Number(scale.toPrecision(6)) > 1.05;
}

function inspectProbeStyles(content: Element): boolean {
  // 在临时测量树上先读完作者样式，再让不接收点击的遮罩也出现在命中栈里。
  const ignored: Element[] = [];
  let blurry = blurry3dScale(getComputedStyle(content).transform);
  for (const el of content.querySelectorAll('*')) {
    const style = getComputedStyle(el);
    if (style.pointerEvents === 'none') ignored.push(el);
    blurry ||= blurry3dScale(style.transform);
  }
  for (const el of ignored) {
    if (el instanceof HTMLElement || el instanceof SVGElement) {
      el.style.setProperty('pointer-events', 'auto', 'important');
    }
  }
  return blurry;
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
    const blurry = inspectProbeStyles(content);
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
    const text = measureText({ content, root, shadow, scrollIds, svg });
    measurePostScrollOcclusion({ scrolls, nodes, elements, root, shadow });
    return { nodes: [...nodes.values()], ...text, ...(blurry && { blurry3dScale: true }) };
  } finally {
    host.remove();
  }
}
