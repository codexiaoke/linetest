import {
  FolderOpenIcon,
  Layers01Icon,
  PlusSignIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons';
import type { Send } from '../../shared/model';
import { Button, DropdownMenu, Icon, SegmentedControl, TextField } from '../../shared/ui';
import { FILTER_LABELS, type ProjectFilter } from './recent-projects';
import type { WelcomeDialog } from './WelcomeLaunch';
import s from './WelcomePage.module.css';

/** 最近项目画廊顶栏：分类筛选、搜索与打开/新建课程入口。 */
export function GalleryHeader({
  hasCourses,
  effectiveCategory,
  counts,
  query,
  send,
  onSelectCategory,
  onQueryChange,
  openDialog,
}: {
  hasCourses: boolean;
  effectiveCategory: ProjectFilter;
  counts: Record<ProjectFilter, number>;
  query: string;
  send: Send;
  onSelectCategory: (next: ProjectFilter) => void;
  onQueryChange: (next: string) => void;
  openDialog: (dialog: WelcomeDialog) => void;
}) {
  return (
    <div className={s.libraryHead}>
      {hasCourses ? (
        <div className={s.filters}>
          <SegmentedControl<ProjectFilter>
            label="项目分类"
            value={effectiveCategory}
            onChange={onSelectCategory}
            options={(['all', 'work', 'course'] as const).map((value) => ({
              value,
              label: (
                <>
                  {FILTER_LABELS[value]} <span>{counts[value]}</span>
                </>
              ),
            }))}
          />
        </div>
      ) : (
        <div className={s.libraryHeading}>
          <h2 className={s.libraryTitle}>最近作品</h2>
          {counts.all > 0 && <span className={s.libraryCount}>{counts.all}</span>}
        </div>
      )}
      <div className={s.libraryControls}>
        <div className={s.searchBox}>
          <Icon icon={Search01Icon} size={14} />
          <TextField
            type="search"
            aria-label="搜索最近项目"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            spellCheck={false}
            placeholder="搜索标题或路径"
          />
        </div>
        <Button
          className={s.libraryAction}
          size="sm"
          variant="subtle"
          title="打开已有作品目录"
          aria-keyshortcuts="Meta+O Control+O"
          onClick={() => void send({ type: 'open_work' })}
        >
          <Icon icon={FolderOpenIcon} size={14} />
          打开本地作品
          <kbd className={s.shortcut} aria-hidden="true">
            ⌘O
          </kbd>
        </Button>
        {hasCourses ? (
          <>
            <Button
              className={s.libraryAction}
              size="sm"
              variant="subtle"
              onClick={() => openDialog('course')}
            >
              <Icon icon={PlusSignIcon} size={14} />
              新建系列课程
            </Button>
            <Button
              className={s.libraryAction}
              size="sm"
              variant="subtle"
              onClick={() => void send({ type: 'open_course' })}
            >
              <Icon icon={Layers01Icon} size={14} />
              打开系列课程
            </Button>
          </>
        ) : (
          <DropdownMenu
            label="更多"
            items={[
              {
                label: '自定义标题与保存位置…',
                icon: PlusSignIcon,
                run: () => openDialog('16:9'),
              },
              {
                label: '新建系列课程',
                icon: PlusSignIcon,
                groupStart: true,
                run: () => openDialog('course'),
              },
              {
                label: '打开系列课程',
                icon: Layers01Icon,
                run: () => void send({ type: 'open_course' }),
              },
            ]}
          />
        )}
      </div>
    </div>
  );
}
