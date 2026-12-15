import type { BackgroundWorkSummary, WorkbenchSnapshot } from '@linetest/contracts';
import { BackgroundWorkBadge } from '../../../features/course';
import type { Send } from '../../../shared/model';
import { Button } from '../../../shared/ui';
import { usePopup } from '../../../shared/ui/usePopup';
import popup from '../../../shared/ui/Popup.module.css';
import s from '../TopToolbar.module.css';

type Works = WorkbenchSnapshot['backgroundWorks'];

function summary(works: Works) {
  const waiting = works.filter((w) => w.status === 'waiting_user').length;
  if (waiting) return `${waiting} 部待确认`;
  const failed = works.filter((w) => w.status === 'failed').length;
  if (failed) return `${failed} 部运行失败`;
  const running = works.filter((w) => w.status === 'running').length;
  return running ? `后台 ${running} 部制作中` : `${works.length} 部已完成`;
}

function details(work: BackgroundWorkSummary) {
  return [
    work.stageLabel,
    work.exportProgress !== undefined && `导出 ${Math.round(work.exportProgress * 100)}%`,
    work.pendingCardCount > 0 && `${work.pendingCardCount} 张待审卡`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** 即使右边工具移入导演面板，后台作品入口也保留在编辑历史旁。 */
export function BackgroundWorksPill({ works, send }: { works: Works; send: Send }) {
  const { trigger, panel, open, setOpen } = usePopup();
  return (
    <>
      <Button
        ref={trigger}
        size="xs"
        className={s.worksPill}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-attention={
          works.some((w) => w.status === 'waiting_user' || w.status === 'failed') || undefined
        }
        onClick={() => setOpen(!open)}
      >
        {summary(works)}
      </Button>
      {open && (
        <div
          role="dialog"
          aria-label="后台作品"
          ref={panel}
          popover="manual"
          className={popup.popup}
        >
          {works.map((work) => (
            <div className={s.workRow} key={work.workDirectory}>
              <div>
                <strong title={work.workDirectory}>{work.title}</strong>
                <small>{details(work)}</small>
              </div>
              <BackgroundWorkBadge status={work.status} />
              <Button
                size="xs"
                variant="subtle"
                onClick={() => {
                  setOpen(false);
                  void send({ type: 'open_work', directory: work.workDirectory });
                }}
              >
                切过去
              </Button>
              <Button
                size="xs"
                variant={
                  work.status === 'running' || work.status === 'waiting_user' ? 'danger' : 'ghost'
                }
                onClick={() =>
                  void send({ type: 'cancel_background_work', workDirectory: work.workDirectory })
                }
              >
                {work.status === 'running' || work.status === 'waiting_user' ? '停止' : '关闭'}
              </Button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
