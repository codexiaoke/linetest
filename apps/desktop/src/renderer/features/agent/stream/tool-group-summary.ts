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

function exportClauseText(products: string[]): string {
  if (products.length > 2) return `导出了 ${products.length} 类文件`;
  if (products.length === 1 && products[0] === '字幕') return '导出了字幕文件';
  return '导出了' + products.join('与');
}

function sceneClauseText(titles: string[], count: number): string {
  const first = titles[0];
  if (titles.length === 1 && first) {
    return count > 1 ? `制作并打磨了「${first}」` : `制作了「${first}」`;
  }
  if (titles.length > 1 && first) {
    return first.length <= 10
      ? `制作了「${first}」等 ${titles.length} 幕画面`
      : `制作了 ${titles.length} 幕画面`;
  }
  return count === 1 ? '制作了新画面' : `制作了 ${count} 个画面`;
}

function pushCreationClauses(m: ToolMetrics, clauses: SummaryClause[]): void {
  const add = (rank: number, firstIndex: number, text: string) =>
    clauses.push({ priority: 0, rank, firstIndex, text, icon: 'propose' });
  const {
    exports,
    scenes,
    narrations,
    align,
    audio,
    style,
    timeline,
    text,
    withdraw,
    imports,
    notes,
  } = m.totals;
  if (exports) add(0, exports.first, exportClauseText(m.exports));
  if (scenes) add(1, scenes.first, sceneClauseText(m.sceneTitles, scenes.count));
  if (narrations && align) {
    add(2, Math.min(narrations.first, align.first), '配好了旁白并对齐字幕');
  } else if (narrations) add(2, narrations.first, '配好了旁白声音');
  else if (align) add(2, align.first, '对齐了口播与字幕');
  if (audio) add(3, audio.first, '配好了音乐与音效');
  if (style) {
    const text = m.workTitle ? `标题改成了「${m.workTitle}」` : '调整了成片风格与调色';
    add(4, style.first, text);
  }
  if (timeline) add(5, timeline.first, '调整了时间轴');
  if (text) add(6, text.first, '整理了旁白文案');
  if (withdraw) add(7, withdraw.first, '处理了修改卡撤回请求');
  if (imports) add(8, imports.first, '引入了素材');
  if (notes) add(9, notes.first, '记录了视觉场记');
}

function pushPreviewClauses(m: ToolMetrics, clauses: SummaryClause[]): void {
  const add = (rank: number, firstIndex: number, text: string, icon: ToolIconCategory = 'frame') =>
    clauses.push({ priority: 1, rank, firstIndex, text, icon });
  const { preflight, previews, coverCandidates } = m.totals;
  if (preflight && previews) {
    add(0, Math.min(preflight.first, previews.first), '预览并完成了导出检查');
  } else if (preflight) {
    add(0, preflight.first, '完成了导出预检', 'read');
  } else if (previews) {
    const text =
      m.previewVideo && m.previewCheck
        ? '预览并检查了成片画面'
        : m.previewVideo
          ? '渲染了预览小样'
          : '检查了成片画面';
    add(1, previews.first, text);
  }
  if (coverCandidates) add(2, coverCandidates.first, '挑选了封面画面', 'read');
}

function pushReadClauses({ totals }: ToolMetrics, clauses: SummaryClause[]): void {
  const add = (rank: number, firstIndex: number, text: string, icon: ToolIconCategory = 'read') =>
    clauses.push({ priority: 2, rank, firstIndex, text, icon });
  const { guide, outline, clips, search, read, other, request, plan } = totals;
  if (guide) add(0, guide.first, '查阅了制作指南');
  if (outline && clips) add(1, Math.min(outline.first, clips.first), '查看了作品结构与片段');
  else if (outline) add(1, outline.first, '查看了作品概况');
  else if (clips) add(1, clips.first, `查看了 ${clips.count} 个片段`);
  for (const [key, label] of [
    ['media', '查看了素材'],
    ['templates', '查看了画面模板'],
    ['source', '查看了画面代码'],
    ['provenance', '核对了素材出处'],
    ['document', '读取了参考文稿'],
  ] as const) {
    const group = totals[key];
    if (group) add(1, group.first, label);
  }
  if (request) add(1, request.first, '向你发出了请求', 'tool');
  if (search) add(2, search.first, '检索了相关资料', 'search');
  if (plan) add(2, plan.first, '更新了制作计划', 'tool');
  if (read) add(3, read.first, '查阅了相关内容');
  if (other) add(4, other.first, `处理了 ${other.count} 项操作`, 'tool');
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
