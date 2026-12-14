import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ToolCallItem } from '@linetest/contracts';
import { deriveDirectorStages } from '../DirectorStageStrip';
import {
  buildTurnCardSections,
  formatToolCallDisplay,
  formatWorkDuration,
  groupTimelineBlocks,
  isInternalNoiseTool,
  stripDirectorDirectives,
  type ChatMessageView,
} from '../turn-timeline';
import { fixture } from '../../../shared/testing';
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
    expect(turn.summaryText).toBe('查看了作品结构与片段');
    expect(turn.elapsedMs).toBe(89_000);
    expect(formatWorkDuration(turn.elapsedMs ?? 0)).toBe('1 分 29 秒');

    // 已完成回合默认折叠为“工作了 1 分 29 秒”，且不使用带底色的 subtle 按钮。
    const collapsedHtml = renderToStaticMarkup(<WorkLogGroup turn={turn} />);
    expect(collapsedHtml).toContain('工作了 1 分 29 秒');
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain('data-variant="subtle"');
    expect(collapsedHtml).not.toContain('Guardian Review');

    // 展开态下渲染“过程说明 + 分组工具头（已查看作品大纲、已检查 2 个片段）+ 缩进子项”。
    const { view } = fixture('base');
    if (view.status === 'empty') throw Error();
    const first = view.work.tracks[0]?.clips[0];
    if (!first) throw Error();
    const tracks = view.work.tracks.map((t) =>
      t.kind !== 'main'
        ? t
        : {
            ...t,
            clips: [
              { ...first, id: 'scene-3-queue', title: '限流缓冲队列' },
              { ...first, id: 'scene-5-bench', title: '测试结果' },
            ],
          },
    );
    const runningBlocks = groupTimelineBlocks(messages, true, {
      ...view,
      work: { ...view.work, tracks },
    });
    const runningTurn = runningBlocks[1];
    expect(runningTurn?.kind).toBe('agent_turn');
    if (runningTurn?.kind !== 'agent_turn') return;
    const expandedHtml = renderToStaticMarkup(<WorkLogGroup turn={runningTurn} />);
    expect(expandedHtml).toContain('正在工作');
    expect(expandedHtml).toContain('我会重新读取当前时间线，核对六段的时长和旁白。');
    expect(expandedHtml).toContain('查看了作品结构与片段');
    expect(expandedHtml).toContain('正在构思下一步…');
    // 无失败的连续工具组默认折叠，避免展开工作过程时连续工具刷屏。
    expect(expandedHtml).toMatch(/data-group-head="true"[^>]*aria-expanded="false"/);
    expect(expandedHtml).not.toContain('已查看「限流缓冲队列」 0:00–0:04');
    expect(expandedHtml).not.toMatch(/scene-3-queue|scene-5-bench|输入参数|返回结果|<pre/);
    expect(expandedHtml).not.toContain('Guardian Review');
    expect(expandedHtml).not.toContain('data-variant="subtle"');

    // 组内存在失败工具时默认展开子项，便于直接定位出错步骤；且不暴露「技术详情」或原始 JSON。
    const withFailureTurn = {
      ...runningTurn,
      workSections: runningTurn.workSections.map((section) =>
        section.kind === 'tool_group' ? { ...section, hasFailure: true } : section,
      ),
    };
    const failedGroupHtml = renderToStaticMarkup(<WorkLogGroup turn={withFailureTurn} />);
    expect(failedGroupHtml).toContain('已查看作品大纲');
    expect(failedGroupHtml).toContain('已查看「限流缓冲队列」 0:00–0:04');
    expect(failedGroupHtml).toContain('已查看「测试结果」 0:00–0:04');
    expect(failedGroupHtml).not.toContain('技术详情');
    expect(failedGroupHtml).not.toMatch(/scene-3-queue|scene-5-bench|输入参数|返回结果|<pre/);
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
  ['inspect_clip', { path: 'scenes/test.ts' }, '查看自定义画面', '查看自定义画面'],
  ['propose_narration', { mode: 'synthesize' }, '为旁白配音', '为旁白配音'],
  ['propose_auto_edit', { kind: 'audio_package' }, '配置背景音乐与音效', '配好背景音乐与音效'],
  ['propose_scene', { kind: 'template' }, '套用画面模板', '套用画面模板'],
  ['propose_auto_edit', { kind: 'portrait_reflow' }, '进行 9:16 竖屏重排', '完成 9:16 竖屏重排'],
  ['propose_auto_edit', { kind: 'silent_pacing' }, '安排字幕显示节奏', '排好字幕显示节奏'],
  ['propose_auto_edit', { kind: 'trim_capture_idles' }, '裁剪录屏停顿', '裁剪录屏停顿'],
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
    { label: '准备', status: 'completed' },
    { label: '剪辑', status: 'completed' },
    { label: '画面', status: 'failed' },
    { label: '配音', status: 'active' },
    { label: '调音', status: 'unseen' },
    { label: '检查', status: 'completed' },
  ]);
  const liveHtml = renderToStaticMarkup(<WorkLogGroup turn={running} showDirectorStages />);
  expect(liveHtml).toContain('正在为旁白配音（1 项未成功）');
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
  expect(html).toContain('5 调音 · 已完成');
  expect(html).toContain('6 检查 · 未开始');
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
  expect(refreshDisplay.label).toBe('已刷新画面模板');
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

it.each([
  ['get_work_outline', { includeAssets: true }],
  ['inspect_clip', { clipId: 'private-clip' }],
  ['inspect_clip', { clipId: 'private-clip', includeProvenance: true }],
  ['inspect_clip', { path: 'scenes/.staging/private-file.ts' }],
  ['inspect_asset', { assetId: 'private-asset' }],
  ['inspect_asset', { assetId: 'private-asset', frameAtSec: [1] }],
  ['search_assets', { query: 'private-query' }],
  ['read_skill', { name: 'private-skill' }],
  ['preview', { mode: 'frames', frameIndices: [5] }],
  ['preview', { mode: 'storyboard', clipId: 'private-clip' }],
  ['preview', { mode: 'video' }],
  ['propose_timeline_edit', { commands: [{ type: 'remove_clip', clipId: 'private-clip' }] }],
  ['propose_scene', { kind: 'primitive', clipId: 'private-clip' }],
  ['propose_scene', { kind: 'refresh_templates', clipIds: ['private-clip'] }],
  ['propose_custom_scene', { fileName: 'private-file.ts' }],
  ['propose_narration', { mode: 'text', clipId: 'private-clip' }],
  ['propose_narration', { mode: 'align', clipId: 'private-clip' }],
  ['propose_narration', { mode: 'synthesize', clipIds: ['private-clip', 'private-other'] }],
  ['propose_auto_edit', { kind: 'vlog_montage', assetIds: ['private-asset'] }],
  ['propose_auto_edit', { kind: 'talking_head_cut', assetId: 'private-asset' }],
  ['propose_auto_edit', { kind: 'storyboard_draft' }],
  ['add_media', { source: 'plugin', assetId: 'private-asset' }],
  ['add_media', { source: 'generate' }],
  ['withdraw_change_card', { cardId: 'ab12cd34-private-card' }],
  ['export', { kind: 'preflight' }],
  ['export', { kind: 'subtitles', format: 'vtt' }],
  ['export', { kind: 'video' }],
  ['search_media_library', { query: 'private-asset' }],
  ['search_stock_media', { query: 'private-asset' }],
] as const)('%s 的各状态只显示中文摘要', (name, args) => {
  for (const status of ['pending', 'in_progress', 'completed', 'failed'] as const) {
    const { label } = formatToolCallDisplay(videoTool(name, status, args));
    expect(label).toMatch(/[一-龥]/);
    expect(label).not.toMatch(/private-|\.staging|take|\w+_\w+/i);
    if (name === 'withdraw_change_card') expect(label).toContain('#ab12cd34');
  }
});

it('撤销申请待审时日志不误报已经撤回', () => {
  const call = videoTool('withdraw_change_card', 'completed', { cardId: 'ab12cd34-original' });
  expect(formatToolCallDisplay({ ...call, outputText: '{"status":"pending"}' }).label).toBe(
    '已提交撤销申请 #ab12cd34',
  );
});

it('日志用解析后的位置、片名、素材文件名和配音段数说明工作', () => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error();
  const assets = [
    {
      id: 'private-asset',
      sha256: 'a'.repeat(64),
      kind: 'video',
      location: { kind: 'external', path: 'C:\\private-path\\采访.mp4' },
      licenseStatus: 'owned',
    },
  ] as const;
  const display = (name: string, args: Record<string, unknown>) =>
    formatToolCallDisplay(videoTool(name, 'in_progress', args), {
      ...view,
      work: { ...view.work, assets },
    }).label;
  expect(display('inspect_asset', { assetId: 'private-asset' })).toBe('正在看素材「采访.mp4」');
  expect(display('inspect_clip', { clipId: 'intro' })).toBe('正在查看「说明卡」 0:00–0:04');
  expect(display('preview', { mode: 'storyboard', clipId: 'intro' })).toBe(
    '正在预览「说明卡」 0:00–0:04',
  );
  expect(display('preview', { mode: 'storyboard', startSec: 13, endSec: 20 })).toBe(
    '正在预览0:13–0:20 的画面',
  );
  expect(display('propose_narration', { mode: 'synthesize', clipIds: ['intro'] })).toBe(
    '正在为「说明卡」配音 · 0:00–0:04',
  );
  expect(
    display('propose_narration', { mode: 'synthesize', clipIds: ['intro', 'private-clip'] }),
  ).toBe('正在为 2 段旁白配音');
});

it.each(['read', 'edit', 'move', 'delete', 'execute', 'search', 'other'])(
  '外部工具 %s 不直接展示命令或路径',
  (toolKind) => {
    const item = {
      ...videoTool('private-name', 'completed', { command: 'add_clip' }),
      toolKind,
      locations: ['scenes/.staging/file.ts'],
    };
    expect(formatToolCallDisplay(item).label).not.toMatch(/private-|\.staging|add_clip/);
  },
);

it('过滤独占整行的导演指令，保留冒号、行内示例和用户原文', () => {
  const directive = '::browser-complete{title="x"}';
  const prose = '时间：12:30，示例 ' + directive;
  expect(stripDirectorDirectives('  ' + directive + '\r\n' + prose + '\n::名称{}')).toBe(
    prose + '\n',
  );
  expect(stripDirectorDirectives(directive + ' 在正文里')).toBe(directive + ' 在正文里');
  const [user, turn] = groupTimelineBlocks(
    [
      { id: 'u', role: 'user', items: [{ kind: 'text', text: directive }] },
      {
        id: 'a',
        role: 'agent',
        items: [
          { kind: 'text', text: directive + '\n正在检查' },
          { kind: 'text', text: '成片完成' },
          { kind: 'text', text: directive },
        ],
      },
    ],
    false,
  );
  expect(user).toMatchObject({ text: directive });
  expect(turn).toMatchObject({ finalText: '成片完成', workEntries: [{ text: '正在检查' }] });
});

it('自审按完整标题或 guardian_assessment 前缀过滤，失败和进行中也不进入工作日志、汇总和阶段进度', () => {
  const review: ToolCallItem = {
    kind: 'tool_call',
    toolCallId: 'check',
    title: 'Guardian Review',
    status: 'failed',
    inputText: JSON.stringify({ tool: 'get_work_outline', arguments: {} }),
  };
  expect(isInternalNoiseTool(review)).toBe(true);
  expect(isInternalNoiseTool({ ...review, title: 'guardian review' })).toBe(false);
  expect(
    isInternalNoiseTool({ ...review, toolCallId: 'guardian_assessment:9', title: '安全审查' }),
  ).toBe(true);
  const ordinary = {
    ...review,
    toolCallId: 'tool-123',
    status: 'completed' as const,
    title: 'Guardian Review Notes',
  };
  expect(isInternalNoiseTool(ordinary)).toBe(false);
  const [turn] = groupTimelineBlocks(
    [
      {
        id: 'a',
        role: 'agent',
        items: [
          ordinary,
          review,
          { kind: 'text', text: '完成' },
          { ...review, toolCallId: 'next', status: 'in_progress' },
        ],
      },
    ],
    true,
  );
  if (turn?.kind !== 'agent_turn') throw Error('缺少导演回复');
  expect(turn.finalText).toBe('完成');
  expect(turn.workEntries).toHaveLength(1);
  expect(turn.hasFailure).toBe(false);
  expect(turn.summaryText).toBe('已查看作品大纲');
  expect(deriveDirectorStages(turn)[0]?.status).toBe('completed');
});

it('工作记录只把同调用 ID 的待确认工具标为等你确认', () => {
  const tool: ToolCallItem = {
    kind: 'tool_call',
    title: 'echo ok',
    toolKind: 'execute',
    toolCallId: 'run',
    status: 'in_progress',
  };
  for (const [toolCallId, status, waiting] of [
    ['run', 'pending', true],
    ['other', 'pending', false],
    [undefined, 'pending', false],
    ['run', 'cancelled', false],
  ] as const) {
    const [turn] = groupTimelineBlocks(
      [
        { id: 'call', role: 'agent', items: [tool] },
        {
          id: 'request',
          role: 'agent',
          items: [
            {
              kind: 'permission',
              requestId: 'approve',
              toolCallId,
              description: 'echo ok',
              options: [{ id: 'allow_once', label: 'Allow' }],
              response: { status },
            },
          ],
        },
      ],
      true,
    );
    if (turn?.kind !== 'agent_turn') throw Error();
    const html = renderToStaticMarkup(<WorkLogGroup turn={turn} />);
    expect(html.includes('等你确认')).toBe(waiting);
    expect(html.includes('data-waiting="true"')).toBe(waiting);
    expect(html.includes('正在执行操作')).toBe(!waiting);
  }
});

it('自动接受模式下连续相邻的同标题已结案方案合并为一条历史方案', () => {
  const mk = (cardId: string, planId: string) => ({
    kind: 'modification' as const,
    card: {
      cardId,
      summary: '提交 ' + cardId,
      status: 'accepted' as const,
      commands: [],
      stagingScenePaths: [],
      tunableParams: [],
      plan: { id: planId, title: '银行卡限额科普', index: 1, dependsOn: [] },
    },
  });
  const sections = buildTurnCardSections(
    [mk('c1', 'p1'), mk('c2', 'p2'), mk('c3', 'p3')],
    new Map(),
  );
  expect(sections).toHaveLength(1);
  expect(sections[0]?.kind).toBe('whole_plan');
  if (sections[0]?.kind === 'whole_plan') {
    expect(sections[0].cards.map((c) => c.cardId)).toEqual(['c1', 'c2', 'c3']);
  }
});

it('工作日志区分新画面标题、动态预览时间段与批量片段查看', () => {
  const custom = formatToolCallDisplay({
    kind: 'tool_call',
    toolCallId: 'c1',
    title: 'linetest: propose_custom_scene',
    status: 'completed',
    inputText: JSON.stringify({
      server: 'linetest',
      tool: 'propose_custom_scene',
      arguments: { clipTitle: '第三幕 · 资金流向' },
    }),
  });
  expect(custom.label).toBe('已制作画面「第三幕 · 资金流向」');

  const preview = formatToolCallDisplay({
    kind: 'tool_call',
    toolCallId: 'p1',
    title: 'linetest: preview',
    status: 'completed',
    inputText: JSON.stringify({
      server: 'linetest',
      tool: 'preview',
      arguments: { mode: 'video', startSec: 0, endSec: 28 },
    }),
  });
  expect(preview.label).toBe('已预览 0:00–0:28 动态效果');

  const batch = formatToolCallDisplay({
    kind: 'tool_call',
    toolCallId: 'i1',
    title: 'linetest: inspect_clip',
    status: 'completed',
    inputText: JSON.stringify({
      server: 'linetest',
      tool: 'inspect_clip',
      arguments: { clipIds: ['v1', 'v2', 'v3'] },
    }),
  });
  expect(batch.label).toBe('已查看 3 个片段');
});

it('分组摘要按成果优先并按幕名去重，吞掉顺带的查阅与抽帧噪音', () => {
  const [turn] = groupTimelineBlocks(
    [
      {
        id: 'a-smart',
        role: 'agent',
        items: [
          videoTool('get_work_outline', 'completed'),
          videoTool('preview', 'completed', { mode: 'frames', frameIndices: [0, 30] }),
          videoTool('propose_custom_scene', 'completed', { clipTitle: '挂断、核实、止付' }),
          videoTool('inspect_clip', 'completed', { path: 'scenes/act5.ts' }),
          videoTool('propose_custom_scene', 'completed', { clipTitle: '挂断、核实、止付' }),
          videoTool('propose_timeline_edit', 'completed', {
            commands: [{ type: 'add_transition', clipId: 'c1', transition: { type: 'whip_pan' } }],
          }),
          videoTool('propose_auto_edit', 'completed', { kind: 'audio_package' }),
          videoTool('preview', 'completed', { mode: 'video', startSec: 0, endSec: 28 }),
        ],
      },
    ],
    false,
  );
  if (turn?.kind !== 'agent_turn') throw Error();
  expect(turn.summaryText).toBe('制作并打磨了「挂断、核实、止付」、配好了转场与音乐');
  expect(turn.workSections[0]?.kind === 'tool_group' && turn.workSections[0].icon).toBe('propose');
});

it('自动接受的修改卡默认不展示，需用户确认的待审卡、定稿锁拦截卡与请求卡仍展示', () => {
  const autoCard = {
    kind: 'modification' as const,
    card: {
      cardId: 'auto-1',
      summary: '自动生效修改',
      status: 'accepted' as const,
      autoAccepted: true,
      commands: [],
      stagingScenePaths: [],
      tunableParams: [],
    },
  };
  const legacyAccepted = {
    kind: 'modification' as const,
    card: {
      cardId: 'legacy-1',
      summary: '旧自动生效修改',
      status: 'accepted' as const,
      commands: [],
      stagingScenePaths: [],
      tunableParams: [],
    },
  };
  const pendingConfirm = {
    kind: 'modification' as const,
    card: {
      cardId: 'pending-1',
      summary: '需要确认的对齐修改',
      status: 'pending' as const,
      commands: [],
      stagingScenePaths: [],
      tunableParams: [],
    },
  };
  const lockedCard = {
    kind: 'modification' as const,
    card: {
      cardId: 'locked-1',
      summary: '受定稿锁阻挡的修改',
      status: 'blocked_by_lock' as const,
      commands: [],
      stagingScenePaths: [],
      tunableParams: [],
    },
  };
  const sections = buildTurnCardSections(
    [autoCard, legacyAccepted, pendingConfirm, lockedCard],
    new Map(),
    undefined,
    true,
  );
  expect(sections.map((s) => s.key)).toEqual(['pending-1', 'locked-1']);

  // 即使切回逐项审批模式，标记 autoAccepted 的历史卡仍不刷屏，人工接受的卡照常保留。
  const approvalSections = buildTurnCardSections(
    [autoCard, legacyAccepted],
    new Map(),
    undefined,
    false,
  );
  expect(approvalSections).toHaveLength(1);
  expect(approvalSections[0]?.kind).toBe('settled_group');
});
