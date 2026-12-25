import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { fixture } from '../../../shared/testing';
import { installReactDomShim, restoreReactDomShim } from '../../../shared/testing/mini-dom';
import { ConversationMessages } from '../panel/ConversationMessages';
import { groupTimelineBlocks, type ChatMessageView } from '../stream/turn-timeline';

afterEach(restoreReactDomShim);

function mountConversation() {
  const { container } = installReactDomShim();
  Object.assign(window, { setInterval, clearInterval });
  Object.assign(document, {
    createElementNS: (_: string, tag: string) => document.createElement(tag),
  });
  const root = createRoot(container);
  const base = fixture('base');
  const timeline = createRef<HTMLDivElement>();
  const noop = vi.fn();
  const show = (conversation: string, messages: ChatMessageView[], busy = false) =>
    act(() => {
      const session = {
        ...base.session,
        activeConversationId: conversation,
        messages,
        prompting: busy,
      };
      root.render(
        <ConversationMessages
          assistants={{
            threads: new Map(),
            runningCount: 0,
            opened: undefined,
            overviewOpen: false,
            panelOpen: false,
            select: noop,
            selectByTaskId: noop,
            toggleOverview: noop,
            backToOverview: noop,
            close: noop,
            stop: noop,
          }}
          snapshot={{ ...base, session }}
          blocks={groupTimelineBlocks(messages, busy, base.view)}
          listRef={createRef()}
          timelineRef={timeline}
          onWheel={noop}
          onScroll={noop}
          showScrollBottom={false}
          onScrollToBottom={noop}
          onDisableFollow={noop}
          chains={new Map()}
          plans={new Map()}
          busy={busy}
          tailHasLiveWork
          isEmptyWork={false}
          showSuggestions={false}
          focusedStudio={false}
          quickActions={[]}
          capturing={false}
          shortcutDisabled={false}
          batchAccepting={false}
          send={async () => true}
          onOpenLink={noop}
          onFocusPermission={noop}
          onEditResend={noop}
          onSubmitShortcut={noop}
        />,
      );
    });
  return { root, show, timeline };
}

it('同一回合多次引导后每段流式续写复用原节点，切换对话不残留旧段', async () => {
  const { root, show, timeline } = mountConversation();
  const message = (
    id: string,
    role: 'user' | 'agent',
    text: string,
    turnId?: string,
  ): ChatMessageView => ({
    id,
    role,
    items: [{ kind: 'text', text }],
    ...(turnId ? { turnId } : {}),
  });
  const first = message('a', 'user', '原任务', 'turn');
  const reply = (id: string, text: string) => message(id, 'agent', text, 'turn');
  const prefix = [
    first,
    reply('b', '上半句'),
    message('c', 'user', '补充甲'),
    reply('d', '第二段'),
    message('e', 'user', '补充乙'),
  ];
  try {
    await show('one', [first, reply('b', '上半')], true);
    const firstNode = timeline.current?.childNodes[1];
    await show('one', [...prefix, reply('f', '第三')], true);
    expect(timeline.current?.childNodes[1]).toBe(firstNode);
    const live = timeline.current?.childNodes[5];
    expect(live?.textContent).toContain('第三');
    await show('one', [...prefix, reply('f', '第三段'), reply('g', '继续')], true);
    expect(timeline.current?.childNodes[5]).toBe(live);
    await show('two', [message('h', 'user', '另一条对话', 'other')]);
    expect(timeline.current?.textContent).toContain('另一条对话');
    expect(timeline.current?.textContent).not.toMatch(/上半句|第二段|第三段/);
    expect(timeline.current?.childNodes).toHaveLength(1);
  } finally {
    await act(() => root.unmount());
  }
});
