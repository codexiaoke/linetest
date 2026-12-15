import { useRef, useState } from 'react';
import type { AspectRatio, WorkbenchSnapshot } from '@linetest/contracts';
import { Settings02Icon } from '@hugeicons/core-free-icons';
import { CourseEpisodeBar, CreateCourseDialog } from '../../features/course';
import type { Send } from '../../shared/model';
import {
  BrandLogo,
  Button,
  Icon,
  ThemeSwitcher,
  CreateWorkForm,
  Dialog,
  deriveWorkTitle,
} from '../../shared/ui';
import { BlueprintGallery, type Blueprint } from './BlueprintGallery';
import { ProjectGallery, RECENT_PROJECTS_PAGE_SIZE } from './ProjectGallery';
import { WelcomeLaunch, type WelcomeDialog } from './WelcomeLaunch';
import s from './WelcomePage.module.css';

export { RECENT_PROJECTS_PAGE_SIZE };

function templateIds(item?: Blueprint) {
  return item ? { blueprintId: item.id, styleKitId: item.defaultStyleKitId } : {};
}

function WelcomeHome({ snapshot, send }: { snapshot: WorkbenchSnapshot; send: Send }) {
  const [dialog, setDialog] = useState<WelcomeDialog>(null);
  const [aspect, setAspect] = useState<AspectRatio>('16:9');
  const [creating, setCreating] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const selected = snapshot.templates.blueprints.find((item) => item.id === selectedId);
  const close = () => setDialog(null);

  async function start(prompt: string, blueprint?: Blueprint, ratio = aspect) {
    if (creating) return;
    const text = prompt.trim();
    setCreating(true);
    try {
      const created = await send({
        type: 'create_work',
        title: !text && blueprint ? blueprint.name : deriveWorkTitle('', text),
        useDefaultLibrary: true,
        aspectRatio: ratio,
        ...templateIds(blueprint),
      });
      if (created && text) await send({ type: 'send_prompt', text });
    } finally {
      setCreating(false);
    }
  }
  return (
    <>
      <WelcomeLaunch
        send={send}
        aspect={aspect}
        onAspectChange={setAspect}
        inputRef={inputRef}
        blueprint={selected}
        clearBlueprint={() => setSelectedId(undefined)}
        creating={creating}
        onStart={start}
        dialog={dialog}
        onDialogChange={setDialog}
        projectsDirectory={snapshot.projectsDirectory}
      />
      {snapshot.templates.blueprints.length > 0 && (
        <BlueprintGallery
          templates={snapshot.templates}
          selected={selected}
          creating={creating}
          onSelect={(item) => {
            setSelectedId(item.id);
            setAspect(item.defaultAspectRatio);
            inputRef.current?.focus();
          }}
          onStart={(item) => start('', item, item.defaultAspectRatio)}
        />
      )}
      <ProjectGallery
        recentWorks={snapshot.recentWorks}
        recentCourses={snapshot.recentCourses}
        coverRevision={snapshot.coverRevision}
        send={send}
        openDialog={setDialog}
      />
      {dialog === 'course' ? (
        <CreateCourseDialog send={send} close={close} />
      ) : dialog ? (
        <Dialog title="新建作品" close={close}>
          <CreateWorkForm
            send={(request) =>
              send(
                request.type === 'create_work' ? { ...request, ...templateIds(selected) } : request,
              )
            }
            done={close}
            defaultAspectRatio={dialog}
            projectsDirectory={snapshot.projectsDirectory}
          />
        </Dialog>
      ) : null}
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
