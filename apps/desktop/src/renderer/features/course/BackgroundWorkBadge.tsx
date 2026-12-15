import type { CourseSnapshot, BackgroundWorkSummary, WorkbenchSnapshot } from '@linetest/contracts';
import { Badge } from '../../shared/ui';

const states = {
  running: ['制作中', 'accent'],
  waiting_user: ['待确认', 'warning'],
  completed: ['已完成', 'success'],
  failed: ['运行失败', 'danger'],
} as const;

/** 顶栏和课程共用宿主的状态，不按待审数量推断回合是否结束。 */
export function BackgroundWorkBadge({ status }: { status: BackgroundWorkSummary['status'] }) {
  const [label, tone] = states[status];
  return <Badge tone={tone}>{label}</Badge>;
}

function normalize(directory: string) {
  return directory.replaceAll('\\', '/').replace(/\/+$/u, '');
}

/** 只匹配完整目录，避免不同课程同名课节或相似路径串标。 */
export function episodeStatus(
  works: WorkbenchSnapshot['backgroundWorks'],
  directory: string | undefined,
) {
  if (!directory) return;
  const path = normalize(directory);
  return works.find((work) => normalize(work.workDirectory) === path)?.status;
}

export function episodeDirectory(
  courseDirectory: string,
  episode: CourseSnapshot['episodes'][number],
): string | undefined {
  if (!episode.exists) return undefined;
  return courseDirectory.replace(/[/\\]+$/, '') + '/' + episode.relativeDir;
}
