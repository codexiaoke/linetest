import type { WorkbenchSnapshot } from '@linetest/contracts';

export type ChatMessageView = WorkbenchSnapshot['session']['messages'][number];
export type ChatItemViewData = ChatMessageView['items'][number];
export type ToolCallView = Extract<ChatItemViewData, { kind: 'tool_call' }>;
export type PlanView = Extract<ChatItemViewData, { kind: 'plan' }>;
export type InteractiveCardView = Exclude<
  ChatItemViewData,
  { kind: 'text' | 'thought' | 'tool_call' | 'plan' }
>;

export type ToolIconCategory =
  'read' | 'command' | 'edit' | 'search' | 'frame' | 'propose' | 'tool';

export type WorkLogEntry =
  | {
      readonly id: string;
      readonly kind: 'thought';
      readonly text: string;
      readonly preview: string;
      readonly createdAt?: string | undefined;
    }
  | {
      readonly id: string;
      readonly kind: 'commentary';
      readonly text: string;
      readonly preview: string;
      readonly createdAt?: string | undefined;
    }
  | {
      readonly id: string;
      readonly kind: 'tool_call';
      readonly tool: ToolCallView;
      readonly label: string;
      readonly icon: ToolIconCategory;
      readonly failed: boolean;
      readonly active: boolean;
      readonly createdAt?: string | undefined;
    }
  | {
      readonly id: string;
      readonly kind: 'plan';
      readonly plan: PlanView;
      readonly createdAt?: string | undefined;
    };

export type TimelineBlock =
  | {
      readonly id: string;
      readonly kind: 'user';
      readonly text: string;
      readonly createdAt?: string | undefined;
    }
  | {
      readonly id: string;
      readonly kind: 'system';
      readonly text: string;
      readonly createdAt?: string | undefined;
    }
  | {
      readonly id: string;
      readonly kind: 'agent_turn';
      readonly workEntries: readonly WorkLogEntry[];
      readonly finalText: string;
      readonly cards: readonly InteractiveCardView[];
      readonly startedAt?: string | undefined;
      readonly completedAt?: string | undefined;
      readonly elapsedMs: number | undefined;
      readonly status: 'running' | 'completed' | 'interrupted' | 'failed';
      readonly summaryText: string | undefined;
      readonly hasFailure: boolean;
    };

/** 将毫秒耗时格式化为 T3 Code 风格的中文时长（如“28 秒”“1 分 29 秒”）。 */
export function formatWorkDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分`;
}

/** 将 ISO 时间戳格式化为紧凑的本地 24 小时制 HH:MM。 */
export function formatClockTime(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return undefined;
  const date = new Date(ms);
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

/** 提取思考或过程发言的首行纯文本预览，剥离常见 Markdown 标记。 */
export function singleLinePreview(text: string, fallback = '思考过程'): string {
  const firstLine = text
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s*)/, '')
        .replace(/[*_`~]/g, '')
        .trim(),
    )
    .find((line) => line.length > 0);
  return firstLine || fallback;
}

function normalizeToolName(raw: string | undefined): string {
  if (!raw) return '';
  const cleaned = raw.trim().replace(/^[a-z0-9_-]+(?:__|\.|\/)/i, '');
  return cleaned.toLowerCase();
}

function tryParseJson(raw: string | undefined): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function shortPath(path: string): string {
  const parts = path.split('/').filter(Boolean);
  if (parts.length <= 3) return path;
  return parts.slice(-3).join('/');
}

/** 将 ACP 工具调用格式化为可读中文活动行与语义图标类别。 */
export function formatToolCallDisplay(item: ToolCallView): {
  label: string;
  icon: ToolIconCategory;
} {
  const running = item.status === 'pending' || item.status === 'in_progress';
  const failed = item.status === 'failed';
  const verb = (ing: string, done: string, err: string) => (failed ? err : running ? ing : done);
  const name = normalizeToolName(item.name) || normalizeToolName(item.title);
  const input = tryParseJson(item.inputText);

  if (name === 'get_work_outline') {
    return { label: verb('正在查看作品大纲', '已查看作品大纲', '查看作品大纲失败'), icon: 'read' };
  }
  if (name === 'inspect_clip') {
    const clipId = typeof input?.clipId === 'string' ? input.clipId : '';
    const target = clipId ? `片段 ${clipId}` : '片段详情';
    return {
      label: verb(`正在检查${target}`, `已检查${target}`, `检查${target}失败`),
      icon: 'read',
    };
  }
  if (name === 'inspect_frames') {
    const frames = Array.isArray(input?.frames) ? input.frames.length : 0;
    const target = frames > 0 ? ` ${frames} 帧画面` : '画面帧';
    return {
      label: verb(`正在抽取${target}`, `已抽取${target}`, `抽取${target}失败`),
      icon: 'frame',
    };
  }
  if (name === 'query_provenance') {
    return {
      label: verb('正在查询出处绑定', '已查询出处绑定', '查询出处绑定失败'),
      icon: 'search',
    };
  }
  if (name === 'propose_timeline_edit') {
    return {
      label: verb('正在生成时间轴修改提案', '已提交时间轴修改提案', '时间轴修改提案失败'),
      icon: 'propose',
    };
  }
  if (name === 'propose_effect') {
    return {
      label: verb('正在生成特效与转场提案', '已提交特效与转场提案', '特效与转场提案失败'),
      icon: 'propose',
    };
  }
  if (name === 'propose_primitive_scene') {
    return {
      label: verb('正在生成原理画面提案', '已提交原理画面提案', '原理画面提案失败'),
      icon: 'propose',
    };
  }
  if (name === 'propose_narration') {
    return {
      label: verb('正在生成旁白提案', '已提交旁白提案', '旁白提案失败'),
      icon: 'propose',
    };
  }
  if (name === 'search_media_library') {
    const q =
      typeof input?.query === 'string' && input.query.trim() ? `“${input.query.trim()}”` : '';
    return {
      label: verb(`正在检索本地素材库${q}`, `已检索本地素材库${q}`, `检索素材库失败`),
      icon: 'search',
    };
  }

  const kind = (item.toolKind ?? '').toLowerCase();
  const loc = item.locations?.[0];
  if (kind === 'read') {
    const target = loc ? shortPath(loc) : item.title;
    return {
      label: verb(`正在读取 ${target}`, `已读取 ${target}`, `读取失败 ${target}`),
      icon: 'read',
    };
  }
  if (kind === 'execute') {
    const cmd =
      typeof input?.command === 'string' && input.command.trim()
        ? input.command.trim()
        : item.title;
    return { label: cmd, icon: 'command' };
  }
  if (kind === 'edit' || kind === 'delete' || kind === 'move') {
    const target = loc ? shortPath(loc) : item.title;
    return {
      label: verb(`正在修改 ${target}`, `已修改 ${target}`, `修改失败 ${target}`),
      icon: 'edit',
    };
  }
  if (kind === 'search') {
    return {
      label: verb(`正在搜索 ${item.title}`, `已搜索 ${item.title}`, `搜索失败 ${item.title}`),
      icon: 'search',
    };
  }
  return { label: item.title || item.name || '调用工具', icon: 'tool' };
}

/** 统计当前回合内工具调用概况，作为折叠日志首行汇总（如“已查看 4 项和已运行 2 条命令”）。 */
export function summarizeWorkEntries(entries: readonly WorkLogEntry[]): string | undefined {
  const tools = entries.filter(
    (e): e is Extract<WorkLogEntry, { kind: 'tool_call' }> => e.kind === 'tool_call',
  );
  if (tools.length === 0) return undefined;
  let reads = 0;
  let commands = 0;
  let frames = 0;
  let proposes = 0;
  let edits = 0;
  let searches = 0;
  let others = 0;
  for (const t of tools) {
    if (t.icon === 'read') reads++;
    else if (t.icon === 'command') commands++;
    else if (t.icon === 'frame') frames++;
    else if (t.icon === 'propose') proposes++;
    else if (t.icon === 'edit') edits++;
    else if (t.icon === 'search') searches++;
    else others++;
  }
  const parts: string[] = [];
  if (reads > 0) parts.push(`已查看 ${reads} 项`);
  if (frames > 0) parts.push(`已抽帧 ${frames} 次`);
  if (searches > 0) parts.push(`已检索 ${searches} 次`);
  if (commands > 0) parts.push(`已运行 ${commands} 条命令`);
  if (edits > 0) parts.push(`已修改 ${edits} 处`);
  if (proposes > 0) parts.push(`已提议 ${proposes} 项修改`);
  if (others > 0) parts.push(`已调用 ${others} 个工具`);
  return parts.join('、');
}

function computeElapsedMs(startIso?: string, endIso?: string): number | undefined {
  if (!startIso || !endIso) return undefined;
  const s = Date.parse(startIso);
  const e = Date.parse(endIso);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return undefined;
  return Math.max(0, e - s);
}

/**
 * 将平铺的会话消息按回合归组（兼容无 turnId/时间戳的历史消息）：
 * - 已完成回合里，最终回复之前的思考、工具调用与中间过渡句统一收进可折叠工作日志；
 * - 交互卡（修改卡、权限确认、澄清表单）始终保留在工作日志外层可见。
 */
export function groupTimelineBlocks(
  messages: readonly ChatMessageView[],
  prompting: boolean,
): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  let pendingAgent: ChatMessageView[] = [];
  let lastUserCreatedAt: string | undefined;

  const flushAgentTurn = (isTailTurn: boolean) => {
    if (pendingAgent.length === 0) return;
    const group = pendingAgent;
    pendingAgent = [];

    const flatItems: { msgId: string; index: number; item: ChatItemViewData; msgTime?: string }[] =
      [];
    for (const msg of group) {
      msg.items.forEach((item, index) => {
        flatItems.push({
          msgId: msg.id,
          index,
          item,
          ...(msg.createdAt ? { msgTime: msg.createdAt } : {}),
        });
      });
    }

    const active = isTailTurn && prompting;
    const lastToolIndex = flatItems.reduce(
      (last, entry, i) =>
        entry.item.kind === 'tool_call' || entry.item.kind === 'plan' ? i : last,
      -1,
    );
    const lastTextIndex = flatItems.reduce(
      (last, entry, i) => (entry.item.kind === 'text' && entry.item.text.trim() ? i : last),
      -1,
    );

    // 正在执行的回合若最后一段文本之后紧跟工具调用，该文本属于过程过渡语，待最终答复到达再外显；
    // 已结束的回合始终保留最后一段非空文本作为正式回复，它之前的所有过程发言归入工作日志。
    const terminalTextIndex = active && lastToolIndex > lastTextIndex ? -1 : lastTextIndex;

    const workEntries: WorkLogEntry[] = [];
    const cards: InteractiveCardView[] = [];
    let finalText = '';

    for (let i = 0; i < flatItems.length; i++) {
      const entry = flatItems[i];
      if (!entry) continue;
      const { msgId, index, item, msgTime } = entry;
      const id = `${msgId}:${index}`;
      switch (item.kind) {
        case 'thought':
          if (item.text.trim()) {
            workEntries.push({
              id,
              kind: 'thought',
              text: item.text,
              preview: singleLinePreview(item.text, '思考过程'),
              createdAt: item.createdAt ?? msgTime,
            });
          }
          break;
        case 'tool_call': {
          const display = formatToolCallDisplay(item);
          workEntries.push({
            id: `${msgId}:${item.toolCallId}`,
            kind: 'tool_call',
            tool: item,
            label: display.label,
            icon: display.icon,
            failed: item.status === 'failed',
            active: item.status === 'pending' || item.status === 'in_progress',
            createdAt: item.completedAt ?? item.startedAt ?? msgTime,
          });
          break;
        }
        case 'plan':
          if (item.entries.length > 0) {
            workEntries.push({
              id,
              kind: 'plan',
              plan: item,
              createdAt: item.updatedAt ?? msgTime,
            });
          }
          break;
        case 'text':
          if (i === terminalTextIndex) {
            finalText = item.text;
          } else if (item.text.trim()) {
            workEntries.push({
              id,
              kind: 'commentary',
              text: item.text,
              preview: singleLinePreview(item.text, '过程说明'),
              createdAt: item.createdAt ?? msgTime,
            });
          }
          break;
        default:
          cards.push(item);
          break;
      }
    }

    const firstMsg = group[0];
    const lastMsg = group[group.length - 1];
    const startedAt = lastUserCreatedAt ?? firstMsg?.createdAt;
    const completedAt = active ? undefined : (lastMsg?.completedAt ?? lastMsg?.createdAt);
    const rawStatus = lastMsg?.status;
    const status: 'running' | 'completed' | 'interrupted' | 'failed' = active
      ? 'running'
      : rawStatus === 'interrupted' || rawStatus === 'failed'
        ? rawStatus
        : 'completed';
    const hasFailure = workEntries.some((e) => e.kind === 'tool_call' && e.failed);

    blocks.push({
      id: firstMsg?.turnId ?? firstMsg?.id ?? 'turn',
      kind: 'agent_turn',
      workEntries,
      finalText,
      cards,
      startedAt,
      completedAt,
      elapsedMs: computeElapsedMs(startedAt, completedAt),
      status,
      summaryText: summarizeWorkEntries(workEntries),
      hasFailure,
    });
  };

  for (const msg of messages) {
    if (msg.role === 'agent') {
      pendingAgent.push(msg);
      continue;
    }
    flushAgentTurn(false);
    const text = msg.items
      .flatMap((it) => (it.kind === 'text' ? [it.text] : []))
      .join('\n')
      .trim();
    if (msg.role === 'user') {
      lastUserCreatedAt = msg.createdAt;
      blocks.push({ id: msg.id, kind: 'user', text, createdAt: msg.createdAt });
    } else if (text) {
      blocks.push({ id: msg.id, kind: 'system', text, createdAt: msg.createdAt });
    }
  }
  flushAgentTurn(true);

  return blocks;
}
