import { isValidElement, type ComponentProps, type ReactElement } from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { Send } from '../../model';
import { CreateWorkForm } from '..';

vi.mock('react/jsx-dev-runtime', { spy: true });
afterEach(() => vi.restoreAllMocks());

const title = '青岛三日游 Vlog';
const create = { type: 'create_work', title, aspectRatio: '16:9', useDefaultLibrary: true };
const text = '  海边的镜头放开头。\n配轻快的音乐。  ';

function submit(prompt: string, send: Send, done: () => void, customTitle = title) {
  const factory = vi.mocked(jsxDEV).mockClear();
  renderToStaticMarkup(<CreateWorkForm send={send} done={done} />);
  const form = factory.mock.results
    .map(({ value }) => value)
    .find(
      (candidate): candidate is ReactElement<ComponentProps<'form'>> =>
        isValidElement(candidate) && candidate.type === 'form',
    );
  if (!form?.props.onSubmit) throw Error('缺少新建作品表单');
  const fields = new FormData();
  fields.set('title', customTitle);
  fields.set('prompt', prompt);
  vi.spyOn(globalThis, 'FormData').mockImplementation(function () {
    return fields;
  });
  return Reflect.apply(form.props.onSubmit, undefined, [{ preventDefault: vi.fn() }]);
}

it('创作要求前置，标题与自定义保存目录均为可选', () => {
  const html = renderToStaticMarkup(<CreateWorkForm send={vi.fn<Send>()} />);
  expect(html).toContain('想做什么样的视频？（可选）<textarea');
  expect(html).toContain('placeholder="例如：把海边拍的素材剪成 30 秒 Vlog，配轻快的音乐"');
  expect(html).toContain('作品标题（可选）');
  expect(html).toContain('保存到：默认作品库（可更改位置）');
  expect(html).toContain('开始创作');
  expect(html).not.toMatch(/<textarea[^>]*required/);
  expect(html).not.toMatch(/name="title"[^>]*required/);
});

it('不填标题时从创作要求自动推导作品名，并写入默认作品库', async () => {
  const send = vi.fn<Send>().mockResolvedValue(true);
  const done = vi.fn();
  await submit('云南三日游海边 Vlog', send, done, '');
  expect(send.mock.calls[0]?.[0]).toEqual({
    type: 'create_work',
    title: '云南三日游海边 Vlog',
    aspectRatio: '16:9',
    useDefaultLibrary: true,
  });
  expect(send.mock.calls[1]?.[0]).toEqual({
    type: 'send_prompt',
    text: '云南三日游海边 Vlog',
  });
  expect(done).toHaveBeenCalledOnce();
});

it.each(['', '  \n '])('未填写创作要求时只创建作品（%j）', async (prompt) => {
  const send = vi.fn<Send>().mockResolvedValue(true);
  const done = vi.fn();
  await submit(prompt, send, done);
  expect(send).toHaveBeenCalledExactlyOnceWith(create);
  expect(done).toHaveBeenCalledOnce();
});

it('创建失败或取消时不发首句，也不关闭表单', async () => {
  const send = vi.fn<Send>().mockResolvedValue(false);
  const done = vi.fn();
  await submit(text, send, done);
  expect(send).toHaveBeenCalledExactlyOnceWith(create);
  expect(done).not.toHaveBeenCalled();
});

it.each([true, false])('创建成功后关闭表单并原样发送首句，发送结果为 %s', async (sent) => {
  const done = vi.fn();
  const send = vi
    .fn<Send>()
    .mockResolvedValueOnce(true)
    .mockImplementation(async () => {
      expect(done).toHaveBeenCalledOnce();
      return sent;
    });
  const submitted = submit(text, send, done);
  expect(send).toHaveBeenCalledExactlyOnceWith(create);
  expect(done).not.toHaveBeenCalled();
  await submitted;
  expect(send.mock.calls).toEqual([[create], [{ type: 'send_prompt', text }]]);
  expect(done).toHaveBeenCalledOnce();
});
