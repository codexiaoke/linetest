import { isValidElement, type ComponentProps, type ReactElement } from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { QueuedPromptSummary, WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import { Button } from '../../../shared/ui';
import { AgentPanel } from '../AgentPanel';
import { detectCommandTrigger, type DraftAttachment } from '../composer/composer-skills';
import { InlineSkillInput } from '../composer/InlineSkillInput';
import { useDirectorComposer } from '../composer/useDirectorComposer';
import * as controls from '../panel/extras/useDraftControls';
import * as files from '../panel/useComposerFiles';

vi.mock('react/jsx-dev-runtime', { spy: true });
afterEach(() => {
  vi.mocked(jsxDEV).mockClear();
  vi.restoreAllMocks();
});

const base = fixture('base');
const plain: QueuedPromptSummary = {
  id: 'one',
  text: '片尾加一行字',
  textOnly: true,
  hasAttachments: false,
  skillCount: 0,
  createdAt: '2026-12-20T00:00:00Z',
};
const rich = {
  ...plain,
  id: 'two',
  text: '再做片头',
  textOnly: false,
  hasAttachments: true,
  skillCount: 2,
};
const doc = { kind: 'document', name: '稿.txt', text: '文稿', bytes: 6 } as const;
const attachment = { ...doc, id: 'doc' };
const voiceNote = { workId: 'example', conversationId: 'current', frameIndex: 42 };
const selection = { frameIndex: 1, aspectRatio: '16:9' } as const;
const references = [{ kind: 'asset' as const, assetId: 'example', label: '素材' }];

function render(
  options: {
    draft?: string;
    session?: Partial<WorkbenchSnapshot['session']>;
    controls?: Partial<controls.DraftControls>;
    attachments?: DraftAttachment[];
    withContext?: boolean;
    send?: Send;
  } = {},
) {
  const send = vi.fn<Send>(options.send ?? (async () => true));
  const snapshot: WorkbenchSnapshot = {
    ...base,
    session: {
      ...base.session,
      prompting: true,
      activeConversationId: 'current',
      messages: [],
      connection: { status: 'ready', agentId: 'codex', sessionId: 'acp' },
      availableCommands: [{ name: 'demo', description: '示例' }],
      ...options.session,
    },
  };
  let draft = options.draft ?? '  片头换色  ';
  const setDraft = vi.fn<controls.DraftControls['setDraft']>((next) => {
    draft = typeof next === 'function' ? next(draft) : next;
  });
  let attachments = options.attachments ?? [];
  const setAttachments = vi.fn<ReturnType<typeof files.useComposerFiles>['setAttachments']>(
    (next) => {
      attachments = typeof next === 'function' ? next(attachments) : next;
    },
  );
  const setSelectedSkillIds = vi.fn(),
    setVoiceNote = vi.fn();
  const sent = vi.fn(),
    clearSelection = vi.fn();
  const useControls = controls.useDraftControls;
  const useFiles = files.useComposerFiles;
  vi.spyOn(controls, 'useDraftControls').mockImplementation(() => ({
    ...useControls(),
    draft,
    setDraft,
    setSelectedSkillIds,
    setVoiceNote,
    commandTrigger: detectCommandTrigger(draft, draft.length),
    ...options.controls,
  }));
  vi.spyOn(files, 'useComposerFiles').mockImplementation((props) => ({
    ...useFiles(props),
    attachments,
    setAttachments,
  }));
  function Panel() {
    const composer = useDirectorComposer(vi.fn());
    return (
      <AgentPanel
        snapshot={snapshot}
        send={send}
        frame={0}
        clearSelection={clearSelection}
        selection={options.withContext ? selection : undefined}
        composer={options.withContext ? { ...composer, references, sent } : composer}
      />
    );
  }
  const html = renderToStaticMarkup(<Panel />);
  const elements = vi.mocked(jsxDEV).mock.results.map(({ value }) => value);
  const input = elements.find(
    (el): el is ReactElement<ComponentProps<typeof InlineSkillInput>> =>
      isValidElement(el) && el.type === InlineSkillInput,
  )?.props;
  const buttons = elements
    .filter(
      (el): el is ReactElement<ComponentProps<typeof Button>> =>
        isValidElement(el) && el.type === Button,
    )
    .map((el) => el.props);
  const find = (label: string) =>
    buttons.filter((p) => p.children === label || p['aria-label'] === label);
  function click(label: string, index = 0) {
    const button = find(label)[index];
    if (!button?.onClick || button.disabled) throw Error('按钮不可用 ' + label);
    Reflect.apply(button.onClick, undefined, []);
  }
  function press(key: string, modifiers = {}) {
    if (!input?.onKeyDown) throw Error('缺少输入框按键处理');
    const preventDefault = vi.fn();
    Reflect.apply(input.onKeyDown, undefined, [
      { key, preventDefault, nativeEvent: {}, ...modifiers },
    ]);
    return preventDefault;
  }
  return {
    html,
    send,
    find,
    click,
    press,
    draft: () => draft,
    attachments: () => attachments,
    setDraft,
    setAttachments,
    setSelectedSkillIds,
    setVoiceNote,
    sent,
    clearSelection,
  };
}

it.each([
  [{}, 'queue_prompt'],
  [{ ctrlKey: true }, 'steer_prompt'],
  [{ metaKey: true }, 'steer_prompt'],
])('生成中回车排队，加修饰键 %j 立即引导，普通发送回执未返回也可提交', (keys, type) => {
  const panel = render({ session: { queuedSteerCount: 2 }, controls: { sending: true } });
  expect(panel.html).toContain('2 条补充正在等导演的下一步');
  expect(panel.find('停止生成')).toHaveLength(1);
  expect(panel.find('发送')[0]).toMatchObject({
    type: 'submit',
    disabled: false,
    title: expect.stringContaining('立即引导'),
  });
  expect(panel.press('Enter', keys)).toHaveBeenCalledOnce();
  panel.press('Enter');
  expect(panel.send).toHaveBeenCalledExactlyOnceWith({ type, text: '片头换色' });
  expect(panel.draft()).toBe('');
});

it.each([{}, { ctrlKey: true }])('空闲时回车 %j 普通发送，后台对话不占用输入框', (keys) => {
  const panel = render({ session: { prompting: false, runningConversationId: 'other' } });
  expect(panel.find('停止生成')).toHaveLength(0);
  expect(panel.find('发送')).toHaveLength(1);
  panel.press('Enter', keys);
  expect(panel.send).toHaveBeenCalledExactlyOnceWith({ type: 'send_prompt', text: '片头换色' });
});

it('生成中 Tab 保持焦点导航，换行和输入法选字不提交', () => {
  const panel = render();
  expect(panel.press('Tab')).not.toHaveBeenCalled();
  expect(panel.press('Tab', { shiftKey: true })).not.toHaveBeenCalled();
  expect(panel.press('Enter', { shiftKey: true })).not.toHaveBeenCalled();
  expect(panel.press('Enter', { nativeEvent: { isComposing: true } })).not.toHaveBeenCalled();
  expect(panel.send).not.toHaveBeenCalled();
});

it.each(['/', '@', '/无匹配', '@无匹配'])('浮层 %s 打开时 Tab 只做选择或导航', (draft) => {
  const panel = render({ draft });
  expect(panel.press('Tab', { shiftKey: true })).not.toHaveBeenCalled();
  expect(panel.press('Tab')).toHaveBeenCalledTimes(draft.length === 1 ? 1 : 0);
  expect(panel.send).not.toHaveBeenCalled();
});

it.each([
  [true, '', ['停止生成']],
  [true, '继续', ['发送', '停止生成']],
  [false, '继续', ['发送']],
] as const)('生成中 %s，草稿“%s”时按视觉顺序渲染，停止始终在最右', (prompting, draft, expected) => {
  const { html } = render({ draft, session: { prompting } });
  const labels = Array.from(
    html.matchAll(/<button[^>]*aria-label="(发送|停止生成)"/g),
    (match) => match[1],
  );
  expect(labels).toEqual(expected);
  expect(html.includes('data-busy="true"')).toBe(prompting);
});

it('生成中草稿为空时只有停止键，回车不提交', () => {
  const panel = render({ draft: '   ' });
  expect(panel.find('停止生成')).toHaveLength(1);
  expect(panel.find('发送')).toHaveLength(0);
  panel.press('Enter');
  panel.press('Enter', { metaKey: true });
  expect(panel.send).not.toHaveBeenCalled();
});

it.each([{}, { metaKey: true }])(
  '回车 %j 完整排队附件、技能、语音备注、引用与选区',
  async (keys) => {
    const panel = render({
      controls: { selectedSkillIds: ['acp:demo'], voiceNote },
      attachments: [attachment],
      withContext: true,
    });
    expect(panel.find('发送')[0]?.title).toBe('排到下一条 (Enter)');
    panel.press('Enter', keys);
    expect(panel.send).toHaveBeenCalledExactlyOnceWith({
      type: 'queue_prompt',
      text: '片头换色',
      attachments: [doc],
      skills: ['acp:demo'],
      voiceNote,
      references,
      selection,
    });
    await vi.waitFor(() => expect(panel.sent).toHaveBeenCalledOnce());
    expect(panel.clearSelection).toHaveBeenCalledOnce();
    expect(panel.draft()).toBe('');
    expect(panel.setAttachments).toHaveBeenCalledWith([]);
    expect(panel.setVoiceNote).toHaveBeenCalledWith(undefined);
    expect(panel.setSelectedSkillIds).toHaveBeenCalledWith([]);
  },
);

it.each([
  [{ attachments: [attachment] }, { attachments: [doc] }],
  [{ controls: { selectedSkillIds: ['acp:demo'] } }, { skills: ['acp:demo'] }],
  [{ controls: { voiceNote } }, { voiceNote }],
  [{ withContext: true }, { references, selection }],
] satisfies [Parameters<typeof render>[0], object][])(
  '只带一类上下文也不能引导，修饰键加回车改排队 %j',
  (options, payload) => {
    const panel = render(options);
    panel.press('Enter', { metaKey: true });
    expect(panel.send).toHaveBeenCalledExactlyOnceWith({
      type: 'queue_prompt',
      text: '片头换色',
      ...payload,
    });
  },
);

it('只有附件也能排队，沿用普通发送的默认正文', () => {
  const panel = render({ draft: '', attachments: [attachment] });
  panel.press('Enter');
  expect(panel.send).toHaveBeenCalledExactlyOnceWith({
    type: 'queue_prompt',
    text: '请参考附带内容继续处理。',
    attachments: [doc],
  });
});

it.each([
  [{ metaKey: true }, 'steer_prompt'],
  [{}, 'queue_prompt'],
])('回车 %j 被拒时恢复原始草稿', async (keys, type) => {
  const panel = render({ send: async () => false });
  panel.press('Enter', keys);
  expect(panel.send).toHaveBeenCalledExactlyOnceWith({ type, text: '片头换色' });
  expect(panel.draft()).toBe('');
  await vi.waitFor(() => expect(panel.draft()).toBe('  片头换色  '));
});

it('排队失败时恢复附件、技能和语音，不清除引用和选区', async () => {
  const panel = render({
    controls: { selectedSkillIds: ['acp:demo'], voiceNote },
    attachments: [attachment],
    withContext: true,
    send: async () => false,
  });
  panel.press('Enter');
  await vi.waitFor(() => expect(panel.attachments()).toEqual([attachment]));
  expect(panel.setVoiceNote).toHaveBeenLastCalledWith(voiceNote);
  expect(panel.setSelectedSkillIds).toHaveBeenLastCalledWith(['acp:demo']);
  expect(panel.sent).not.toHaveBeenCalled();
  expect(panel.clearSelection).not.toHaveBeenCalled();
});

it('排队被拒前已输入新文字和附件时不覆盖新草稿', async () => {
  const panel = render({ attachments: [attachment], send: async () => false });
  panel.press('Enter');
  panel.setDraft('下一句');
  const next = { ...attachment, id: 'new', name: '新稿.txt' };
  panel.setAttachments([next]);
  await panel.send.mock.results[0]?.value;
  expect(panel.draft()).toBe('下一句');
  expect(panel.attachments()).toEqual([next]);
});

it('有待答澄清卡只保留编辑、删除和停止，回车均不发', () => {
  const panel = render({ session: { messages: base.session.messages, queuedPrompts: [plain] } });
  expect(panel.html).toContain('请直接回答上方的澄清卡，导演会接着做。');
  for (const label of ['引导', '发送']) expect(panel.find(label)).toHaveLength(0);
  for (const label of ['编辑', '删除', '停止生成']) expect(panel.find(label)).toHaveLength(1);
  panel.press('Enter');
  panel.press('Enter', { metaKey: true });
  expect(panel.send).not.toHaveBeenCalled();
  expect(panel.setDraft).not.toHaveBeenCalled();
});

it('生成中按队列顺序显示正文与标记，只有纯文字能引导和编辑', () => {
  const panel = render({ draft: '', session: { queuedPrompts: [rich, plain] } });
  expect(panel.html).toMatch(/title="再做片头".*附件.*2 个技能.*title="片尾加一行字"/);
  expect(panel.find('发送')).toHaveLength(0);
  expect(panel.find('引导')).toHaveLength(1);
  expect(panel.find('编辑')).toHaveLength(1);
  expect(panel.find('删除')).toHaveLength(2);
  for (const label of ['编辑', '删除']) expect(panel.find(label)[0]?.title).toBe(label);
  panel.click('引导');
  panel.click('删除');
  expect(panel.send.mock.calls).toEqual([
    [{ type: 'steer_queued_prompt', id: plain.id }],
    [{ type: 'remove_queued_prompt', id: rich.id }],
  ]);
});

it.each([true, false])('空闲时每条均能单独发送，暂停提示随快照切换（暂停 %s）', (queuePaused) => {
  const panel = render({
    session: { prompting: false, queuedPrompts: [plain, rich], queuePaused },
  });
  expect(panel.html.includes('已暂停，点「发送」继续')).toBe(queuePaused);
  expect(panel.find('引导')).toHaveLength(0);
  // 前两个属于队列条目，最后一个是输入框自己的发送键。
  expect(panel.find('发送')).toHaveLength(3);
  expect(panel.find('发送')[1]?.title).toBe('立即发送这一条');
  panel.click('发送', 1);
  expect(panel.send).toHaveBeenCalledExactlyOnceWith({ type: 'send_queued_prompt', id: rich.id });
});

it('空队列不显示列表与暂停提示', () => {
  const panel = render({ session: { queuedPrompts: [], queuePaused: true } });
  expect(panel.html).not.toContain('排队消息');
  expect(panel.html).not.toContain('已暂停');
});

it.each([true, false])('编辑等到删除成功才追加到最新草稿，删除结果 %s', async (ok) => {
  let finish: ((accepted: boolean) => void) | undefined;
  const result = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  const panel = render({ session: { queuedPrompts: [plain] }, send: () => result });
  panel.click('编辑');
  expect(panel.send).toHaveBeenCalledExactlyOnceWith({
    type: 'remove_queued_prompt',
    id: plain.id,
  });
  expect(panel.setDraft).not.toHaveBeenCalled();
  panel.setDraft('正在输入');
  if (!finish) throw Error('缺少删除回执');
  finish(ok);
  await result;
  expect(panel.draft()).toBe(ok ? '正在输入\n片尾加一行字' : '正在输入');
});

it('编辑时输入框为空就直接填入原文，不增加空行', async () => {
  const panel = render({ draft: '', session: { queuedPrompts: [plain] } });
  panel.click('编辑');
  await vi.waitFor(() => expect(panel.draft()).toBe(plain.text));
});
