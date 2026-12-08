import { isValidElement, type ComponentProps, type ReactElement } from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { DesktopRequestSchema } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { ExportDialog } from '../ExportDialog';

vi.mock('react/jsx-dev-runtime', { spy: true });
afterEach(() => vi.restoreAllMocks());

it.each([false, true])('导出弹窗按复选框提交全片响度设置（勾选=%s）', async (checked) => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw new Error('缺少合成作品');
  const send = vi.fn<Send>().mockResolvedValue(true);
  const done = vi.fn();
  const checkbox = vi.spyOn(ui, 'Checkbox');
  const factory = vi.mocked(jsxDEV).mockClear();
  const html = renderToStaticMarkup(
    <ExportDialog view={view} send={send} done={done} close={vi.fn()} />,
  );
  expect(html).toContain('全片响度统一（-16 LUFS）');
  expect(html).toContain('role="checkbox" aria-checked="false"');
  const field = checkbox.mock.calls.find(([props]) => props.label.includes('LUFS'))?.[0];
  const form = factory.mock.results
    .map(({ value }) => value)
    .find(
      (candidate): candidate is ReactElement<ComponentProps<'form'>> =>
        isValidElement(candidate) && candidate.type === 'form',
    );
  if (!field || !form?.props.onSubmit) throw new Error('缺少响度复选框或导出表单');
  const fields = new FormData();
  fields.set('scale', '1');
  fields.set('fps', '0');
  if (checked) fields.set(field.name, field.value);
  vi.spyOn(globalThis, 'FormData').mockImplementation(function () {
    return fields;
  });
  await Reflect.apply(form.props.onSubmit, undefined, [{ preventDefault: vi.fn() }]);
  const request = DesktopRequestSchema.parse(send.mock.lastCall?.[0]);
  expect(request).toMatchObject({ type: 'start_export' });
  if (request.type !== 'start_export') throw new Error('未发出导出请求');
  if (checked) expect(request.preset).toMatchObject({ normalizeLoudness: true, targetLufs: -16 });
  else {
    expect(request.preset).not.toHaveProperty('normalizeLoudness');
    expect(request.preset).not.toHaveProperty('targetLufs');
  }
  expect(done).toHaveBeenCalledOnce();
});
