import * as React from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { DesktopRequestSchema, type WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { AgentPanel } from '../AgentPanel';
import { customAgentRequest } from '../settings/agent-settings-helpers';
import { partitionSessionConfigs } from '../settings/AgentModelPicker';
import * as popup from '../../../shared/ui/usePopup';
import { AgentPermissionPicker } from '../settings/AgentPermissionPicker';
import { AgentSettingsView } from '../settings/AgentSettingsView';
import { noopSend, renderDirector } from './agent-panel-harness';

vi.mock('react/jsx-dev-runtime', { spy: true });
afterEach(() => {
  vi.mocked(jsxDEV).mockClear();
  vi.restoreAllMocks();
});

it('智能体通道展示宿主的完整启动配置，同 ID 的自定义命令仍单独标记', () => {
  const base = fixture('base');
  for (const [preferredAgent, value] of [
    [null, 'auto'],
    [{ id: 'pi', command: 'pi-acp', args: [] }, 'pi'],
    [{ id: 'pi', command: '/local/custom', args: [] }, 'current'],
    [{ id: 'codex', command: 'codex-acp', args: ['--test'] }, 'current'],
  ] as const) {
    const html = renderDirector({ ...base, preferredAgent });
    expect(html).toContain('aria-label="智能体通道"');
    expect(html).toContain('data-value="' + value + '"');
    expect(html).toContain(
      value === 'auto' ? '自动探测' : value === 'pi' ? 'Pi ACP (pi-acp)' : '（自定义）',
    );
  }
  const detectedHtml = renderDirector({
    ...base,
    preferredAgent: null,
    detectedAgents: [{ id: 'gemini', command: 'gemini', args: ['--acp'] }],
  });
  expect(detectedHtml).toContain('自动探测 · Gemini');
  const agyHtml = renderDirector({
    ...base,
    preferredAgent: { id: 'antigravity', command: 'agy', args: ['acp'] },
    detectedAgents: [{ id: 'antigravity', command: 'agy', args: ['acp'] }],
  });
  expect(agyHtml).toContain('Antigravity ACP (agy)');
  const form = new FormData();
  form.set('id', ' local ');
  form.set('command', '/custom bin/adapter.mjs');
  form.set('args', '--file\n/a b');
  expect(customAgentRequest(form)).toEqual({
    type: 'set_preferred_agent',
    preferredAgent: {
      id: 'local',
      command: '/custom bin/adapter.mjs',
      args: ['--file', '/a b'],
    },
  });
});

it('画布选区保留可关闭标签', () => {
  const snapshot = fixture('base');
  if (snapshot.view.status === 'empty') throw Error();
  const html = renderToStaticMarkup(
    <AgentPanel
      snapshot={snapshot}
      send={noopSend}
      clip={snapshot.view.work.tracks[0]?.clips[0]}
      frame={10}
      selection={{
        frameIndex: 10,
        aspectRatio: '16:9',
        clipId: 'intro',
        elementId: 'intro-object',
      }}
      clearSelection={() => {}}
    />,
  );
  expect(html).toContain('画布选区 · F10 · 16:9');
  expect(html).toContain('移除画布上下文');
});

it('会话配置自动归类为模型、思考深度与折叠高级项，输入栏仅保留单胶囊', () => {
  const configs = [
    {
      kind: 'session_config' as const,
      id: 'model',
      label: 'Model',
      value: 'astra-6-2',
      options: [
        { id: 'astra-6-2', label: '6.2 Astra' },
        { id: 'neon-4', label: '4 Neon' },
      ],
    },
    {
      kind: 'session_config' as const,
      id: 'reasoning_effort',
      label: 'Reasoning Effort',
      value: 'xhigh',
      options: [
        { id: 'low', label: 'Low' },
        { id: 'xhigh', label: 'Xhigh' },
      ],
    },
    {
      kind: 'session_config' as const,
      id: 'fast_mode',
      label: 'Fast Mode',
      value: 'false',
      options: [
        { id: 'true', label: '开' },
        { id: 'false', label: '关' },
      ],
    },
    {
      kind: 'session_config' as const,
      id: 'review_policy',
      label: 'Review Policy',
      value: 'auto',
      options: [{ id: 'auto', label: 'Auto review' }],
    },
    {
      kind: 'session_config' as const,
      id: 'mode',
      label: 'Mode',
      value: 'default',
      options: [{ id: 'default', label: 'Default' }],
    },
  ];
  const partitioned = partitionSessionConfigs(configs);
  expect(partitioned.model?.id).toBe('model');
  expect(partitioned.thinking?.id).toBe('reasoning_effort');
  expect(partitioned.extras.map((c) => c.id)).toEqual(['fast_mode', 'review_policy', 'mode']);

  const base = fixture('base');
  const html = renderDirector({
    ...base,
    session: {
      ...base.session,
      connection: { status: 'ready', agentId: 'codex', sessionId: 'sess-1' },
      configOptions: configs,
    },
  });
  expect(html).toContain('6.2 Astra');
  expect(html).toContain('极高');
  expect(html).toContain('<h2 title="AI 导演 · Codex">AI 导演</h2>');
  // 额外配置被收敛进浮层底部抽屉，不再平铺占满输入栏底部。
  expect(html).not.toContain('Auto review');
  expect(html).not.toContain('Review Policy');
  expect(html).toContain('aria-label="新对话"');

  const prefixedThinkingHtml = renderDirector({
    ...base,
    session: {
      ...base.session,
      connection: { status: 'ready', agentId: 'codex', sessionId: 'sess-2' },
      configOptions: [
        {
          kind: 'session_config',
          id: 'model',
          label: 'Model',
          value: 'deepseek-v4.1-flash',
          options: [{ id: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash' }],
        },
        {
          kind: 'session_config',
          id: 'thinking',
          label: 'Thinking',
          value: 'high',
          options: [{ id: 'high', label: 'Thinking: high' }],
        },
      ],
    },
  });
  expect(prefixedThinkingHtml).toContain('DeepSeek V4.1 Flash');
  expect(prefixedThinkingHtml).toContain('>高<');
  expect(prefixedThinkingHtml).not.toContain('Thinking: high');

  const agyExtraHtml = renderDirector({
    ...base,
    session: {
      ...base.session,
      connection: { status: 'ready', agentId: 'antigravity', sessionId: 'sess-3' },
      configOptions: [
        {
          kind: 'session_config',
          id: 'model',
          label: 'Model',
          value: 'gemini-4-neon',
          options: [{ id: 'gemini-4-neon', label: 'Gemini Neon' }],
        },
        {
          kind: 'session_config',
          id: 'thought_level',
          label: 'Thinking Level',
          value: 'xhigh',
          options: [{ id: 'xhigh', label: 'Extra' }],
        },
      ],
    },
  });
  expect(agyExtraHtml).toContain('Gemini Neon');
  expect(agyExtraHtml).toContain('>极高<');

  const fallbackHtml = renderDirector({
    ...base,
    preferredAgent: null,
    detectedAgents: [],
    session: { ...base.session, connection: { status: 'disconnected' } },
  });
  expect(fallbackHtml).toContain('<h2 title="AI 导演">AI 导演</h2>');

  const busyHtml = renderDirector({
    ...base,
    session: {
      ...base.session,
      connection: { status: 'ready', agentId: 'codex', sessionId: 'sess-1' },
      prompting: true,
    },
  });
  expect(busyHtml).toContain('aria-label="停止生成"');
});

it('输入栏权限选择器仅暴露自动模式与完全访问两档，旧的逐项确认档位如实显示', () => {
  const base = fixture('base');
  const defaultHtml = renderDirector({ ...base, agentPermissionMode: 'approval_required' });
  expect(defaultHtml).toContain('aria-label="智能体权限：逐项确认"');
  expect(defaultHtml).toContain('>逐项确认</button>');
  expect(defaultHtml).not.toContain('data-elevated="true"');

  const autoHtml = renderDirector({ ...base, agentPermissionMode: 'auto' });
  expect(autoHtml).toContain('aria-label="智能体权限：自动模式"');
  expect(autoHtml).not.toContain('data-elevated="true"');

  const fullHtml = renderDirector({ ...base, agentPermissionMode: 'full_access' });
  expect(fullHtml).toContain('aria-label="智能体权限：完全访问"');
  expect(fullHtml).toContain('新片开工前仍会先请你确认。');
  expect(fullHtml).toContain('data-elevated="true"');
});

it('历史用户气泡只读展示引用名，正文及悬停信息均不含引用标识', () => {
  const snapshot = fixture('base');
  const html = renderDirector({
    ...snapshot,
    session: {
      ...snapshot.session,
      messages: [
        {
          id: 'message',
          role: 'user',
          items: [{ kind: 'text', text: '保留这句' }],
          references: [
            {
              kind: 'transcript',
              assetId: 'private-source',
              segmentIndex: 53,
              label: '“第一句话”',
            },
            { kind: 'clip', clipId: 'private-clip', label: '片头' },
          ],
        },
      ],
    },
  });
  expect(html).toContain('aria-label="用户引用"');
  expect(html).toContain('title="“第一句话”"');
  expect(html).toContain('title="片头"');
  expect(html).not.toMatch(/private-source|private-clip|segmentIndex|移除引用/);
});

it('AI 面板支持外部链接经宿主打开、路径芯片复制、用户消息重发与断线一键重连', () => {
  const base = fixture('base');
  const send = vi.fn<Send>().mockResolvedValue(true);
  const buttons = vi.spyOn(ui, 'Button');
  const snapshot = {
    ...base,
    session: {
      ...base.session,
      connection: { status: 'failed' as const, message: '通道已断开' },
      messages: [
        {
          id: 'u-1',
          role: 'user' as const,
          items: [{ kind: 'text' as const, text: '帮我加一条 NVIDIA A100 数据页' }],
        },
        {
          id: 'a-1',
          role: 'agent' as const,
          items: [
            {
              kind: 'text' as const,
              text: '已参考 [NVIDIA A100 规格](https://www.nvidia.com/a100) 并写入 /tmp/demo/scenes/intro.ts。',
            },
          ],
        },
      ],
    },
  };
  try {
    const html = renderDirector(snapshot, send);
    expect(html).toContain('href="https://www.nvidia.com/a100"');
    expect(html).toContain('title="https://www.nvidia.com/a100"');
    expect(html).toContain('点击复制路径：/tmp/demo/scenes/intro.ts');
    expect(html).toContain('aria-label="填入输入框编辑重发"');
    expect(html).toContain('重试连接');

    const linkEl = vi
      .mocked(jsxDEV)
      .mock.results.map(({ value }) => value)
      .find(
        (item): item is React.ReactElement<React.ComponentProps<'a'>> =>
          React.isValidElement<React.ComponentProps<'a'>>(item) &&
          item.type === 'a' &&
          item.props.href === 'https://www.nvidia.com/a100',
      );
    if (!linkEl?.props.onClick) throw new Error('缺少可点击超链接');
    const preventDefault = vi.fn();
    Reflect.apply(linkEl.props.onClick, undefined, [{ preventDefault }]);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith({
      type: 'open_external_url',
      url: 'https://www.nvidia.com/a100',
    });

    const retryBtn = buttons.mock.calls.find(([props]) => props.children === '重试连接')?.[0];
    if (!retryBtn?.onClick) throw new Error('缺少重试连接按钮');
    Reflect.apply(retryBtn.onClick, undefined, []);
    expect(send).toHaveBeenLastCalledWith({ type: 'reset_session', clearHistory: false });
  } finally {
    buttons.mockRestore();
  }
});

it('AI 设置面板展示内置适配、待准备适配器与缺失 CLI 诊断，点击可触发私有目录准备', () => {
  const base = fixture('base');
  const dispatch = vi.fn<Send>(async () => true);
  const buttons = vi.spyOn(ui, 'Button');
  try {
    const snapshot: WorkbenchSnapshot = {
      ...base,
      preferredAgent: null,
      detectedAgents: [{ id: 'codex', command: 'codex-acp', args: [] }],
      agentAvailability: [
        {
          id: 'codex',
          agent: { id: 'codex', command: 'codex-acp', args: [] },
          cliCommand: 'codex',
          cliInstalled: true,
          status: 'ready',
          adapterSource: 'bundled',
          canPrepareAdapter: false,
          preparing: false,
        },
        {
          id: 'claude',
          agent: { id: 'claude', command: 'claude-agent-acp', args: [] },
          cliCommand: 'claude',
          cliInstalled: true,
          status: 'needs_adapter',
          canPrepareAdapter: true,
          preparing: false,
        },
        {
          id: 'gemini',
          agent: { id: 'gemini', command: 'gemini', args: ['--acp'] },
          cliCommand: 'gemini',
          cliInstalled: false,
          status: 'missing_cli',
          canPrepareAdapter: false,
          preparing: false,
        },
      ],
    };
    const html = renderToStaticMarkup(<AgentSettingsView snapshot={snapshot} send={dispatch} />);
    expect(html).toContain('已就绪 · 内置适配');
    expect(html).toContain('已装 CLI · 待准备适配器');
    expect(html).toContain('未检测到 gemini CLI');
    expect(html).toContain('准备 Claude 适配器');

    const prepareBtn = buttons.mock.calls.find(
      ([props]) => props.children === '准备 Claude 适配器',
    )?.[0];
    if (!prepareBtn?.onClick) throw new Error('缺少准备适配器按钮');
    Reflect.apply(prepareBtn.onClick, undefined, []);
    expect(dispatch).toHaveBeenCalledWith(
      DesktopRequestSchema.parse({ type: 'prepare_agent_adapter', agentId: 'claude' }),
    );
  } finally {
    buttons.mockRestore();
  }
});

it.each([
  ['approval_required', [false, false]],
  ['auto', [true, false]],
  ['auto_accept_edits', [true, false]],
  ['full_access', [false, true]],
] as const)('权限弹层与设置页按实际档位 %s 选中，两处都只提供两档', (mode, checked) => {
  const send = vi.fn<Send>();
  vi.spyOn(popup, 'usePopup').mockReturnValueOnce({
    open: true,
    setOpen: vi.fn(),
    trigger: { current: null },
    panel: { current: null },
  });
  const buttons = vi.spyOn(ui, 'Button');
  const html = renderToStaticMarkup(<AgentPermissionPicker mode={mode} send={send} />);
  const options = buttons.mock.calls.map(([props]) => props).filter((p) => p.role === 'radio');
  expect(options.map((p) => p['aria-checked'])).toEqual(checked);
  const settings = renderToStaticMarkup(
    <AgentSettingsView snapshot={{ ...fixture('base'), agentPermissionMode: mode }} send={send} />,
  );
  const section = settings.split('aria-label="协作方式"')[1]?.split('</section>')[0] ?? '';
  expect(
    Array.from(section.matchAll(/aria-checked="(true|false)"/g), (m) => m[1] === 'true'),
  ).toEqual(checked);
  if (mode !== 'approval_required') return;
  expect(html).toContain('>逐项确认</span>');
  expect(html).toContain('导演的每处修改都要你确认后才生效。</p>');
  expect(section).toContain('逐项确认');
  for (const option of options) {
    if (!option.onClick) throw Error('缺少切换操作');
    Reflect.apply(option.onClick, undefined, []);
  }
  expect(send.mock.calls).toEqual(
    ['auto', 'full_access'].map((value) => [{ type: 'set_agent_permission_mode', mode: value }]),
  );
});
