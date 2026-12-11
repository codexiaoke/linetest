import * as React from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { MemoryRouter } from 'react-router';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { BUILTIN_DIRECTOR } from '@linetest/contracts';
import { BuiltinDirectorSettings } from '../BuiltinDirectorSettings';
import { AgentPanel } from '../AgentPanel';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';

vi.mock('react', { spy: true });
vi.mock('react/jsx-dev-runtime', { spy: true });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(jsxDEV).mockClear();
});

it('初始未配置、已配置密码框不回显，保存只携带本次输入，连接测试显示成功或厂商错误', async () => {
  const send = vi.fn().mockResolvedValue(true);
  expect(renderToStaticMarkup(<BuiltinDirectorSettings saved={undefined} send={send} />)).toContain(
    '未配置模型 Key',
  );
  const saved = {
    provider: 'deepseek' as const,
    model: 'deepseek-flash',
    baseUrl: 'https://api.deepseek.com',
    apiKeyConfigured: true,
  };
  const html = renderToStaticMarkup(<BuiltinDirectorSettings saved={saved} send={send} />);
  expect(html).toMatch(/type="password"[^>]*placeholder="已配置"[^>]*value=""/);
  const buttons = vi.spyOn(ui, 'Button');
  const setMessage = vi.fn();
  const setKey = vi.fn();
  const dispatch = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('HTTP 401 厂商拒绝'));
  vi.stubGlobal('window', { linetest: { dispatch } });
  vi.mocked(React.useState)
    .mockReturnValueOnce(['deepseek', vi.fn()])
    .mockReturnValueOnce(['deepseek-flash', vi.fn()])
    .mockReturnValueOnce(['', vi.fn()])
    .mockReturnValueOnce(['typed-test-key', setKey])
    .mockReturnValueOnce([false, vi.fn()])
    .mockReturnValueOnce(['', setMessage]);
  vi.mocked(jsxDEV).mockClear();
  renderToStaticMarkup(<BuiltinDirectorSettings saved={saved} send={send} />);
  const form = vi
    .mocked(jsxDEV)
    .mock.results.map((result) => result.value)
    .find(
      (item): item is React.ReactElement<React.ComponentProps<'form'>> =>
        React.isValidElement(item) && item.type === 'form',
    );
  const testButton = buttons.mock.calls.find(([props]) => props.children === '连接测试')?.[0];
  if (!form?.props.onSubmit || !testButton?.onClick) throw new Error('配置操作入口缺失');
  Reflect.apply(form.props.onSubmit, undefined, [{ preventDefault: vi.fn() }]);
  const config = { provider: 'deepseek', model: 'deepseek-flash', apiKey: 'typed-test-key' };
  expect(send).toHaveBeenCalledWith({ type: 'save_builtin_director', config });
  await vi.waitFor(() => expect(setKey).toHaveBeenCalledWith(''));
  Reflect.apply(testButton.onClick, undefined, []);
  await vi.waitFor(() => expect(setMessage).toHaveBeenCalledWith('连接成功'));
  expect(dispatch).toHaveBeenCalledWith({ type: 'test_builtin_director', config });
  Reflect.apply(testButton.onClick, undefined, []);
  await vi.waitFor(() => expect(setMessage).toHaveBeenCalledWith('HTTP 401 厂商拒绝'));
});

it('侧栏引导配置 Key，首次使用显示说明，确认后隐藏', () => {
  const snapshot = { ...fixture('base'), preferredAgent: BUILTIN_DIRECTOR };
  const send = vi.fn().mockResolvedValue(true);
  const props = { send, frame: 0, selection: undefined, clip: undefined, clearSelection: vi.fn() };
  const missing = renderToStaticMarkup(
    <MemoryRouter>
      <AgentPanel {...props} snapshot={snapshot} />
    </MemoryRouter>,
  );
  expect(missing).toContain('href="/settings/agent"');
  const ready = {
    ...snapshot,
    builtinDirector: { provider: 'qwen' as const, model: 'qwen3.7-plus', apiKeyConfigured: true },
  };
  const buttons = vi.spyOn(ui, 'Button');
  expect(
    renderToStaticMarkup(
      <MemoryRouter>
        <AgentPanel {...props} snapshot={ready} />
      </MemoryRouter>,
    ),
  ).toContain('抽帧截图');
  const accept = buttons.mock.calls.find(([props]) => props.children === '确认使用内置导演')?.[0]
    .onClick;
  if (!accept) throw new Error('缺少首次确认入口');
  Reflect.apply(accept, undefined, []);
  expect(send).toHaveBeenCalledWith({ type: 'accept_builtin_disclosure' });
  expect(
    renderToStaticMarkup(
      <MemoryRouter>
        <AgentPanel {...props} snapshot={{ ...ready, builtinDisclosureAccepted: true }} />
      </MemoryRouter>,
    ),
  ).not.toContain('确认使用内置导演');
});
