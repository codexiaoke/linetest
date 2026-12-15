import { PlanCardView } from '../PlanCardView';
import { buildTurnCardSections } from '../turn-timeline';
import * as React from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { afterEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { captureFixture, fixture } from '../../../shared/testing';
import {
  DesktopRequestSchema,
  WORK_VISUAL_THEME_PRESETS,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import { useDirectorComposer } from '../useDirectorComposer';
import { AgentPanel } from '../AgentPanel';
import { InlineSkillInput } from '../InlineSkillInput';
import { DirectorStart } from '../DirectorActions';
import { AgentSettingsView } from '../AgentSettingsView';
import { customAgentRequest } from '../AgentChannelSelect';
import { partitionSessionConfigs } from '../AgentModelPicker';
import { describeCommand, describeCommands } from '../describe-command';
import { ModificationCardView, SettledModificationsGroup } from '../ModificationCardView';
import { clarificationResponse, permissionResponse, tuneCard, type Card } from '../card-responses';
import {
  DIRECTOR_STYLE_PRESETS,
  displayDirectorPrompt,
  formatDirectorPrompt,
  getDirectorSuggestions,
  PACKAGE_CAPTURE_PROMPT,
} from '../director-presets';
import { acceptPendingCards } from '../ModificationReviewBar';
import type { Send } from '../../../shared/model';
import * as ui from '../../../shared/ui';

vi.mock('react', { spy: true });
vi.mock('react/jsx-dev-runtime', { spy: true });
afterEach(() => {
  vi.mocked(React.useState).mockReset();
  vi.mocked(React.useLayoutEffect).mockReset();
  vi.mocked(jsxDEV).mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const send = async () => true;
it('已接受卡可按卡撤销，冲突卡禁用并提示需先撤销的卡号', () => {
  const card: Card = {
    cardId: '11111111',
    summary: '调整画幅',
    status: 'accepted',
    commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
    stagingScenePaths: [],
    tunableParams: [],
  };
  const sender = vi.fn<Send>().mockResolvedValue(true);
  const render = (c: Card) =>
    renderToStaticMarkup(<ModificationCardView card={c} send={sender} previewId={undefined} />);
  const buttons = vi.spyOn(ui, 'Button');
  expect(render(card)).toMatch(/<button(?![^>]*disabled)[^>]*>撤销这张修改<\/button>/);
  const button = buttons.mock.calls.find(([props]) => props.children === '撤销这张修改')?.[0];
  if (!button?.onClick || button.disabled) throw Error('撤销不可用');
  Reflect.apply(button.onClick, undefined, []);
  expect(sender).toHaveBeenCalledWith({ type: 'review_card', action: 'undo', cardId: card.cardId });
  const undoBlockedReason = '后面的修改改过同样的内容，先撤销 #22222222';
  vi.mocked(React.useState).mockImplementationOnce(() => [true, vi.fn()]);
  const html = renderToStaticMarkup(
    <SettledModificationsGroup cards={[{ ...card, undoBlockedReason }]} send={sender} />,
  );
  expect(html).toContain(undoBlockedReason);
  expect(html).toMatch(/<button[^>]*disabled[^>]*>撤销这张修改<\/button>/);
  expect(render({ ...card, status: 'undone' })).not.toContain('撤销这张修改');
  expect(
    render({
      ...card,
      status: 'pending',
      commandContext: [{ commandIndex: 0, audioWarning: '需重新配音' }],
    }),
  ).toContain('需重新配音');
});
it('撤销卡显示导演理由，接受后不再提供撤销入口，回退显示已恢复，自动撤回说明原因', () => {
  const card: Card = {
    cardId: '22222222',
    undoOfCardId: '11111111',
    undoReason: '需要保留原句',
    summary: '撤销 #11111111：调整字幕',
    status: 'pending',
    commands: [],
    stagingScenePaths: [],
    tunableParams: [],
  };
  const render = (props: Partial<Card>) =>
    renderToStaticMarkup(
      <ModificationCardView card={{ ...card, ...props }} send={send} previewId={undefined} />,
    );
  expect(render({})).toContain('需要保留原句');
  const accepted = render({ status: 'accepted' });
  expect(accepted).toContain('需要保留原句');
  expect(accepted).not.toContain('撤销这张修改');
  const restored = render({ status: 'undone' });
  expect(restored).toContain('撤销 #11111111 已恢复');
  expect(restored).not.toContain('已撤销');
  expect(render({ status: 'withdrawn', withdrawnReason: '原修改已被撤销' })).toContain(
    '原修改已被撤销',
  );
});

it.each(['pending', 'accepted'] as const)('改字卡 %s 同时显示丢失配音和挂靠风险', (status) => {
  const card: Card = {
    cardId: '11111111',
    status,
    summary: '修正台词',
    commands: [{ type: 'edit_take', clipId: 'line', takeId: 'a', text: '甲' }],
    commandContext: [
      {
        commandIndex: 0,
        baseText: '甲乙',
        audioWarning: '需重新配音',
        anchorWarning: '有 1 个元素挂在被删的词上，接受后会失去挂靠（「气泡」）',
      },
    ],
    stagingScenePaths: [],
    tunableParams: [],
  };
  const html = renderToStaticMarkup(
    <ModificationCardView card={card} send={send} previewId={undefined} />,
  );
  expect(html).toContain('需重新配音');
  expect(html).toContain('接受后会失去挂靠（「气泡」）');
});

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
it('画布选区保留可关闭标签', () => {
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
  expect(html).toContain('画布选区 · F10 · 16:9');
  expect(html).toContain('移除画布上下文');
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
  expect(html).toContain('极高');
  expect(html).toContain('<h2 title="AI 导演 · Codex">AI 导演</h2>');
  // 额外配置被收敛进浮层底部抽屉，不再平铺占满输入栏底部。
  expect(html).not.toContain('Auto review');
  expect(html).not.toContain('Review Policy');
  expect(html).toContain('aria-label="新对话"');

  const prefixedThinkingHtml = renderToStaticMarkup(
    <AgentPanel
      snapshot={{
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
      }}
      send={send}
      clip={undefined}
      selection={undefined}
      clearSelection={() => {}}
      frame={0}
    />,
  );
  expect(prefixedThinkingHtml).toContain('DeepSeek V4.1 Flash');
  expect(prefixedThinkingHtml).toContain('>高<');
  expect(prefixedThinkingHtml).not.toContain('Thinking: high');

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
  expect(fallbackHtml).toContain('<h2 title="AI 导演">AI 导演</h2>');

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

function reviewView(titles: [string, string][]) {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error();
  const track = view.work.tracks[0];
  const clip = track?.clips[0];
  if (!track || !clip) throw Error();
  return {
    ...view,
    work: {
      ...view.work,
      tracks: [{ ...track, clips: titles.map(([id, title]) => ({ ...clip, id, title })) }],
    },
  };
}

it('修改卡聚合分类统计、将命令转译为中文与分秒，并在默认态折叠明细', () => {
  const view = reviewView([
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
      view,
    ),
  ).toMatchObject({
    group: '裁切',
    text: '把「01 · 片头总览」调整为 0:00–0:03',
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
      view,
    ),
  ).toMatchObject({
    group: '转场',
    text: '在「01 · 片头总览」和「02 · 架构流转」之间加交叉叠化转场',
    detail: '持续 0.4 秒',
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
      view={view}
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

it('输入栏权限选择器仅暴露自动模式与完全访问两档，历史档位归口到自动模式', () => {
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
  expect(defaultHtml).toContain('aria-label="智能体权限：自动模式"');
  expect(defaultHtml).not.toContain('data-elevated="true"');

  const autoHtml = renderToStaticMarkup(
    <AgentPanel
      snapshot={{ ...base, agentPermissionMode: 'auto' }}
      send={send}
      clip={undefined}
      selection={undefined}
      clearSelection={() => {}}
      frame={0}
    />,
  );
  expect(autoHtml).toContain('aria-label="智能体权限：自动模式"');
  expect(autoHtml).not.toContain('data-elevated="true"');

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
    expect(describeCommand({ type: 'set_visual_theme', visualTheme: preset.theme }).text).toBe(
      '把成片风格改为' + preset.label,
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
      const description = describeCommand({ type, clipId: 'intro', effect }, fixture('base').view);
      expect(description.text).toContain(label);
      expect(description.text).toContain('「说明卡」');
    }
  }
  for (const type of ['add_transition', 'update_transition'] as const) {
    for (const [kind, label] of [
      ['zoom_dissolve', '缩放溶解'],
      ['dip_black', '黑场过渡'],
      ['dip_white', '白场过渡'],
      ['light_leak', '胶片漏光'],
      ['whip_pan', '向左甩镜'],
      ['blur_dissolve', '虚化溶解'],
      ['film_flash', '快门闪光'],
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
      const view = reviewView([
        ['A', '开场'],
        ['B', '片尾'],
      ]);
      const description = describeCommand({ type, transition }, view);
      expect(description.text).toContain(label + '转场');
      expect(description.text).toContain('「开场」和「片尾」');
    }
  }
});

function renderDirector(snapshot: WorkbenchSnapshot, sender: Send = send) {
  return renderToStaticMarkup(
    <AgentPanel
      snapshot={snapshot}
      send={sender}
      clip={undefined}
      selection={undefined}
      clearSelection={() => {}}
      frame={0}
    />,
  );
}

function emptyDirector() {
  const base = fixture('base');
  if (base.view.status !== 'base') throw new Error('缺少作品');
  const work = {
    ...base.view.work,
    tracks: base.view.work.tracks.map((t) => ({ ...t, clips: [] })),
  };
  return { ...base, view: { ...base.view, work }, session: { ...base.session, messages: [] } };
}

it('空作品首次聚焦，六种题材只填词并聚焦，不发送', () => {
  const snapshot = emptyDirector();
  const setDraft = vi.fn();
  const sender = vi.fn<Send>();
  vi.mocked(React.useState).mockImplementationOnce(() => ['', setDraft]);
  const buttons = vi.spyOn(ui, 'Button');
  const html = renderDirector(snapshot, sender);
  expect(html).toContain('会说话，就会做视频');
  expect(html.replace(/<[^>]+>/g, '')).toContain(
    '说说你想做什么，或直接把视频、照片拖进下方输入框。',
  );
  expect(html).toMatch(/旅行 Vlog.*口播精剪.*软件演示.*知识讲解.*更多/);
  expect(html).not.toMatch(/产品介绍|竖屏短视频|逐卡审阅|成片风格/);
  expect(html).not.toContain('风格：');
  expect(html).toContain('aria-label="智能体通道"');
  expect(html).toContain('按住说话');
  for (const { label } of DIRECTOR_STYLE_PRESETS) expect(html).not.toContain(label);
  expect(html).not.toContain('下一步建议');
  const inputEl = vi
    .mocked(jsxDEV)
    .mock.results.map(({ value }) => value)
    .find(
      (item): item is React.ReactElement<React.ComponentProps<typeof InlineSkillInput>> =>
        React.isValidElement(item) && item.type === InlineSkillInput,
    );
  const input = inputEl?.props;
  expect(input?.autoFocus).toBe(true);
  const focus = vi.fn();
  if (!input?.ref || typeof input.ref === 'function') throw Error('缺少输入框');
  Object.assign(input.ref, { current: { focus } });
  const start = vi
    .mocked(jsxDEV)
    .mock.results.map(({ value }) => value)
    .find(
      (item): item is React.ReactElement<React.ComponentProps<typeof DirectorStart>> =>
        React.isValidElement(item) && item.type === DirectorStart,
    );
  if (!start) throw Error('缺少起手面板');
  const setExpanded = vi.fn();
  vi.mocked(React.useState).mockImplementationOnce(() => [false, setExpanded]);
  buttons.mockClear();
  renderToStaticMarkup(start);
  const more = buttons.mock.calls.find(
    ([{ children }]) => Array.isArray(children) && children.includes('更多'),
  )?.[0];
  if (!more?.onClick) throw Error('缺少更多题材');
  Reflect.apply(more.onClick, undefined, []);
  expect(setExpanded).toHaveBeenCalledWith(true);
  vi.mocked(React.useState).mockImplementationOnce(() => [true, setExpanded]);
  buttons.mockClear();
  const expanded = renderToStaticMarkup(start);
  expect(expanded).toMatch(/知识讲解.*产品介绍.*竖屏短视频/);
  expect(expanded).not.toContain('更多');
  for (const [label, prompt] of [
    ['旅行 Vlog', '我想把旅行拍的素材剪成一条 Vlog。'],
    ['口播精剪', '我录了一段口播，帮我剪干净。'],
    ['产品介绍', '我想做一条产品介绍视频。'],
    ['知识讲解', '我想做一条知识讲解视频，主题是：'],
    ['软件演示', '我想演示一个软件怎么用，可以给你截图或录屏。'],
    ['竖屏短视频', '我想做一条竖屏短视频，发到抖音和小红书。'],
  ]) {
    const action = buttons.mock.calls.find(([props]) => props.children === label)?.[0];
    if (!action?.onClick || action.disabled) throw Error('题材不可用');
    Reflect.apply(action.onClick, undefined, []);
    expect(setDraft).toHaveBeenLastCalledWith(prompt);
  }
  expect(focus).toHaveBeenCalledTimes(6);
  expect(sender).not.toHaveBeenCalled();
});

it.each(['agent', 'user'] as const)('空作品有 %s 消息后移除起手引导', (role) => {
  const base = emptyDirector();
  const session = {
    ...base.session,
    messages: [{ id: 'sent', role, items: [{ kind: 'text' as const, text: '已导入录屏' }] }],
  };
  const { asset } = captureFixture();
  for (const assets of [[], [asset]]) {
    const html = renderDirector({
      ...base,
      session,
      view: { ...base.view, work: { ...base.view.work, assets } },
    });
    expect(html).toContain('已导入录屏');
    expect(html).not.toMatch(/会说话，就会做视频|素材已经在素材库里了|口播精剪/);
  }
});

it('对话前导入素材，等待分析完成后显示对应入口', () => {
  const snapshot = emptyDirector();
  const { asset } = captureFixture();
  const imported = {
    ...snapshot,
    agentPermissionMode: 'auto' as const,
    view: { ...snapshot.view, work: { ...snapshot.view.work, assets: [asset] } },
  };
  const html = renderDirector({
    ...imported,
    assetAnalysis: { [asset.id]: { status: 'queued', progress: 0, shotCount: 0, segmentCount: 0 } },
  });
  expect(html).toContain('素材已经在素材库里了，想怎么剪？');
  expect(html).toContain('素材正在分析，好了之后导演能更准确地理解内容。');
  expect(html).not.toContain(PACKAGE_CAPTURE_PROMPT);
  const ready = renderDirector(imported);
  expect(ready).toContain('aria-label="智能体通道"');
  expect(ready).not.toMatch(/自动成片|说说你想做什么/);
  expect(ready).toMatch(/<ul[^>]*><li><button[^>]*>帮我把刚导入的录屏/);
  expect(ready).toContain(PACKAGE_CAPTURE_PROMPT);
  expect(ready).not.toContain('下一步建议');
});

it('非空作品和回合结束后不再常驻展示下一步建议栏', () => {
  const base = fixture('base');
  if (base.view.status !== 'base') throw new Error('缺少作品');
  const { work } = base.view;
  const example = work.tracks[0]?.clips[0];
  if (!example) throw new Error('缺少片段');
  const voiceTake = {
    id: 'tts',
    label: '旁白',
    payload: { kind: 'narration', text: '解释缓存', words: [] },
  } as const;
  const voice = {
    ...example,
    id: 'voice-clip',
    activeTakeId: voiceTake.id,
    takes: [
      { ...voiceTake, payload: { ...voiceTake.payload, words: [] } },
      {
        ...voiceTake,
        id: 'recorded',
        payload: { ...voiceTake.payload, words: [], assetId: 'voice-file' },
      },
    ],
  };
  const tracks = work.tracks.map((t) => (t.kind === 'voice' ? { ...t, clips: [voice] } : t));
  const snapshot = {
    ...base,
    view: { ...base.view, work: { ...work, tracks } },
    session: {
      ...base.session,
      messages: [
        { id: 'done', role: 'agent' as const, items: [{ kind: 'text' as const, text: '已完成' }] },
      ],
    },
  };
  const html = renderDirector(snapshot);
  expect(html).not.toContain('视频导演');
  expect(html).not.toContain('下一步建议');
  expect(html).not.toContain('风格：');
  expect(getDirectorSuggestions({ ...work, tracks }).map((s) => s.prompt)).toEqual([
    '帮我把还没配音的旁白全部配好语音，让画面节奏跟着声音自动对齐，已配好的和定稿的部分保持不变。',
    '配一段合适的底乐，人声出来时自动压低。',
    '从头到尾检查一遍画面和声音，有问题直接改。',
  ]);
});

it.each(['', '已有草稿'])('图库建议展开侧栏并聚焦，按行填入「%s」，只消费一次', (draft) => {
  const reveal = vi.fn();
  const capture = vi.fn<(value: ReturnType<typeof useDirectorComposer>) => void>();
  function Probe() {
    capture(useDirectorComposer(reveal));
    return null;
  }
  renderToStaticMarkup(<Probe />);
  const composer = capture.mock.calls[0]?.[0];
  if (!composer) throw Error('缺少草稿');
  composer.api.suggest('用「数据图表」');
  expect(reveal).toHaveBeenCalledOnce();
  const setDraft = vi.fn<React.Dispatch<unknown>>();
  vi.mocked(React.useState).mockImplementationOnce(() => [draft, setDraft]);
  const sender = vi.fn<Send>();
  const effects: React.EffectCallback[] = [];
  vi.mocked(React.useLayoutEffect).mockImplementationOnce((effect) => {
    effects.push(effect);
  });
  renderToStaticMarkup(
    <AgentPanel
      composer={{ ...composer, focusRequest: 1 }}
      snapshot={emptyDirector()}
      send={sender}
      selection={undefined}
      clearSelection={vi.fn()}
      frame={0}
    />,
  );
  const ref = vi
    .mocked(jsxDEV)
    .mock.results.map(({ value }) => value)
    .find(
      (item): item is React.ReactElement<React.ComponentProps<typeof InlineSkillInput>> =>
        React.isValidElement(item) && item.type === InlineSkillInput,
    )?.props.ref;
  if (!ref || typeof ref === 'function') throw Error('缺少输入框');
  const focus = vi.fn();
  Object.assign(ref, { current: { focus } });
  for (const effect of effects) {
    effect();
    effect();
  }
  expect(setDraft).toHaveBeenCalledOnce();
  const update = setDraft.mock.calls[0]?.[0];
  if (typeof update !== 'function') throw Error('缺少草稿更新');
  expect(update(draft)).toBe(draft ? '已有草稿\n用「数据图表」' : '用「数据图表」');
  expect(focus).toHaveBeenCalledOnce();
  expect(composer.takeSuggestions()).toBe('');
  expect(sender).not.toHaveBeenCalled();
});

it('结构化风格只附在发送文本前，会话中显示风格名与原文，输入框仍是空草稿', () => {
  const base = fixture('base');
  const draft = '讲清楚队列如何削峰';
  const style = DIRECTOR_STYLE_PRESETS[0];
  const prompt = formatDirectorPrompt(draft, style);
  const [prefix, request] = prompt.split('\n\n');
  expect(JSON.parse(prefix?.replace('[成片风格] ', '') ?? '{}')).toEqual(style);
  expect(request).toBe(draft);
  expect(formatDirectorPrompt(draft)).toBe(draft);
  expect(formatDirectorPrompt('  ', style)).toBe('');
  expect(
    displayDirectorPrompt(
      '[成片风格] {"label":"工程蓝图拆解","visualThemePreset":"blueprint","bgmPreset":"tech_pulse","direction":"用代码与架构原语拆解讲解步骤"}\n\n旧消息',
    ),
  ).toBe('风格：工程蓝图拆解\n\n旧消息');

  const html = renderDirector({
    ...base,
    session: {
      ...base.session,
      messages: [{ id: 'user', role: 'user', items: [{ kind: 'text', text: prompt }] }],
    },
  });
  expect(html).toContain('风格：清新旅行 Vlog');
  expect(html).toContain(draft);
  expect(html).not.toContain('coastal_breeze');
  expect(html).toMatch(/role="textbox"[^>]*aria-label="智能体指令"[^>]*><\/div>/);
});

it('录屏包装快捷动作保留草稿和选区，同次绘制只发一次', async () => {
  const base = emptyDirector();
  const { asset } = captureFixture();
  const snapshot = {
    ...base,
    view: { ...base.view, work: { ...base.view.work, assets: [asset] } },
  };
  const draft = '这段草稿还在编辑';
  const selection = {
    frameIndex: 0,
    aspectRatio: '16:9',
    image: { mimeType: 'image/png', data: 'aQ==' },
  } as const;
  const setDraft = vi.fn();
  const setSending = vi.fn();
  const clearSelection = vi.fn();
  const review = vi.fn<Send>().mockResolvedValue(true);
  vi.mocked(React.useState)
    .mockImplementationOnce(() => [draft, setDraft])
    .mockImplementationOnce(() => [false, setSending])
    .mockImplementationOnce(() => [false, vi.fn()]);
  const buttons = vi.spyOn(ui, 'Button');
  const html = renderToStaticMarkup(
    <AgentPanel
      snapshot={snapshot}
      send={review}
      clip={undefined}
      selection={selection}
      clearSelection={clearSelection}
      frame={0}
    />,
  );
  expect(html).toContain(draft);
  expect(html).not.toContain('风格：');
  expect(html).toContain('画布选区截图');
  const action = buttons.mock.calls.find(
    ([{ children }]) =>
      children === PACKAGE_CAPTURE_PROMPT ||
      (Array.isArray(children) && children.includes(PACKAGE_CAPTURE_PROMPT)),
  )?.[0];
  const form = vi
    .mocked(jsxDEV)
    .mock.results.map(({ value }) => value)
    .find(
      (item): item is React.ReactElement<React.ComponentProps<'form'>> =>
        React.isValidElement(item) && item.type === 'form',
    );
  if (!action?.onClick || action.disabled || !form?.props.onSubmit)
    throw new Error('缺少可用的发送入口');

  Reflect.apply(action.onClick, undefined, []);
  Reflect.apply(action.onClick, undefined, []);
  expect(review.mock.calls).toEqual([
    [
      {
        type: 'send_prompt',
        text: PACKAGE_CAPTURE_PROMPT,
        references: [{ kind: 'asset', assetId: asset.id }],
      },
    ],
  ]);
  await vi.waitFor(() => expect(setSending).toHaveBeenLastCalledWith(false));
  expect(setDraft).not.toHaveBeenCalled();
  expect(clearSelection).not.toHaveBeenCalled();

  Reflect.apply(form.props.onSubmit, undefined, [{ preventDefault: vi.fn() }]);
  expect(review).toHaveBeenLastCalledWith({
    type: 'send_prompt',
    text: draft,
    selection,
  });
  await vi.waitFor(() => expect(clearSelection).toHaveBeenCalledOnce());
  expect(setDraft).toHaveBeenCalledWith('');
});

it('聚合仅统计待审卡，按会话顺序接受并在宿主拒绝时停下', async () => {
  const base = fixture('base');
  const item = base.session.messages.flatMap((m) => m.items).find((i) => i.kind === 'modification');
  if (!item) throw new Error('缺少修改卡');
  const second = {
    ...item.card,
    cardId: 'second',
    summary: '添加底乐',
    reviewVersion: 'f'.repeat(64),
  };
  const third = { ...item.card, cardId: 'third', summary: '竖屏构图' };
  const html = renderDirector({
    ...base,
    session: {
      ...base.session,
      messages: [
        ...base.session.messages,
        {
          id: 'extra-cards',
          role: 'agent',
          items: [
            { kind: 'modification', card: second },
            { kind: 'modification', card: { ...third, status: 'blocked_by_lock' } },
          ],
        },
      ],
    },
  });
  expect(html).toContain('有 2 张待审修改卡');
  expect(html).toContain('全部接受（2）');
  expect(html).toContain('试看');
  expect(html).toContain('拒绝');
  const one = renderDirector(base);
  expect(one).not.toContain('全部接受');
  expect(one).toContain('接受这张修改');
  expect(one.indexOf('接受这张修改')).toBeGreaterThan(one.lastIndexOf('</section>'));
  expect(one.indexOf('接受这张修改')).toBeLessThan(one.indexOf('aria-label="智能体指令"'));

  const review = vi.fn<Send>().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const pending = [item.card, second, third];
  const signal = new AbortController().signal;
  const readStatus = async () => 'pending' as const;
  expect(await acceptPendingCards(pending, review, signal, readStatus)).toBe(second);
  expect(review.mock.calls).toEqual([
    [{ type: 'review_card', cardId: item.card.cardId, action: 'accept' }],
    [
      {
        type: 'review_card',
        cardId: second.cardId,
        action: 'accept',
        acceptedBefore: [item.card.cardId],
        reviewVersion: second.reviewVersion,
      },
    ],
  ]);

  review.mockReset().mockRejectedValueOnce(new Error('定稿锁阻挡了修改'));
  expect(await acceptPendingCards(pending, review, signal, readStatus)).toBe(item.card);
  expect(review).toHaveBeenCalledTimes(1);

  const controller = new AbortController();
  review.mockReset().mockImplementation(async () => {
    controller.abort();
    return true;
  });
  expect(await acceptPendingCards(pending, review, controller.signal, readStatus)).toBeUndefined();
  expect(review).toHaveBeenCalledTimes(1);

  review.mockReset().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const latestStatus = vi
    .fn()
    .mockResolvedValueOnce('accepted')
    .mockResolvedValueOnce('pending')
    .mockResolvedValueOnce('accepted')
    .mockResolvedValueOnce('pending');
  expect(await acceptPendingCards(pending, review, signal, latestStatus)).toBeUndefined();
  expect(review.mock.calls).toEqual([
    [
      {
        type: 'review_card',
        cardId: second.cardId,
        action: 'accept',
        reviewVersion: second.reviewVersion,
      },
    ],
    [{ type: 'review_card', cardId: third.cardId, action: 'accept' }],
  ]);
});

it('点击全部接受时禁用待审单卡操作，后续卡受定稿阻挡便停止', async () => {
  const base = fixture('base');
  const item = base.session.messages
    .flatMap(({ items }) => items)
    .find((entry) => entry.kind === 'modification');
  if (!item) throw new Error('缺少修改卡');
  const second = { ...item.card, cardId: 'second', summary: '添加底乐' };
  const third = { ...item.card, cardId: 'third', summary: '竖屏构图' };
  function withCards(cards: Card[]): WorkbenchSnapshot {
    return {
      ...base,
      session: {
        ...base.session,
        messages: [
          {
            id: 'cards',
            role: 'agent',
            items: cards.map((card) => ({ kind: 'modification', card })),
          },
        ],
      },
    };
  }
  const snapshot = withCards([item.card, second, third]);
  const getSnapshot = vi
    .fn()
    .mockResolvedValueOnce(snapshot)
    .mockResolvedValueOnce(
      withCards([
        { ...item.card, status: 'accepted' },
        { ...second, status: 'blocked_by_lock' },
        third,
      ]),
    );
  vi.stubGlobal('window', { linetest: { getSnapshot } });
  let finishFirst: (result: boolean) => void = () => {
    throw new Error('首张卡尚未开始审阅');
  };
  const send = vi.fn<Send>().mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishFirst = resolve;
      }),
  );
  let accepting = false;
  const buttons = vi.spyOn(ui, 'Button');
  function draw() {
    vi.mocked(React.useState)
      .mockImplementationOnce(() => ['', vi.fn()])
      .mockImplementationOnce(() => [false, vi.fn()])
      .mockImplementationOnce(() => [
        accepting,
        (value: unknown) => {
          accepting = value === true;
        },
      ]);
    buttons.mockClear();
    return renderToStaticMarkup(
      <AgentPanel
        snapshot={snapshot}
        send={send}
        clip={undefined}
        selection={undefined}
        clearSelection={vi.fn()}
        frame={0}
      />,
    );
  }
  function cardButtons() {
    return buttons.mock.calls
      .map(([props]) => props)
      .filter(({ children }) => children === '接受' || children === '拒绝');
  }
  draw();
  expect(cardButtons()).toHaveLength(6);
  expect(cardButtons().every(({ disabled }) => !disabled)).toBe(true);
  const batch = buttons.mock.calls.find(([{ children }]) => children === '全部接受（3）')?.[0];
  if (!batch?.onClick || batch.disabled) throw new Error('缺少可用的批量接受按钮');
  Reflect.apply(batch.onClick, undefined, []);
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(draw()).toContain('正在逐张接受');
  expect(cardButtons().every(({ disabled }) => disabled)).toBe(true);

  finishFirst(true);
  await vi.waitFor(() => expect(accepting).toBe(false));
  expect(getSnapshot).toHaveBeenCalledTimes(2);
  expect(send.mock.calls).toEqual([
    [{ type: 'review_card', cardId: item.card.cardId, action: 'accept' }],
  ]);
  draw();
  expect(cardButtons().every(({ disabled }) => !disabled)).toBe(true);
});

it('已自动生效或已处理的修改卡聚合成一行折叠摘要，仅保留待审阅与定稿锁拦截卡片', () => {
  const base = fixture('base');
  const sample = base.session.messages
    .flatMap((m) => m.items)
    .find((it) => it.kind === 'modification');
  if (!sample) throw new Error('缺少示例修改卡');
  const acceptedA = {
    ...sample.card,
    cardId: 'acc-1',
    summary: '片头小标题放大',
    status: 'accepted' as const,
    stagingScenePaths: ['scenes/.staging/orbit-title.ts'],
  };
  const acceptedB = {
    ...sample.card,
    cardId: 'acc-2',
    summary: '放大读取标签与词元字格',
    status: 'accepted' as const,
    stagingScenePaths: ['scenes/.staging/weight-stream.ts'],
  };
  const pendingCard = {
    ...sample.card,
    cardId: 'pend-1',
    summary: '需要确认的片尾转场',
    status: 'pending' as const,
    stagingScenePaths: ['scenes/.staging/outro.ts'],
  };
  const snapshot = {
    ...base,
    session: {
      ...base.session,
      messages: [
        {
          id: 'turn-1',
          role: 'agent' as const,
          items: [
            { kind: 'text' as const, text: '已完成自动排版优化。' },
            { kind: 'modification' as const, card: acceptedA },
            { kind: 'modification' as const, card: acceptedB },
            { kind: 'modification' as const, card: pendingCard },
          ],
        },
      ],
    },
  };
  const html = renderToStaticMarkup(
    <AgentPanel
      snapshot={snapshot}
      send={send}
      clip={undefined}
      selection={undefined}
      clearSelection={vi.fn()}
      frame={0}
    />,
  );
  // 已接受的 2 张卡聚合成一行默认折叠摘要，不占大卡片也不外露 .staging 路径。
  expect(html).toContain('已应用 2 项修改');
  expect(html).not.toContain('scenes/.staging/orbit-title.ts');
  expect(html).not.toContain('scenes/.staging/weight-stream.ts');
  // 待审阅卡仍然保留交互入口，但默认不外露 .staging 路径。
  expect(html).toContain('需要确认的片尾转场');
  expect(html).toContain('待审阅');
  expect(html).not.toContain('scenes/.staging/outro.ts');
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
    const html = renderToStaticMarkup(
      <AgentPanel
        snapshot={snapshot}
        send={send}
        clip={undefined}
        selection={undefined}
        clearSelection={vi.fn()}
        frame={0}
      />,
    );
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

it('修改卡显示 #8位短ID；被取代和已撤回卡折叠成灰色单行且无审批按钮，不计入全部接受', () => {
  const base = fixture('base');
  const sample = base.session.messages
    .flatMap((m) => m.items)
    .find((it) => it.kind === 'modification');
  if (!sample) throw new Error('缺少示例修改卡');

  const supersededCard: Card = {
    ...sample.card,
    cardId: '84152d98-aaaa-4000-8000-000000000001',
    summary: '旧版标题排版',
    status: 'superseded',
    supersededByCardId: 'b84caf67-bbbb-4000-8000-000000000002',
  };
  const withdrawnCard: Card = {
    ...sample.card,
    cardId: 'deadbeef-cccc-4000-8000-000000000003',
    summary: '作废的过场动画',
    status: 'withdrawn',
    withdrawnReason: '与旁白节拍冲突',
  };
  const activeA: Card = {
    ...sample.card,
    cardId: 'b84caf67-bbbb-4000-8000-000000000002',
    summary: '修正版标题排版',
    status: 'pending',
    supersedesCardId: supersededCard.cardId,
  };
  const activeB: Card = {
    ...sample.card,
    cardId: '11223344-dddd-4000-8000-000000000004',
    summary: '补充底乐与闪避',
    status: 'pending',
  };

  // 仅剩 1 张待审卡 + 2 张失效卡时，不显示「全部接受」。
  const singlePendingHtml = renderDirector({
    ...base,
    session: {
      ...base.session,
      messages: [
        {
          id: 'turn-single',
          role: 'agent',
          items: [
            { kind: 'modification', card: supersededCard },
            { kind: 'modification', card: withdrawnCard },
            { kind: 'modification', card: activeA },
          ],
        },
      ],
    },
  });
  expect(singlePendingHtml).toContain('#84152d98');
  expect(singlePendingHtml).toContain('已被 #b84caf67 取代');
  expect(singlePendingHtml).toContain('#deadbeef');
  expect(singlePendingHtml).toContain('已撤回：与旁白节拍冲突');
  expect(singlePendingHtml).toContain('#b84caf67');
  expect(singlePendingHtml).toContain('修正版标题排版');
  expect(singlePendingHtml).not.toContain('全部接受');
  expect(singlePendingHtml).toContain('接受这张修改');
  expect(singlePendingHtml).toContain('data-status="superseded"');
  expect(singlePendingHtml).toContain('data-status="withdrawn"');

  // 被取代与已撤回卡单独渲染时默认折叠、无接受/拒绝/试看按钮，展开后可见原提案明细。
  const supersededHtml = renderToStaticMarkup(
    <ModificationCardView card={supersededCard} previewId={undefined} send={send} />,
  );
  expect(supersededHtml).toContain('#84152d98');
  expect(supersededHtml).toContain('已被 #b84caf67 取代');
  expect(supersededHtml).toContain('aria-expanded="false"');
  expect(supersededHtml).not.toContain('>接受<');
  expect(supersededHtml).not.toContain('>拒绝<');
  expect(supersededHtml).not.toContain('>试看<');

  const withdrawnHtml = renderToStaticMarkup(
    <ModificationCardView card={withdrawnCard} previewId={undefined} send={send} />,
  );
  expect(withdrawnHtml).toContain('#deadbeef');
  expect(withdrawnHtml).toContain('已撤回：与旁白节拍冲突');
  expect(withdrawnHtml).toContain('aria-expanded="false"');
  expect(withdrawnHtml).not.toContain('>接受<');
  expect(withdrawnHtml).not.toContain('>拒绝<');

  // 展开态下可查看原提案摘要与命令明细。
  vi.mocked(React.useState)
    .mockImplementationOnce(() => [false, vi.fn()])
    .mockImplementationOnce(() => [true, vi.fn()]);
  const expandedSupersededHtml = renderToStaticMarkup(
    <ModificationCardView card={supersededCard} previewId={undefined} send={send} />,
  );
  expect(expandedSupersededHtml).toContain('aria-expanded="true"');
  expect(expandedSupersededHtml).toContain('原提案：旧版标题排版');

  // 2 张待审卡 + 2 张失效卡时，「全部接受」只计真正待审的 2 张。
  const twoPendingHtml = renderDirector({
    ...base,
    session: {
      ...base.session,
      messages: [
        {
          id: 'turn-multi',
          role: 'agent',
          items: [
            { kind: 'modification', card: supersededCard },
            { kind: 'modification', card: withdrawnCard },
            { kind: 'modification', card: activeA },
            { kind: 'modification', card: activeB },
          ],
        },
      ],
    },
  });
  expect(twoPendingHtml).toContain('有 2 张待审修改卡');
  expect(twoPendingHtml).toContain('全部接受（2）');
  expect(twoPendingHtml).toContain('#11223344');
});

it('模板原位替换显示完整片名与新版本，绝不暴露内部编号、路径与技术详情', () => {
  const longTitle = '第一幕·逐词访存瓶颈与四格全过并行验收对比长标题';
  const view = reviewView([
    ['scene-formula', longTitle],
    ['scene-next', '第二幕·正残差归一化重采样长标题'],
  ]);
  const card = {
    cardId: 'aa11bb22-0000-4000-8000-000000000001',
    summary: '原位替换为公式推演模板',
    status: 'pending' as const,
    commands: [
      {
        type: 'add_take' as const,
        clipId: 'scene-formula',
        take: {
          id: 'template-principle_formula_stage-12345678',
          label: '四格全过与逐词访存',
          payload: {
            kind: 'custom_scene' as const,
            path: 'scenes/.staging/principle_formula_stage-00000000-0000-4000-8000-000000000001.ts',
            runtime: 'canvas2d' as const,
            props: {},
          },
        },
      },
      {
        type: 'switch_take' as const,
        clipId: 'scene-formula',
        takeId: 'template-principle_formula_stage-12345678',
      },
      {
        type: 'switch_take' as const,
        clipId: 'scene-next',
        takeId: 'take-custom-very-long-identifier-99887766',
      },
      {
        type: 'set_media_playback' as const,
        clipId: 'scene-formula',
        takeId: 'take-main',
        playback: { mode: 'play' as const, speed: 2, reverse: true, loop: true },
      },
    ],
    stagingScenePaths: [
      'scenes/.staging/principle_formula_stage-00000000-0000-4000-8000-000000000001.ts',
    ],
    tunableParams: [],
  };

  expect(describeCommands(card.commands, view)).toMatchObject([
    {
      group: '换新版本',
      text: `给「${longTitle}」做了一个新版本并换上`,
      detail: '0:00–0:04 · 四格全过与逐词访存',
    },
    { group: '切换版本', text: '把「第二幕·正残差归一化重采样长标题」换成指定版本' },
    { group: '播放', text: `把「${longTitle}」改为 2 倍速、倒放、循环` },
  ]);

  const draw = () =>
    renderToStaticMarkup(
      <ModificationCardView card={card} previewId={undefined} view={view} send={send} />,
    );
  vi.mocked(React.useState).mockImplementationOnce(() => [true, vi.fn()]);
  const html = draw();
  expect(html).toContain('变更明细 · 3 项');
  expect(html).toContain('换新版本×1');
  expect(html).toContain(longTitle);
  expect(html).toContain('做了一个新版本并换上');
  expect(html).toContain('四格全过与逐词访存');
  expect(html).toContain('新建一个画面');
  expect(html).toContain('2 倍速、倒放、循环');
  expect(html).toContain('title="修改卡编号，可以在对话里提到它">#aa11bb22');
  expect(html).not.toMatch(/scene-formula|scene-next|take|staging|aa11bb22-|set_media_playback/i);
  expect(html).not.toContain('技术详情');
  expect(html).not.toContain('<pre');
});

it('折叠修改卡在拒绝或接受其中一张后保持原创建顺序，绝不翻转', () => {
  const base = fixture('base');
  const sample = base.session.messages
    .flatMap((m) => m.items)
    .find((it) => it.kind === 'modification');
  if (!sample) throw new Error('缺少示例修改卡');

  const card1Superseded: Card = {
    ...sample.card,
    cardId: 'f5f63c7b-0000-4000-8000-000000000001',
    summary: '第一张：初版开场叠加画面',
    status: 'superseded',
    supersededByCardId: 'be9daca2-0000-4000-8000-000000000002',
  };
  const card2Pending: Card = {
    ...sample.card,
    cardId: 'be9daca2-0000-4000-8000-000000000002',
    summary: '第二张：原位替换开场叠加画面',
    status: 'pending',
    supersedesCardId: card1Superseded.cardId,
  };
  const card3Pending: Card = {
    ...sample.card,
    cardId: '33445566-0000-4000-8000-000000000003',
    summary: '第三张：第二幕分布对比卡片',
    status: 'pending',
  };

  const renderTurn = (cards: readonly Card[]) =>
    renderDirector({
      ...base,
      session: {
        ...base.session,
        messages: [
          {
            id: 'turn-order',
            role: 'agent',
            items: cards.map((card) => ({ kind: 'modification' as const, card })),
          },
        ],
      },
    });

  // 初始顺序：#f5f63c7b（折叠已被取代） -> #be9daca2（待审） -> #33445566（待审）
  const beforeHtml = renderTurn([card1Superseded, card2Pending, card3Pending]);
  const b1 = beforeHtml.indexOf('#f5f63c7b');
  const b2 = beforeHtml.indexOf('第二张：原位替换开场叠加画面');
  const b3 = beforeHtml.indexOf('第三张：第二幕分布对比卡片');
  expect(b1).toBeGreaterThan(-1);
  expect(b2).toBeGreaterThan(b1);
  expect(b3).toBeGreaterThan(b2);

  // 拒绝第二张后，顺序必须保持 第一张 -> 第二张（已拒绝） -> 第三张，绝不把第二张顶到第一张上方。
  const afterReject2Html = renderTurn([
    card1Superseded,
    { ...card2Pending, status: 'rejected' },
    card3Pending,
  ]);
  const r1 = afterReject2Html.indexOf('#f5f63c7b');
  const r2 = afterReject2Html.indexOf('已拒绝修改：第二张：原位替换开场叠加画面');
  const r3 = afterReject2Html.indexOf('第三张：第二幕分布对比卡片');
  expect(r1).toBeGreaterThan(-1);
  expect(r2).toBeGreaterThan(r1);
  expect(r3).toBeGreaterThan(r2);

  // 接受第二张同样保持原顺序不翻转。
  const afterAccept2Html = renderTurn([
    card1Superseded,
    { ...card2Pending, status: 'accepted' },
    card3Pending,
  ]);
  const a1 = afterAccept2Html.indexOf('#f5f63c7b');
  const a2 = afterAccept2Html.indexOf('已应用修改：第二张：原位替换开场叠加画面');
  const a3 = afterAccept2Html.indexOf('第三张：第二幕分布对比卡片');
  expect(a1).toBeGreaterThan(-1);
  expect(a2).toBeGreaterThan(a1);
  expect(a3).toBeGreaterThan(a2);

  // 继续拒绝第三张后，#f5f63c7b 仍在最前，后两张连续拒绝卡合并为一行位于其后。
  const afterReject3Html = renderTurn([
    card1Superseded,
    { ...card2Pending, status: 'rejected' },
    { ...card3Pending, status: 'rejected' },
  ]);
  const c1 = afterReject3Html.indexOf('#f5f63c7b');
  const c23 = afterReject3Html.indexOf('已拒绝 2 项修改');
  expect(c1).toBeGreaterThan(-1);
  expect(c23).toBeGreaterThan(c1);

  // 三张均为待审卡时，先拒绝中间第二张，顺序仍保持 第一张 -> 第二张（已拒绝） -> 第三张。
  const midRejectHtml = renderTurn([
    { ...card1Superseded, status: 'pending' },
    { ...card2Pending, status: 'rejected' },
    card3Pending,
  ]);
  const m1 = midRejectHtml.indexOf('第一张：初版开场叠加画面');
  const m2 = midRejectHtml.indexOf('已拒绝修改：第二张：原位替换开场叠加画面');
  const m3 = midRejectHtml.indexOf('第三张：第二幕分布对比卡片');
  expect(m1).toBeGreaterThan(-1);
  expect(m2).toBeGreaterThan(m1);
  expect(m3).toBeGreaterThan(m2);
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

it('修改卡参数显示轨道和版本名称，仍以原值提交', () => {
  const { view } = fixture('base');
  const card: Card = {
    cardId: 'abcdefgh-1234',
    status: 'pending',
    summary: '换一版开场',
    commands: [
      { type: 'switch_take', clipId: 'intro', takeId: 'take-b' },
      { type: 'move_clip', clipId: 'intro', trackId: 'overlay', startTick: 0 },
    ],
    stagingScenePaths: [],
    tunableParams: [
      {
        kind: 'enum',
        label: '切换候选',
        fieldPath: ['takeId'],
        commandIndex: 0,
        id: 'select',
        options: ['intro-a', 'take-b'],
        value: 'take-b',
      },
      {
        kind: 'enum',
        label: '目标轨道',
        fieldPath: ['trackId'],
        commandIndex: 1,
        id: 'destination',
        options: ['main', 'overlay'],
        value: 'overlay',
      },
    ],
  };
  const select = vi.spyOn(ui, 'Select');
  const submit = vi.fn<Send>().mockResolvedValue(true);
  const html = renderToStaticMarkup(
    <ModificationCardView card={card} view={view} send={submit} previewId={undefined} />,
  );
  expect(html.replace(/<[^>]*>/g, '')).not.toMatch(/候选|take-b|overlay/);
  expect(html).toContain('版本 B');
  expect(html).toContain('叠加');
  select.mock.calls[0]?.[0].onChange?.('intro-a');
  expect(submit).toHaveBeenCalledWith(tuneCard(card, 'select', 'intro-a'));
});

it('同链两张旧卡跨回合默认合成一行，保留最新卡和其他链，展开按原顺序列出旧卡', () => {
  const base = fixture('base');
  const sample = base.session.messages
    .flatMap((m) => m.items)
    .find((it) => it.kind === 'modification');
  if (!sample) throw Error('缺少示例修改卡');
  const original = sample.card;
  function old(cardId: string, supersededByCardId: string): Card {
    return { ...original, status: 'superseded', cardId, supersededByCardId };
  }
  const first = old('11111111', '22222222');
  const second = old('22222222', '33333333');
  const html = renderDirector({
    ...base,
    session: {
      ...base.session,
      messages: [
        {
          id: 'one',
          role: 'agent',
          items: [
            { kind: 'modification', card: first },
            { kind: 'modification', card: old('44444444', '55555555') },
          ],
        },
        { id: 'user', role: 'user', items: [{ kind: 'text', text: '再调整一下' }] },
        {
          id: 'two',
          role: 'agent',
          items: [
            { kind: 'modification', card: second },
            { kind: 'modification', card: { ...sample.card, cardId: '33333333' } },
          ],
        },
      ],
    },
  });
  expect(html.match(/导演改了 2 版，这是最新一版/g)).toHaveLength(1);
  expect(html).not.toMatch(/#11111111|#22222222/);
  expect(html).toContain('已被 #55555555 取代');
  expect(html).toContain('#33333333');
  expect(html).toContain('接受这张修改');
  vi.mocked(React.useState).mockImplementationOnce(() => [true, vi.fn()]);
  const expanded = renderToStaticMarkup(
    <SettledModificationsGroup cards={[first, second]} send={send} />,
  );
  expect(expanded.match(/<article[^>]+data-status="superseded"/g)).toHaveLength(2);
  expect(expanded).toMatch(/已被 #22222222 取代.*#11111111.*已被 #33333333 取代.*#22222222/s);
});

it('仅当本轮工作记录已显示等你确认时省去待答行，保留停靠条和已答记录', () => {
  const base = fixture('base');
  const tool = {
    kind: 'tool_call',
    toolCallId: 'run',
    title: 'echo ok',
    toolKind: 'execute',
    status: 'in_progress',
  } as const;
  const request = {
    kind: 'permission',
    requestId: 'approve',
    toolCallId: 'run',
    toolKind: 'execute',
    description: 'echo ok',
    options: [{ id: 'allow_once', label: 'Allow' }],
    response: { status: 'pending' },
  } as const;
  const render = (messages: WorkbenchSnapshot['session']['messages']) =>
    renderDirector({ ...base, session: { ...base.session, prompting: true, messages } });
  const call = { id: 'call', role: 'agent', items: [tool] } as const;
  const pending = { id: 'request', role: 'agent', items: [request] } as const;
  for (const messages of [
    [pending],
    [call, { id: 'user', role: 'user', items: [{ kind: 'text', text: '下一轮' }] }, pending],
    [{ ...call, items: [{ ...tool, title: 'Guardian Review' }] }, pending],
    [call, { ...pending, items: [{ ...request, toolCallId: undefined }] }],
    [call, { ...pending, items: [{ ...request, toolCallId: 'other' }] }],
  ] as const) {
    expect(render(messages)).toContain('等你确认：运行命令');
  }
  for (const messages of [
    [call, pending],
    [pending, call],
  ] as const) {
    const html = render(messages);
    expect(html).toContain('data-waiting="true"');
    expect(html.match(/>等你确认</g)).toHaveLength(1);
    expect(html).not.toContain('等你确认：运行命令');
    expect(html).toContain('导演想在你的电脑上运行：');
  }
  const answered = { status: 'answered', optionId: 'allow_once' } as const;
  const history = render([
    call,
    {
      ...pending,
      items: [
        { ...request, requestId: 'old', response: answered },
        { ...request, requestId: 'cancel', response: { status: 'cancelled' } },
        request,
      ],
    },
  ]);
  expect(history).toContain('已允许一次');
  expect(history).toContain('已取消');
});

it('仅最早的待答权限停在审阅条和输入框之间，点击对话行聚焦允许按钮', () => {
  const base = fixture('base');
  const card = {
    kind: 'permission',
    requestId: 'first',
    toolKind: 'execute',
    description: 'echo ok',
    options: [{ id: 'allow_once', label: 'Allow' }],
    response: { status: 'pending' },
  } as const;
  const messages = base.session.messages.map((m) => ({
    ...m,
    items: [
      ...m.items.filter((item) => item.kind !== 'permission'),
      { ...card, requestId: 'old', response: { status: 'cancelled' as const } },
      card,
      { ...card, requestId: 'second', toolKind: 'fetch', description: 'later' },
    ],
  }));
  const buttons = vi.spyOn(ui, 'Button');
  const html = renderToStaticMarkup(
    <AgentPanel
      snapshot={{ ...base, session: { ...base.session, messages, prompting: true } }}
      send={send}
      selection={undefined}
      clearSelection={vi.fn()}
      frame={0}
    />,
  );
  expect(html).toMatch(
    /接受这张修改.*role="region" aria-label="等你确认".*导演想在你的电脑上运行：.*还有 1 个.*aria-label="智能体指令"/s,
  );
  expect(html).not.toContain('要访问网络');
  expect(html.match(/aria-label="等你确认"/g)).toHaveLength(1);
  expect(html).toContain('等你确认：运行命令');
  expect(html).toContain('等你确认：访问网络');
  const allow = buttons.mock.calls.find(([props]) => props.children === '允许这一次')?.[0].ref;
  const row = buttons.mock.calls.find(
    ([props]) => Array.isArray(props.children) && props.children.includes('运行命令'),
  )?.[0];
  if (!allow || !row?.onClick) throw Error('缺少权限行或允许按钮');
  const focus = vi.fn();
  Object.assign(allow, { current: { focus } });
  Reflect.apply(row.onClick, undefined, []);
  expect(focus).toHaveBeenCalledOnce();
});

it.each([
  ['拒收', false, '', '  原文  '],
  ['拒收', false, '下一句', '下一句'],
  ['取消', true, '', ''],
  ['回合失败', false, '', ''],
  ['正常结束', true, '下一句', '下一句'],
] as const)(
  '%s 时保留正确草稿，发送后立即清掉选区和引用（返回 %s，新输入「%s」）',
  async (outcome, ok, next, expected) => {
    const base = fixture('base');
    const user = { id: 'old', role: 'user', items: [{ kind: 'text', text: '原文' }] } as const;
    const snapshot = { ...base, session: { ...base.session, messages: [user] } };
    const latestMessages =
      outcome === '回合失败'
        ? [user, { ...user, id: 'new', status: 'failed' }]
        : [
            user,
            { id: 'system', role: 'system', items: [{ kind: 'text', text: '本轮生成失败。' }] },
          ];
    const getSnapshot = vi
      .fn()
      .mockResolvedValue({ ...base, session: { ...base.session, messages: latestMessages } });
    vi.stubGlobal('window', { linetest: { getSnapshot } });
    let draft = '  原文  ';
    const setDraft = vi.fn((update: unknown) => {
      draft = typeof update === 'function' ? update(draft) : update;
    });
    const setSending = vi.fn();
    const clearSelection = vi.fn();
    const selection = { frameIndex: 1, aspectRatio: '16:9' } as const;
    const sent = vi.fn();
    const references = [{ kind: 'asset' as const, assetId: 'asset', label: '素材' }];
    let finish: ((ok: boolean) => void) | undefined;
    const sender = vi.fn<Send>().mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    function WithComposer() {
      const composer = useDirectorComposer(vi.fn());
      vi.mocked(React.useState)
        .mockImplementationOnce(() => [draft, setDraft])
        .mockImplementationOnce(() => [false, setSending]);
      return (
        <AgentPanel
          snapshot={snapshot}
          send={sender}
          selection={selection}
          clearSelection={clearSelection}
          composer={{ ...composer, references, sent }}
          frame={0}
        />
      );
    }
    renderToStaticMarkup(<WithComposer />);
    const form = vi
      .mocked(jsxDEV)
      .mock.results.map(({ value }) => value)
      .find(
        (item): item is React.ReactElement<React.ComponentProps<'form'>> =>
          React.isValidElement(item) && item.type === 'form',
      );
    if (!form?.props.onSubmit) throw Error('缺少发送表单');
    Reflect.apply(form.props.onSubmit, undefined, [{ preventDefault: vi.fn() }]);
    expect(sender).toHaveBeenCalledExactlyOnceWith({
      type: 'send_prompt',
      text: '原文',
      references,
      selection,
    });
    expect(draft).toBe('');
    expect(sent).toHaveBeenCalledOnce();
    expect(clearSelection).toHaveBeenCalledOnce();
    expect(setSending).toHaveBeenLastCalledWith(true);
    draft = next;
    if (!finish) throw Error('缺少发送回执');
    finish(ok);
    await vi.waitFor(() => expect(setSending).toHaveBeenLastCalledWith(false));
    expect(draft).toBe(expected);
    expect(getSnapshot).toHaveBeenCalledTimes(ok ? 0 : 1);
  },
);

it('工作时可写下一句，Enter 不提交或清空，停止按钮仍可用', () => {
  const base = fixture('base');
  const sender = vi.fn<Send>().mockResolvedValue(true);
  const setDraft = vi.fn();
  vi.mocked(React.useState).mockImplementationOnce(() => ['', setDraft]);
  const buttons = vi.spyOn(ui, 'Button');
  renderToStaticMarkup(
    <AgentPanel
      snapshot={{ ...base, session: { ...base.session, prompting: true } }}
      send={sender}
      selection={undefined}
      clearSelection={vi.fn()}
      frame={0}
    />,
  );
  const props = vi
    .mocked(jsxDEV)
    .mock.results.map(({ value }) => value)
    .find(
      (item): item is React.ReactElement<React.ComponentProps<typeof InlineSkillInput>> =>
        React.isValidElement(item) && item.type === InlineSkillInput,
    )?.props;
  expect(props?.disabled).toBe(false);
  expect(props?.placeholder).toBe('导演在工作，可以先写下一句…');
  const stop = buttons.mock.calls.find(([p]) => p['aria-label'] === '停止生成')?.[0];
  if (!props?.onChange || !props.onKeyDown || !stop?.onClick) throw Error();
  Reflect.apply(props.onChange, undefined, [{ text: '下一句', skillIds: [], trigger: null }]);
  const preventDefault = vi.fn();
  Reflect.apply(props.onKeyDown, undefined, [
    {
      key: 'Enter',
      nativeEvent: {},
      preventDefault,
    },
  ]);
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(setDraft).toHaveBeenCalledExactlyOnceWith('下一句');
  expect(sender).not.toHaveBeenCalled();
  Reflect.apply(stop.onClick, undefined, []);
  expect(sender).toHaveBeenCalledExactlyOnceWith({ type: 'cancel_prompt' });
});

const firstPlanCard: Card = {
  reviewVersion: 'd'.repeat(64),
  cardId: '12345678-a',
  summary: '添加片头',
  commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
  plan: { id: 'p', title: '海岸来信', index: 1, dependsOn: [] },
  status: 'pending',
  tunableParams: [],
  stagingScenePaths: [],
};
const lastPlanCard: Card = {
  ...firstPlanCard,
  cardId: '23456789-b',
  summary: '加入片头字',
  plan: { id: 'p', title: '海岸来信', index: 2, dependsOn: [firstPlanCard.cardId] },
};
const planCards = [firstPlanCard, lastPlanCard];

it('同名方案按宿主方案号跨回合收拢，取代后按位置排序；散卡批量接受不包含方案', () => {
  const base = fixture('base');
  const separate = { ...firstPlanCard, cardId: 'other', plan: undefined, summary: '单独调整配乐' };
  const messages: typeof base.session.messages = [firstPlanCard, separate, lastPlanCard].map(
    (card, i) => ({
      id: 'm' + i,
      role: 'agent' as const,
      turnId: 't' + i,
      createdAt: new Date(0).toISOString(),
      items: [{ kind: 'modification' as const, card }],
    }),
  );
  const snapshot = { ...base, session: { ...base.session, messages } };
  const html = renderToStaticMarkup(
    <AgentPanel
      snapshot={snapshot}
      send={send}
      frame={0}
      selection={undefined}
      clearSelection={() => {}}
    />,
  );
  expect(html.match(/接受整片方案（2 张）/g)).toHaveLength(1);
  expect(html).toContain('展开细看');
  expect(html).toContain('接受这张修改');
  expect(html).not.toContain('全部接受');
  const replacement = { ...firstPlanCard, cardId: 'new' };
  const group = buildTurnCardSections(
    [lastPlanCard, replacement].map((card) => ({ kind: 'modification', card })),
    new Map(),
  );
  expect(group[0]).toMatchObject({ kind: 'whole_plan', cards: [replacement, lastPlanCard] });
});

it('方案卡试看、依赖跳转与接受状态。错误与锁拦截均显示在卡内，历史收成一行', async () => {
  const sender = vi.fn<Send>().mockResolvedValue(false);
  const render = (cards = planCards) =>
    renderToStaticMarkup(
      <ui.ErrorContext.Provider value={{ message: '#12345678 暂存候选缺失', dismiss: vi.fn() }}>
        <PlanCardView cards={cards} send={sender} batchAccepting={false} view={undefined} />
      </ui.ErrorContext.Provider>,
    );
  const buttons = vi.spyOn(ui, 'Button');
  expect(render()).toContain('试看方案');
  const accept = buttons.mock.calls.find(
    ([props]) => props.children === '接受整片方案（2 张）',
  )?.[0];
  if (!accept?.onClick || accept.disabled) throw Error('缺少整片接受入口');
  Reflect.apply(accept.onClick, undefined, []);
  await Promise.resolve();
  expect(sender).toHaveBeenCalledWith({
    type: 'review_plan',
    action: 'accept',
    planId: 'p',
    cardIds: planCards.map((c) => c.cardId),
    reviewVersion: firstPlanCard.reviewVersion,
  });
  vi.mocked(React.useState).mockImplementationOnce(() => [true, vi.fn()]);
  const expanded = render();
  expect(expanded).toContain('依赖 #12345678');
  expect(expanded).toContain('需先接受 #12345678');
  vi.mocked(React.useState)
    .mockImplementationOnce(() => [false, vi.fn()])
    .mockImplementationOnce(() => [true, vi.fn()]);
  expect(render()).toContain('正在接受整片方案');
  vi.mocked(React.useState)
    .mockImplementationOnce(() => [false, vi.fn()])
    .mockImplementationOnce(() => [false, vi.fn()])
    .mockImplementationOnce(() => [true, vi.fn()]);
  expect(render()).toContain('#12345678 暂存候选缺失');
  vi.mocked(React.useState).mockImplementationOnce(() => [true, vi.fn()]);
  render([
    { ...firstPlanCard, status: 'blocked_by_lock' },
    { ...lastPlanCard, previewBlockedReason: '需先处理 #12345678' },
  ]);
  expect(
    buttons.mock.calls.find(([props]) => props.title === '需先处理 #12345678')?.[0].disabled,
  ).toBe(true);
  const locked = render([firstPlanCard, { ...lastPlanCard, status: 'blocked_by_lock' }]);
  expect(locked).toContain('涉及已定稿');
  expect(locked).toMatch(/<button[^>]*disabled[^>]*>接受整片方案/);
  const history = render(planCards.map((card) => ({ ...card, status: 'accepted' })));
  expect(history).toContain('已接受整片方案「海岸来信」，2 张');
  expect(history).not.toContain('撤销这张修改');
});
