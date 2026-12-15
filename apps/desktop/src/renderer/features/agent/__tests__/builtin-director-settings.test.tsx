import * as React from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { MemoryRouter } from 'react-router';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { BUILTIN_DIRECTOR, type BuiltinProviderCatalog } from '@linetest/contracts';
import { BuiltinDirectorSettings } from '../settings/BuiltinDirectorSettings';
import { BuiltinModelPicker } from '../settings/BuiltinModelPicker';
import { BuiltinProviderPicker } from '../settings/BuiltinProviderPicker';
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

const textModel = {
  id: 'text',
  name: '文字模型',
  supportsImages: false,
  reasoning: false,
  contextWindow: 32_000,
};
const visionModel = {
  id: 'deepseek-flash',
  name: '视觉模型',
  supportsImages: true,
  reasoning: true,
  contextWindow: 128_000,
};
const catalog: BuiltinProviderCatalog = {
  piVersion: '1.9.0',
  generatedAt: '2026-12-09T20:50:41.618Z',
  providers: [
    { id: 'openai', name: 'OpenAI', group: 'international', models: [textModel] },
    { id: 'deepseek', name: 'DeepSeek', group: 'domestic', models: [textModel, visionModel] },
  ],
};

it('初始未配置、已配置密码框不回显，保存只携带本次输入，连接测试显示成功或厂商错误', async () => {
  const send = vi.fn().mockResolvedValue(true);
  expect(
    renderToStaticMarkup(
      <BuiltinDirectorSettings catalog={catalog} saved={undefined} send={send} />,
    ),
  ).toContain('未配置模型 Key');
  const saved = {
    provider: 'deepseek' as const,
    model: 'deepseek-flash',
    supportsImages: true,
    apiKeyConfigured: true,
  };
  const html = renderToStaticMarkup(
    <BuiltinDirectorSettings catalog={catalog} saved={saved} send={send} />,
  );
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
  renderToStaticMarkup(<BuiltinDirectorSettings catalog={catalog} saved={saved} send={send} />);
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
  await vi.waitFor(() => expect(setMessage).toHaveBeenCalledWith('已连通'));
  expect(dispatch).toHaveBeenCalledWith({ type: 'test_builtin_director', config });
  Reflect.apply(testButton.onClick, undefined, []);
  await vi.waitFor(() => expect(setMessage).toHaveBeenCalledWith('HTTP 401 厂商拒绝'));
});

it('按国内、海外、自定义分组，搜索匹配名称或厂商 ID', () => {
  function opened(query: string) {
    vi.mocked(React.useState)
      .mockReturnValueOnce([true, vi.fn()])
      .mockReturnValueOnce([query, vi.fn()]);
    return renderToStaticMarkup(
      <BuiltinProviderPicker
        providers={catalog.providers}
        value="deepseek"
        disabled={false}
        onChange={vi.fn()}
      />,
    );
  }
  expect(opened('')).toMatch(/国内厂商.*DeepSeek.*海外厂商.*OpenAI.*自定义 OpenAI 兼容接口/);
  const filtered = opened('OPENAI');
  expect(filtered).not.toContain('国内厂商');
  expect(filtered).toContain('海外厂商');
  expect(opened('no-such-provider')).toContain('没有匹配的厂商');
});

it('展示模型能力与目录日期，换厂商选首个看图模型且清空 Key，纯文字模型提示视觉限制', () => {
  const setModel = vi.fn(),
    setKey = vi.fn();
  const saved = {
    provider: 'openai',
    model: 'text',
    supportsImages: false,
    apiKeyConfigured: true,
  };
  vi.mocked(React.useState)
    .mockReturnValueOnce(['openai', vi.fn()])
    .mockReturnValueOnce(['text', setModel])
    .mockReturnValueOnce(['', vi.fn()])
    .mockReturnValueOnce(['typed', setKey]);
  const component = <BuiltinDirectorSettings catalog={catalog} saved={saved} send={vi.fn()} />;
  const html = renderToStaticMarkup(component);
  expect(html).toContain('该模型不能查看画面截图，导演的视觉自检会受限');
  expect(html).toContain('Linetest');
  expect(html).not.toContain('当前 Pi 1.9.0');
  expect(html).not.toContain('内置导演');
  const picker = vi
    .mocked(jsxDEV)
    .mock.results.map((r) => r.value)
    .find(
      (el): el is React.ReactElement<React.ComponentProps<typeof BuiltinProviderPicker>> =>
        React.isValidElement(el) && el.type === BuiltinProviderPicker,
    );
  if (!picker) throw new Error('缺少厂商选择器');
  picker.props.onChange('deepseek');
  expect(setModel).toHaveBeenCalledWith('deepseek-flash');
  expect(setKey).toHaveBeenCalledWith('');
  const initial = renderToStaticMarkup(
    <BuiltinDirectorSettings catalog={catalog} saved={undefined} send={vi.fn()} />,
  );
  expect(initial).toContain('支持看图');
  expect(initial).toContain('推理');
  expect(initial).toContain('上下文 128K');
  expect(
    renderToStaticMarkup(
      <BuiltinDirectorSettings
        catalog={catalog}
        saved={{ ...saved, provider: 'deepseek' }}
        send={vi.fn()}
      />,
    ),
  ).toContain('该模型不能查看画面截图');
  const custom = renderToStaticMarkup(
    <BuiltinDirectorSettings
      catalog={catalog}
      saved={{ ...saved, provider: 'openai_compatible', baseUrl: 'https://example.test/v1' }}
      send={vi.fn()}
    />,
  );
  expect(custom).toMatch(/role="switch"[^>]*aria-checked="false"/);
});

it('可搜索模型选择器支持按名称/ID 搜索并按看图能力筛选', () => {
  const models = [
    visionModel,
    textModel,
    { ...textModel, id: 'm3', name: '模型 3' },
    { ...textModel, id: 'm4', name: '模型 4' },
    { ...textModel, id: 'm5', name: '模型 5' },
  ];
  function opened(query: string, visionOnly = false) {
    vi.mocked(React.useState)
      .mockReturnValueOnce([true, vi.fn()])
      .mockReturnValueOnce([query, vi.fn()])
      .mockReturnValueOnce([visionOnly, vi.fn()]);
    return renderToStaticMarkup(
      <BuiltinModelPicker
        models={models}
        value="deepseek-flash"
        disabled={false}
        onChange={vi.fn()}
      />,
    );
  }
  const allHtml = opened('');
  expect(allHtml).toContain('仅看图');
  expect(allHtml).toContain('视觉模型');
  expect(allHtml).toContain('文字模型');
  const visionHtml = opened('', true);
  expect(visionHtml).toContain('视觉模型');
  expect(visionHtml).not.toContain('文字模型');
  expect(opened('deepseek-flash')).toContain('视觉模型');
  expect(opened('no-such-model')).toContain('没有匹配的模型');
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
    builtinDirector: {
      provider: 'qwen' as const,
      model: 'qwen3.7-plus',
      supportsImages: false,
      apiKeyConfigured: true,
    },
  };
  const buttons = vi.spyOn(ui, 'Button');
  expect(
    renderToStaticMarkup(
      <MemoryRouter>
        <AgentPanel {...props} snapshot={ready} />
      </MemoryRouter>,
    ),
  ).toContain('抽帧截图');
  const accept = buttons.mock.calls.find(([props]) => props.children === '确认使用 Linetest')?.[0]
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
  ).not.toContain('确认使用 Linetest');
});
