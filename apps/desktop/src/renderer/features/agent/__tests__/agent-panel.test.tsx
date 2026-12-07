import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixture } from '../../../shared/testing';
import { DesktopRequestSchema, WORK_VISUAL_THEME_PRESETS } from '@linetest/contracts';
import { AgentPanel } from '../AgentPanel';
import { customAgentRequest } from '../AgentChannelSelect';
import { partitionSessionConfigs } from '../AgentModelPicker';
import { describeCommand, ModificationCardView } from '../ModificationCardView';
import { clarificationResponse, permissionResponse, tuneCard } from '../card-responses';
const send = async () => true;
it('智能体通道展示宿主的完整启动配置，同 ID 的自定义命令仍单独标记', () => {
  const base = fixture('base');
  for (const [preferredAgent, value] of [
    [null, 'auto'],
    [{ id: 'pi', command: 'pi-acp', args: [] }, 'pi'],
    [{ id: 'pi', command: '/local/custom', args: [] }, 'current'],
    [{ id: 'codex', command: 'codex-acp', args: ['--test'] }, 'current'],
  ] as const) {
    const html = renderToStaticMarkup(
      <AgentPanel
        snapshot={{ ...base, preferredAgent }}
        send={send}
        clip={undefined}
        selection={undefined}
        clearSelection={() => {}}
        frame={0}
      />,
    );
    expect(html).toContain('aria-label="智能体通道"');
    expect(html).toContain('data-value="' + value + '"');
    expect(html).toContain(
      value === 'auto' ? '自动探测' : value === 'pi' ? 'Pi ACP (pi-acp)' : '（自定义）',
    );
    expect(html).not.toContain('aria-label="选中片段快捷条"');
  }
  const detectedHtml = renderToStaticMarkup(
    <AgentPanel
      snapshot={{
        ...base,
        preferredAgent: null,
        detectedAgents: [{ id: 'gemini', command: 'gemini', args: ['--acp'] }],
      }}
      send={send}
      clip={undefined}
      selection={undefined}
      clearSelection={() => {}}
      frame={0}
    />,
  );
  expect(detectedHtml).toContain('自动探测 · Gemini');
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
it('选中片段时显示候选、代码行范围、元素锁与画布上下文', () => {
  const snapshot = fixture('base');
  if (snapshot.view.status === 'empty') throw Error();
  const html = renderToStaticMarkup(
    <AgentPanel
      snapshot={snapshot}
      send={send}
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
  for (const text of [
    '选中片段快捷条',
    '锁定片段',
    '候选 A',
    '解锁元素',
    'demo.ts',
    'L2–4',
    '移除画布上下文',
  ])
    expect(html).toContain(text);
});
it('调参、权限应答与三类表单回答均为合法请求', () => {
  const items = fixture('base').session.messages.flatMap((m) => m.items);
  const mod = items.find((i) => i.kind === 'modification'),
    perm = items.find((i) => i.kind === 'permission'),
    form = items.find((i) => i.kind === 'clarification');
  if (!mod || !perm || !form) throw new Error('缺少测试卡');
  const answers = new FormData();
  answers.set('speed', 'normal');
  answers.set('note', '正文');
  expect(() => clarificationResponse(form, answers)).toThrow('对象');
  answers.append('targets', 'first');
  const response = clarificationResponse(form, answers);
  expect(response).toMatchObject({
    requestId: 'form',
    answers: { speed: 'normal', note: '正文', targets: ['first'] },
  });
  const requests = [
    ...mod.card.tunableParams.map((p) => tuneCard(mod.card, p.id, p.value)),
    permissionResponse(perm, 'once'),
    permissionResponse(perm, null),
    clarificationResponse(form, null),
    response,
  ];
  for (const req of requests) expect(DesktopRequestSchema.parse(req)).toEqual(req);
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
  const html = renderToStaticMarkup(
    <AgentPanel
      snapshot={{
        ...base,
        session: {
          ...base.session,
          connection: { status: 'ready', agentId: 'codex', sessionId: 'sess-1' },
          configOptions: configs,
        },
      }}
      send={send}
      clip={undefined}
      selection={undefined}
      clearSelection={() => {}}
      frame={0}
    />,
  );
  expect(html).toContain('6.2 Astra');
  expect(html).toContain('Xhigh');
  expect(html).toContain('<h2 title="Codex">Codex</h2>');
  // 额外配置被收敛进浮层底部抽屉，不再平铺占满输入栏底部。
  expect(html).not.toContain('Auto review');
  expect(html).not.toContain('Review Policy');
  expect(html).toContain('aria-label="新对话"');

  const fallbackHtml = renderToStaticMarkup(
    <AgentPanel
      snapshot={{
        ...base,
        preferredAgent: null,
        detectedAgents: [],
        session: {
          ...base.session,
          connection: { status: 'disconnected' },
        },
      }}
      send={send}
      clip={undefined}
      selection={undefined}
      clearSelection={() => {}}
      frame={0}
    />,
  );
  expect(fallbackHtml).toContain('<h2 title="ACP 智能体">ACP 智能体</h2>');

  const busyHtml = renderToStaticMarkup(
    <AgentPanel
      snapshot={{
        ...base,
        session: {
          ...base.session,
          connection: { status: 'ready', agentId: 'codex', sessionId: 'sess-1' },
          prompting: true,
        },
      }}
      send={send}
      clip={undefined}
      selection={undefined}
      clearSelection={() => {}}
      frame={0}
    />,
  );
  expect(busyHtml).toContain('aria-label="停止生成"');
});

it('修改卡聚合分类统计、将命令转译为中文与秒数，并在默认态折叠明细', () => {
  const titles = new Map([
    ['scene-1-hero', '01 · 片头总览'],
    ['scene-2-arch', '02 · 架构流转'],
  ]);
  expect(
    describeCommand(
      {
        type: 'trim_clip',
        clipId: 'scene-1-hero',
        range: { startTick: 0, endTick: 180_000 },
      },
      titles,
    ),
  ).toMatchObject({
    group: '裁切',
    tag: '裁切',
    target: '01 · 片头总览',
    detail: '0.0s–3.0s',
  });
  expect(
    describeCommand(
      {
        type: 'add_transition',
        transition: {
          id: 'tr-1',
          fromClipId: 'scene-1-hero',
          toClipId: 'scene-2-arch',
          kind: 'fade',
          durationTicks: 24_000,
        },
      },
      titles,
    ),
  ).toMatchObject({
    group: '转场',
    tag: '转场',
    target: '交叉叠化（01 · 片头总览 → 02 · 架构流转）',
    detail: '0.4s',
  });

  const html = renderToStaticMarkup(
    <ModificationCardView
      card={{
        cardId: 'card-1',
        summary: '片头缩短至 3 秒并加入交叉叠化转场',
        status: 'pending',
        commands: [
          {
            type: 'trim_clip',
            clipId: 'scene-1-hero',
            range: { startTick: 0, endTick: 180_000 },
          },
          { type: 'move_clip', clipId: 'scene-2-arch', trackId: 'main', startTick: 180_000 },
          {
            type: 'add_transition',
            transition: {
              id: 'tr-1',
              fromClipId: 'scene-1-hero',
              toClipId: 'scene-2-arch',
              kind: 'fade',
              durationTicks: 24_000,
            },
          },
        ],
        stagingScenePaths: [],
        tunableParams: [],
      }}
      previewId="card-1"
      clipTitles={titles}
      send={send}
    />,
  );
  expect(html).toContain('正在试看');
  expect(html).toContain('退出试看');
  expect(html).toContain('裁切');
  expect(html).toContain('移动');
  expect(html).toContain('转场');
  expect(html).toContain('变更明细 · 3 项');
  expect(html).toContain('aria-expanded="false"');
  expect(html).not.toContain('trim_clip');
  expect(html).not.toContain('<fieldset');
});

it('输入栏权限选择器按档位展示对应标签与高亮状态', () => {
  const base = fixture('base');
  const defaultHtml = renderToStaticMarkup(
    <AgentPanel
      snapshot={{ ...base, agentPermissionMode: 'approval_required' }}
      send={send}
      clip={undefined}
      selection={undefined}
      clearSelection={() => {}}
      frame={0}
    />,
  );
  expect(defaultHtml).toContain('aria-label="智能体权限：逐项审批"');
  expect(defaultHtml).not.toContain('data-elevated="true"');

  const fullHtml = renderToStaticMarkup(
    <AgentPanel
      snapshot={{ ...base, agentPermissionMode: 'full_access' }}
      send={send}
      clip={undefined}
      selection={undefined}
      clearSelection={() => {}}
      frame={0}
    />,
  );
  expect(fullHtml).toContain('aria-label="智能体权限：完全访问"');
  expect(fullHtml).toContain('data-elevated="true"');
});

it('修改卡以中文显示成片风格、标注形状和转场方向', () => {
  for (const preset of WORK_VISUAL_THEME_PRESETS) {
    expect(describeCommand({ type: 'set_visual_theme', visualTheme: preset.theme }).target).toBe(
      '成片风格 · ' + preset.label,
    );
  }
  for (const type of ['add_effect', 'update_effect'] as const) {
    for (const [shape, label] of [
      ['highlighter', '荧光笔'],
      ['brace', '花括号'],
      ['stamp', '印章'],
      ['circle', '圈注'],
    ] as const) {
      const effect = {
        kind: 'annotation',
        id: 'effect',
        shape,
        region: { x: 0, y: 0, width: 1, height: 1 },
        range: { startTick: 0, endTick: 60000 },
      } as const;
      expect(describeCommand({ type, clipId: '片头', effect }).target).toBe('片头 · ' + label);
    }
  }
  for (const type of ['add_transition', 'update_transition'] as const) {
    for (const [kind, label] of [
      ['zoom_dissolve', '缩放溶解'],
      ['dip_black', '黑场过渡'],
      ['dip_white', '白场过渡'],
      ['push', '向左推移'],
    ] as const) {
      const transition = {
        kind,
        id: 'seam',
        fromClipId: 'A',
        toClipId: 'B',
        durationTicks: 30000,
        direction: 'left',
      } as const;
      expect(describeCommand({ type, transition }).target).toBe(label + '（A → B）');
    }
  }
});
