import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { VideoToolSchemas, type ToolCallItem } from '@linetest/contracts';
import { fixture } from '../../../shared/testing';
import { deriveDirectorStages, deriveTurnResourceStats } from '../stream/DirectorStageStrip';
import {
  formatWorkDuration,
  groupTimelineBlocks,
  isInternalNoiseTool,
  stripDirectorDirectives,
  type ChatMessageView,
} from '../stream/turn-timeline';
import { WorkLogGroup } from '../stream/WorkLogGroup';
import { renderDirector } from './agent-panel-harness';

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
            title: 'linetest: inspect_work',
            toolKind: 'execute',
            status: 'completed',
            inputText: JSON.stringify({
              server: 'linetest',
              tool: 'inspect_work',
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
            title: 'linetest: inspect_work',
            toolKind: 'execute',
            status: 'completed',
            inputText: JSON.stringify({
              server: 'linetest',
              tool: 'inspect_work',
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
            title: 'linetest: inspect_work',
            toolKind: 'execute',
            status: 'completed',
            inputText: JSON.stringify({
              server: 'linetest',
              tool: 'inspect_work',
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

    // 展开态下渲染“过程说明 + 分组工具头（已读取作品与素材概况、已检查 2 个片段）+ 缩进子项”。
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
    expect(expandedHtml).not.toContain('data-reserved');
    // 工具运行时保留同一行的高度，避免对话在工具切换间上下跳动。
    const activeHtml = renderToStaticMarkup(
      <WorkLogGroup
        turn={{
          ...runningTurn,
          workEntries: runningTurn.workEntries.map((entry) =>
            entry.kind === 'tool_call' ? { ...entry, active: true } : entry,
          ),
        }}
      />,
    );
    expect(activeHtml).toMatch(/data-reserved="true"[^>]*>.*正在构思下一步…/);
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
    expect(failedGroupHtml).toContain('已读取作品与素材概况');
    expect(failedGroupHtml).toContain('已查看「限流缓冲队列」 0:00–0:04');
    expect(failedGroupHtml).toContain('已查看「测试结果」 0:00–0:04');
    expect(failedGroupHtml).not.toContain('技术详情');
    expect(failedGroupHtml).not.toMatch(/scene-3-queue|scene-5-bench|输入参数|返回结果|<pre/);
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

it('导演面板按内置工具名和真实入参展示当前操作，不显示代码或原始工具名', () => {
  const base = fixture('base');
  const args = VideoToolSchemas.write_scene.input.parse({
    clipId: 'intro',
    code: '<p>private-code</p>',
  });
  const items = [
    videoTool('inspect_work', 'completed'),
    { ...videoTool('write_scene', 'in_progress', args), name: 'write_scene', title: '执行中' },
  ];
  const html = renderDirector({
    ...base,
    session: {
      ...base.session,
      prompting: true,
      messages: [{ id: 'builtin', role: 'agent', items }],
    },
  });
  expect(html).toContain('正在编写画面「说明卡」');
  expect(html).not.toMatch(/private-code|write_scene|inspect_work/);
});

it('导演进度允许跳步，并从真实调用推导活跃、成功、失败和中止', () => {
  const calls = [
    videoTool('inspect_work', 'completed', { path: 'scenes/test.ts' }),
    videoTool('edit_timeline', 'completed', { ops: [{ op: 'remove_clip', clipId: 'intro' }] }),
    videoTool('write_scene', 'failed', { templateId: 'html_kinetic_headline' }),
    videoTool('speak_narration', 'in_progress', { items: [{ text: '开场' }] }),
    videoTool('preview_canvas', 'completed', { atSec: [0] }),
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
  expect(liveHtml).toContain('正在合成 1 句旁白配音（1 项未成功）');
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
          videoTool('speak_narration', 'completed', { clipIds: ['intro'] }),
          videoTool('edit_timeline', 'completed', { ops: [{ op: 'set_audio', ducking: true }] }),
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
        items: [calls[0] ?? videoTool('preview_canvas', 'completed', { atSec: [0] })],
      },
    ],
    false,
  );
  if (single?.kind !== 'agent_turn') throw new Error('缺少单工具回合');
  expect(deriveDirectorStages(single)).toEqual([]);
});

it('按真实调用 ID 统计制作次数，文案、对齐、预检和封面选帧不计入产出', () => {
  const scene = videoTool('write_scene', 'completed', { code: 'scene' });
  const items = [
    videoTool('ask_user', 'completed', { kind: 'pick_files' }),
    videoTool('inspect_media', 'completed', { importFrom: { source: 'generate', prompt: '海边' } }),
    videoTool('speak_narration', 'completed', { synthesize: false }),
    videoTool('edit_timeline', 'completed', { ops: [{ op: 'set_style' }] }),
    scene,
    scene,
    videoTool('write_scene', 'completed', {
      clipId: 'intro',
      edits: [{ find: '甲', replace: '乙' }],
    }),
    videoTool('write_scene', 'completed', { templateId: 'html_kinetic_headline' }),
    videoTool('speak_narration', 'completed', { alignOnly: true }),
    videoTool('speak_narration', 'completed', { items: [{ text: '一' }, { text: '二' }] }),
    videoTool('edit_timeline', 'completed', { ops: [{ op: 'set_audio' }] }),
    videoTool('preview_canvas', 'completed'),
    videoTool('preview_canvas', 'completed', { atSec: [0, 1] }),
    videoTool('preview_canvas', 'completed', { video: true }),
    { ...videoTool('export_work', 'pending'), toolCallId: 'preflight' },
    { ...videoTool('export_work', 'completed', { kind: 'preflight' }), toolCallId: 'preflight' },
    videoTool('export_work', 'completed', { kind: 'cover' }),
    videoTool('export_work', 'completed', { kind: 'cover', atSec: 0, title: '海边' }),
    videoTool('export_work', 'completed', { kind: 'subtitles' }),
    videoTool('export_work', 'completed', { kind: 'publish_text' }),
    videoTool('export_work', 'completed'),
  ];
  const [turn] = groupTimelineBlocks([{ id: 'stats', role: 'agent', items }], false);
  if (turn?.kind !== 'agent_turn') throw Error();
  expect(deriveDirectorStages(turn).map((s) => s.status)).toEqual(Array(6).fill('completed'));
  const stats = ['画面 3', '配音 1', '审片 3', '导出 4'];
  expect(deriveTurnResourceStats(turn)).toEqual(stats);
  expect(renderToStaticMarkup(<WorkLogGroup turn={turn} showDirectorStages />)).toContain(
    stats.join(' · '),
  );
});

it.each([
  ['inspect_work', { templateId: 'html_kinetic_headline' }, '准备'],
  ['inspect_media', { query: '日落' }, '准备'],
  ['ask_user', { kind: 'form' }, '准备'],
  ['web_fetch', { url: 'https://example.com' }, '准备'],
  ['update_plan', { entries: [] }, '准备'],
  ['search_stock_media', { query: '日落' }, '准备'],
  ['edit_timeline', { withdrawCardId: 'abc12345' }, '剪辑'],
  ['speak_narration', { synthesize: false }, '剪辑'],
  ['edit_timeline', { ops: [{ op: 'set_style' }] }, '画面'],
  ['write_scene', { code: 'scene' }, '画面'],
  ['speak_narration', { alignOnly: true }, '配音'],
  ['edit_timeline', { ops: [{ op: 'set_audio' }] }, '调音'],
  ['preview_canvas', { rangeSec: [0, 4] }, '检查'],
  ['export_work', { kind: 'publish_text' }, '检查'],
] as const)('%s 的子操作只点亮对应阶段', (name, args, label) => {
  const [turn] = groupTimelineBlocks(
    [{ id: 'live', role: 'agent', items: [videoTool(name, 'in_progress', args)] }],
    true,
  );
  if (turn?.kind !== 'agent_turn') throw Error();
  expect(deriveDirectorStages(turn).filter((stage) => stage.status !== 'unseen')).toEqual([
    { label, status: 'active' },
  ]);
});

it('过滤行首的导演指令，保留冒号、行内示例和用户原文', () => {
  expect(stripDirectorDirectives('::artifact-template{title="分镜稿"}')).toContain('分镜稿');
  const directive = '::browser-complete{title="x"}';
  const prose = '时间：12:30，示例 ' + directive;
  expect(stripDirectorDirectives('  ' + directive + '\r\n' + prose + '\n::名称{}')).toBe(
    prose + '\n',
  );
  expect(stripDirectorDirectives(directive + '《晨光入杯》已剪完')).toBe('《晨光入杯》已剪完');
  expect(stripDirectorDirectives('::a{title="带 } 的标题"}完成')).toBe('完成');
  // 流式输出逐字到达，任何一刻都不能露出半截指令。
  for (let end = 3; end <= directive.length; end++)
    expect(stripDirectorDirectives('好了\n' + directive.slice(0, end))).toBe('好了\n');
  expect(stripDirectorDirectives('::未写完{\n后面还有正文')).toBe('::未写完{\n后面还有正文');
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

it.each([
  ['start', false, '完整稿\n\n画面方案\n\n请确认上面的稿子'],
  ['polish', false, '画面方案\n\n请确认上面的稿子'],
  ['start', true, '请确认上面的稿子'],
] as const)('%s 确认卡所指的内容留在折叠日志外，生成中 %s', (purpose, prompting, finalText) => {
  const confirm = {
    kind: 'user_request',
    requestId: 'r',
    status: 'done',
    reason: '约 60 秒',
    request: { type: 'confirm', purpose },
  } as const;
  const items = [
    { kind: 'text', text: '完整稿' },
    videoTool('edit_timeline', 'completed', { ops: [{ op: 'set_style' }] }),
    { kind: 'text', text: '画面方案' },
    videoTool('ask_user', 'completed', { kind: 'confirm', purpose }),
    confirm,
    { kind: 'text', text: '请确认上面的稿子' },
  ] as const;
  const [turn] = groupTimelineBlocks([{ id: purpose, role: 'agent', items }], prompting);
  if (turn?.kind !== 'agent_turn') throw Error();
  expect(turn.finalText).toBe(finalText);
  const hidden = turn.workEntries.flatMap((e) => (e.kind === 'commentary' ? [e.text] : []));
  expect([...hidden, ...finalText.split('\n\n')]).toEqual([
    '完整稿',
    '画面方案',
    '请确认上面的稿子',
  ]);
  expect(turn.cards).toEqual([confirm]);
});

it('被引导分开的前半段按最后一次活动计时，不足一秒不显示 0 秒', () => {
  const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  const elapsed = (completedAt: string) => {
    const tool: ToolCallItem = {
      kind: 'tool_call',
      toolCallId: 'look',
      title: '查看作品',
      status: 'completed',
      startedAt: at(1),
      completedAt,
    };
    const [, turn] = groupTimelineBlocks(
      [
        { id: 'u', role: 'user', createdAt: at(0), items: [{ kind: 'text', text: '剪一下' }] },
        { id: 'a', role: 'agent', createdAt: at(0), items: [tool] },
        { id: 's', role: 'user', createdAt: at(9), items: [{ kind: 'text', text: '补一句' }] },
      ],
      false,
    );
    if (turn?.kind !== 'agent_turn') throw Error();
    return renderToStaticMarkup(<WorkLogGroup turn={turn} />);
  };
  expect(elapsed(at(7))).toContain('工作了 7 秒');
  expect(elapsed(at(0))).toContain('工作了不到 1 秒');
});

it('自审按完整标题或 guardian_assessment 前缀过滤，失败和进行中也不进入工作日志、汇总和阶段进度', () => {
  const review: ToolCallItem = {
    kind: 'tool_call',
    toolCallId: 'check',
    title: 'Guardian Review',
    status: 'failed',
    inputText: JSON.stringify({ tool: 'inspect_work', arguments: {} }),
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
  expect(turn.summaryText).toBe('已读取作品与素材概况');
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
