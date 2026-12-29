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

it('从 MCP 信封识别真实工具和抽帧秒数，失败时保留参数详情', () => {
  const display = formatToolCallDisplay({
    ...videoTool('execute', 'failed'),
    inputText: JSON.stringify({
      server: 'linetest',
      tool: 'preview_canvas',
      arguments: { atSec: [0, 1, 2] },
    }),
  });
  expect(display).toMatchObject({
    label: '抽检 3 帧画布画面失败',
    icon: 'frame',
    toolKey: 'preview_canvas.frames',
  });
  expect(JSON.parse(display.displayInput ?? '')).toEqual({ atSec: [0, 1, 2] });
});

const assetId = 'private-asset';
const clipId = 'private-clip';
const folderId = 'private-folder';
const relativePath = 'private-path/file.txt';
const templateId = 'html_kinetic_headline';
const audio = { op: 'set_audio', ducking: true };
const style = { op: 'set_style', aspectRatio: '9:16' };
const note = { summary: 'private-note' };

const labelCases: [string, Record<string, unknown>, string, string?][] = [
  ['inspect_work', {}, '读取作品与素材概况'],
  ['inspect_work', { includeAssets: false }, '查看作品大纲'],
  ['inspect_work.skill', { skill: 'private-skill' }, '查阅制作指南'],
  ['inspect_work.skill', { skills: [{ name: 'private-skill' }] }, '查阅制作指南'],
  ['inspect_work.skill', { listSkills: true, templateId }, '查阅制作指南'],
  ['inspect_work.templates', { templateId }, '查看画面模板'],
  ['inspect_work.templates', { templateQuery: '' }, '查看画面模板'],
  ['inspect_work.source', { path: 'scenes/.staging/private-file.ts' }, '查看画面代码'],
  ['inspect_work.source', { clipId, includeSource: true }, '查看画面代码'],
  ['inspect_work.provenance', { source: 'private-source' }, '核对素材出处'],
  ['inspect_work.provenance', { clipId, includeProvenance: true }, '核对素材出处'],
  ['inspect_work.clips', { clipId, includeSource: false }, '查看这段内容'],
  ['inspect_work.clips', { clipIds: ['a', 'b', 'c'] }, '查看 3 个片段'],
  [
    'inspect_media.import.local',
    { importFrom: { source: 'local', folderId, relativePath } },
    '引入本地素材',
  ],
  [
    'inspect_media.import.plugin',
    { importFrom: { source: 'plugin', pluginId: 'p', itemId: 'a' } },
    '引入素材入库',
  ],
  [
    'inspect_media.import.generate',
    { importFrom: { source: 'generate', prompt: 'private-prompt' } },
    '生成配图并入库',
  ],
  ['inspect_media.search', { query: 'private-query' }, '搜索素材台词与场记'],
  ['inspect_media.notes', { assetId, visualNote: note }, '记录素材的视觉场记'],
  ['inspect_media.notes', { assetId, shotNotes: { '0': note } }, '记录素材的视觉场记'],
  ['inspect_media.doc', { folderId, relativePath }, '读取参考文稿'],
  ['inspect_media.frames', { assetId, framesAtSec: [0, 1] }, '查看素材的原片画面'],
  ['inspect_media.frames', { assetId, frameAtSec: 0 }, '查看素材的原片画面'],
  ['inspect_media', { assetId }, '查看素材'],
  ['inspect_media', { assetId, retryAnalysis: true }, '分析素材'],
  ['write_scene', { code: 'private-code', title: '开场' }, '编写画面「开场」'],
  ['write_scene.template', { templateId, title: '结尾' }, '套用画面模板「结尾」'],
  [
    'edit_timeline.withdraw',
    { withdrawCardId: '#ab12cd34-private', reason: '改稿' },
    '撤回修改卡 #ab12cd34',
  ],
  ['edit_timeline.audio', { ops: [audio, audio] }, '配置背景音乐与音效', '配好背景音乐与音效'],
  ['edit_timeline.style', { ops: [style, style] }, '调整成片风格与调色'],
  [
    'edit_timeline.style',
    { ops: [{ op: 'set_style', title: '海边日落', titleByUser: true }] },
    '把标题改为「海边日落」',
  ],
  [
    'edit_timeline.style',
    { ops: [{ op: 'set_style', title: '海边日落', visualTheme: {} }] },
    '把标题改为「海边日落」并调整成片风格',
  ],
  ['edit_timeline', { ops: [audio, style] }, '编排时间轴（2 项操作）'],
  ['edit_timeline', { ops: [{ op: 'place_media', assetId }] }, '放入素材'],
  [
    'speak_narration.align',
    { alignOnly: true, synthesize: false, clipIds: [clipId] },
    '对齐口播与字幕',
  ],
  [
    'speak_narration.text',
    { synthesize: false, items: [{ text: 'private-text' }] },
    '整理旁白文案',
  ],
  ['speak_narration', { items: [{ text: '一' }, { text: '二' }] }, '合成 2 句旁白配音'],
  ['speak_narration', { clipIds: [clipId, 'private-other'] }, '为 2 段旁白合成配音'],
  ['preview_canvas.video', { video: true, rangeSec: [0, 28] }, '渲染 0:00–0:28 预览小样'],
  ['preview_canvas.frames', { atSec: [0, 1, 2] }, '抽检 3 帧画布画面'],
  ['preview_canvas.storyboard', { batch: [{ atSec: [0] }, { rangeSec: [1, 2] }] }, '抽检 2 组画面'],
  ['preview_canvas.storyboard', {}, '预览全片分镜'],
  ['preview_canvas.storyboard', { rangeSec: [13, 20] }, '预览 0:13–0:20 的分镜'],
  ['ask_user.pick_files', { kind: 'pick_files' }, '请你选素材'],
  ['ask_user.record_voice', { kind: 'record_voice' }, '请你录口播'],
  ['ask_user.transcribe_consent', { kind: 'transcribe_consent' }, '请你确认云端识别'],
  ['ask_user.form', { kind: 'form' }, '请你确认几项偏好'],
  ['ask_user.confirm', { kind: 'confirm', purpose: 'start' }, '请你确认'],
  ['export_work.preflight', { kind: 'preflight' }, '执行导出预检', '完成导出预检'],
  ['export_work.video', {}, '提交 MP4 导出任务', '提交 MP4 导出任务'],
  ['export_work.video', { kind: 'video', layer: 'overlay' }, '提交透明包装 MOV 导出任务'],
  ['export_work.subtitles', { kind: 'subtitles' }, '导出 SRT 字幕'],
  ['export_work.subtitles', { kind: 'subtitles', format: 'vtt' }, '导出 VTT 字幕'],
  ['export_work.cover', { kind: 'cover' }, '挑选封面画面'],
  ['export_work.cover', { kind: 'cover', atSec: 0, title: '开场' }, '导出封面'],
  ['export_work.publish_text', { kind: 'publish_text' }, '导出发布文案'],
  ['search_media_library', { query: 'private-query' }, '搜索本地素材'],
  ['search_stock_media', { query: 'private-query' }, '检索在线素材库'],
  ['web_search', { query: 'private-query' }, '搜索网页'],
  ['web_fetch', { url: 'https://private-url' }, '阅读网页'],
  ['update_plan', { entries: [] }, '更新制作计划'],
];

it.each(labelCases)('%s 按入参区分操作和运行、完成、失败状态', (toolKey, args, action, done) => {
  const name = toolKey.split('.')[0] ?? '';
  for (const [status, label] of [
    ['pending', '正在' + action],
    ['in_progress', '正在' + action],
    ['completed', '已' + (done ?? action)],
    ['failed', action + '失败'],
  ] as const) {
    const display = formatToolCallDisplay(videoTool(name, status, args));
    expect(display).toMatchObject({ toolKey, label });
    if (toolKey === 'inspect_media.search') expect(display.icon).toBe('search');
  }
});

it('自动接受的改名不出现在修改卡里，折叠的汇总行要写出最后定下的标题', () => {
  const rename = (title: string, status: ToolCallItem['status'] = 'completed') =>
    videoTool('edit_timeline', status, { ops: [{ op: 'set_style', title, visualTheme: {} }] });
  const items = [
    videoTool('inspect_work', 'completed'),
    rename('海边'),
    rename('海边日落'),
    rename('没改成', 'failed'),
  ];
  const [turn] = groupTimelineBlocks([{ id: 'title', role: 'agent', items }], false);
  if (turn?.kind !== 'agent_turn') throw Error();
  expect(turn.summaryText).toBe('标题改成了「海边日落」（1 项未成功）');
});

it('撤销申请待审时日志不误报已经撤回', () => {
  const call = videoTool('edit_timeline', 'completed', { withdrawCardId: 'ab12cd34-original' });
  const outputText = JSON.stringify({
    result: { content: [{ type: 'text', text: '{"status":"pending"}' }] },
  });
  expect(formatToolCallDisplay({ ...call, outputText }).label).toBe('已提交撤销申请 #ab12cd34');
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
  expect(display('inspect_media', { assetId })).toBe('正在查看素材「采访.mp4」');
  expect(display('inspect_media', { assetId, framesAtSec: [0] })).toBe(
    '正在查看素材「采访.mp4」的原片画面',
  );
  expect(display('inspect_media', { assetId, visualNote: note })).toBe(
    '正在记录素材「采访.mp4」的视觉场记',
  );
  expect(display('inspect_work', { clipIds: ['intro'] })).toBe('正在查看「说明卡」 0:00–0:04');
  expect(display('write_scene', { clipId: 'intro', templateId })).toBe(
    '正在套用画面模板「说明卡」',
  );
  expect(display('write_scene', { clipId: 'intro', code: 'test', title: '新标题' })).toBe(
    '正在编写画面「新标题」',
  );
  expect(display('write_scene', { clipId: 'intro', edits: [{ find: '甲', replace: '乙' }] })).toBe(
    '正在修改画面「说明卡」',
  );
  expect(
    display('write_scene', {
      clipId: 'intro',
      title: '新版',
      edits: [{ find: '甲', replace: '乙' }],
    }),
  ).toBe('正在修改画面「说明卡」');
  expect(display('preview_canvas', { clipId: 'intro' })).toBe(
    '正在预览「说明卡」 0:00–0:04 的分镜',
  );
  expect(display('preview_canvas', { video: true, clipId: 'intro' })).toBe(
    '正在渲染「说明卡」预览小样',
  );
  expect(display('speak_narration', { clipIds: ['intro'] })).toBe(
    '正在为「说明卡」合成配音 · 0:00–0:04',
  );
  expect(display('edit_timeline', { ops: [{ op: 'place_media', assetId }] })).toBe(
    '正在放入素材「采访.mp4」',
  );
  for (const [op, action] of [
    ['update_clip', '调整'],
    ['split_clip', '拆分'],
    ['remove_clip', '移除'],
  ] as const) {
    expect(display('edit_timeline', { ops: [{ op, clipId: 'intro', atSec: 1 }] })).toBe(
      '正在' + action + '「说明卡」 0:00–0:04',
    );
  }
  expect(display('edit_timeline', { commands: [{ type: 'remove_clip', clipId: 'intro' }] })).toBe(
    '正在调整 · 删除「说明卡」',
  );
});

it('无可读标题时不泄露内部编号、路径或画面代码，也不把占位名计作幕名', () => {
  for (const title of [clipId, 'scenes/.staging/private-file.ts', 'write_scene', undefined]) {
    const display = formatToolCallDisplay(
      videoTool('write_scene', 'completed', { title, clipId, code: 'private-code' }),
    );
    expect(display.label).toBe('已编写画面');
    expect(display.targetName).toBeUndefined();
  }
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

it('分组摘要按成果优先并按幕名去重，吞掉顺带的查阅与抽帧噪音', () => {
  const [turn] = groupTimelineBlocks(
    [
      {
        id: 'a-smart',
        role: 'agent',
        items: [
          videoTool('inspect_work', 'completed'),
          videoTool('preview_canvas', 'completed', { atSec: [0, 1] }),
          videoTool('write_scene', 'completed', { title: '挂断、核实、止付', code: 'test' }),
          videoTool('inspect_work', 'completed', { path: 'scenes/act5.ts' }),
          videoTool('write_scene', 'completed', { title: '挂断、核实、止付', templateId }),
          videoTool('edit_timeline', 'completed', { ops: [audio] }),
          videoTool('preview_canvas', 'completed', { video: true, rangeSec: [0, 28] }),
        ],
      },
    ],
    false,
  );
  if (turn?.kind !== 'agent_turn') throw Error();
  expect(turn.summaryText).toBe('制作并打磨了「挂断、核实、止付」、配好了音乐与音效');
  expect(turn.workSections[0]?.kind === 'tool_group' && turn.workSections[0].icon).toBe('propose');
});

it('分组按片段数汇总，区分素材入库、配音对齐、封面选帧与正式导出', () => {
  const summarize = (...items: ToolCallItem[]) => {
    const [turn] = groupTimelineBlocks([{ id: 'summary', role: 'agent', items }], false);
    if (turn?.kind !== 'agent_turn') throw Error();
    return turn.summaryText;
  };
  expect(
    summarize(
      videoTool('write_scene', 'completed', { title: '片头', code: '初稿' }),
      videoTool('write_scene', 'completed', { clipId, edits: [{ find: '甲', replace: '乙' }] }),
    ),
  ).toBe('制作并打磨了「片头」');
  expect(
    summarize(
      videoTool('inspect_work', 'completed', { clipIds: ['a', 'b', 'c'] }),
      videoTool('inspect_work', 'completed', { clipId: 'd' }),
    ),
  ).toBe('查看了 4 个片段');
  expect(
    summarize(
      videoTool('inspect_media', 'completed', {
        importFrom: { source: 'local', folderId, relativePath },
      }),
      videoTool('inspect_media', 'completed', { assetId, visualNote: note }),
    ),
  ).toBe('引入了素材、记录了视觉场记');
  expect(
    summarize(
      videoTool('speak_narration', 'completed', { clipIds: [clipId] }),
      videoTool('speak_narration', 'completed', { alignOnly: true, clipIds: [clipId] }),
      videoTool('write_scene', 'failed', { title: '失败幕', code: 'test' }),
    ),
  ).toBe('配好了旁白并对齐字幕（1 项未成功）');
  expect(
    summarize(
      videoTool('export_work', 'completed', { kind: 'cover' }),
      videoTool('export_work', 'completed', { kind: 'preflight' }),
    ),
  ).toBe('挑选了封面画面、完成了导出预检');
  expect(
    summarize(
      videoTool('preview_canvas', 'completed', { video: true }),
      videoTool('export_work', 'completed', { kind: 'cover', atSec: 0, title: '海边' }),
      videoTool('export_work', 'completed', { kind: 'publish_text' }),
    ),
  ).toBe('导出了封面与发布文案');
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
  const manual = {
    ...autoCard,
    card: { ...autoCard.card, cardId: 'manual', autoAccepted: false },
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
    [autoCard, legacyAccepted, manual, pendingConfirm, lockedCard],
    new Map(),
    undefined,
    true,
  );
  expect(sections.map((s) => s.key)).toEqual(['settled:manual', 'pending-1', 'locked-1']);

  // 即使切回逐项审批模式，标记 autoAccepted 的历史卡仍不刷屏，人工接受的卡照常保留。
  const approvalSections = buildTurnCardSections(
    [autoCard, legacyAccepted, manual],
    new Map(),
    undefined,
    false,
  );
  expect(approvalSections).toHaveLength(1);
  expect(approvalSections[0]).toMatchObject({
    kind: 'settled_group',
    cards: [legacyAccepted.card, manual.card],
  });
});
