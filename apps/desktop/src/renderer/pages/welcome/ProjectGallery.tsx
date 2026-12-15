import { useEffect, useState } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Film01Icon,
  Layers01Icon,
  PlusSignIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons';
import type { Send } from '../../shared/model';
import { Button, Icon } from '../../shared/ui';
import { GalleryHeader } from './GalleryHeader';
import { ProjectCard } from './ProjectCard';
import { FILTER_LABELS, toRecentProject, type ProjectFilter } from './recent-projects';
import type { WelcomeDialog } from './WelcomeLaunch';
import s from './WelcomePage.module.css';

/**
 * 欢迎页最近项目网格每页展示条数。
 * 容器最大宽度下网格为 4 列（minmax(252px, 1fr)），取 12 可在 4/3/2/1 列响应布局下均按整行铺满。
 */
export const RECENT_PROJECTS_PAGE_SIZE = 12;

function GalleryPagination({
  currentPage,
  totalPages,
  onPageChange,
}: {
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}) {
  return (
    <nav className={s.pagination} aria-label="最近项目分页">
      <Button
        variant="subtle"
        className={s.pageButton}
        disabled={currentPage <= 1}
        onClick={() => onPageChange(currentPage - 1)}
      >
        <Icon icon={ArrowLeft01Icon} size={14} />
        上一页
      </Button>
      <span className={s.pageStatus} aria-live="polite">
        第 <strong>{currentPage}</strong> / {totalPages} 页
      </span>
      <Button
        variant="subtle"
        className={s.pageButton}
        disabled={currentPage >= totalPages}
        onClick={() => onPageChange(currentPage + 1)}
      >
        下一页
        <Icon icon={ArrowRight01Icon} size={14} />
      </Button>
    </nav>
  );
}

function GalleryEmpty({
  search,
  category,
  isCourseFilter,
  onClearSearch,
  openDialog,
}: {
  search: string;
  category: ProjectFilter;
  isCourseFilter: boolean;
  onClearSearch: () => void;
  openDialog: (dialog: WelcomeDialog) => void;
}) {
  const icon = search ? Search01Icon : isCourseFilter ? Layers01Icon : Film01Icon;
  const heading = search
    ? '没有匹配的项目'
    : '暂无最近打开的' + (category === 'all' ? '作品或课程' : FILTER_LABELS[category]);
  return (
    <div className={s.empty}>
      <span className={s.emptyIcon} aria-hidden="true">
        <Icon icon={icon} size={22} />
      </span>
      <strong>{heading}</strong>
      {search ? (
        <Button variant="subtle" onClick={onClearSearch}>
          清空搜索
        </Button>
      ) : (
        <Button variant="primary" onClick={() => openDialog(isCourseFilter ? 'course' : '16:9')}>
          <Icon icon={PlusSignIcon} size={14} />
          {isCourseFilter ? '新建系列课程' : '开始创作'}
        </Button>
      )}
    </div>
  );
}

/** 最近打开的单集作品与系列课程分页画廊。 */
export function ProjectGallery({
  recentWorks,
  recentCourses,
  coverRevision,
  send,
  openDialog,
}: Pick<WorkbenchSnapshot, 'recentWorks' | 'recentCourses' | 'coverRevision'> & {
  send: Send;
  openDialog: (dialog: WelcomeDialog) => void;
}) {
  const [category, setCategory] = useState<ProjectFilter>('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const search = query.trim().toLowerCase();
  const projects = [
    ...recentWorks.map((item) => toRecentProject(item, 'work')),
    ...recentCourses.map((item) => toRecentProject(item, 'course')),
  ];
  const visibleProjects = projects
    .filter(
      (item) =>
        (category === 'all' || item.kind === category) &&
        (!search ||
          item.title.toLowerCase().includes(search) ||
          item.path.toLowerCase().includes(search)),
    )
    .sort(
      (a, b) =>
        (b.accessedAtMs ?? Number.MIN_SAFE_INTEGER) - (a.accessedAtMs ?? Number.MIN_SAFE_INTEGER),
    );

  const totalPages = Math.max(1, Math.ceil(visibleProjects.length / RECENT_PROJECTS_PAGE_SIZE));
  // 列表因移除条目或外部变更缩短时，渲染期即夹回末页，避免短暂落入空页并同步收敛状态。
  const currentPage = Math.min(Math.max(1, page), totalPages);
  useEffect(() => {
    if (page !== currentPage) setPage(currentPage);
  }, [page, currentPage]);

  const pageStart = (currentPage - 1) * RECENT_PROJECTS_PAGE_SIZE;
  const pageProjects = visibleProjects.slice(pageStart, pageStart + RECENT_PROJECTS_PAGE_SIZE);
  const selectCategory = (next: ProjectFilter) => {
    setCategory(next);
    setPage(1);
  };
  const updateQuery = (next: string) => {
    setQuery(next);
    setPage(1);
  };

  const now = new Date();
  const hasCourses = recentCourses.length > 0;
  const effectiveCategory: ProjectFilter = hasCourses ? category : 'all';
  const counts = { all: projects.length, work: recentWorks.length, course: recentCourses.length };

  return (
    <section className={s.library} aria-label="最近项目">
      <GalleryHeader
        hasCourses={hasCourses}
        effectiveCategory={effectiveCategory}
        counts={counts}
        query={query}
        send={send}
        onSelectCategory={selectCategory}
        onQueryChange={updateQuery}
        openDialog={openDialog}
      />
      {visibleProjects.length > 0 ? (
        <>
          <ul className={s.grid}>
            {pageProjects.map((item) => (
              <ProjectCard
                key={item.kind + ':' + item.path}
                item={item}
                now={now}
                send={send}
                coverRevision={coverRevision}
                showKindLabel={hasCourses}
              />
            ))}
          </ul>
          {totalPages > 1 && (
            <GalleryPagination
              currentPage={currentPage}
              totalPages={totalPages}
              onPageChange={setPage}
            />
          )}
        </>
      ) : (
        <GalleryEmpty
          search={search}
          category={category}
          isCourseFilter={effectiveCategory === 'course'}
          onClearSearch={() => updateQuery('')}
          openDialog={openDialog}
        />
      )}
    </section>
  );
}
