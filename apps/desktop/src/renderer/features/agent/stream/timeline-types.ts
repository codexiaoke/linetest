import type { WorkbenchSnapshot } from '@linetest/contracts';

export type ChatMessageView = WorkbenchSnapshot['session']['messages'][number];
export type ChatItemViewData = ChatMessageView['items'][number];
export type ToolCallView = Extract<ChatItemViewData, { kind: 'tool_call' }>;
export type PlanView = Extract<ChatItemViewData, { kind: 'plan' }>;
export type InteractiveCardView = Exclude<
  ChatItemViewData,
  { kind: 'text' | 'thought' | 'tool_call' | 'plan' }
>;
export type ModificationCardData = Extract<InteractiveCardView, { kind: 'modification' }>['card'];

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
      readonly awaitingPermission?: boolean;
      readonly toolKey: string;
      readonly label: string;
      readonly targetName?: string | undefined;
      /** 批读按片段数汇总，封面只列候选时不算导出。 */
      readonly clipCount?: number;
      readonly coverCandidates?: boolean;
      readonly icon: ToolIconCategory;
      readonly displayInput?: string | undefined;
      readonly displayOutput?: string | undefined;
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

export type ToolWorkEntry = Extract<WorkLogEntry, { kind: 'tool_call' }>;

/** 工作日志内按时间顺序切分的展示分组：思考/计划单列，连续工具调用聚为可折叠分组。 */
export type WorkLogSection =
  | {
      readonly id: string;
      readonly kind: 'entry';
      readonly entry: Exclude<WorkLogEntry, ToolWorkEntry>;
    }
  | {
      readonly id: string;
      readonly kind: 'tool_group';
      readonly summary: string;
      readonly icon: ToolIconCategory;
      readonly entries: readonly ToolWorkEntry[];
      readonly createdAt?: string | undefined;
      readonly hasFailure: boolean;
      readonly active: boolean;
    };

export type TimelineBlock =
  | {
      readonly id: string;
      readonly kind: 'user';
      readonly references?: ChatMessageView['references'];
      readonly skills?: ChatMessageView['skills'];
      readonly attachments?: ChatMessageView['attachments'];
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
      readonly kind: 'subagent_wake';
      readonly taskIds: readonly string[];
      readonly summary: string;
      readonly createdAt?: string | undefined;
    }
  | {
      readonly id: string;
      readonly kind: 'agent_turn';
      readonly messageIds: readonly string[];
      readonly turnId?: string | undefined;
      readonly workEntries: readonly WorkLogEntry[];
      readonly workSections: readonly WorkLogSection[];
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

const ANTIGRAVITY_MCP_SCHEMA_RE = /[\\/]antigravity-cli[\\/]mcp[\\/]linetest[\\/][^\\/]+\.json$/i;

/** 排除 Codex 自审及 Antigravity 内部 MCP Schema 预读噪音，不污染用户可见的工作日志。 */
export function isInternalNoiseTool(item: ToolCallView): boolean {
  if (item.title === 'Guardian Review' || item.toolCallId.startsWith('guardian_assessment:')) {
    return true;
  }
  const locations = item.locations;
  return (
    item.toolKind === 'read' &&
    Boolean(locations?.length) &&
    (locations?.every((loc) => ANTIGRAVITY_MCP_SCHEMA_RE.test(loc)) ?? false)
  );
}

/** 计算两个 ISO 时间戳之间的非负毫秒差。 */
export function computeElapsedMs(startIso?: string, endIso?: string): number | undefined {
  if (!startIso || !endIso) return undefined;
  const s = Date.parse(startIso);
  const e = Date.parse(endIso);
  return Number.isFinite(s) && Number.isFinite(e) ? Math.max(0, e - s) : undefined;
}

const DIRECTIVE = String.raw`^[ \t]*::[\p{L}_][\p{L}\d_-]*`;
const CLOSED = new RegExp(
  DIRECTIVE + String.raw`\{(?:"[^"\n]*"|[^"}\n])*\}[ \t]*(?:\r?\n|$)?`,
  'gmu',
);
const UNFINISHED = new RegExp(DIRECTIVE + String.raw`(?:\{[^\n]*)?$(?![\s\S])`, 'mu');

/**
 * 移除导演写在行首的内部指令，后面紧跟正文时只去掉指令本身。流式输出到一半的指令也先隐藏，
 * 否则会先露出半截再消失，对话跟着跳动。正文、行内冒号及用户原话不受影响。
 */
export function stripDirectorDirectives(text: string): string {
  return text
    .replace(CLOSED, (directive) => {
      // 外部导演偶尔只用作品模板指令回复，保留读者可见的名称，不透出内部参数。
      if (!directive.trimStart().startsWith('::artifact-template{')) return '';
      const title = directive.match(/\b(?:title|displayName)="([^"\n]+)"/)?.[1];
      return (title ? '模板：' + title : '收到模板，暂不支持直接打开') + '\n';
    })
    .replace(UNFINISHED, '');
}
