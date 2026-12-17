import { describe, expect, it } from 'vitest';
import {
  compileCustomScene,
  compileCustomSceneModule,
  createDeterministicRng,
  evalFrame,
  evaluateCustomScene,
  fbm2D,
  mixHex,
  MOTION_TOOLKIT,
  prepareWorkScenes,
  project3D,
  renderFrameToHtml,
  normalizeCustomSceneSvg,
  validateCustomSceneCode,
  valueNoise2D,
  withAlpha,
} from '../src/index.js';
import { clip, timelineFor, track, workFor } from './fixtures.js';

describe('custom_scene 确定性沙箱与 SVG 净化', () => {
  it('同一帧重复求值结果完全一致，并支持 renderFrame 与 export default', () => {
    const code = `
      export function renderFrame(ctx) {
        const x = Math.round(ctx.width * ctx.progress);
        return {
          svg: \`<rect x="\${x}" y="20" width="120" height="40" fill="\${ctx.theme.accent}"/><text x="\${x}" y="48">F\${ctx.localFrame}</text>\`,
          elements: [{ id: 'badge', box: { x, y: 20, width: 120, height: 40 } }],
        };
      }
    `;
    const ctx = {
      frameIndex: 5,
      localFrame: 5,
      totalFrames: 11,
      progress: 0.5,
      width: 1920,
      height: 1080,
      fps: { numerator: 30, denominator: 1 },
      theme: {
        background: '#0b0e14',
        foreground: '#e5e7eb',
        accent: '#38bdf8',
        fontFamily: 'system-ui',
      },
      props: { label: 'demo' },
    };
    const first = evaluateCustomScene(code, ctx);
    const second = evaluateCustomScene(code, ctx);
    expect(first).toEqual(second);
    expect(first.svg).toContain('x="960"');
    expect(first.svg).toContain('>F5<');
    expect(first.elements?.[0]?.id).toBe('badge');

    const defCode = `export default (ctx) => '<circle cx="' + ctx.localFrame + '" cy="10" r="5"/>';`;
    expect(evaluateCustomScene(defCode, ctx).svg).toContain('cx="5"');
  });

  it('拒绝外部导入、挂钟时间、随机数、网络与宿主全局对象', () => {
    for (const bad of [
      `import fs from 'node:fs'; export function renderFrame() { return ''; }`,
      `export function renderFrame() { return String(Math.random()); }`,
      `export function renderFrame() { return String(Date.now()); }`,
      `export function renderFrame() { fetch('https://example.com'); return ''; }`,
    ]) {
      expect(() => validateCustomSceneCode(bad)).toThrow();
      expect(() => compileCustomScene(bad)).toThrow();
    }
    // 文案字符串里的普通英文单词不误报。
    expect(() =>
      validateCustomSceneCode(
        `export function renderFrame() { return '<text>Date window</text>'; }`,
      ),
    ).not.toThrow();
  });

  it.each([
    "matchMedia('(prefers-color-scheme: dark)').matches",
    'screen.width',
    'devicePixelRatio',
    'innerWidth',
    'innerHeight',
    'outerWidth',
    'outerHeight',
    'visualViewport?.scale',
    'navigator.language',
    '[...screen]',
  ])('静态检查和编译都拒绝读取宿主设备或窗口环境 %s', (expression) => {
    const code = 'export function renderFrame(){ return ' + expression + '; }';
    expect(() => validateCustomSceneCode(code)).toThrow(/宿主设备或窗口环境/);
    expect(() => compileCustomSceneModule(code, 'html')).toThrow(/宿主设备或窗口环境/);
  });

  it('允许画面数据同名属性、局部复合标识符和文案', () => {
    const mod = compileCustomSceneModule(`
      export function renderFrame(ctx) {
        const obj = { innerWidth: ctx.width, navigator: 'matchMedia' };
        const $screen = ctx.screen;
        return [$screen, obj.innerWidth, obj?.navigator, ctx. /* 属性 */ outerHeight];
      }
    `);
    expect(mod.renderFrame({ screen: '画布', width: 640, outerHeight: 360 })).toEqual([
      '画布',
      640,
      'matchMedia',
      360,
    ]);
  });

  it('编译时也屏蔽经标识符转义的环境全局', () => {
    const mod = compileCustomSceneModule(
      String.raw`export function renderFrame(){ return nav\u0069gator; }`,
    );
    expect(mod.renderFrame({})).toBeUndefined();
  });

  it('SVG 仅剥离无意义的 script 标签，完整保留滤镜、foreignObject 与内嵌素材引用', () => {
    const raw = `<g><script>noop()</script><foreignObject width="100" height="40"><div>Card</div></foreignObject><image href="lt-asset://hero"/><use href="#ok-id"/></g>`;
    const clean = normalizeCustomSceneSvg(raw);
    expect(clean).not.toContain('<script');
    expect(clean).toContain('<foreignObject width="100" height="40">');
    expect(clean).toContain('href="lt-asset://hero"');
    expect(clean).toContain('href="#ok-id"');
  });

  it('evalFrame 与 renderFrameToHtml 无缝合成自定义画面图层', async () => {
    const work = workFor(
      track(
        'main',
        clip(
          'custom-1',
          { kind: 'custom_scene', path: 'scenes/wave.ts', props: { amp: 40 } },
          0,
          60_000,
        ),
      ),
    );
    const prepared = await prepareWorkScenes(work, timelineFor(work));
    const sources = {
      'scenes/wave.ts': `export function renderFrame(ctx) { return '<rect data-custom="wave" width="' + ctx.props.amp + '" height="10"/>'; }`,
    };
    const frame = evalFrame(
      prepared,
      0,
      { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 },
      {},
      sources,
    );
    const html = renderFrameToHtml(frame);
    expect(html).toContain('data-custom="wave"');
    expect(html).toContain('width="40"');
  });

  it('内置确定性动效标准库（PRNG、噪声、缓动、包络、颜色、3D投影）可复现且有界', () => {
    const r1 = createDeterministicRng('astra-stars');
    const r2 = createDeterministicRng('astra-stars');
    expect(Array.from({ length: 6 }, () => r1.next())).toEqual(
      Array.from({ length: 6 }, () => r2.next()),
    );
    expect(r1.int(3, 7)).toBeGreaterThanOrEqual(3);
    expect(r1.int(3, 7)).toBeLessThanOrEqual(7);
    expect(valueNoise2D(1.25, -2.5, 9)).toBe(valueNoise2D(1.25, -2.5, 9));
    expect(fbm2D(0.4, 0.8, 4, 3)).toBeGreaterThanOrEqual(-1);
    expect(fbm2D(0.4, 0.8, 4, 3)).toBeLessThanOrEqual(1);
    expect(MOTION_TOOLKIT.envelope(0, 0.2, 0.8)).toBe(0);
    expect(MOTION_TOOLKIT.envelope(0.5, 0.2, 0.8)).toBe(1);
    expect(MOTION_TOOLKIT.envelope(1, 0.2, 0.8)).toBe(0);
    expect(MOTION_TOOLKIT.stagger(0, 0, 4, 0.4)).toBe(0);
    expect(MOTION_TOOLKIT.stagger(1, 3, 4, 0.4)).toBe(1);
    expect(withAlpha('#38bdf8', 0.5)).toBe('rgba(56, 189, 248, 0.5)');
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080');
    const projected = project3D(1, 0, 0, { fov: 500, distance: 5, cx: 960, cy: 540, rotY: 0 });
    expect(projected.x).toBe(1060);
    expect(projected.y).toBe(540);
  });

  it('支持 canvas2d 与 three 运行时模块编译、帧表面描述符求值与内嵌图像合成', async () => {
    const threeMod = compileCustomSceneModule(
      `
      export function setup(env) { return { count: env.totalFrames }; }
      export function renderFrame(ctx, state) { return state.count + ctx.localFrame; }
      export function dispose(state) { state.disposed = true; }
      `,
      'three',
    );
    expect(typeof threeMod.setup).toBe('function');
    expect(typeof threeMod.renderFrame).toBe('function');
    expect(typeof threeMod.dispose).toBe('function');
    expect(() => compileCustomSceneModule('export function setup() {}', 'three')).toThrow(
      /renderFrame/,
    );

    const work = workFor(
      track(
        'main',
        clip(
          'three-1',
          {
            kind: 'custom_scene',
            path: 'scenes/orbit.ts',
            runtime: 'three',
            props: { title: 'Orbit' },
          },
          0,
          60_000,
        ),
      ),
    );
    const prepared = await prepareWorkScenes(work, timelineFor(work));
    const frame = evalFrame(prepared, 15, { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 });
    const layer = frame.layers.find((l) => l.clipId === 'three-1');
    expect(layer?.surface).toMatchObject({
      clipId: 'three-1',
      path: 'scenes/orbit.ts',
      runtime: 'three',
      frameIndex: 15,
      localFrame: 15,
      totalFrames: 30,
      width: 1920,
      height: 1080,
      timeSec: 0.5,
    });

    const placeholderHtml = renderFrameToHtml(frame);
    expect(placeholderHtml).toContain('3D 画面待渲染');

    const fakePng = 'data:image/png;base64,iVBORw0KGgo=';
    const renderedHtml = renderFrameToHtml(frame, {}, { 'three-1': fakePng });
    expect(renderedHtml).toContain('data-surface-runtime="three"');
    expect(renderedHtml).toContain(`href="${fakePng}"`);
  });

  it('完整开放 TypedArray 二进制缓冲区计算，并支持 HTML/SVG 通过 lt-asset:// 直嵌作品图片与视频帧', async () => {
    const typedMod = compileCustomSceneModule(
      `export function renderFrame() {
        const buf = new Float32Array(200_000);
        const bytes = new Uint8Array(16);
        buf[0] = 3.5;
        bytes[1] = 42;
        return buf[0] + bytes[1];
      }`,
      'three',
    );
    expect(typedMod.renderFrame({})).toBe(45.5);

    const work = workFor(
      track(
        'main',
        clip(
          'inline-1',
          { kind: 'custom_scene', runtime: 'html', path: 'scenes/inline.ts', props: {} },
          0,
          120_000,
        ),
      ),
    );
    const prepared = await prepareWorkScenes(work, timelineFor(work), {
      mediaSources: {
        'demo-vid': {
          widthPx: 1920,
          heightPx: 1080,
          fps: { numerator: 30, denominator: 1 },
          durationTicks: 300_000,
        },
        'hero-img': { widthPx: 1200, heightPx: 800 },
      },
    });
    const sources = {
      'scenes/inline.ts': `
        export function renderFrame(ctx) {
          return {
            html: \`
              <div class="stage" style="transform: perspective(1000px) rotateY(-8deg)">
                <video src="\${ctx.asset('demo-vid', { inSec: 1.0, speed: 2.0 })}" style="object-fit: cover"></video>
                <img src="lt-asset://hero-img" />
              </div>
            \`,
            css: '.stage { & img { border-radius: 24px; } background-image: url("lt-asset://hero-img"); }',
          };
        }
      `,
    };
    // 第 15 帧（片段局部 0.5 秒）：in=1.0s + 0.5s * 2.0 = 2.0s -> 30fps 下为源视频第 60 帧
    const frame = evalFrame(
      prepared,
      15,
      { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 },
      {},
      sources,
    );
    const layer = frame.layers.find((l) => l.clipId === 'inline-1');
    expect(layer?.inlineMedia).toEqual([
      {
        token: 'lt-asset://hero-img',
        assetId: 'hero-img',
        sourceTick: 30_000,
        sourceFrame: 15,
      },
      {
        token: 'lt-asset://demo-vid?in=1&amp;speed=2',
        assetId: 'demo-vid',
        sourceTick: 120_000,
        sourceFrame: 60,
      },
    ]);

    const videoFramePng = 'data:image/png;base64,VklERU9fRlJBTUVfNjA=';
    const heroImgPng = 'data:image/jpeg;base64,SEVSTR9JTUc=';
    const rendered = renderFrameToHtml(frame, {
      'demo-vid': { 60: videoFramePng },
      'hero-img': { 0: heroImgPng },
    });
    expect(rendered).toContain(`src="${videoFramePng}"`);
    expect(rendered).toContain(`src="${heroImgPng}"`);
    expect(rendered).toContain(`url("${heroImgPng}")`);
    expect(rendered).toContain('perspective(1000px) rotateY(-8deg)');
    expect(rendered).not.toContain('lt-asset://');
  });
});
