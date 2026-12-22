import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { shareSnapshot } from '../../../shared/state/snapshot-sharing';
import { fixture } from '../../../shared/testing';
import { ToolCallRow } from '../stream/WorkLogRows';
import {
  formatToolCallDisplay,
  groupTimelineBlocks,
  type ChatMessageView,
  type ToolCallView,
} from '../stream/turn-timeline';

afterEach(() => vi.restoreAllMocks());

const args = { code: 'x'.repeat(40000) };
const output = { scene: 'y'.repeat(10000) };
const tool: ToolCallView = {
  kind: 'tool_call',
  toolCallId: 'scene',
  title: 'write_scene',
  status: 'completed',
  inputText: JSON.stringify({ tool: 'write_scene', arguments: args }),
  outputText: JSON.stringify({
    result: { content: [{ type: 'text', text: JSON.stringify(output) }] },
  }),
};

function reply(text: string, call = tool): ChatMessageView {
  return { id: 'reply', role: 'agent', items: [call, { kind: 'text', text }] };
}

it('折叠成功工具不美化 JSON，详情的两个属性分别在首次读取时计算一次', () => {
  const inputText = JSON.stringify(args, null, 2);
  const outputText = JSON.stringify(output, null, 2);
  const stringify = vi.spyOn(JSON, 'stringify');
  const display = formatToolCallDisplay(tool);
  const block = groupTimelineBlocks([reply('完成')], false)[0];
  if (block?.kind !== 'agent_turn') throw Error();
  const entry = block.workEntries[0];
  if (entry?.kind !== 'tool_call') throw Error();
  expect(stringify).not.toHaveBeenCalled();
  expect(display.displayInput).toBe(inputText);
  expect(display.displayInput).toBe(inputText);
  expect(stringify).toHaveBeenCalledTimes(1);
  expect(display.displayOutput).toBe(outputText);
  expect(display.displayOutput).toBe(outputText);
  expect(stringify).toHaveBeenCalledTimes(2);
  expect(entry.displayOutput).toBe(outputText);
  expect(entry.displayOutput).toBe(outputText);
  expect(stringify).toHaveBeenCalledTimes(3);
});

function failureRow(outputText: string) {
  const failed: ToolCallView = { ...tool, status: 'failed', outputText };
  const block = groupTimelineBlocks([reply('', failed)], false)[0];
  const entry = block?.kind === 'agent_turn' && block.workEntries[0];
  if (!entry || entry.kind !== 'tool_call') throw Error();
  return renderToStaticMarkup(<ToolCallRow entry={entry} timeText={undefined} />);
}

it('失败工具行解包 MCP 错误，易懂的中文原因直接展示', () => {
  const output = JSON.stringify({ content: [{ type: 'text', text: '{"error":"片段找不到"}' }] });
  expect(failureRow(output)).toContain('>片段找不到<');
  const html = failureRow('无法读取素材 beach_day.mp4，请重新导入。');
  expect(html).toContain('无法读取素材 beach_day.mp4，请重新导入。');
  expect(html).not.toContain('查看详情');
});

it.each([
  [
    '工具 edit_timeline 参数校验失败：ops[0]：place_media 不支持字段：trackId。可用字段：op、assetId、inSec',
    '这一步提供的信息不符合要求。',
  ],
  ['Invalid arguments: expected string, received number', '这一步提供的信息不符合要求。'],
  ['参数校验失败，请检查 ops.0.clipId Invalid input', '这一步提供的信息不符合要求。'],
  [JSON.stringify({ error: '不支持的字段：startTick, endTick' }), '这一步提供的信息不符合要求。'],
  ['TypeError: internal failure\n    at doWork (user.js:23:42)', '这一步没能完成。'],
  ['未找到素材\n    at load (user.js:42:3)', '未找到素材'],
])('技术内容只在折叠详情中保留原文 %s', (raw, reason) => {
  const html = failureRow(raw);
  const [visible, details] = html.split('hidden=""');
  expect(visible).toContain(reason);
  expect(visible).toContain('查看详情');
  expect(visible).toContain('aria-expanded="false"');
  expect(visible).not.toMatch(
    /edit_timeline|trackId|Invalid|clipId|startTick|TypeError|user.js|重试后/,
  );
  expect(details).toContain(raw.replaceAll('"', '&quot;'));
});

it('尾条变化复用多消息历史回合和活跃回合内的已完成工具，成员、时间、状态或投影变化时失效', () => {
  const { view } = fixture('base');
  const user: ChatMessageView = {
    id: 'u1',
    role: 'user',
    items: [],
    createdAt: '2026-12-01T00:00:00Z',
  };
  const agent: ChatMessageView = {
    id: 'a1',
    role: 'agent',
    items: [{ kind: 'text', text: '历史' }],
  };
  const second = { ...agent, id: 'a2' };
  const history = [user, agent, second, { ...user, id: 'u2' }];
  const first = groupTimelineBlocks([...history, reply('正')], true, view);
  const parse = vi.spyOn(JSON, 'parse');
  const next = groupTimelineBlocks([...history, reply('正在')], true, view);
  expect(parse).not.toHaveBeenCalled();
  for (const i of [0, 1, 2]) expect(next[i]).toBe(first[i]);
  const tail = next[3];
  const old = first[3];
  if (tail?.kind !== 'agent_turn' || old?.kind !== 'agent_turn') throw Error();
  expect(tail.finalText).toBe('正在');
  expect(tail.workEntries[0]).toBe(old.workEntries[0]);
  expect(groupTimelineBlocks([user, agent, second], true, view)[1]).toMatchObject({
    status: 'running',
  });
  expect(groupTimelineBlocks([user, agent, second], false, view)[1]).toBe(first[1]);
  expect(groupTimelineBlocks([user, agent, { ...second }], false, view)[1]).not.toBe(first[1]);
  const changed = groupTimelineBlocks(
    [{ ...user, createdAt: 'later' }, agent, second],
    false,
    view,
  );
  expect(changed[1]).toMatchObject({ startedAt: 'later' });
  const another = groupTimelineBlocks([reply('新')], true, fixture('preview').view)[0];
  if (another?.kind !== 'agent_turn') throw Error();
  expect(another.workEntries[0]).not.toBe(old.workEntries[0]);
});

it('50 条历史消息、100 个大工具随整包快照复制，20 次续写不再解析或美化旧载荷', () => {
  const base = fixture('base');
  const history: ChatMessageView[] = [];
  for (let i = 0; i < 25; i++) {
    const items = Array.from({ length: 4 }, (_, j) => ({
      ...tool,
      toolCallId: `scene-${i}-${j}`,
      inputText: JSON.stringify({ title: `场景 ${i}-${j}`, code: 'x'.repeat(20000) }),
    }));
    history.push({ id: 'u' + i, role: 'user', items: [] }, { id: 'a' + i, role: 'agent', items });
  }
  history.push({ id: 'current', role: 'user', items: [] });
  const stream = (text: string) =>
    structuredClone({
      ...base,
      session: { ...base.session, messages: [...history, reply(text)] },
    });
  let current: typeof base = stream('');
  const first = groupTimelineBlocks(current.session.messages, true, current.view);
  const parse = vi.spyOn(JSON, 'parse');
  const stringify = vi.spyOn(JSON, 'stringify');
  for (let i = 1; i <= 20; i++) {
    current = shareSnapshot(current, stream('写'.repeat(i)));
    const blocks = groupTimelineBlocks(current.session.messages, true, current.view);
    expect(blocks.slice(0, 50).every((block, j) => block === first[j])).toBe(true);
    expect(blocks.at(-1)).toMatchObject({ finalText: '写'.repeat(i) });
  }
  expect(parse).not.toHaveBeenCalled();
  expect(stringify).not.toHaveBeenCalled();
});

it('插话未送达时上方仍在续写的回合保持生成中，结束后转为完成', () => {
  const agent: ChatMessageView = {
    id: 'agent',
    role: 'agent',
    turnId: 'turn',
    status: 'running',
    items: [{ kind: 'text', text: '添加背景音乐' }],
  };
  const messages: ChatMessageView[] = [
    { id: 'ask', role: 'user', turnId: 'turn', items: [{ kind: 'text', text: '你能做什么' }] },
    agent,
    { id: 'steer', role: 'user', items: [{ kind: 'text', text: '搜索' }] },
  ];
  expect(groupTimelineBlocks(messages, true)[1]).toMatchObject({ status: 'running' });
  expect(groupTimelineBlocks(messages, false)[1]).toMatchObject({ status: 'completed' });
  const next = groupTimelineBlocks([...messages, { ...agent, id: 'next' }], true);
  expect(next[1]).toMatchObject({ status: 'completed' });
  expect(next[3]).toMatchObject({ status: 'running' });
});
