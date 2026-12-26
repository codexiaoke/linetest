import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Send } from '../../../shared/model';
import { installReactDomShim, restoreReactDomShim } from '../../../shared/testing/mini-dom';
import { reviewView } from './agent-panel-harness';
import { MessageContext } from '../message/context';
import { tableText } from '../message/MessageActions';
import { messageTargets, timestampSeconds } from '../message/targets';
import { createMarkdownParser, parseMarkdown } from '../stream/markdown-parser';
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

it('保留图片、中文空格文件链接和 Windows 路径，外部图片不自动联网', () => {
  const text = [
    '![](/Users/me/作品/预览 图.png)',
    '[查看成片](file:///Users/me/作品/样片%2001.mp4)',
    '位置：/Users/me/作品/样片 01.mp4。',
    'D:\\剪辑\\近景 02.wav',
    '![远程图片](https://example.com/p.png)',
    '参考：https://example.com/视频。下一句',
  ].join('\n');
  const html = renderToStaticMarkup(<ChatMarkdown text={text} />);
  expect(html).toContain('/Users/me/作品/预览 图.png');
  expect(html).toContain('查看成片');
  expect(html).toContain('data-chat-path="/Users/me/作品/样片 01.mp4"');
  expect(html).toContain('data-chat-path="D:\\剪辑\\近景 02.wav"');
  expect(html).toContain('远程图片');
  expect(html).toContain('href="https://example.com/视频"');
  expect(html).not.toContain('<img');
});

it('逐字补齐表格和代码围栏与整条解析一致，已完成段落不重复构建', () => {
  const parse = createMarkdownParser();
  const text =
    '第一段\n\n第二段\n\n|时间|动作|\n|---|---|\n|01:15|开始|\n\n```js\n\nx\n```\n\n- 继续\n  - 子项';
  for (let i = 0; i <= text.length; i++) {
    const partial = text.slice(0, i);
    expect(parse(partial)).toEqual(parseMarkdown(partial));
  }
  const before = parse(text);
  expect(parse(text + '内容')[0]).toBe(before[0]);
  expect(parse('第一段\n后文变更')).toEqual(parseMarkdown('第一段\n后文变更'));
});

it('表格复制保留单元格和引号，CSV 可直接粘贴到表格软件', () => {
  const rows = [
    ['时间', '内容'],
    ['00:05', '"近景",切入'],
  ];
  expect(tableText(rows, false)).toBe('时间\t内容\n00:05\t"近景",切入');
  expect(tableText(rows, true)).toBe('"时间","内容"\r\n"00:05","""近景"",切入"');
});

it('导演引用按当前作品身份定位，时间不越界，重名片段不误选', () => {
  const view = reviewView([
    ['intro', '片头'],
    ['other', '片头'],
  ]);
  const seek = vi.fn(),
    select = vi.fn(),
    send = vi.fn<Send>();
  const asset = {
    id: 'photo',
    kind: 'image',
    sha256: '0'.repeat(64),
    location: { kind: 'archived', path: 'assets/测试 图.png' },
    licenseStatus: 'owned',
  } as const;
  const first = view.timeline.clips[0];
  if (!first) throw Error('缺少片段');
  const model = {
    ...view,
    timeline: {
      ...view.timeline,
      clips: [first, { ...first, clipId: 'other', startFrame: 96, endFrame: 192 }],
    },
    workDirectory: '/电影',
    work: { ...view.work, assets: [asset] },
  };
  const targets = messageTargets(model, [], send, { seek, select });
  expect(targets?.clip('片头')).toBeFalsy();
  targets?.clip('intro')?.();
  expect(select).toHaveBeenCalledWith('intro', 0);
  targets?.time(timestampSeconds('第 1.5 秒'))?.();
  // 夹具采用 24000/1001 fps，第 36 帧到 1.5015 秒才开始。
  expect(seek).toHaveBeenCalledWith(35);
  expect(targets?.time(timestampSeconds('01:02:03'))).toBeUndefined();
  expect(targets?.file('/别处/测试 图.png')).toBeUndefined();
  targets?.file('/电影/assets/测试 图.png')?.reveal?.();
  expect(send).toHaveBeenCalledWith({ type: 'reveal_asset', assetId: 'photo' });
  const html = renderToStaticMarkup(
    <MessageContext value={{ targets, quote: vi.fn(), notify: vi.fn() }}>
      <ChatMarkdown
        text={
          '第 1 秒，「片头」，`intro`，![素材](assets/测试 图.png)\n[00:01](https://example.com)'
        }
      />
    </MessageContext>,
  );
  expect(html).toContain('定位片段');
  expect(html).toContain('查看图片');
  expect(html.match(/跳到此处/g)).toHaveLength(1);
});

afterEach(() => {
  restoreReactDomShim();
  vi.unstubAllGlobals();
});

interface RuntimeNode {
  tagName?: string;
  attributes?: unknown;
  childNodes?: Iterable<RuntimeNode>;
}

function collectNodes(root: RuntimeNode): RuntimeNode[] {
  const children = root.childNodes ? Array.from(root.childNodes) : [];
  return [root, ...children.flatMap(collectNodes)];
}

function nodeAttr(node: RuntimeNode | undefined, name: string): string | undefined {
  if (!node || !(node.attributes instanceof Map)) return undefined;
  const value: unknown = node.attributes.get(name);
  return typeof value === 'string' ? value : undefined;
}

function invokeReactClick(node: RuntimeNode | undefined) {
  if (!node) throw new Error('缺少待点击节点');
  const entry = Object.entries(node).find(([k]) => k.startsWith('__reactProps$'));
  const props: unknown = entry?.[1];
  if (typeof props !== 'object' || props === null || !('onClick' in props))
    throw new Error('节点缺少 onClick 处理器');
  const onClick = props.onClick;
  if (typeof onClick !== 'function') throw new Error('onClick 不是函数');
  return onClick();
}

it('已导出成片与已登记视频芯片支持应用内弹窗播放，同时保留文件夹定位和复制路径按钮', async () => {
  const view = reviewView([['intro', '片头']]);
  const send = vi.fn<Send>();
  const model = { ...view, workDirectory: '/电影' };
  const jobs = [
    {
      id: 'exp-1',
      kind: 'export' as const,
      title: '导出测试片',
      createdAt: '2026-12-26T00:00:00.000Z',
      state: { status: 'completed' as const, progress: 1, outputPath: '/电影/exports/新版.mp4' },
    },
    {
      id: 'exp-2',
      kind: 'export' as const,
      title: '重新导出测试片',
      createdAt: '2026-12-26T00:01:00.000Z',
      state: { status: 'completed' as const, progress: 1, outputPath: '/电影/exports/新版.mp4' },
    },
    {
      id: 'exp-3',
      kind: 'export' as const,
      title: '其他目录同名成片',
      createdAt: '2026-12-26T00:02:00.000Z',
      state: { status: 'completed' as const, progress: 1, outputPath: '/其他/新版.mp4' },
    },
  ];
  const targets = messageTargets(model, jobs, send, {});
  expect(targets?.file('/电影/exports/新版.mp4')?.exportJobId).toBe('exp-2');
  expect(targets?.file('exports/新版.mp4')?.exportJobId).toBe('exp-2');
  expect(targets?.file('/其他/新版.mp4')?.exportJobId).toBe('exp-3');
  // 不同目录导出同名文件时，不猜测纯文件名，仍允许精确路径定位。
  expect(targets?.file('新版.mp4')).toBeNull();
  targets?.file('exports/新版.mp4')?.reveal?.();
  expect(send).toHaveBeenCalledWith({ type: 'reveal_exported_file', jobId: 'exp-2' });

  const notify = vi.fn();
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  vi.stubGlobal('HTMLElement', class {});
  const { container } = installReactDomShim();
  const baseCreate = document.createElement.bind(document);
  const workbench = Object.assign(baseCreate('div'), {
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  document.body.appendChild(workbench);
  Object.assign(document, {
    getElementById: (id: string) => (id === 'workbench' ? workbench : null),
    createElement: (tag: string) =>
      Object.assign(baseCreate(tag), { querySelector: () => null, querySelectorAll: () => [] }),
    createElementNS: (_: string, tag: string) => baseCreate(tag),
  });
  const root = createRoot(container);
  act(() => {
    root.render(
      <MessageContext value={{ targets, quote: vi.fn(), notify }}>
        <ChatMarkdown text={'[观看新版 MP4](exports/新版.mp4)\n[普通文件](/tmp/readme.md)'} />
      </MessageContext>,
    );
  });

  const nodes = (rootNode: RuntimeNode = container) => collectNodes(rootNode);
  const playButton = nodes().find(
    (n) => n.tagName === 'BUTTON' && nodeAttr(n, 'data-playable') === 'true',
  );
  expect(nodeAttr(playButton, 'title')).toBe('点击播放成片：/电影/exports/新版.mp4');
  act(() => {
    invokeReactClick(playButton);
  });
  const video = nodes(workbench).find((n) => n.tagName === 'VIDEO');
  expect(nodeAttr(video, 'src')).toBe('linetest-media://export/exp-2');
  expect(writeText).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();

  const copyIcon = nodes().find(
    (n) => n.tagName === 'BUTTON' && nodeAttr(n, 'aria-label') === '复制文件路径',
  );
  await act(async () => {
    await invokeReactClick(copyIcon);
  });
  expect(writeText).toHaveBeenCalledWith('/电影/exports/新版.mp4');
  expect(notify).toHaveBeenCalledWith('已复制路径');

  const plainButton = nodes().find(
    (n) => n.tagName === 'BUTTON' && nodeAttr(n, 'title') === '点击复制路径：/tmp/readme.md',
  );
  await act(async () => {
    await invokeReactClick(plainButton);
  });
  expect(writeText).toHaveBeenCalledWith('/tmp/readme.md');
  act(() => root.unmount());
});
