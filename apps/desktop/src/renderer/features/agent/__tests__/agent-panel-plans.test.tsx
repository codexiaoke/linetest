import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { DesktopRequestSchema, type WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { AgentPanel } from '../AgentPanel';
import { ModificationCardView, SettledModificationsGroup } from '../cards/ModificationCardView';
import { PlanCardView } from '../cards/PlanCardView';
import {
  clarificationResponse,
  permissionResponse,
  tuneCard,
  type Card,
} from '../review/card-responses';
import { buildTurnCardSections } from '../stream/turn-timeline';
import {
  firstPlanCard,
  lastPlanCard,
  noopSend,
  planCards,
  renderDirector,
} from './agent-panel-harness';

vi.mock('react', { spy: true });
afterEach(() => {
  vi.mocked(React.useState).mockReset();
  vi.restoreAllMocks();
});

it('调参、权限应答与三类表单回答均为合法请求', () => {
  const items = fixture('base').session.messages.flatMap((m) => m.items);
  const mod = items.find((i) => i.kind === 'modification');
  const perm = items.find((i) => i.kind === 'permission');
  const form = items.find((i) => i.kind === 'clarification');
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
  const html = renderDirector({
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
  });
  // 已接受的 2 张卡聚合成一行默认折叠摘要，不占大卡片也不外露 .staging 路径。
  expect(html).toContain('已应用 2 项修改');
  expect(html).not.toContain('scenes/.staging/orbit-title.ts');
  expect(html).not.toContain('scenes/.staging/weight-stream.ts');
  // 待审阅卡仍然保留交互入口，但默认不外露 .staging 路径。
  expect(html).toContain('需要确认的片尾转场');
  expect(html).toContain('待审阅');
  expect(html).not.toContain('scenes/.staging/outro.ts');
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
    <ModificationCardView card={supersededCard} previewId={undefined} send={noopSend} />,
  );
  expect(supersededHtml).toContain('#84152d98');
  expect(supersededHtml).toContain('已被 #b84caf67 取代');
  expect(supersededHtml).toContain('aria-expanded="false"');
  expect(supersededHtml).not.toContain('>接受<');
  expect(supersededHtml).not.toContain('>拒绝<');
  expect(supersededHtml).not.toContain('>试看<');

  const withdrawnHtml = renderToStaticMarkup(
    <ModificationCardView card={withdrawnCard} previewId={undefined} send={noopSend} />,
  );
  expect(withdrawnHtml).toContain('#deadbeef');
  expect(withdrawnHtml).toContain('已撤回：与旁白节拍冲突');
  expect(withdrawnHtml).toContain('aria-expanded="false"');
  expect(withdrawnHtml).not.toContain('>接受<');
  expect(withdrawnHtml).not.toContain('>拒绝<');

  // 展开态下可查看原提案摘要与命令明细。
  vi.mocked(React.useState).mockImplementationOnce(() => [true, vi.fn()]);
  const expandedSupersededHtml = renderToStaticMarkup(
    <ModificationCardView card={supersededCard} previewId={undefined} send={noopSend} />,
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

  const afterReject3Html = renderTurn([
    card1Superseded,
    { ...card2Pending, status: 'rejected' },
    { ...card3Pending, status: 'rejected' },
  ]);
  const c1 = afterReject3Html.indexOf('#f5f63c7b');
  const c23 = afterReject3Html.indexOf('已拒绝 2 项修改');
  expect(c1).toBeGreaterThan(-1);
  expect(c23).toBeGreaterThan(c1);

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
    <SettledModificationsGroup cards={[first, second]} send={noopSend} />,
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
      send={noopSend}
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
  const html = renderDirector({ ...base, session: { ...base.session, messages } });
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
