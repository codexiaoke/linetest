import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';
import { TICKS_PER_SECOND } from '@linetest/contracts';
import { tickRangeToFrameBounds } from '@linetest/core';
import {
  compileCustomSceneModule,
  createDeterministicRng,
  evaluateCustomScene,
  evaluateCustomSceneElements,
  evaluateHtmlCustomScene,
  lockCustomSceneFunctionConstructors,
  MOTION_TOOLKIT,
  renderVectorIconSvg,
  sanitizeCustomSceneHtml,
  sanitizeCustomSceneSvg,
  validateCustomSceneCode,
  VECTOR_ICON_NAMES,
  type CompiledCustomSceneModule,
  type CustomSceneElementBox,
  type HtmlSceneContext,
} from '@linetest/scene-runtime';
import type { SceneInput } from './props.js';

const HostProxy = Proxy;

function invalid(): never {
  throw new Error('画件预审失败');
}

// 隔离线程不继承凭据，也不允许场景自行装载模块或分配大块堆外缓冲区。
function restrictWorker() {
  registerHooks({ resolve: invalid });
  lockCustomSceneFunctionConstructors();
  for (const key of [
    'fetch',
    'WebSocket',
    'EventSource',
    'XMLHttpRequest',
    'crypto',
    'navigator',
    'localStorage',
    'sessionStorage',
    'eval',
    'process',
    'require',
    'module',
    'global',
    'Buffer',
    'WebAssembly',
    'BroadcastChannel',
    'Worker',
    'MessageChannel',
    'Proxy',
    'Atomics',
    'ArrayBuffer',
    'SharedArrayBuffer',
    'DataView',
    'Int8Array',
    'Uint8Array',
    'Uint8ClampedArray',
    'Int16Array',
    'Uint16Array',
    'Int32Array',
    'Uint32Array',
    'Float16Array',
    'Float64Array',
    'BigInt64Array',
    'BigUint64Array',
  ]) {
    if (!(key in globalThis)) continue;
    Object.defineProperty(globalThis, key, {
      value: undefined,
      configurable: false,
      writable: false,
    });
  }
}

function checkBounds(ctx: HtmlSceneContext, elements?: readonly CustomSceneElementBox[]) {
  for (const { box } of elements ?? []) {
    if (box.x < 0 || box.y < 0 || box.x + box.width > ctx.width || box.y + box.height > ctx.height)
      invalid();
  }
}

function frameContext(input: SceneInput, width: number, height: number) {
  const fps = { numerator: 30, denominator: 1 };
  const { endFrame: totalFrames } = tickRangeToFrameBounds(
    { startTick: 0, endTick: input.defaultDurationTicks },
    fps,
  );
  return Object.freeze({
    clipId: 'template',
    width,
    height,
    fps: Object.freeze(fps),
    frameIndex: 0,
    localFrame: 0,
    timeSec: 0,
    totalFrames,
    progress: 0,
    durationSec: input.defaultDurationTicks / TICKS_PER_SECOND,
    theme: Object.freeze(input.theme),
    props: Object.freeze(input.props),
    motion: MOTION_TOOLKIT,
    icons: VECTOR_ICON_NAMES,
    icon: renderVectorIconSvg,
  });
}

// 无 GPU 的预审比较绘图指令和测量结果，不把指令记录当成实际渲染的像素。
function drawingEnvironment() {
  const commands: unknown[] = [];
  const op =
    (name: string) =>
    (...args: unknown[]) => {
      commands.push([name, ...args]);
    };
  const drawingMethods = (
    'save restore clearRect fillRect strokeRect fillText strokeText beginPath closePath moveTo lineTo ' +
    'arc arcTo bezierCurveTo quadraticCurveTo ellipse rect roundRect clip fill stroke setLineDash ' +
    'scale rotate translate transform setTransform resetTransform drawImage'
  ).split(' ');
  const ctx2d = new HostProxy<Record<string, unknown>>(
    {
      ...Object.fromEntries(drawingMethods.map((name) => [name, op(name)])),
      measureText: (text: string) => ({ width: String(text).length * 10 }),
      createLinearGradient: () => ({ addColorStop: op('color') }),
      createRadialGradient: () => ({ addColorStop: op('color') }),
    },
    {
      set(target, key: string, value: unknown) {
        commands.push([key, value]);
        target[key] = value;
        return true;
      },
    },
  );
  return { commands, ctx2d, clear: op('clear'), drawIcon: op('icon') };
}

// 三维预审仅记录场景树与变换，不加载模型、不创建 WebGL 上下文。未支持的构造器按异常拒绝。
function threeEnvironment(width: number, height: number) {
  const commands: unknown[] = [];
  const record =
    (op: string) =>
    (...args: unknown[]) => {
      commands.push([op, ...args]);
    };
  const vector = () => ({ x: 0, y: 0, z: 0, set: record('set'), setScalar: record('setScalar') });
  class Node {
    position = vector();
    rotation = vector();
    scale = vector();
    children: unknown[] = [];
    add(...items: unknown[]) {
      this.children.push(...items);
    }
    setAttribute = record('setAttribute');
    multiplyScalar(value: number) {
      record('multiplyScalar')(value);
      return this;
    }
    dispose = record('dispose');
  }
  const types = [
    'Group',
    'Object3D',
    'Color',
    'Mesh',
    'AmbientLight',
    'DirectionalLight',
    'PointLight',
    'Points',
    'BufferGeometry',
    'Float32BufferAttribute',
    'BoxGeometry',
    'PlaneGeometry',
    'TorusGeometry',
    'SphereGeometry',
    'PointsMaterial',
    'MeshStandardMaterial',
    'MeshBasicMaterial',
    'MeshPhongMaterial',
  ];
  const THREE = Object.fromEntries(
    types.map((name) => [
      name,
      class extends Node {
        constructor(...args: unknown[]) {
          super();
          record(name)(...args);
        }
      },
    ]),
  );
  const scene = new Node();
  const camera = { aspect: width / height, position: vector(), lookAt: record('lookAt') };
  const render = record('render');
  return {
    commands,
    scene,
    camera,
    THREE,
    render,
    addons: { RoundedBoxGeometry: Node },
    createComposer: () => ({ passes: [], render }),
  };
}

async function inspectSurface(
  mod: CompiledCustomSceneModule,
  ctx: HtmlSceneContext,
  js: string,
  runtime: SceneInput['runtime'],
) {
  const { commands, ...env } =
    runtime === 'three' ? threeEnvironment(ctx.width, ctx.height) : drawingEnvironment();
  const frameAt = (index: number, last: number) => ({
    ...ctx,
    frameIndex: index,
    localFrame: index,
    timeSec: index / 30,
    progress: last ? index / last : 0,
  });
  const contextOf = (sample: HtmlSceneContext) =>
    Object.freeze({ ...sample, ...env, rand: createDeterministicRng('scene') });
  const state = await mod.setup?.(contextOf(ctx));
  async function draw(sample: HtmlSceneContext) {
    commands.length = 0;
    const result = await mod.renderFrame(contextOf(sample), state);
    const elements = evaluateCustomSceneElements(js, sample, runtime);
    checkBounds(sample, elements);
    return JSON.stringify({
      commands,
      result,
      elements,
      ...('scene' in env && { scene: env.scene, camera: env.camera }),
    });
  }
  const last = ctx.totalFrames - 1;
  try {
    // Canvas2D / Three 与 HTML / SVG 统一抽查首、中、末三帧，拦截非首帧才暴露的不确定行为。
    for (const index of new Set([0, Math.floor(last / 2), last])) {
      const sample = frameAt(index, last);
      if ((await draw(sample)) !== (await draw(sample))) invalid();
    }
  } finally {
    mod.dispose?.(state);
  }
}

function inspectSvg(mod: CompiledCustomSceneModule, js: string, ctx: HtmlSceneContext) {
  const raw = mod.renderFrame({ ...ctx, rand: createDeterministicRng('linetest-scene') });
  const svg = typeof raw === 'object' && raw && 'svg' in raw ? raw.svg : raw;
  if (
    typeof svg !== 'string' ||
    sanitizeCustomSceneSvg(svg) !== svg ||
    sanitizeCustomSceneHtml('<svg>' + svg + '</svg>').diagnostics.some(
      (d) => d.code === 'external_resource' || d.code === 'unsafe_css' || d.code === 'unsafe_tag',
    ) ||
    /<\s*(?:script|animate|set)\b|\bon[a-z]+\s*=|javascript\s*:/i.test(svg)
  )
    invalid();
  const result = evaluateCustomScene(js, ctx);
  checkBounds(ctx, result.elements ?? evaluateCustomSceneElements(js, ctx));
  if (svg !== result.svg) invalid();
  const opaqueBackdrop = !(
    raw &&
    typeof raw === 'object' &&
    'opaqueBackdrop' in raw &&
    raw.opaqueBackdrop === false
  );
  return { ...result, opaqueBackdrop };
}

// 仅阻断安全与纯帧确定性违规；首帧淡入 opacity:0 或无浏览器布局的镜头提示不视为不安全。
const BLOCKED_HTML_DIAGNOSTICS = new Set(
  'unsafe_tag unsafe_svg unsafe_attribute external_resource unsafe_css css_random color_scheme css_motion css_unbalanced'.split(
    ' ',
  ),
);

function inspectHtml(js: string, ctx: HtmlSceneContext) {
  // evaluateHtmlCustomScene 在构造宿主外壳前调用 sanitizeCustomSceneHtml，不能对可信外壳二次净化。
  const result = evaluateHtmlCustomScene(js, ctx);
  if (result.diagnostics.some((d) => BLOCKED_HTML_DIAGNOSTICS.has(d.code))) invalid();
  checkBounds(ctx, result.elements);
  return result;
}

function inspectMarkup(input: SceneInput, mod: CompiledCustomSceneModule, ctx: HtmlSceneContext) {
  const compute = () =>
    input.runtime === 'html' ? inspectHtml(input.source, ctx) : inspectSvg(mod, input.source, ctx);
  const frame = compute();
  if (JSON.stringify(frame) !== JSON.stringify(compute())) invalid();
  return frame.opaqueBackdrop !== false;
}

async function inspect(input: SceneInput) {
  const mod = compileCustomSceneModule(input.source, input.runtime);
  let opaque: boolean | undefined;
  for (const [width, height] of [
    [1920, 1080],
    [1080, 1920],
  ] as const) {
    const ctx = frameContext(input, width, height);
    if (input.runtime === 'three' || input.runtime === 'canvas2d') {
      await inspectSurface(mod, ctx, input.source, input.runtime);
      continue;
    }
    // 转场期间的首帧常为空，补查中间帧和结束帧，避免把未出场的内容误判为安全。
    const last = ctx.totalFrames - 1;
    for (const index of new Set([0, Math.floor(last / 2), last])) {
      const backdrop = inspectMarkup(input, mod, {
        ...ctx,
        frameIndex: index,
        localFrame: index,
        timeSec: index / 30,
        progress: last ? index / last : 0,
      });
      if (opaque !== undefined && opaque !== backdrop) invalid();
      opaque = backdrop;
    }
  }
  return opaque ?? true;
}

// 整批只返回布尔值，不能将作者抛出的异常或任意对象回传主线程。
async function run(inputs: SceneInput[]) {
  // 打包后的 JS 入口首次转译 TS 时才会加载内置 WebAssembly。在关闭它之前仅做转译和静态检查。
  const scenes = inputs.map((input) => {
    const source = stripTypeScriptTypes(input.source, { mode: 'transform' });
    validateCustomSceneCode(source);
    return { ...input, source };
  });
  restrictWorker();
  const results = [];
  for (const input of scenes) results.push(await inspect(input));
  parentPort?.postMessage(results);
}

void run(workerData).catch(() => parentPort?.postMessage(null));
