import { expect } from 'vitest';
import {
  compileCustomSceneModule,
  createDeterministicRng,
  MOTION_TOOLKIT,
} from '@linetest/scene-runtime';
import type { PrincipleTemplateId, WorkVisualTheme } from '@linetest/contracts';
import { transpileCustomSceneSource } from '../../../infra/media/custom-scene-compiler.js';
import { buildPrincipleTemplate, type PrincipleRect } from '../principle/principle-templates.js';

export interface MockDrawOp {
  readonly op: string;
  readonly args: readonly unknown[];
  readonly state?: Record<string, unknown>;
}

export const DARK_THEME: WorkVisualTheme = {
  background: '#0b101b',
  foreground: '#f8fafc',
  accent: '#38bdf8',
  fontFamily: 'sans-serif',
  presetId: 'cyber_dark',
  surfacePattern: 'dots',
  subtitleStyle: 'cinema',
};

export const LIGHT_THEME: WorkVisualTheme = {
  background: '#f7f3ea',
  foreground: '#1c1917',
  accent: '#d97706',
  fontFamily: 'serif',
  presetId: 'draft_paper',
  surfacePattern: 'paper',
  subtitleStyle: 'cinema',
};

/** 轻量确定性 Mock Canvas 2D 上下文，记录全部绘制指令与绘制文本以校验帧确定性与节拍揭示。 */
export function createRecordingCanvas2D() {
  const ops: MockDrawOp[] = [];
  const texts: string[] = [];
  const state = {
    fillStyle: '#000000' as unknown,
    strokeStyle: '#000000' as unknown,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '10px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  };
  const stack: (typeof state)[] = [];
  const snap = () => ({
    fillStyle: typeof state.fillStyle === 'string' ? state.fillStyle : '[gradient]',
    strokeStyle: typeof state.strokeStyle === 'string' ? state.strokeStyle : '[gradient]',
    lineWidth: Number(state.lineWidth.toFixed(3)),
    globalAlpha: Number(state.globalAlpha.toFixed(4)),
    font: state.font,
    textAlign: state.textAlign,
  });
  const round = (v: number) => Math.round(v * 100) / 100;

  const ctx2d = {
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v) {
      state.fillStyle = v;
    },
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v) {
      state.strokeStyle = v;
    },
    get lineWidth() {
      return state.lineWidth;
    },
    set lineWidth(v) {
      state.lineWidth = v;
    },
    get lineCap() {
      return state.lineCap;
    },
    set lineCap(v) {
      state.lineCap = v;
    },
    get lineJoin() {
      return state.lineJoin;
    },
    set lineJoin(v) {
      state.lineJoin = v;
    },
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(v) {
      state.globalAlpha = v;
    },
    get font() {
      return state.font;
    },
    set font(v) {
      state.font = v;
    },
    get textAlign() {
      return state.textAlign;
    },
    set textAlign(v) {
      state.textAlign = v;
    },
    get textBaseline() {
      return state.textBaseline;
    },
    set textBaseline(v) {
      state.textBaseline = v;
    },
    save() {
      stack.push({ ...state });
      ops.push({ op: 'save', args: [] });
    },
    restore() {
      const prev = stack.pop();
      if (prev) Object.assign(state, prev);
      ops.push({ op: 'restore', args: [] });
    },
    beginPath() {
      ops.push({ op: 'beginPath', args: [] });
    },
    closePath() {
      ops.push({ op: 'closePath', args: [] });
    },
    moveTo(x: number, y: number) {
      ops.push({ op: 'moveTo', args: [round(x), round(y)] });
    },
    lineTo(x: number, y: number) {
      ops.push({ op: 'lineTo', args: [round(x), round(y)] });
    },
    arc(x: number, y: number, r: number, a0: number, a1: number) {
      ops.push({ op: 'arc', args: [round(x), round(y), round(r), round(a0), round(a1)] });
    },
    roundRect(x: number, y: number, w: number, h: number, r: number) {
      ops.push({ op: 'roundRect', args: [round(x), round(y), round(w), round(h), round(r)] });
    },
    rect(x: number, y: number, w: number, h: number) {
      ops.push({ op: 'rect', args: [round(x), round(y), round(w), round(h)] });
    },
    clip() {
      ops.push({ op: 'clip', args: [] });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      ops.push({ op: 'fillRect', args: [round(x), round(y), round(w), round(h)], state: snap() });
    },
    clearRect(x: number, y: number, w: number, h: number) {
      ops.push({ op: 'clearRect', args: [round(x), round(y), round(w), round(h)] });
    },
    fill() {
      ops.push({ op: 'fill', args: [], state: snap() });
    },
    stroke() {
      ops.push({ op: 'stroke', args: [], state: snap() });
    },
    setLineDash(dash: number[]) {
      ops.push({ op: 'setLineDash', args: [...dash] });
    },
    measureText(str: string) {
      const m = state.font.match(/(\d+(?:\.\d+)?)px/);
      const fs = m ? Number(m[1]) : 24;
      let width = 0;
      for (const ch of String(str)) {
        width += (ch.codePointAt(0) ?? 0) >= 0x2e80 ? fs : fs * 0.6;
      }
      return { width };
    },
    fillText(str: string, x: number, y: number, maxW?: number) {
      const s = String(str);
      texts.push(s);
      ops.push({
        op: 'fillText',
        args: [s, round(x), round(y), ...(maxW !== undefined ? [round(maxW)] : [])],
        state: snap(),
      });
    },
    createLinearGradient() {
      const stops: [number, string][] = [];
      return {
        addColorStop(offset: number, color: string) {
          stops.push([offset, color]);
        },
      };
    },
    createRadialGradient() {
      const stops: [number, string][] = [];
      return {
        addColorStop(offset: number, color: string) {
          stops.push([offset, color]);
        },
      };
    },
  };

  return { ctx2d, ops, texts };
}

const compiledCache = new Map<
  string,
  {
    readonly mod: ReturnType<typeof compileCustomSceneModule>;
    readonly defaultProps: Readonly<Record<string, unknown>>;
  }
>();

/** 编译（带缓存）并按指定视口与帧号渲染原理模板，返回序列化指令轨迹、指令数组与绘制文本。 */
export function renderCompiledPrincipleFrame(
  templateId: PrincipleTemplateId,
  props: Readonly<Record<string, unknown>>,
  opts: {
    readonly width: number;
    readonly height: number;
    readonly localFrame: number;
    readonly totalFrames: number;
    readonly theme?: WorkVisualTheme;
  },
) {
  const cacheKey = `${templateId}:${JSON.stringify(props)}`;
  let entry = compiledCache.get(cacheKey);
  if (!entry) {
    const built = buildPrincipleTemplate(templateId, props);
    const transpiled = transpileCustomSceneSource(
      built.code,
      `scenes/${templateId}.ts`,
      'canvas2d',
    );
    entry = {
      mod: compileCustomSceneModule(transpiled, 'canvas2d'),
      defaultProps: built.defaultProps,
    };
    compiledCache.set(cacheKey, entry);
  }
  const recorder = createRecordingCanvas2D();
  const fps = { numerator: 30, denominator: 1 };
  const timeSec = (opts.localFrame * fps.denominator) / fps.numerator;
  const progress = opts.totalFrames > 1 ? opts.localFrame / (opts.totalFrames - 1) : 0;
  entry.mod.renderFrame({
    ctx2d: recorder.ctx2d,
    clear: (color?: string) => {
      recorder.ctx2d.clearRect(0, 0, opts.width, opts.height);
      if (color) {
        recorder.ctx2d.fillStyle = color;
        recorder.ctx2d.fillRect(0, 0, opts.width, opts.height);
      }
    },
    drawIcon: () => {},
    icons: [],
    frameIndex: opts.localFrame,
    localFrame: opts.localFrame,
    totalFrames: opts.totalFrames,
    progress,
    timeSec,
    width: opts.width,
    height: opts.height,
    fps,
    theme: opts.theme ?? DARK_THEME,
    props: entry.defaultProps,
    motion: MOTION_TOOLKIT,
    rand: createDeterministicRng(`test:${templateId}:${opts.localFrame}`),
    assets: {},
  });
  return {
    trace: JSON.stringify(recorder.ops),
    ops: recorder.ops,
    texts: recorder.texts,
  };
}

/** 断言目标包围盒严格落在给定安全容器之内且宽高为正。 */
export function assertInsideSafe(rect: PrincipleRect, container: PrincipleRect, label: string) {
  expect(rect.x, `${label}.x`).toBeGreaterThanOrEqual(container.x - 0.5);
  expect(rect.y, `${label}.y`).toBeGreaterThanOrEqual(container.y - 0.5);
  expect(rect.x + rect.width, `${label}.right`).toBeLessThanOrEqual(
    container.x + container.width + 0.5,
  );
  expect(rect.y + rect.height, `${label}.bottom`).toBeLessThanOrEqual(
    container.y + container.height + 0.5,
  );
  expect(rect.width, `${label}.width`).toBeGreaterThan(0);
  expect(rect.height, `${label}.height`).toBeGreaterThan(0);
}

/** 断言一组包围盒两两之间不存在面积重叠。 */
export function assertNoOverlap(rects: readonly PrincipleRect[], label = 'rect') {
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      if (!a || !b) continue;
      const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      expect(overlapX > 0.5 && overlapY > 0.5, `${label}[${i}] vs [${j}]`).toBe(false);
    }
  }
}
