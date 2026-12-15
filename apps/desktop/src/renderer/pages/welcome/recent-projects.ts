import type { RecentWorkEntry } from '@linetest/contracts';

export type ProjectKind = 'work' | 'course';
export type ProjectFilter = 'all' | ProjectKind;
export type RecentProject = RecentWorkEntry & {
  kind: ProjectKind;
  accessedAtMs: number | undefined;
};

export const FILTER_LABELS: Record<ProjectFilter, string> = {
  all: '全部',
  work: '单集作品',
  course: '系列课程',
};

/** 补齐项目类型与可排序时间戳；旧记录无时间时保持宿主顺序排在末尾。 */
export function toRecentProject(entry: RecentWorkEntry, kind: ProjectKind): RecentProject {
  const timestampMs = Date.parse(entry.updatedAt ?? '');
  return { ...entry, kind, accessedAtMs: Number.isNaN(timestampMs) ? undefined : timestampMs };
}

/** 格式化最近访问相对时间，供欢迎页项目卡片展示。 */
export function formatRelativeTime(
  accessedAtMs: number | undefined,
  now: Date,
): string | undefined {
  if (accessedAtMs === undefined) return undefined;
  const elapsedMinutes = Math.floor((now.getTime() - accessedAtMs) / 60_000);
  if (elapsedMinutes < 1) return '刚刚';

  const accessed = new Date(accessedAtMs);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (accessed.toDateString() === yesterday.toDateString()) return '昨天';
  if (elapsedMinutes < 60) return elapsedMinutes + ' 分钟前';
  if (elapsedMinutes < 1_440) return Math.floor(elapsedMinutes / 60) + ' 小时前';
  const elapsedDays = Math.floor(elapsedMinutes / 1_440);
  if (elapsedDays < 7) return elapsedDays + ' 天前';
  return accessed.getMonth() + 1 + '月' + accessed.getDate() + '日';
}
