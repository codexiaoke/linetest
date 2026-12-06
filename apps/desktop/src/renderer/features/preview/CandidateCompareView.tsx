import { Button, Select } from '../../shared/ui';
import { useMemo } from 'react';
import { command, type ClipView, type Send, type WorkView } from '../../shared/model';
import { usePreparedScenes } from './usePreparedScenes';
import { SceneViewport } from './SceneViewport';
import s from './PreviewMonitor.module.css';
import { primitives as ui } from '../../shared/styles';
export function CandidateCompareView({
  view,
  clip,
  takeId,
  slot,
  change,
  playing,
  frame,
  report,
  send,
  inspect,
  onIssueCount,
}: {
  view: WorkView;
  frame: number;
  playing: boolean;
  report: (e: unknown) => void;
  send: Send;
  clip: ClipView;
  takeId: string;
  slot: 'A' | 'B';
  change: (id: string) => void;
  inspect: boolean;
  onIssueCount: (count: number) => void;
}) {
  // 对比仅替换用于准备画面的候选指针，两个窗口共享宿主时间轴和同一个绝对帧号。
  const work = useMemo(
    () => ({
      ...view.work,
      tracks: view.work.tracks.map((track) => ({
        ...track,
        clips: track.clips.map((c) => (c.id === clip.id ? { ...c, activeTakeId: takeId } : c)),
      })),
    }),
    [view.work, clip.id, takeId],
  );
  const preparation = usePreparedScenes(work, view.timeline, report);
  const locked = view.status !== 'base' || clip.locks.locked;
  return (
    <div className={s.candidate}>
      <header>
        <b>{slot}</b>
        <Select
          aria-label={'候选 ' + slot}
          value={takeId}
          onChange={change}
          options={clip.takes.map((t) => ({ value: t.id, label: t.label }))}
        />
      </header>
      <SceneViewport
        work={work}
        preparation={preparation}
        frame={frame}
        playing={playing}
        clip={undefined}
        editable={false}
        interactive={false}
        onIssueCount={onIssueCount}
        inspect={inspect}
        boxing={false}
        send={send}
        report={report}
        pick={() => {}}
        attach={() => {}}
        edit={() => {}}
        pause={() => {}}
      />
      <div className={ui.row}>
        <Button
          disabled={locked || clip.activeTakeId === takeId}
          onClick={() => void send(command({ type: 'switch_take', clipId: clip.id, takeId }))}
        >
          {clip.activeTakeId === takeId ? '已采用' : '采用候选'}
        </Button>
        <Button
          disabled={locked || clip.takes.length < 2}
          onClick={() => void send(command({ type: 'remove_take', clipId: clip.id, takeId }))}
        >
          移除候选
        </Button>
      </div>
    </div>
  );
}
