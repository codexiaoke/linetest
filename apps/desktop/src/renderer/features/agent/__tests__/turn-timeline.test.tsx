import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  formatToolCallDisplay,
  formatWorkDuration,
  groupTimelineBlocks,
  type ChatMessageView,
} from '../turn-timeline';
import { WorkLogGroup } from '../WorkLogGroup';

describe('turn-timeline & WorkLogGroup', () => {
  it('将同一回合的思考、过程过渡语和工具调用收入工作日志，只把最终回复与交互卡留在外层', () => {
    const messages: ChatMessageView[] = [
      {
        id: 'u1',
        role: 'user',
        turnId: 't1',
        createdAt: '2026-12-07T03:24:00.000Z',
        items: [{ kind: 'text', text: '查看当前作品大纲，给出节奏优化建议' }],
      },
      {
        id: 'a1',
        role: 'agent',
        turnId: 't1',
        createdAt: '2026-12-07T03:24:01.000Z',
        completedAt: '2026-12-07T03:25:29.000Z',
        status: 'completed',
        items: [
          {
            kind: 'thought',
            text: '**先读取工程大纲**\n确认六个镜头的分布和时长。',
            createdAt: '2026-12-07T03:24:02.000Z',
          },
          {
            kind: 'text',
            text: '我先查看当前作品的大纲和分段时长。',
            createdAt: '2026-12-07T03:24:03.000Z',
          },
          {
            kind: 'tool_call',
            toolCallId: 'tc-1',
            title: 'linetest__get_work_outline',
            name: 'get_work_outline',
            toolKind: 'read',
            status: 'completed',
            inputText: '{}',
            outputText: '{"tracks":3}',
            startedAt: '2026-12-07T03:24:04.000Z',
            completedAt: '2026-12-07T03:24:05.000Z',
          },
          {
            kind: 'tool_call',
            toolCallId: 'tc-2',
            title: 'inspect_clip',
            name: 'inspect_clip',
            toolKind: 'read',
            status: 'completed',
            inputText: '{"clipId":"scene-1-hero"}',
            outputText: '{"title":"01 · 片头总览"}',
            startedAt: '2026-12-07T03:24:06.000Z',
            completedAt: '2026-12-07T03:24:07.000Z',
          },
          {
            kind: 'text',
            text: '《一次请求的全链路旅程》全长约 36.2 秒，建议把片头压缩到 3 秒。',
            createdAt: '2026-12-07T03:25:29.000Z',
          },
        ],
      },
    ];

    const blocks = groupTimelineBlocks(messages, false);
    expect(blocks).toHaveLength(2);
    const turn = blocks[1];
    expect(turn?.kind).toBe('agent_turn');
    if (turn?.kind !== 'agent_turn') return;

    expect(turn.finalText).toBe('《一次请求的全链路旅程》全长约 36.2 秒，建议把片头压缩到 3 秒。');
    expect(turn.workEntries).toHaveLength(4);
    expect(turn.workEntries.map((e) => e.kind)).toEqual([
      'thought',
      'commentary',
      'tool_call',
      'tool_call',
    ]);
    expect(turn.summaryText).toBe('已查看 2 项');
    expect(turn.elapsedMs).toBe(89_000);
    expect(formatWorkDuration(turn.elapsedMs ?? 0)).toBe('1 分 29 秒');

    // 已完成回合默认折叠为“工作了 1 分 29 秒”。
    const collapsedHtml = renderToStaticMarkup(<WorkLogGroup turn={turn} />);
    expect(collapsedHtml).toContain('工作了 1 分 29 秒');
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain('已查看作品大纲');

    // 进行中回合自动展开工作日志汇总行、思考首行预览与工具活动行。
    const runningBlocks = groupTimelineBlocks(messages, true);
    const runningTurn = runningBlocks[1];
    expect(runningTurn?.kind).toBe('agent_turn');
    if (runningTurn?.kind !== 'agent_turn') return;
    const expandedHtml = renderToStaticMarkup(<WorkLogGroup turn={runningTurn} />);
    expect(expandedHtml).toContain('正在工作');
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain('已查看 2 项');
    expect(expandedHtml).toContain('先读取工程大纲');
    expect(expandedHtml).toContain('已查看作品大纲');
    expect(expandedHtml).toContain('已检查片段 scene-1-hero');
  });

  it('兼容工具名称映射与失败高亮状态', () => {
    const display = formatToolCallDisplay({
      kind: 'tool_call',
      toolCallId: 'f1',
      title: 'inspect_frames',
      name: 'inspect_frames',
      status: 'failed',
      inputText: '{"frames":[0,30]}',
    });
    expect(display).toEqual({ label: '抽取 2 帧画面失败', icon: 'frame' });
  });
});
