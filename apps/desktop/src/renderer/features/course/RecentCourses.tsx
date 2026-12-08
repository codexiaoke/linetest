import { Cancel01Icon, FolderOpenIcon } from '@hugeicons/core-free-icons';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { Badge, Button, Icon } from '../../shared/ui';
import s from './CourseWorkspace.module.css';

/** 最近课程取自快照，移除记录只发送最近列表命令。 */
export function RecentCourses({
  courses,
  send,
}: {
  courses: WorkbenchSnapshot['recentCourses'];
  send: Send;
}) {
  if (courses.length === 0) return null;
  return (
    <section className={s.library} aria-label="最近课程">
      <h2>
        最近课程 <Badge>{courses.length}</Badge>
      </h2>
      <ul className={s.recentCourses}>
        {courses.map(({ title, path, aspectRatio }) => (
          <li key={path}>
            <Button
              className={s.recentOpen}
              title={path}
              onClick={() => void send({ type: 'open_course', directory: path })}
            >
              <Icon icon={FolderOpenIcon} />
              <span className={s.recentCopy}>
                <strong>{title}</strong>
                <small>{path.replace(/^\/Users\/[^/]+/, '~')}</small>
              </span>
              {aspectRatio && <Badge>{aspectRatio}</Badge>}
            </Button>
            <Button
              iconOnly
              aria-label={'从最近课程移除 ' + title}
              title="从最近列表移除（保留磁盘文件）"
              onClick={() => void send({ type: 'remove_recent_course', path })}
            >
              <Icon icon={Cancel01Icon} size={12} />
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
