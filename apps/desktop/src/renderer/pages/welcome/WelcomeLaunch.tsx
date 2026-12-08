import { useEffect, useState } from 'react';
import { FolderOpenIcon, PlusSignIcon } from '@hugeicons/core-free-icons';
import { CreateCourseDialog } from '../../features/course';
import type { Send } from '../../shared/model';
import { Button, CreateWorkForm, Dialog, Icon, isShortcutReserved } from '../../shared/ui';
import s from './WelcomePage.module.css';

/** 欢迎页的创建和打开入口，目录选择交给宿主。 */
export function WelcomeLaunch({
  send,
  createWork,
  onCreateWork,
}: {
  send: Send;
  createWork: boolean;
  onCreateWork: (open: boolean) => void;
}) {
  const [createCourse, setCreateCourse] = useState(false);

  useEffect(() => {
    if (createWork || createCourse) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || isShortcutReserved(e)) return;
      const key = e.key.toLowerCase();
      if (key === 'n') {
        e.preventDefault();
        onCreateWork(true);
      } else if (key === 'o') {
        e.preventDefault();
        void send({ type: 'open_work' });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [createCourse, createWork, onCreateWork, send]);

  return (
    <>
      <section className={s.launchRow} aria-label="快速开始">
        <Button
          className={s.launchPrimary}
          onClick={() => onCreateWork(true)}
          aria-label="新建作品"
        >
          <span className={s.launchIcon}>
            <Icon icon={PlusSignIcon} size={20} />
          </span>
          <span className={s.launchCopy}>
            <strong>新建作品</strong>
            <small>创建本地工程，支持 16:9 横屏与 9:16 竖屏</small>
          </span>
          <kbd className={s.shortcut}>⌘N</kbd>
        </Button>
        <Button
          className={s.launchSecondary}
          onClick={() => void send({ type: 'open_work' })}
          aria-label="打开已有作品目录"
        >
          <span className={s.launchIconMuted}>
            <Icon icon={FolderOpenIcon} size={19} />
          </span>
          <span className={s.launchCopy}>
            <strong>打开已有作品</strong>
            <small>从本机目录继续剪辑</small>
          </span>
          <kbd className={s.shortcut}>⌘O</kbd>
        </Button>
        <Button className={s.launchSecondary} onClick={() => setCreateCourse(true)}>
          <span className={s.launchIconMuted}>
            <Icon icon={PlusSignIcon} size={19} />
          </span>
          <span className={s.launchCopy}>
            <strong>新建课程</strong>
          </span>
        </Button>
        <Button className={s.launchSecondary} onClick={() => void send({ type: 'open_course' })}>
          <span className={s.launchIconMuted}>
            <Icon icon={FolderOpenIcon} size={19} />
          </span>
          <span className={s.launchCopy}>
            <strong>打开课程</strong>
          </span>
        </Button>
      </section>

      {createCourse && <CreateCourseDialog send={send} close={() => setCreateCourse(false)} />}
      {createWork && (
        <Dialog title="新建作品" close={() => onCreateWork(false)}>
          <CreateWorkForm send={send} done={() => onCreateWork(false)} />
        </Dialog>
      )}
    </>
  );
}
