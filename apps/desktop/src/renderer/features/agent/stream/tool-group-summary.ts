import type {
  ToolIconCategory,
  ToolWorkEntry,
  WorkLogEntry,
  WorkLogSection,
} from './timeline-types';
import { collectToolMetrics, type ToolMetrics } from './tool-group-metrics';

interface SummaryClause {
  readonly priority: 0 | 1 | 2;
  readonly rank: number;
  readonly firstIndex: number;
  readonly text: string;
  readonly icon: ToolIconCategory;
}

function exportClauseText(m: ToolMetrics): string {
  if (m.exportVideo && m.exportSubs) return '导出了成片与字幕';
  if (m.exportVideo) return '导出了 MP4 成片';
  if (m.exportSubs) return '导出了字幕文件';
  return `导出了 ${m.exportCount} 项产物`;
}

function sceneClauseText(m: ToolMetrics): string {
  const first = m.sceneTitles[0];
  if (m.sceneTitles.length === 1 && first) {
    return m.sceneCalls > 1 ? `制作并打磨了「${first}」` : `制作了「${first}」`;
  }
  if (m.sceneTitles.length > 1 && first) {
    return first.length <= 10
      ? `制作了「${first}」等 ${m.sceneTitles.length} 幕画面`
      : `制作了 ${m.sceneTitles.length} 幕画面`;
  }
  return m.sceneCalls === 1 ? '制作了新画面' : `制作了 ${m.sceneCalls} 个画面`;
}

function voiceClauseText(m: ToolMetrics): string {
  if (m.voiceCount > 0 && m.voiceAlign) return '配好了旁白并对齐字幕';
  return m.voiceCount > 0 ? '配好了旁白声音' : '对齐了口播与字幕';
}

function pushCreationClauses(m: ToolMetrics, clauses: SummaryClause[]): void {
  const add = (rank: number, firstIndex: number, text: string) =>
    clauses.push({ priority: 0, rank, firstIndex, text, icon: 'propose' });
  if (m.exportCount > 0) add(0, m.exportFirst, exportClauseText(m));
  if (m.autoEditLabel) add(1, m.autoEditFirst, m.autoEditLabel);
  if (m.sceneCalls > 0) add(2, m.sceneFirst, sceneClauseText(m));
  if (m.voiceCount > 0 || m.voiceAlign) add(3, m.voiceFirst, voiceClauseText(m));
  if (m.audioPkg && m.effectCount > 0) {
    add(4, Math.min(m.audioPkgFirst, m.effectFirst), '配好了转场与音乐');
  } else if (m.audioPkg) {
    add(4, m.audioPkgFirst, '配好了音乐与音效');
  } else if (m.effectCount > 0) {
    add(4, m.effectFirst, '添加了转场与效果');
  }
  if (m.timelineEditCount > 0) add(5, m.timelineFirst, '调整了时间轴');
  if (m.narrationText) add(6, m.narrationTextFirst, '整理了旁白文案');
}

function pushPreviewClauses(m: ToolMetrics, clauses: SummaryClause[]): void {
  const add = (rank: number, firstIndex: number, text: string, icon: ToolIconCategory = 'frame') =>
    clauses.push({ priority: 1, rank, firstIndex, text, icon });
  if (m.preflight && (m.previewVideo || m.previewCheck)) {
    add(0, Math.min(m.preflightFirst, m.previewFirst), '预览并完成了导出检查');
  } else if (m.preflight) {
    add(0, m.preflightFirst, '完成了导出预检', 'read');
  } else if (m.previewVideo && m.previewCheck) {
    add(1, m.previewFirst, '预览并检查了成片画面');
  } else if (m.previewVideo) {
    add(1, m.previewFirst, '预览了动态效果');
  } else if (m.previewCheck) {
    add(1, m.previewFirst, '抽帧检查了画面');
  }
}

function pushReadClauses(m: ToolMetrics, clauses: SummaryClause[]): void {
  const add = (rank: number, firstIndex: number, text: string, icon: ToolIconCategory = 'read') =>
    clauses.push({ priority: 2, rank, firstIndex, text, icon });
  const hasWorkRead = m.outlineOrAsset || m.clipCount > 0;
  if (m.guideCount > 0 && hasWorkRead) {
    add(0, Math.min(m.guideFirst, m.workReadFirst), '查阅了制作指南与作品信息');
  } else if (m.guideCount > 0) {
    add(0, m.guideFirst, '查阅了制作指南');
  } else if (hasWorkRead) {
    const text =
      m.outlineOrAsset && m.clipCount > 0
        ? '查看了作品结构与片段'
        : m.outlineOrAsset
          ? '查看了作品大纲与素材'
          : `查看了 ${m.clipCount} 个片段`;
    add(1, m.workReadFirst, text);
  }
  if (m.searchCount > 0) add(2, m.searchFirst, '检索了相关资料', 'search');
  if (m.otherReads > 0 && !hasWorkRead && m.guideCount === 0) {
    add(3, m.otherReadFirst, '查阅了相关内容');
  }
  if (m.otherOps > 0) add(4, m.otherOpFirst, `处理了 ${m.otherOps} 项操作`, 'tool');
}

/**
 * 参考 T3 Code `summarizeToolGroup`（成果优先 + 对象去重 + 最多保留 2 项）：
 * 有创作成果时直接报成果，吞掉顺带的查规范、看大纲与抽帧；同一幕画面按幕名去重。
 */
export function summarizeToolGroupPresentation(tools: readonly ToolWorkEntry[]): {
  summary: string;
  icon: ToolIconCategory;
} {
  if (tools.length === 1 && tools[0]) return { summary: tools[0].label, icon: tools[0].icon };
  const activeTools = tools.filter((entry) => entry.active);
  const failedCount = tools.filter((entry) => entry.failed).length;
  const latestActive = activeTools[activeTools.length - 1];
  if (latestActive) {
    const suffix = failedCount > 0 ? `（${failedCount} 项未成功）` : '';
    return { summary: `${latestActive.label}${suffix}`, icon: latestActive.icon };
  }
  const metrics = collectToolMetrics(tools);
  const clauses: SummaryClause[] = [];
  pushCreationClauses(metrics, clauses);
  pushPreviewClauses(metrics, clauses);
  pushReadClauses(metrics, clauses);
  const bestPriority = clauses.reduce<number>(
    (min, clause) => Math.min(min, clause.priority),
    Infinity,
  );
  const chosen = clauses
    .filter((clause) => clause.priority === bestPriority)
    .sort((a, b) => a.rank - b.rank || a.firstIndex - b.firstIndex)
    .slice(0, 2)
    .sort((a, b) => a.firstIndex - b.firstIndex);
  const failureNote = failedCount > 0 ? `（${failedCount} 项未成功）` : '';
  const primary = chosen[0];
  if (!primary) {
    return {
      summary: failedCount > 0 ? `有 ${failedCount} 步未成功` : `完成了 ${tools.length} 步处理`,
      icon: 'tool',
    };
  }
  return { summary: chosen.map((c) => c.text).join('、') + failureNote, icon: primary.icon };
}

/** 将一组工具调用汇总成结果导向的简洁中文概括。 */
export function summarizeToolGroup(tools: readonly ToolWorkEntry[]): string {
  return summarizeToolGroupPresentation(tools).summary;
}

/** 统计整轮所有工具调用的概括文案。 */
export function summarizeWorkEntries(entries: readonly WorkLogEntry[]): string | undefined {
  const tools = entries.filter((e): e is ToolWorkEntry => e.kind === 'tool_call');
  return tools.length === 0 ? undefined : summarizeToolGroup(tools);
}

/** 将工作日志按连续工具调用切分为独立分组，思考/过程说明与工具组清晰分离。 */
export function buildWorkSections(entries: readonly WorkLogEntry[]): WorkLogSection[] {
  const sections: WorkLogSection[] = [];
  let pendingTools: ToolWorkEntry[] = [];
  const flushTools = () => {
    if (pendingTools.length === 0) return;
    const batch = pendingTools;
    pendingTools = [];
    const first = batch[0];
    const last = batch[batch.length - 1];
    const presentation = summarizeToolGroupPresentation(batch);
    sections.push({
      id: `group:${first?.id ?? 'tools'}`,
      kind: 'tool_group',
      summary: presentation.summary,
      icon: presentation.icon,
      entries: batch,
      createdAt: last?.createdAt ?? first?.createdAt,
      hasFailure: batch.some((t) => t.failed),
      active: batch.some((t) => t.active),
    });
  };
  for (const entry of entries) {
    if (entry.kind === 'tool_call') pendingTools.push(entry);
    else {
      flushTools();
      sections.push({ id: entry.id, kind: 'entry', entry });
    }
  }
  flushTools();
  return sections;
}
