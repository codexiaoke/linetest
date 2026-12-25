import { useEffect, useState } from 'react';
import { ArrowRight01Icon, Loading03Icon, StopIcon, Tick02Icon } from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../../shared/ui';
import { ProviderGlyph } from '../settings/ProviderGlyph';
import { formatWorkDuration } from '../stream/turn-timeline';
import type { AssistantThreads, Thread, Turn } from './threads';
import s from './Assistant.module.css';

export const states = {
  running: '正在工作',
  completed: '已完成',
  failed: '未完成',
  interrupted: '已停止',
};

function Elapsed({ turn }: { turn: Turn }) {
  const [now, setNow] = useState(Date.now);
  const live = turn.status === 'running';
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);
  const end = live ? now : turn.finishedAt;
  if (!turn.startedAt || !end) return <>{states[turn.status]}</>;
  const ms = end - turn.startedAt;
  return <>{ms < 1000 ? '不到 1 秒' : formatWorkDuration(ms)}</>;
}

export function AssistantGlyph({ turn }: { turn: Turn }) {
  return (
    <span className={s.glyph}>
      <ProviderGlyph id={turn.target === 'codex' ? 'codex' : 'builtin'} size={15} />
    </span>
  );
}

export function AssistantRow({
  thread,
  assistants,
}: {
  thread: Thread;
  assistants: AssistantThreads;
}) {
  const { first, latest, id } = thread;
  const { status, label } = latest;
  const open = assistants.opened?.id === id;
  const live = status === 'running';
  const title = first.task.replace(/\s+/gu, ' ');
  return (
    <section className={s.row} data-status={status}>
      <Button
        className={s.entry}
        aria-expanded={open}
        title={label + ' · ' + states[status] + '\n' + title}
        aria-label={'查看协作 · ' + label + ' · ' + states[status] + ' · ' + title}
        onClick={() => (open ? assistants.close() : assistants.select(id))}
      >
        <AssistantGlyph turn={latest} />
        <span className={s.summary}>{title}</span>
        <span className={s.name}>{label.split(' / ').at(-1)}</span>
        <span className={s.elapsed}>
          <Elapsed key={latest.id} turn={latest} />
        </span>
        {live ? (
          <span className={s.spin}>
            <Icon icon={Loading03Icon} size={14} />
          </span>
        ) : status === 'completed' ? (
          <span className={s.ok}>
            <Icon icon={Tick02Icon} size={14} />
          </span>
        ) : (
          latest.finishedAt && <span className={s.outcome}>{states[status]}</span>
        )}
        {!live && <Icon icon={ArrowRight01Icon} size={12} />}
      </Button>
      {live && (
        <Button
          size="xs"
          iconOnly
          aria-label="停止协作"
          title="停止协作"
          onClick={() => assistants.stop(latest)}
        >
          <Icon icon={StopIcon} size={14} />
        </Button>
      )}
    </section>
  );
}
