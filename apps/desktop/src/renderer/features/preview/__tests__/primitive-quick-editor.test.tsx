import { afterEach, expect, it, vi } from 'vitest';
import { isValidElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DesktopRequestSchema } from '@linetest/contracts';
import { buildElementClip, type Send } from '../../../shared/model';
import * as ui from '../../../shared/ui';
import { PrimitiveQuickEditor } from '../PrimitiveQuickEditor';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type BuiltInPrimitiveKind = Exclude<Parameters<typeof buildElementClip>[0], 'narration'>;

// Node 静态渲染保留真实字段与提交回调，表单值由用例提供。
async function submit(kind: BuiltInPrimitiveKind, values: Record<string, string>) {
  const clip = buildElementClip(kind, 0, 'clip');
  const payload = clip.takes[0]?.payload;
  const obj = payload?.kind === 'primitive_scene' && payload.objects[0];
  if (!obj) throw Error('缺少原语');
  const dialog = vi.spyOn(ui, 'Dialog');
  const send = vi.fn<Send>().mockResolvedValue(true),
    report = vi.fn(),
    close = vi.fn();
  const html = renderToStaticMarkup(
    <PrimitiveQuickEditor {...{ clip, obj, send, close, report }} />,
  );
  const form = dialog.mock.lastCall?.[0].children;
  if (!isValidElement<ComponentProps<'form'>>(form) || form.type !== 'form' || !form.props.onSubmit)
    throw Error('缺少编辑表单');
  const fields = new FormData();
  for (const [name, value] of Object.entries(values)) {
    expect(html).toContain('name="' + name + '"');
    fields.set(name, value);
  }
  vi.stubGlobal(
    'FormData',
    vi.fn(function () {
      return fields;
    }),
  );
  await Reflect.apply(form.props.onSubmit, undefined, [{ preventDefault: vi.fn() }]);
  return { html, send, close, report };
}

const items = [{ id: 'a', label: '甲', value: 15 }];
const columns = ['指标', '甲'];
const rows = [{ id: 'r', cells: ['数量', 15] }];
const cases = [
  {
    kind: 'data_chart',
    fields: { chartType: 'scatter', title: '测试', unit: '秒', items: JSON.stringify(items) },
    expected: { items },
    selected: 'bar',
  },
  {
    kind: 'quote_card',
    fields: {
      source: '报告',
      author: '张三',
      badge: '摘要',
      quote: '前后对照',
      highlights: '前， 后',
    },
    expected: { highlights: ['前', '后'] },
  },
  {
    kind: 'compare_table',
    fields: {
      title: '测试',
      columns: JSON.stringify(columns),
      rows: JSON.stringify(rows),
      highlightColumn: '0',
    },
    expected: { columns, rows, highlightColumn: 0 },
  },
  {
    kind: 'metric_hud',
    fields: { title: '测试', layout: 'timeline', metrics: JSON.stringify(items) },
    expected: { metrics: items },
    selected: 'counter',
  },
  {
    kind: 'pip_frame',
    fields: {
      style: 'device_card',
      title: '标题',
      subtitle: '副标题',
      speaker: '主讲',
      badge: '直播',
    },
    expected: {},
    selected: 'rounded',
  },
] satisfies {
  kind: BuiltInPrimitiveKind;
  fields: Record<string, string>;
  expected: object;
  selected?: string;
}[];

it.each(cases)('$kind 渲染并保存编辑字段', async ({ kind, fields, expected, selected }) => {
  const result = await submit(kind, fields);
  if (selected) expect(result.html).toContain('data-value="' + selected + '"');
  expect(result.report).not.toHaveBeenCalled();
  expect(DesktopRequestSchema.parse(result.send.mock.lastCall?.[0])).toMatchObject({
    type: 'command',
    command: {
      type: 'update_primitive',
      clipId: 'clip',
      takeId: 'clip-a',
      object: { id: 'clip-object', kind, ...fields, ...expected },
    },
  });
  expect(result.close).toHaveBeenCalledOnce();
});

it('留空清除高亮列', async () => {
  const result = await submit('compare_table', {
    columns: JSON.stringify(columns),
    rows: JSON.stringify(rows),
    highlightColumn: '',
  });
  expect(result.send.mock.lastCall?.[0]).toMatchObject({
    command: { object: { highlightColumn: undefined } },
  });
});
it.each([
  { kind: 'data_chart', fields: { chartType: 'bar', items: '{' }, message: '数据项' },
  { kind: 'data_chart', fields: { chartType: 'bar', items: '[]' }, message: 'items' },
  { kind: 'compare_table', fields: { highlightColumn: '-1' }, message: '高亮列号' },
] as const)('$kind 拒绝非法参数并报告对应字段', async ({ kind, fields, message }) => {
  const result = await submit(kind, fields);
  expect(String(result.report.mock.lastCall?.[0])).toContain(message);
  expect(result.send).not.toHaveBeenCalled();
  expect(result.close).not.toHaveBeenCalled();
});
