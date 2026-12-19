import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILTIN_HTML_TEMPLATE_METAS, VideoToolSchemas } from '@linetest/contracts';
import { expect, it, onTestFinished } from 'vitest';
import { createBuiltinLegacyProvider, TemplateRegistry } from '../../domains/templates/index.js';
import { SessionLog, WorkEditor, WorkRepository } from '../../domains/work/index.js';
import { JobQueue } from '../../infra/job-queue.js';
import { transpileCustomSceneSource } from '../../infra/media/custom-scene-compiler.js';
import { coreDomain, unavailableFrames } from '../../infra/ports.js';
import { videoTool } from '../video-tools/video-tools.js';

function compilationError(...input: Parameters<typeof transpileCustomSceneSource>): string {
  try {
    transpileCustomSceneSource(...input);
  } catch (error) {
    assert(error instanceof Error, '编译异常必须是宿主 Error');
    return error.message;
  }
  assert.fail('非法画面源码不应通过编译');
}

it.each([
  ['<!DOCTYPE html><html></html>', 'html', '裸 HTML', 'return { html:'],
  ['  /* 标题 */\n// 开场\r\n <div>标题</div>', 'html', '裸 HTML', 'return { html:'],
  ['<svg></svg>', 'html', '裸 SVG', 'return `<rect'],
  ['<rect width="10"/>', 'svg', '裸 SVG', 'return `<rect'],
] as const)('裸标记先于 TS 解析给出可编译的示例 %s', (source, runtime, kind, example) => {
  const message = compilationError(source, 'scenes/raw.ts', runtime);
  expect(message).toContain(kind);
  expect(message).toContain(example);
  const code = message.match(/export function renderFrame\(ctx\) \{.*\}/u)?.[0];
  assert(code);
  expect(() => transpileCustomSceneSource(code, 'scenes/fixed.ts', runtime)).not.toThrow();
});

it.each([
  ["ctx.fillStyle = '#0B1020'; ctx.fillRect(0, 0, 1920, 1080);", 'ctx'],
  ['const T = timeSec;', 'timeSec'],
])('顶层读取 %s 时保留原错误并提示帧上下文', (source, variable) => {
  const message = compilationError(source, 'scenes/top.ts', 'canvas2d');
  expect(message).toContain(variable + ' is not defined');
  expect(message).toContain('export function renderFrame(ctx, state)');
  expect(message).toContain('ctx.ctx2d');
  expect(message).toContain('ctx.timeSec');
});

it('JS 语法错误和普通求值异常也转换为宿主错误，不误导为帧变量问题', () => {
  expect(compilationError('const x = ;', 'scenes/bad.js')).toMatch(/Unexpected token/);
  expect(compilationError('throw new Error("无效参数")', 'scenes/bad.js')).toBe('无效参数');
  expect(compilationError('throw { message: "无效画面" }', 'scenes/bad.js')).toBe('无效画面');
  expect(compilationError('throw { get message() { throw 1 } }', 'scenes/bad.js')).toBe(
    '自定义画面模块执行失败',
  );
});

it.each([
  ['html', '返回 { html, css }'],
  ['svg', '返回 SVG 字符串或 { svg }'],
  ['canvas2d', '通过 ctx.ctx2d 绘图'],
  ['three', 'setup(env) 构建三维场景'],
] as const)('缺少入口时说明 %s 的绘制方式', (runtime, hint) => {
  const message = compilationError('const x = 1;', 'scenes/empty.ts', runtime);
  expect(message).toContain(runtime + ' 画面必须导出 renderFrame');
  expect(message).toContain(hint);
});

it.each(['解释 图解 数据 流程 卡片', '标题 字幕 章节 流程 卡片 数字'])(
  '多词无全匹配时召回内置模板，命中更多词的同类画件优先 %s',
  async (query) => {
    const registry = new TemplateRegistry({ providers: [createBuiltinLegacyProvider()] });
    await registry.refresh();
    expect(registry.search({ query }).items.length).toBeGreaterThan(0);

    const [base] = BUILTIN_HTML_TEMPLATE_METAS;
    assert(base);
    const [first, second, third] = query.split(' ');
    assert(first && second && third);
    const htmlComponents = [
      { ...base, id: 'single_hit', name: first, tagline: first, description: first, tags: [] },
      {
        ...base,
        id: 'multiple_hits',
        name: '示例',
        tagline: first,
        description: second,
        tags: [third],
      },
    ];
    const expanded = new TemplateRegistry({
      providers: [createBuiltinLegacyProvider({ htmlComponents })],
    });
    await expanded.refresh();
    const result = expanded.search({ query, kind: 'component', limit: 12 });
    const ids = result.items.map((item) => item.id);
    expect(ids).toContain('single_hit');
    expect(ids[0]).toBe('multiple_hits');
  },
);

it('有全匹配时不扩大结果，回退仍遵守来源和历史画件过滤', async () => {
  const registry = new TemplateRegistry({ providers: [createBuiltinLegacyProvider()] });
  await registry.refresh();
  expect(registry.search({ query: '深空 原理' }).items.map((item) => item.id)).toEqual([
    'style_deep_space',
  ]);
  expect(registry.search({ query: 'canvas_wish_pond_stage' }).total).toBe(0);
  expect(registry.search({ query: 'canvas_wish_pond_stage 缺失' }).total).toBe(0);
  expect(registry.search({ query: '深空 缺失', source: 'user' }).total).toBe(0);
});

it('inspect_work 未装配目录时优先全匹配，否则按命中词数排序再截断内置风格', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lt-style-search-'));
  const repo = WorkRepository.create(dir, coreDomain.create('风格检索', '16:9'));
  onTestFinished(() => {
    repo.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const editor = new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
  async function search(templateQuery: string) {
    const result = await videoTool({
      editor,
      queue: new JobQueue(),
      frames: unavailableFrames,
      name: 'inspect_work',
      input: { templateQuery, templateLimit: 1 },
      request: new AbortController().signal,
    });
    return VideoToolSchemas.inspect_work.output.parse(result).templates;
  }
  expect(await search('数据 评测')).toMatchObject({
    total: 1,
    items: [{ id: 'style_swiss_minimal' }],
  });
  expect(await search('数据快报')).toMatchObject({ total: 1, items: [{ id: 'style_gauge' }] });
  expect(await search('数据 评测 缺失')).toMatchObject({
    total: 3,
    items: [{ id: 'style_swiss_minimal' }],
  });
});
