import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatMarkdown } from '../stream/ChatMarkdown';

describe('ChatMarkdown 渲染与安全边界', () => {
  it('正确渲染加粗、行内代码、无序与有序列表及文件路径芯片', () => {
    const sample = [
      '- **主画面**：共 13 个片段，从 `voice-1` 到 `voice-3`',
      '- /Users/xiaoke/.agents/skills/playwright/SKILL.md',
      '',
      '需要我做什么？例如：',
      '',
      '1. 检查某个片段并抽取画面帧',
      '2. 调整或新增片段',
    ].join('\n');
    const html = renderToStaticMarkup(<ChatMarkdown text={sample} />);
    expect(html).toContain('<ul>');
    expect(html).toContain('<strong>主画面</strong>');
    expect(html).toContain('<code');
    expect(html).toContain('voice-1');
    expect(html).toContain('/Users/xiaoke/.agents/skills/playwright/SKILL.md');
    expect(html).toContain('<ol>');
    expect(html).toContain('<li>检查某个片段并抽取画面帧</li>');
    expect(html).not.toContain('**主画面**');
    expect(html).not.toContain('`voice-1`');
  });

  it('支持围栏代码块（含流式未闭合）、引用、表格与任务列表', () => {
    const sample = [
      '### 总结',
      '',
      '> 仅访问当前作品目录',
      '',
      '| 轨道 | 片段数 |',
      '| --- | ---: |',
      '| 主画面 | 13 |',
      '',
      '- [x] 完成解析',
      '- [ ] 导出成片',
      '',
      '```ts',
      'const ticks = 60000;',
    ].join('\n');
    const html = renderToStaticMarkup(<ChatMarkdown text={sample} />);
    expect(html).toContain('<h3>总结</h3>');
    expect(html).toContain('<blockquote>');
    expect(html).toContain('<table>');
    expect(html).toContain('text-align:right');
    expect(html).toContain('data-checked="true"');
    expect(html).toContain('>ts</span>');
    expect(html).toContain('const ticks = 60000;');
  });

  it('拒绝不安全链接协议并转义原始 HTML 标签', () => {
    const sample =
      '[点击](javascript:alert(1)) 与 [安全](https://example.com) <script>x()</script>';
    const html = renderToStaticMarkup(<ChatMarkdown text={sample} />);
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('href="https://example.com"');
  });
});
