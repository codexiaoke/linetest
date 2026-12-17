import { describe, expect, it } from 'vitest';
import { normalizeCustomSceneHtml } from '../src/index.js';

describe('HTML 画布 · 无损 XHTML 规范化与现代 CSS 保留', () => {
  it('完整保留任意 HTML5 标签、自定义属性、内联 SVG 与现代 CSS（含嵌套、@规则、3D 透视与零透明度）', () => {
    const clean = normalizeCustomSceneHtml(
      '<main class=win data-custom="hero"><custom-badge>中文 &nbsp; &amp; 说明</custom-badge>' +
        '<canvas style="transform: perspective(900px) rotateY(12deg); opacity: 0; will-change: transform"></canvas>' +
        '<button data-lt-id=save data-lt-press=none>保存</button><input value=\'a "b" &lt;c&gt;\' readonly>' +
        '<svg viewBox="0 0 10 10"><defs><linearGradient id="g"/></defs><path d="M1 1L5 5" fill="url(#g)"/></svg></main>',
      '@layer card { .win { perspective: 1200px; & > button { display: flex; opacity: 0; background: url("lt-asset://bg") } } }',
    );
    expect(clean.html).toContain('<custom-badge>中文 \u00a0 &amp; 说明</custom-badge>');
    expect(clean.html).toContain('data-custom="hero"');
    expect(clean.html).toContain('perspective(900px) rotateY(12deg)');
    expect(clean.html).toContain('data-lt-id="save" data-lt-press="none"');
    expect(clean.html).toContain('value="a &quot;b&quot; &lt;c&gt;" readonly=""');
    expect(clean.html).toContain('viewBox="0 0 10 10"');
    expect(clean.html).toContain('<linearGradient id="g"/>');
    expect(clean.css).toContain('@layer card');
    expect(clean.css).toContain('& > button');
    expect(clean.css).toContain('url("lt-asset://bg")');
    expect(clean.diagnostics).toEqual([]);
  });

  it('将 HTML <video>（直传 src 或内嵌 <source>）无损映射为帧精确 <img/> 节点', () => {
    const clean = normalizeCustomSceneHtml(
      '<div class="frame">' +
        '<video class="clip-a" src="lt-asset://vid-1?in=2.5&speed=1.2" autoplay muted loop playsinline style="object-fit:cover"></video>' +
        '<video class="clip-b" style="border-radius:16px"><source src="lt-asset://vid-2?at=4.0" type="video/mp4"></video>' +
        '</div>',
    );
    expect(clean.html).toContain(
      '<img class="clip-a" src="lt-asset://vid-1?in=2.5&amp;speed=1.2" style="object-fit:cover"/>',
    );
    expect(clean.html).toContain(
      '<img class="clip-b" style="border-radius:16px" src="lt-asset://vid-2?at=4.0"/>',
    );
    expect(clean.html).not.toContain('<video');
    expect(clean.html).not.toContain('autoplay');
  });

  it('移除 script 子树、屏蔽宿主内部探针属性并自动闭合未配平的 HTML 与 CSS 花括号', () => {
    const clean = normalizeCustomSceneHtml(
      '</div></foreignObject><script>bad()</script><div data-lt-scene="fake" data-lt-content="fake" class="card"><span>未闭合',
      '.card { color: "</style>"; & span { font-weight: 700 ',
    );
    expect(clean.html).toBe('<div class="card"><span>未闭合</span></div>');
    expect(clean.html).not.toContain('data-lt-scene');
    expect(clean.html).not.toContain('data-lt-content');
    expect(clean.css).not.toContain('</style>');
    expect(clean.css.endsWith('}}')).toBe(true);
  });
});
