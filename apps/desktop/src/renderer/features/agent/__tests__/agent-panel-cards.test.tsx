import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { WORK_VISUAL_THEME_PRESETS, type WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { AgentPanel } from '../AgentPanel';
import { ModificationCardView, SettledModificationsGroup } from '../cards/ModificationCardView';
import { acceptPendingCards } from '../cards/ModificationReviewBar';
import { tuneCard, type Card } from '../review/card-responses';
import { describeCommand, describeCommands } from '../review/describe-command';
import { noopSend, renderDirector, reviewView } from './agent-panel-harness';

vi.mock('react', { spy: true });
afterEach(() => {
  vi.mocked(React.useState).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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
      <ModificationCardView card={{ ...card, ...props }} send={noopSend} previewId={undefined} />,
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
    <ModificationCardView card={card} send={noopSend} previewId={undefined} />,
  );
  expect(html).toContain('需重新配音');
  expect(html).toContain('接受后会失去挂靠（「气泡」）');
});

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
      send={noopSend}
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

  vi.mocked(React.useState).mockImplementationOnce(() => [true, vi.fn()]);
  const html = renderToStaticMarkup(
    <ModificationCardView card={card} previewId={undefined} view={view} send={noopSend} />,
  );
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
