import { ArrowLeft01Icon, Cancel01Icon, StopIcon } from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../../shared/ui';
import { SubagentAvatar, SubagentElapsed } from './SubagentVisuals';
import {
  SUBAGENT_STATUS_LABELS,
  modelShortName,
  summarizeSubagentCounts,
  threadPreview,
  type AssistantThreads,
} from './threads';
import row from './Assistant.module.css';
import s from './AssistantThread.module.css';
import p from './SubagentsPanel.module.css';

/** 对齐 T3 Code `ThreadSubagentsPanel`：展示当前对话全部子智能体列表、实时状态与操作。 */
export function SubagentsPanel({ assistants }: { assistants: AssistantThreads }) {
  const list = [...assistants.threads.values()];
  const summary = summarizeSubagentCounts(assistants.threads);

  return (
    <section
      className={s.thread}
      aria-label="子智能体列表"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented) {
          event.stopPropagation();
          assistants.close();
        }
      }}
    >
      <header className={s.header}>
        <Button variant="ghost" className={s.back} aria-label="返回导演" onClick={assistants.close}>
          <Icon icon={ArrowLeft01Icon} size={15} />
          导演
        </Button>
        <strong className={s.panelTitle}>子智能体</strong>
        <span className={s.panelCount}>{list.length}</span>
        <Button
          className={s.close}
          iconOnly
          variant="ghost"
          aria-label="关闭子智能体面板"
          title="关闭"
          onClick={assistants.close}
        >
          <Icon icon={Cancel01Icon} size={15} />
        </Button>
      </header>

      <div className={p.overviewList} role="list" aria-label="子智能体">
        {list.map((thread) => {
          const { latest, id, title } = thread;
          const live = latest.status === 'running';
          const failed = latest.status === 'failed';
          const preview = threadPreview(latest);
          const model = modelShortName(latest.label);
          return (
            <div key={id} role="listitem" className={p.overviewRow} data-status={latest.status}>
              <Button
                variant="ghost"
                className={p.overviewTrigger}
                onClick={() => assistants.select(id)}
              >
                <SubagentAvatar turn={latest} framed />
                <span className={p.overviewContent}>
                  <span className={p.overviewTop}>
                    <span className={p.overviewTitle}>{title}</span>
                    <span className={p.overviewTrail} data-status={latest.status}>
                      {(live || failed) && <span>{SUBAGENT_STATUS_LABELS[latest.status]}</span>}
                      {(live || failed) && <span aria-hidden="true">·</span>}
                      <span className={row.elapsed}>
                        <SubagentElapsed key={latest.id} turn={latest} />
                      </span>
                    </span>
                  </span>
                  <span className={p.overviewMeta}>
                    <span className={p.overviewModel}>{model}</span>
                    {preview && (
                      <span className={p.overviewPreview} data-failed={failed || undefined}>
                        · {preview}
                      </span>
                    )}
                  </span>
                </span>
              </Button>
              {live && (
                <span className={p.overviewActions}>
                  <Button
                    size="xs"
                    iconOnly
                    variant="ghost"
                    className={row.stopBtn}
                    aria-label={`停止子智能体 ${title}`}
                    title="停止子智能体"
                    onClick={() => assistants.stop(latest)}
                  >
                    <Icon icon={StopIcon} size={13} />
                  </Button>
                </span>
              )}
            </div>
          );
        })}
      </div>

      <footer className={p.overviewFooter}>
        <span>
          {summary ? `${summary} · ` : ''}共 {list.length} 个子智能体
        </span>
      </footer>
    </section>
  );
}
