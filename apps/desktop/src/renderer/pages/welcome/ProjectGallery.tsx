import { useState, type ReactNode } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { Film01Icon, Search01Icon } from '@hugeicons/core-free-icons';
import type { Send } from '../../shared/model';
import { Button, Icon } from '../../shared/ui';
import { GalleryHeader } from './GalleryHeader';
import { ProjectCard } from './ProjectCard';
import { toRecentProject, type ProjectFilter } from './recent-projects';
import type { WelcomeDialog } from './useLaunchShortcuts';
import s from './WelcomePage.module.css';

/** 最近打开的单集作品与系列课程按最近访问时间混排。 */
export function ProjectGallery({
  heading,
  recentWorks,
  recentCourses,
  coverRevision,
  send,
  openDialog,
}: Pick<WorkbenchSnapshot, 'recentWorks' | 'recentCourses' | 'coverRevision'> & {
  send: Send;
  heading: ReactNode;
  openDialog: (dialog: WelcomeDialog) => void;
}) {
  const [category, setCategory] = useState<ProjectFilter>('all');
  const [query, setQuery] = useState('');

  const search = query.trim().toLowerCase();
  const hasCourses = recentCourses.length > 0;
  // 最后一门课程移除后分类控件随之消失，列表也要立即回到全部作品。
  const effectiveCategory = hasCourses ? category : 'all';
  const projects = [
    ...recentWorks.map((item) => toRecentProject(item, 'work')),
    ...recentCourses.map((item) => toRecentProject(item, 'course')),
  ];
  const visibleProjects = projects
    .filter(
      (item) =>
        (effectiveCategory === 'all' || item.kind === effectiveCategory) &&
        (!search ||
          item.title.toLowerCase().includes(search) ||
          item.path.toLowerCase().includes(search)),
    )
    .sort(
      (a, b) =>
        (b.accessedAtMs ?? Number.MIN_SAFE_INTEGER) - (a.accessedAtMs ?? Number.MIN_SAFE_INTEGER),
    );

  const now = new Date();
  const counts = { all: projects.length, work: recentWorks.length, course: recentCourses.length };

  return (
    <section className={s.library} aria-label="最近项目">
      <GalleryHeader
        heading={heading}
        hasCourses={hasCourses}
        effectiveCategory={effectiveCategory}
        counts={counts}
        query={query}
        send={send}
        onSelectCategory={setCategory}
        onQueryChange={setQuery}
        openDialog={openDialog}
      />
      {visibleProjects.length > 0 ? (
        <ul className={s.grid}>
          {visibleProjects.map((item) => (
            <ProjectCard
              key={item.kind + ':' + item.path}
              item={item}
              now={now}
              send={send}
              coverRevision={coverRevision}
            />
          ))}
        </ul>
      ) : (
        <div className={s.empty}>
          <span className={s.emptyIcon} aria-hidden="true">
            <Icon icon={search ? Search01Icon : Film01Icon} size={22} />
          </span>
          <strong>{search ? '没有匹配的项目' : '暂无最近打开的单集作品'}</strong>
          {search ? (
            <Button variant="subtle" onClick={() => setQuery('')}>
              清空搜索
            </Button>
          ) : (
            <Button variant="subtle" onClick={() => openDialog('create')}>
              新建作品
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
