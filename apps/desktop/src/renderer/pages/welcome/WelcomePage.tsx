import { useState } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { Settings02Icon } from '@hugeicons/core-free-icons';
import { CourseEpisodeBar } from '../../features/course';
import type { Send } from '../../shared/model';
import { BrandLogo, Button, Icon, ThemeSwitcher } from '../../shared/ui';
import { ProjectGallery, RECENT_PROJECTS_PAGE_SIZE } from './ProjectGallery';
import { WelcomeLaunch, type WelcomeDialog } from './WelcomeLaunch';
import s from './WelcomePage.module.css';

export { RECENT_PROJECTS_PAGE_SIZE };

function WelcomeHome({ snapshot, send }: { snapshot: WorkbenchSnapshot; send: Send }) {
  const [dialog, setDialog] = useState<WelcomeDialog>(null);
  return (
    <>
      <WelcomeLaunch
        send={send}
        dialog={dialog}
        onDialogChange={setDialog}
        projectsDirectory={snapshot.projectsDirectory}
      />
      <ProjectGallery
        recentWorks={snapshot.recentWorks}
        recentCourses={snapshot.recentCourses}
        coverRevision={snapshot.coverRevision}
        send={send}
        openDialog={setDialog}
      />
    </>
  );
}

/** 首页统一展示最近打开的作品与课程，并在课程打开后让位给课节总览。 */
export function WelcomePage({
  snapshot,
  send,
  openSettings,
}: {
  snapshot: WorkbenchSnapshot;
  send: Send;
  openSettings: () => void;
}) {
  return (
    <div className={s.welcome}>
      <header className={s.header}>
        <BrandLogo />
        <div className={s.headerActions}>
          <ThemeSwitcher theme={snapshot.uiTheme} send={send} />
          <Button className={s.settings} onClick={openSettings}>
            <Icon icon={Settings02Icon} size={15} />
            设置
          </Button>
        </div>
      </header>
      <div className={s.scroll}>
        <div className={s.container}>
          {snapshot.course ? (
            <CourseEpisodeBar
              key={snapshot.course.courseDirectory}
              course={snapshot.course}
              coverRevision={snapshot.coverRevision}
              send={send}
              overview
            />
          ) : (
            <WelcomeHome snapshot={snapshot} send={send} />
          )}
        </div>
      </div>
    </div>
  );
}
