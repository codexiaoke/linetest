import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ToolCallItem } from '@linetest/contracts';
import { deriveDirectorStages } from '../DirectorStageStrip';
import {
  formatToolCallDisplay,
  formatWorkDuration,
  groupTimelineBlocks,
  type ChatMessageView,
} from '../turn-timeline';
import { WorkLogGroup } from '../WorkLogGroup';

describe('turn-timeline & WorkLogGroup', () => {
  it('解析 Codex MCP 工具信封、过滤 Guardian Review 噪音，并将连续工具聚为无底色可折叠分组', () => {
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
            kind: 'text',
            text: '我会重新读取当前时间线，核对六段的时长和旁白。',
            createdAt: '2026-12-07T03:24:03.000Z',
          },
          {
            kind: 'tool_call',
            toolCallId: 'exec-1',
            title: 'linetest: get_work_outline',
            toolKind: 'execute',
            status: 'completed',
            inputText: JSON.stringify({
              server: 'linetest',
              tool: 'get_work_outline',
              arguments: {},
            }),
            outputText: JSON.stringify({
              result: { content: [{ type: 'text', text: '{"tracks":3}' }] },
            }),
            startedAt: '2026-12-07T03:24:04.000Z',
            completedAt: '2026-12-07T03:24:05.000Z',
          },
          {
            kind: 'tool_call',
            toolCallId: 'guardian_assessment:1',
            title: 'Guardian Review',
            toolKind: 'think',
            status: 'completed',
            outputText: 'Status: Approved',
          },
          {
            kind: 'tool_call',
            toolCallId: 'exec-2',
            title: 'linetest: inspect_clip',
            toolKind: 'execute',
            status: 'completed',
            inputText: JSON.stringify({
              server: 'linetest',
              tool: 'inspect_clip',
              arguments: { clipId: 'scene-3-queue' },
            }),
            outputText: JSON.stringify({
              result: { content: [{ type: 'text', text: '{"title":"03 · 限流缓冲队列"}' }] },
            }),
            startedAt: '2026-12-07T03:24:06.000Z',
            completedAt: '2026-12-07T03:24:07.000Z',
          },
          {
            kind: 'tool_call',
            toolCallId: 'guardian_assessment:2',
            title: 'Guardian Review',
            toolKind: 'think',
            status: 'completed',
            outputText: 'Status: Approved',
          },
          {
            kind: 'tool_call',
            toolCallId: 'exec-3',
            title: 'linetest: inspect_clip',
            toolKind: 'execute',
            status: 'completed',
            inputText: JSON.stringify({
              server: 'linetest',
              tool: 'inspect_clip',
              arguments: { clipId: 'scene-5-bench' },
            }),
            startedAt: '2026-12-07T03:24:08.000Z',
            completedAt: '2026-12-07T03:24:09.000Z',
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
    // 2 条通过的 Guardian Review 噪音被过滤，只留 1 条过程说明 + 3 条真实工具调用。
    expect(turn.workEntries).toHaveLength(4);
    expect(turn.workSections.map((sec) => sec.kind)).toEqual(['entry', 'tool_group']);
    expect(turn.summaryText).toBe('已查看作品大纲、已检查 2 个片段');
    expect(turn.elapsedMs).toBe(89_000);
    expect(formatWorkDuration(turn.elapsedMs ?? 0)).toBe('1 分 29 秒');

    // 已完成回合默认折叠为“工作了 1 分 29 秒”，且不使用带底色的 subtle 按钮。
    const collapsedHtml = renderToStaticMarkup(<WorkLogGroup turn={turn} />);
    expect(collapsedHtml).toContain('工作了 1 分 29 秒');
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain('data-variant="subtle"');
    expect(collapsedHtml).not.toContain('Guardian Review');

    // 展开态下渲染“过程说明 + 分组工具头（已查看作品大纲、已检查 2 个片段）+ 缩进子项”。
    const runningBlocks = groupTimelineBlocks(messages, true);
    const runningTurn = runningBlocks[1];
    expect(runningTurn?.kind).toBe('agent_turn');
    if (runningTurn?.kind !== 'agent_turn') return;
    const expandedHtml = renderToStaticMarkup(<WorkLogGroup turn={runningTurn} />);
    expect(expandedHtml).toContain('正在工作');
    expect(expandedHtml).toContain('我会重新读取当前时间线，核对六段的时长和旁白。');
    expect(expandedHtml).toContain('已查看作品大纲、已检查 2 个片段');
    expect(expandedHtml).toContain('已查看作品大纲');
    expect(expandedHtml).toContain('已检查片段 scene-3-queue');
    expect(expandedHtml).toContain('已检查片段 scene-5-bench');
    expect(expandedHtml).not.toContain('Guardian Review');
    expect(expandedHtml).not.toContain('data-variant="subtle"');
  });

  it('兼容工具名称映射、MCP 参数解包与失败高亮状态', () => {
    const display = formatToolCallDisplay({
      kind: 'tool_call',
      toolCallId: 'f1',
      title: 'linetest: preview',
      toolKind: 'execute',
      status: 'failed',
      inputText: JSON.stringify({
        server: 'linetest',
        tool: 'preview',
        arguments: { mode: 'frames', frameIndices: [0, 30] },
      }),
    });
    expect(display).toMatchObject({
      label: '抽取 2 帧画面失败',
      icon: 'frame',
      toolKey: 'preview.frames',
    });
    expect(display.displayInput).toContain('"frameIndices"');
  });

  it('思考行收起态统一显示“思考过程”，不泄露思维链首行原文片段', () => {
    const messages: ChatMessageView[] = [
      {
        id: 'u-think',
        role: 'user',
        turnId: 't-think',
        createdAt: '2026-12-07T06:44:00.000Z',
        items: [{ kind: 'text', text: '把片头缩短到 3 秒' }],
      },
      {
        id: 'a-think',
        role: 'agent',
        turnId: 't-think',
        createdAt: '2026-12-07T06:44:01.000Z',
        status: 'running',
        items: [
          {
            kind: 'thought',
            text: 'The user wants:\n1. Trim intro to 3s',
            createdAt: '2026-12-07T06:44:02.000Z',
          },
        ],
      },
    ];
    const blocks = groupTimelineBlocks(messages, true);
    const turn = blocks[1];
    expect(turn?.kind).toBe('agent_turn');
    if (turn?.kind !== 'agent_turn') return;
    const html = renderToStaticMarkup(<WorkLogGroup turn={turn} />);
    expect(html).toContain('思考过程');
    expect(html).not.toContain('The user wants:');
  });
});

function videoTool(
  name: string,
  status: ToolCallItem['status'],
  args: Record<string, unknown> = {},
): ToolCallItem {
  return {
    kind: 'tool_call',
    toolCallId: name + JSON.stringify(args),
    inputText: JSON.stringify(args),
    title: 'linetest: ' + name,
    toolKind: 'execute',
    status,
  };
}

it.each([
  ['request_from_user', { kind: 'pick_files' }, '请你选素材', '请你选素材'],
  ['request_from_user', { kind: 'record_voice' }, '请你录口播', '请你录口播'],
  ['request_from_user', { kind: 'transcribe_consent' }, '请你确认云端识别', '请你确认云端识别'],
  ['inspect_clip', { path: 'scenes/test.ts' }, '读取自定义画面源码', '读取自定义画面源码'],
  ['propose_narration', { mode: 'synthesize' }, '合成旁白配音', '合成旁白配音'],
  ['propose_auto_edit', { kind: 'audio_package' }, '生成底乐与微音效提案', '提交底乐与微音效提案'],
  ['propose_scene', { kind: 'template' }, '生成高光画面模板提案', '提交高光画面模板提案'],
  [
    'propose_auto_edit',
    { kind: 'portrait_reflow' },
    '生成 9:16 竖屏重排提案',
    '提交 9:16 竖屏重排提案',
  ],
  ['propose_auto_edit', { kind: 'silent_pacing' }, '生成静音字幕排时提案', '提交静音字幕排时提案'],
  [
    'propose_auto_edit',
    { kind: 'trim_capture_idles' },
    '生成录屏等待段裁剪提案',
    '提交录屏等待段裁剪提案',
  ],
] as const)('为 %s 区分运行、完成与失败的中文文案', (name, args, action, done) => {
  expect(formatToolCallDisplay(videoTool(name, 'pending', args)).label).toBe('正在' + action);
  expect(formatToolCallDisplay(videoTool(name, 'in_progress', args)).label).toBe('正在' + action);
  expect(formatToolCallDisplay(videoTool(name, 'completed', args)).label).toBe('已' + done);
  expect(formatToolCallDisplay(videoTool(name, 'failed', args)).label).toBe(action + '失败');
});

it('导演进度允许跳步，并从真实调用推导活跃、成功、失败和中止', () => {
  const calls = [
    videoTool('inspect_clip', 'completed', { path: 'scenes/test.ts' }),
    videoTool('propose_timeline_edit', 'completed'),
    videoTool('propose_scene', 'failed', { kind: 'template' }),
    videoTool('propose_narration', 'in_progress', { mode: 'synthesize' }),
    videoTool('preview', 'completed', { mode: 'frames' }),
  ];
  const messages: ChatMessageView[] = [{ id: 'turn', role: 'agent', items: calls }];
  const [running] = groupTimelineBlocks(messages, true);
  if (running?.kind !== 'agent_turn') throw new Error('缺少进行中的回合');
  expect(deriveDirectorStages(running)).toEqual([
    { label: '摸底', status: 'completed' },
    { label: '骨架', status: 'completed' },
    { label: '画面', status: 'failed' },
    { label: '配音', status: 'active' },
    { label: '混音', status: 'unseen' },
    { label: '自检', status: 'completed' },
  ]);
  const liveHtml = renderToStaticMarkup(<WorkLogGroup turn={running} showDirectorStages />);
  expect(liveHtml).toContain('处理中 1 项');
  expect(liveHtml).toContain('失败 1 项');
  expect(liveHtml).toContain('4 配音 · 进行中');

  const [interrupted] = groupTimelineBlocks(messages, false);
  if (interrupted?.kind !== 'agent_turn') throw new Error('缺少已结束的回合');
  expect(deriveDirectorStages(interrupted)[3]).toEqual({ label: '配音', status: 'interrupted' });

  const [done] = groupTimelineBlocks(
    [
      {
        id: 'done',
        role: 'agent',
        items: [
          videoTool('propose_narration', 'completed', { mode: 'synthesize' }),
          videoTool('propose_auto_edit', 'completed', { kind: 'audio_package' }),
        ],
      },
    ],
    false,
  );
  if (done?.kind !== 'agent_turn') throw new Error('缺少完成的回合');
  const html = renderToStaticMarkup(<WorkLogGroup turn={done} showDirectorStages />);
  expect(html).toContain('导演制作进度');
  expect(html).toContain('5 混音 · 已完成');
  expect(html).toContain('6 自检 · 未调用');
  expect(html).toContain('aria-expanded="false"');

  const [single] = groupTimelineBlocks(
    [
      {
        id: 'one',
        role: 'agent',
        items: [calls[0] ?? videoTool('preview', 'completed', { mode: 'frames' })],
      },
    ],
    false,
  );
  if (single?.kind !== 'agent_turn') throw new Error('缺少单工具回合');
  expect(deriveDirectorStages(single)).toEqual([]);

  const refreshDisplay = formatToolCallDisplay(
    videoTool('propose_scene', 'completed', { kind: 'refresh_templates' }),
  );
  expect(refreshDisplay.toolKey).toBe('propose_scene.refresh_templates');
  expect(refreshDisplay.label).toBe('已提议刷新模板运行时');
  const [refreshTurn] = groupTimelineBlocks(
    [
      {
        id: 'refresh-turn',
        role: 'agent',
        items: [
          videoTool('export', 'completed', { kind: 'preflight' }),
          videoTool('propose_scene', 'completed', { kind: 'refresh_templates' }),
        ],
      },
    ],
    false,
  );
  if (refreshTurn?.kind !== 'agent_turn') throw new Error('缺少刷新回合');
  expect(deriveDirectorStages(refreshTurn)[2]).toEqual({ label: '画面', status: 'completed' });
});
