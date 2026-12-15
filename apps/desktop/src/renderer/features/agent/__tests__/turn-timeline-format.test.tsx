import { expect, it } from 'vitest';
import type { ToolCallItem } from '@linetest/contracts';
import { fixture } from '../../../shared/testing';
import {
  buildTurnCardSections,
  formatToolCallDisplay,
  groupTimelineBlocks,
} from '../stream/turn-timeline';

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
