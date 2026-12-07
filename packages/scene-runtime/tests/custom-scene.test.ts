import { describe, expect, it } from 'vitest';
import {
  compileCustomScene,
  evalFrame,
  evaluateCustomScene,
  prepareWorkScenes,
  renderFrameToHtml,
  sanitizeCustomSceneSvg,
  validateCustomSceneCode,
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
      `export function renderFrame() { return String(window.location); }`,
      `export function renderFrame() { return String(process.env); }`,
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

  it('净化 SVG 中的脚本标签、事件属性与外部资源引用', () => {
    const dirty = `<g onclick="alert(1)"><script>evil()</script><image href="https://evil.test/x.png"/><use href="#ok-id"/><rect fill="url(https://evil.test/a)" width="10" height="10"/></g>`;
    const clean = sanitizeCustomSceneSvg(dirty);
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('onclick');
    expect(clean).not.toContain('https://evil.test');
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
});
