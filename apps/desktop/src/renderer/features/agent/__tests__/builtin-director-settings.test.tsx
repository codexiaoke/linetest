import * as React from 'react';
import { ManualModel } from '../settings/builtin/ManualModel';
import { AccountEditor } from '../settings/builtin/AccountEditor';
import { ModelRouting } from '../settings/builtin/ModelRouting';
import { createAccount, editAccount, providerInput } from '../settings/builtin/accounts';
import css from '../settings/builtin/Providers.module.css#source?raw';
import {
  BUILTIN_DIRECTOR,
  type BuiltinProviderCatalog,
  BuiltinApiFormatSchema,
  DesktopRequestSchema,
  type BuiltinProviderSummary,
} from '@linetest/contracts';
import { MemoryRouter } from 'react-router';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { BuiltinDirectorSettings, WebResearchSettings } from '../settings/BuiltinDirectorSettings';
import { BuiltinModelPicker } from '../settings/BuiltinModelPicker';
import { BuiltinProviderPicker } from '../settings/BuiltinProviderPicker';
import { AgentPanel } from '../AgentPanel';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';

vi.mock('react', { spy: true });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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
  expect(opened('')).toMatch(/国内厂商.*DeepSeek.*海外厂商.*OpenAI.*自定义兼容接口/);
  const filtered = opened('OPENAI');
  expect(filtered).not.toContain('国内厂商');
  expect(filtered).toContain('海外厂商');
  expect(opened('no-such-provider')).toContain('没有匹配的厂商');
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

const account: BuiltinProviderSummary = {
  id: 'one',
  name: '工作账号',
  provider: 'deepseek',
  enabled: true,
  apiKeyConfigured: true,
  enabledModelIds: [],
  customModels: [],
};
const second = {
  ...account,
  id: 'two',
  name: '备用账号',
  provider: 'openai',
  customModels: [{ ...visionModel, id: 'org/vision' }],
};
const accounts = [
  account,
  second,
  { ...account, id: 'three', enabled: false },
  { ...account, id: 'four', apiKeyConfigured: false },
];

it.each(['dark', 'light'] as const)(
  '账号池在 %s 主题只显示 Key 状态，兼容旧快照与首次配置',
  (uiTheme) => {
    const snapshot = { ...fixture('base'), uiTheme };
    const render = (input: typeof snapshot) =>
      renderToStaticMarkup(
        <BuiltinDirectorSettings snapshot={input} catalog={catalog} send={vi.fn()} />,
      );
    expect(render(snapshot)).toContain('未配置模型 Key');
    const legacy = render({
      ...snapshot,
      builtinDirector: {
        provider: 'deepseek',
        model: 'text',
        apiKeyConfigured: true,
        supportsImages: false,
      },
    });
    expect(legacy).toContain('不能查看画面截图');
    expect(legacy).toMatch(/type="password"[^>]*placeholder="已配置，留空保留原 Key"[^>]*value=""/);
    const html = render({ ...snapshot, builtinProviders: accounts });
    expect(html).toMatch(/工作账号.*已启用.*备用账号.*已停用.*未配置 Key/);
    expect(html).toContain('支持看图');
    expect(html).toContain('上下文 128K');
    expect(html).toContain('添加厂商');
    expect(css).not.toMatch(/#[\da-f]{3,8}\b|\b(?:rgba?|hsla?)\(/iu);
    expect(css).toContain('var(--ui-');
  },
);

function actions() {
  const buttons = vi.spyOn(ui, 'Button');
  return (name: string) => {
    const button = buttons.mock.calls.find(([p]) => p.children === name)?.[0];
    if (!button?.onClick || button.disabled) throw Error('操作不可用 ' + name);
    Reflect.apply(button.onClick, undefined, []);
  };
}

it('保存、测试与拉取复用同一账号的 Key，只有修改 Key 时发送明文', async () => {
  const send = vi.fn().mockResolvedValue(true);
  const fetchBuiltinProviderModels = vi.fn().mockResolvedValue(['org/model', 'org/model']);
  const dispatch = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('HTTP 401 厂商拒绝'));
  vi.stubGlobal('window', { linetest: { fetchBuiltinProviderModels, dispatch } });
  const click = actions();
  const setDraft = vi.fn(),
    setMessage = vi.fn(),
    setFetched = vi.fn();
  const provider = editAccount(account, catalog);
  vi.mocked(React.useState)
    .mockReturnValueOnce([provider, setDraft])
    .mockReturnValueOnce([false, vi.fn()])
    .mockReturnValueOnce(['', setMessage])
    .mockReturnValueOnce([[], setFetched]);
  renderToStaticMarkup(
    <AccountEditor account={account} catalog={catalog} send={send} onDelete={vi.fn()} />,
  );
  click('保存');
  expect(send).toHaveBeenCalledWith({
    type: 'save_builtin_provider',
    provider,
    preserveSecret: true,
  });
  expect(DesktopRequestSchema.safeParse(send.mock.calls[0]?.[0]).success).toBe(true);
  await vi.waitFor(() => expect(setMessage).toHaveBeenCalledWith('已保存'));
  click('连接测试');
  expect(dispatch).toHaveBeenCalledWith({
    type: 'test_builtin_provider',
    provider,
    preserveSecret: true,
    modelId: 'text',
  });
  await vi.waitFor(() => expect(setMessage).toHaveBeenCalledWith('已连通'));
  click('连接测试');
  await vi.waitFor(() => expect(setMessage).toHaveBeenCalledWith('HTTP 401 厂商拒绝'));
  click('拉取模型列表');
  expect(fetchBuiltinProviderModels).toHaveBeenCalledWith({ provider, preserveSecret: true });
  await vi.waitFor(() => expect(setFetched).toHaveBeenCalledWith(['org/model']));
  click('第三方许可');
  expect(send).toHaveBeenCalledWith({ type: 'reveal_builtin_notices' });
  expect(providerInput({ ...provider, provider: 'openai' }, account).request).toBeUndefined();
  expect(
    providerInput({ ...provider, baseUrl: 'https://other.test' }, account).request,
  ).toBeUndefined();
  expect(providerInput({ ...provider, apiKey: 'test-key' }, account).request).toMatchObject({
    preserveSecret: false,
    provider: { apiKey: 'test-key' },
  });
});

it('删除只提交选中账号 ID，等待确认和主进程回执', async () => {
  const send = vi.fn().mockResolvedValue(true),
    onDelete = vi.fn();
  const click = actions();
  vi.mocked(React.useState)
    .mockReturnValueOnce([editAccount(second, catalog), vi.fn()])
    .mockReturnValueOnce([false, vi.fn()])
    .mockReturnValueOnce(['', vi.fn()])
    .mockReturnValueOnce([[], vi.fn()])
    .mockReturnValueOnce([true, vi.fn()]);
  renderToStaticMarkup(
    <AccountEditor account={second} catalog={catalog} send={send} onDelete={onDelete} />,
  );
  click('确认删除账号');
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'delete_builtin_provider',
    providerId: 'two',
  });
  await vi.waitFor(() => expect(onDelete).toHaveBeenCalledOnce());
});

it.each(BuiltinApiFormatSchema.options)(
  '自定义账号 %s 需要地址与独立密钥，允许同厂商多账号',
  (apiFormat) => {
    const provider = {
      ...createAccount(catalog, 'openai_compatible', 'gateway'),
      apiFormat,
      apiKey: 'test-key',
    };
    expect(providerInput(provider, undefined).request).toBeUndefined();
    const draft = { ...provider, baseUrl: 'https://api.example.test/v1' };
    const request = providerInput(draft, undefined).request;
    expect(request?.provider.apiFormat).toBe(apiFormat);
    expect(
      providerInput(
        { ...draft, id: 'two', apiKey: undefined },
        { ...account, provider: draft.provider, baseUrl: draft.baseUrl },
      ).request,
    ).toBeUndefined();
    const html = renderToStaticMarkup(
      <AccountEditor account={draft} catalog={catalog} send={vi.fn()} onDelete={vi.fn()} />,
    );
    expect(html.includes('reasoning_content')).toBe(apiFormat === 'openai-completions');
  },
);

it('勾选拉取的模型后才加入自定义模型，保留目录模型和视觉筛选', () => {
  const checks = vi.spyOn(ui, 'Checkbox');
  const update = vi.fn();
  const props = {
    draft: editAccount(account, catalog),
    catalog,
    fetched: ['org/text', 'a', 'b'],
    canFetch: true,
    onFetch: vi.fn(),
    update,
  };
  const html = renderToStaticMarkup(<BuiltinModelPicker {...props} />);
  expect(html).toContain('仅看图');
  const add = checks.mock.calls.find(([p]) => p.value === 'org/text')?.[0];
  add?.onChange?.(true);
  expect(update).toHaveBeenCalledWith({
    enabledModelIds: ['text', 'deepseek-flash', 'org/text'],
    customModels: [
      { id: 'org/text', contextWindow: 128000, reasoning: false, supportsImages: false },
    ],
  });
  vi.mocked(React.useState)
    .mockReturnValueOnce(['deepseek-flash', vi.fn()])
    .mockReturnValueOnce([true, vi.fn()]);
  const filtered = renderToStaticMarkup(<BuiltinModelPicker {...props} />);
  expect(filtered).toContain('视觉模型');
  expect(filtered).not.toContain('文字模型');
});

it('主模型只列就绪账号，视觉只列看图模型，备用限定同账号且不能是主模型', () => {
  const send = vi.fn().mockResolvedValue(true);
  const selects = vi.spyOn(ui, 'Select');
  const routing = {
    defaultModel: { providerId: 'one', modelId: 'text' },
    visionModel: 'auto' as const,
    sameProviderFallbackModelId: 'deepseek-flash',
  };
  renderToStaticMarkup(
    <ModelRouting accounts={accounts} catalog={catalog} routing={routing} send={send} />,
  );
  function select(label: string) {
    const props = selects.mock.calls.find(([p]) => p['aria-label'] === label)?.[0];
    if (!props) throw Error(label);
    return props;
  }
  const main = select('默认主模型');
  expect(main.options).toHaveLength(4);
  const fallback = select('同账号备用模型');
  expect(fallback.options.map((o) => o.value)).toEqual(['', 'deepseek-flash']);
  fallback.onChange?.('');
  expect(send).toHaveBeenLastCalledWith({
    type: 'save_builtin_routing',
    routing: { ...routing, sameProviderFallbackModelId: null },
  });
  const vision = select('视觉辅助模型');
  expect(vision.options.map((o) => o.label)).toEqual([
    '自动（优先同厂商视觉模型）',
    '工作账号 / 视觉模型',
    '备用账号 / 视觉模型',
    '关闭',
  ]);
  vision.onChange?.(vision.options[2]?.value ?? '');
  expect(send).toHaveBeenLastCalledWith({
    type: 'save_builtin_routing',
    routing: { ...routing, visionModel: { providerId: 'two', modelId: 'org/vision' } },
  });
  vision.onChange?.('off');
  expect(send).toHaveBeenLastCalledWith({
    type: 'save_builtin_routing',
    routing: { ...routing, visionModel: null },
  });
  main.onChange?.(main.options[2]?.value ?? '');
  expect(send).toHaveBeenLastCalledWith({
    type: 'save_builtin_routing',
    routing: {
      ...routing,
      defaultModel: { providerId: 'two', modelId: 'text' },
      sameProviderFallbackModelId: null,
    },
  });
});

it('无旧账号时按启用账号判断就绪，披露联网行为并允许单独关闭', () => {
  const send = vi.fn().mockResolvedValue(true);
  const snapshot = {
    ...fixture('base'),
    builtinProviders: accounts,
    preferredAgent: BUILTIN_DIRECTOR,
  };
  const panel = renderToStaticMarkup(
    <MemoryRouter>
      <AgentPanel
        snapshot={snapshot}
        frame={0}
        selection={undefined}
        clearSelection={vi.fn()}
        send={send}
      />
    </MemoryRouter>,
  );
  expect(panel).toContain('搜索词并读取公开网页');
  expect(panel).not.toContain('前往设置');
  const switches = vi.spyOn(ui, 'Switch');
  renderToStaticMarkup(<WebResearchSettings snapshot={snapshot} send={send} />);
  const toggle = switches.mock.calls[0]?.[0];
  expect(toggle?.checked).toBe(true);
  toggle?.onChange(false);
  expect(send).toHaveBeenCalledWith({
    type: 'save_web_research_config',
    config: { enabled: false },
  });
});

it('接口地址尾斜杠按宿主规则归一，域名相同但路径不同仍须重输 Key', () => {
  const saved = { ...account, baseUrl: 'https://api.example.test/v1' };
  const provider = editAccount(saved, catalog);
  expect(
    providerInput({ ...provider, baseUrl: saved.baseUrl + '/' }, saved).request?.preserveSecret,
  ).toBe(true);
  expect(
    providerInput({ ...provider, baseUrl: saved.baseUrl + '/other' }, saved).request,
  ).toBeUndefined();
});

it('手动添加模型时提交视觉、推理和上下文能力，拒绝非正整数窗口', () => {
  const click = actions(),
    onAdd = vi.fn();
  const model = { id: 'org/custom', supportsImages: true, reasoning: true, contextWindow: 128000 };
  function render(size: string) {
    vi.mocked(React.useState)
      .mockReturnValueOnce([model, vi.fn()])
      .mockReturnValueOnce([size, vi.fn()]);
    return renderToStaticMarkup(<ManualModel official={[]} models={[]} onAdd={onAdd} />);
  }
  render('65536');
  click('添加模型');
  expect(onAdd).toHaveBeenCalledExactlyOnceWith({ ...model, contextWindow: 65536 });
  expect(render('0')).toContain('上下文窗口须为正整数');
  expect(render('1.5')).toContain('上下文窗口须为正整数');
});

it('错误消息不回显输入的 Key，缺少拉取接口时提示手动添加', async () => {
  const click = actions(),
    setMessage = vi.fn();
  const draft = { ...editAccount(account, catalog), apiKey: 'test-secret' };
  vi.stubGlobal('window', {
    linetest: { dispatch: vi.fn().mockRejectedValue(new Error('连接失败 test-secret')) },
  });
  vi.mocked(React.useState)
    .mockReturnValueOnce([draft, vi.fn()])
    .mockReturnValueOnce([false, vi.fn()])
    .mockReturnValueOnce(['', setMessage]);
  renderToStaticMarkup(
    <AccountEditor account={account} catalog={catalog} send={vi.fn()} onDelete={vi.fn()} />,
  );
  click('连接测试');
  await vi.waitFor(() =>
    expect(setMessage).toHaveBeenCalledWith('操作失败，请检查账号和接口地址。'),
  );
  click('拉取模型列表');
  await vi.waitFor(() =>
    expect(setMessage).toHaveBeenCalledWith('当前版本无法拉取模型，请手动添加。'),
  );
  expect(JSON.stringify(setMessage.mock.calls)).not.toContain('test-secret');
});
