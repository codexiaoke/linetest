import { clamp } from '../motion/math-sampling.js';
import { MOTION_TOOLKIT, samplePointerPath, type PointerStep } from '../motion/motion-toolkit.js';
import type {
  HtmlPointerStyle,
  HtmlSceneClick,
  HtmlSceneHighlight,
  HtmlScenePointerContext,
  HtmlScenePointerStep,
  HtmlSceneUi,
} from './types.js';
export type {
  HtmlPointerStyle,
  HtmlSceneClick,
  HtmlSceneHighlight,
  HtmlScenePointerStep,
  HtmlSceneUi,
} from './types.js';

type Step = PointerStep & { readonly target?: string };

// 界面按钮在点击后按下 75 ms，光标自身的弹性回弹和波纹仍沿用动效库的采样时长。
const PRESS_MS = 75;

export function isTarget(value: unknown): value is string {
  return typeof value === 'string' && /^[\p{L}\p{N}_-]+$/u.test(value);
}

function isUnit(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 1;
}

function isValidStepTiming(at: unknown, click: unknown, ease: unknown, durationSec: number) {
  if (typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at > durationSec) return false;
  if (click !== undefined && (typeof click !== 'boolean' || (click && at === durationSec))) {
    return false;
  }
  return ease === undefined || typeof ease === 'string';
}

function readStep(raw: unknown, durationSec: number): HtmlScenePointerStep | undefined {
  if (!raw || typeof raw !== 'object') return;
  // 只读取一次，校验后的字段可能进入宿主 CSS，不能再回到作者对象读取访问器。
  const { at, x, y, target, click, ease } = raw as Partial<Step>;
  if (!isValidStepTiming(at, click, ease, durationSec) || typeof at !== 'number') return;
  const timing = { at, ...(click ? { click } : {}), ...(ease ? { ease } : {}) };
  if (target === undefined && isUnit(x) && isUnit(y)) return { ...timing, x, y };
  if (isTarget(target) && x === undefined && y === undefined) return { ...timing, target };
  return;
}

/** 按时间排序后固化回退坐标。首步无坐标时沿用动效库的画幅中心，后续沿用最近坐标步。 */
export function parsePointerPath(raw: unknown, durationSec: number): Step[] {
  if (!Array.isArray(raw)) return [];
  const valid: HtmlScenePointerStep[] = [];
  for (const item of raw) {
    const step = readStep(item, durationSec);
    if (step) valid.push(step);
  }
  let x = 0.5;
  let y = 0.5;
  valid.sort((a, b) => a.at - b.at);
  return valid.map((step) => {
    if (step.target === undefined) ({ x, y } = step);
    return { ...step, x, y };
  });
}

/** 音效和画面共用同一份点击事件结构，冻结数组及每条记录，防止作者改写后续查询。 */
export function pointerClicks(steps: readonly Step[]): readonly HtmlSceneClick[] {
  return Object.freeze(
    steps
      .filter((step) => step.click)
      .map(({ at, x, y, target }) => Object.freeze({ at, x, y, ...(target ? { target } : {}) })),
  );
}

/** 每帧从完整点击表还原状态，倒放和跨帧跳转均无需维护事件游标。 */
export function frameUi(
  clicks: readonly HtmlSceneClick[],
  timeSec: number,
  scrollTo: HtmlSceneUi['scrollTo'],
): HtmlSceneUi {
  const latest = new Map<string, number>();
  for (const click of clicks) {
    if (click.at > timeSec) break;
    if (click.target) latest.set(click.target, click.at);
  }
  return Object.freeze({
    clicks,
    scrollTo,
    clickedAt: (id: string) => latest.get(id),
    pressed(id: string) {
      const at = latest.get(id);
      return at !== undefined && timeSec * 1000 < at * 1000 + PRESS_MS;
    },
    since(id: string) {
      const at = latest.get(id);
      return at === undefined ? -1 : timeSec - at;
    },
  });
}

function pointerPosition(
  steps: readonly Step[],
  index: number,
  axis: 'x' | 'y',
  size: number,
): string {
  const step = steps[index];
  if (!step) return '0px';
  let fallback = step[axis] * size + 'px';
  if (!step.target) return fallback;
  const previous = steps[index - 1];
  if (previous?.target) fallback = `anchor(--lt-${previous.target} center, ${fallback})`;
  return `anchor(--lt-${step.target} center, ${fallback})`;
}

function renderTouchPointer(
  style: string,
  size: HtmlScenePointerContext,
  pressing: number,
  clickRipple: number,
): string {
  // 移动端指尖触控点：半透明高亮圆环 + 深色描边适配明暗界面，点击时弹性缩圈并扩散双环涟漪。
  const px = Math.min(size.width, size.height) / 15;
  const touchStyle = `${style};transform:translate(-50%,-50%)`;
  const outerRipple =
    clickRipple > 0
      ? `<circle data-lt-ripple="" cx="24" cy="24" r="${12 + 24 * clickRipple}" fill="none" stroke="#10b981" stroke-width="2.8" opacity="${(1 - clickRipple) * 0.92}"/>` +
        `<circle cx="24" cy="24" r="${10 + 14 * clickRipple}" fill="none" stroke="#ffffff" stroke-width="2" opacity="${(1 - clickRipple) * 0.75}"/>`
      : '';
  const scale = 1 - pressing * 0.22;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" data-lt-pointer="touch" viewBox="0 0 48 48" width="${px}" height="${px}" style="${touchStyle}">` +
    outerRipple +
    `<g transform="translate(24 24) scale(${scale}) translate(-24 -24)">` +
    '<circle cx="24" cy="24" r="14" fill="rgba(255,255,255,0.42)" stroke="rgba(17,24,39,0.55)" stroke-width="2.4"/>' +
    '<circle cx="24" cy="24" r="8.5" fill="rgba(255,255,255,0.92)" stroke="rgba(16,185,129,0.85)" stroke-width="2"/>' +
    '</g></svg>'
  );
}

/** 只让浏览器排版解析锚点，缓动、按压和波纹全部由当前帧采样。光标与界面共用镜头坐标系。 */
export function renderPointer(
  steps: readonly Step[],
  timeSec: number,
  size: HtmlScenePointerContext,
  pointerStyle: HtmlPointerStyle = 'cursor',
): string {
  const { visible, pressing, clickRipple } = samplePointerPath(timeSec, steps);
  if (!visible) return '';
  const index = steps.findLastIndex((step) => step.at <= timeSec);
  const from = steps[index];
  const to = steps[index + 1];
  if (!from) return '';
  const p = to
    ? MOTION_TOOLKIT.ease(to.ease ?? 'easeInOutCubic', (timeSec - from.at) / (to.at - from.at))
    : 0;
  const position = (axis: 'x' | 'y', length: number) => {
    const start = pointerPosition(steps, index, axis, length);
    if (!p) return start;
    const end = pointerPosition(steps, index + 1, axis, length);
    return `calc(${start} * (1 - ${p}) + ${end} * ${p})`;
  };
  const style =
    'position:absolute;pointer-events:none;z-index:2147483647;overflow:visible;' +
    `left:${position('x', size.width)};top:${position('y', size.height)}`;
  if (pointerStyle === 'touch') {
    return renderTouchPointer(style, size, pressing, clickRipple);
  }
  const px = Math.min(size.width, size.height) / 30;
  const ripple =
    clickRipple > 0
      ? `<circle data-lt-ripple="" r="${6 + 27 * clickRipple}" fill="none" stroke="#38bdf8" stroke-width="3" opacity="${1 - clickRipple}"/>`
      : '';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" data-lt-pointer="" viewBox="0 0 32 32" width="${px}" height="${px}" style="${style}">` +
    ripple +
    `<path transform="scale(${1 - pressing * 0.15})" d="M0 0L2 25L8 19L13 30L18 28L13 17L22 17Z" fill="#111827" stroke="white" stroke-width="2" stroke-linejoin="round"/></svg>`
  );
}

function highlightRule(raw: unknown, timeSec: number): string {
  if (!raw || typeof raw !== 'object') return '';
  const { target, kind, from, to } = raw as Partial<HtmlSceneHighlight>;
  if (
    !isTarget(target) ||
    typeof from !== 'number' ||
    typeof to !== 'number' ||
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    timeSec < from ||
    timeSec >= to
  )
    return '';
  const p = (timeSec - from) / (to - from);
  const selector = `[data-lt-id="${target}"]`;
  if (kind === 'sweep') {
    return `${selector}{background-image:linear-gradient(to right,#facc1566 ${p * 100}%,transparent 0)!important}`;
  }
  if (kind !== 'glow') return '';
  const alpha = clamp(Math.min(p, 1 - p) * 5);
  const color = `rgba(56,189,248,${alpha})`;
  // 同一目标在发光期间仍可按下，两种阴影应同时保留。
  return `${selector}{outline:3px solid ${color}!important;outline-offset:3px;--lt-glow:0 0 18px ${color};box-shadow:var(--lt-glow)!important}`;
}

/** 仅从重写后的属性提取目标，作者不能通过标识符将额外选择器插入宿主规则。 */
export function interactionStyles(
  html: string,
  highlights: unknown,
  ui: HtmlSceneUi,
  timeSec: number,
) {
  const ids = new Set<string>();
  for (const [, id] of html.matchAll(/ data-lt-id="([^"]+)"/g)) {
    if (isTarget(id)) ids.add(id);
  }
  // 命名锚点影响作者的 anchor() 布局，测量树与合成树共用；按压和高亮只用于合成。
  const anchors: string[] = [];
  const styles: string[] = [];
  for (const id of ids) {
    const selector = `[data-lt-id="${id}"]`;
    anchors.push(`${selector}{anchor-name:--lt-${id}!important;--lt-glow:0 0 transparent}`);
    if (ui.pressed(id))
      styles.push(
        `${selector}:not([data-lt-press="none"]){filter:brightness(.92)!important;box-shadow:inset 0 2px 5px #0003,var(--lt-glow)!important}`,
      );
  }
  if (Array.isArray(highlights)) {
    for (const item of highlights) styles.push(highlightRule(item, timeSec));
  }
  return { anchors: anchors.join(''), effects: styles.join('') };
}
