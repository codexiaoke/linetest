import { isValidElement, type ComponentProps, type ReactElement } from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { DesktopRequestSchema, type JobRecord } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { ExportDialog, ExportPreflightSummary } from '../ExportDialog';
import { JobsDrawer, sortJobsForDisplay } from '../JobsDrawer';

vi.mock('react/jsx-dev-runtime', { spy: true });
afterEach(() => vi.restoreAllMocks());

it.each([
  [false, true],
  [true, false],
  [true, true],
])('4K 导出分别提交响度统一 %s 和小体积 %s', async (checked, compact) => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw new Error('缺少合成作品');
  const send = vi.fn<Send>().mockResolvedValue(true);
  const done = vi.fn();
  const checkbox = vi.spyOn(ui, 'Checkbox');
  const factory = vi.mocked(jsxDEV).mockClear();
  const html = renderToStaticMarkup(
    <ExportDialog view={view} send={send} done={done} close={vi.fn()} />,
  );
  expect(html).toContain('音量统一到适合发布的响度（推荐）');
  expect(html).not.toContain('LUFS');
  expect(html).toContain('role="checkbox" aria-checked="true"');
  const field = checkbox.mock.calls.find(([props]) => props.name === 'normalizeLoudness')?.[0];
  const small = checkbox.mock.calls.find(([props]) => props.name === 'compact')?.[0];
  expect(small?.label).toBe('小体积');
  expect(small?.defaultChecked).toBeFalsy();
  const form = factory.mock.results
    .map(({ value }) => value)
    .find(
      (candidate): candidate is ReactElement<ComponentProps<'form'>> =>
        isValidElement(candidate) && candidate.type === 'form',
    );
  if (!field || !small || !form?.props.onSubmit) throw new Error('缺少导出选项或表单');
  const fields = new FormData();
  fields.set('scale', '2');
  fields.set('fps', '0');
  if (checked) fields.set(field.name, field.value);
  if (compact) fields.set(small.name, small.value);
  vi.spyOn(globalThis, 'FormData').mockImplementation(function () {
    return fields;
  });
  await Reflect.apply(form.props.onSubmit, undefined, [{ preventDefault: vi.fn() }]);
  const request = DesktopRequestSchema.parse(send.mock.lastCall?.[0]);
  expect(request).toMatchObject({ type: 'start_export' });
  if (request.type !== 'start_export') throw new Error('未发出导出请求');
  expect(request.preset).toMatchObject({ widthPx: 3840, heightPx: 2160, fps: view.work.fps });
  expect(request.preset?.compact).toBe(compact || undefined);
  if (checked) expect(request.preset).toMatchObject({ normalizeLoudness: true, targetLufs: -16 });
  else {
    expect(request.preset?.normalizeLoudness).toBe(false);
    expect(request.preset).not.toHaveProperty('targetLufs');
  }
  expect(done).toHaveBeenCalledOnce();
});

it('当前作品已有进行中的导出时，再次打开导出弹窗直接聚焦显示当前导出进度并默认折叠新表单', async () => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw new Error('缺少合成作品');
  const send = vi.fn<Send>().mockResolvedValue(true);
  const buttons = vi.spyOn(ui, 'Button');
  const jobs: JobRecord[] = [
    {
      id: 'job-inspect-1',
      kind: 'inspect_frames',
      title: '抽取指定帧',
      state: { status: 'completed' },
    },
    {
      id: 'job-export-running',
      kind: 'export',
      title: '导出 当前作品 (16:9 · 1920×1080)',
      state: { status: 'running', progress: 0.42 },
    },
    {
      id: 'job-export-done',
      kind: 'export',
      title: '导出 当前作品 (9:16 · 1080×1920)',
      state: { status: 'completed', outputPath: '/tmp/work/exports/demo-9x16.mp4' },
    },
  ];
  const html = renderToStaticMarkup(
    <ExportDialog view={view} jobs={jobs} send={send} close={vi.fn()} />,
  );
  expect(html).toContain('当前作品');
  expect(html).toContain('导出 当前作品 (16:9 · 1920×1080)');
  expect(html).toContain('42%');
  expect(html).toContain('新建额外导出任务');
  expect(html).not.toContain('aria-label="导出设置"');
  expect(html).not.toContain('抽取指定帧');
  expect(html).toContain('demo-9x16.mp4');

  const cancelBtn = buttons.mock.calls
    .map(([props]) => props)
    .find((props) => renderToStaticMarkup(<>{props.children}</>).includes('取消导出'));
  const revealBtn = buttons.mock.calls
    .map(([props]) => props)
    .find((props) => renderToStaticMarkup(<>{props.children}</>).includes('定位文件'));
  expect(cancelBtn?.onClick).toBeDefined();
  expect(revealBtn?.onClick).toBeDefined();
  if (cancelBtn?.onClick) await Reflect.apply(cancelBtn.onClick, undefined, []);
  if (revealBtn?.onClick) await Reflect.apply(revealBtn.onClick, undefined, []);
  expect(send.mock.calls.map(([req]) => DesktopRequestSchema.parse(req))).toEqual([
    { type: 'cancel_job', jobId: 'job-export-running' },
    { type: 'reveal_exported_file', jobId: 'job-export-done' },
  ]);
});

it('后台任务列表将进行中与排队任务置顶，其余历史任务按最新优先排序', () => {
  const jobs: JobRecord[] = [
    { id: 'j1', kind: 'inspect_frames', title: '旧抽帧 1', state: { status: 'completed' } },
    { id: 'j2', kind: 'generate', title: '较新配音 2', state: { status: 'completed' } },
    { id: 'j3', kind: 'export', title: '排队导出', state: { status: 'queued' } },
    { id: 'j4', kind: 'export', title: '进行中导出', state: { status: 'running', progress: 0.25 } },
  ];
  expect(sortJobsForDisplay(jobs).map((j) => j.id)).toEqual(['j4', 'j3', 'j2', 'j1']);

  const snapshot = { ...fixture('base'), jobs };
  const html = renderToStaticMarkup(
    <JobsDrawer snapshot={snapshot} send={vi.fn<Send>().mockResolvedValue(true)} close={vi.fn()} />,
  );
  expect(html).toContain('全部 4');
  expect(html).toContain('视频导出 2');
  expect(html).toContain('其他 2');
  expect(html.indexOf('进行中导出')).toBeLessThan(html.indexOf('排队导出'));
  expect(html.indexOf('排队导出')).toBeLessThan(html.indexOf('较新配音 2'));
  expect(html.indexOf('较新配音 2')).toBeLessThan(html.indexOf('旧抽帧 1'));
});

it('导出预检列表展示「N 个模板可刷新」非阻塞提醒，不标记为阻断错误', () => {
  const html = renderToStaticMarkup(
    <ExportPreflightSummary
      checking={false}
      checkError=""
      preflight={{
        ok: true,
        issues: [
          {
            severity: 'warning',
            category: 'outdated_template',
            message:
              '2 个模板可刷新（「第3幕」（principle_matrix_grid · 旧版无标记）、「第6幕」（principle_distribution_compare · v1），可升级至当前运行时 v2）',
          },
        ],
      }}
    />,
  );
  expect(html).toContain('1 项提醒（仍可导出）');
  expect(html).toContain('2 个模板可刷新');
  expect(html).not.toContain('principle_matrix_grid');
  expect(html).toContain('data-severity="warning"');
  expect(html).toContain('data-category="outdated_template"');
  expect(html).not.toContain('阻塞错误');
});

it('导出预检保留 [16:9 · F0] 排版告警正文，不再被误判为 JSON 替换为兜底文案', () => {
  const html = renderToStaticMarkup(
    <ExportPreflightSummary
      checking={false}
      checkError=""
      preflight={{
        ok: true,
        issues: [
          {
            severity: 'warning',
            category: 'layout',
            message: '[16:9 · F0] 元素「片头标题」靠近边缘安全区',
          },
        ],
      }}
    />,
  );
  expect(html).toContain('元素「片头标题」靠近边缘安全区');
  expect(html).not.toContain('导出前检查未通过。');
});
