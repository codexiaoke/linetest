import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixture } from '../../../shared/testing';
import { DesktopRequestSchema } from '@linetest/contracts';
import { AgentPanel } from '../AgentPanel';
import { customAgentRequest } from '../AgentChannelSelect';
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
