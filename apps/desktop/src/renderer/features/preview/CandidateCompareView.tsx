import { useMemo } from 'react';
import {
  command,
  type ClipView,
  type Send,
  type WorkView,
} from '../../shared/model/workbench-view';
import { SceneViewport } from './SceneViewport';
import s from './PreviewMonitor.module.css';
import ui from '../../shared/styles/primitives.module.css';
export function CandidateCompareView({
  view,
  clip,
  takeId,
  slot,
  change,
  frame,
  report,
  send,
  inspect,
}: {
  view: WorkView;
  frame: number;
  report: (e: unknown) => void;
  send: Send;
  clip: ClipView;
  takeId: string;
  slot: 'A' | 'B';
  change: (id: string) => void;
  inspect: boolean;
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
  const locked = view.status !== 'base' || clip.locks.locked;
  return (
    <div className={s.candidate}>
      <header>
        <b>{slot}</b>
        <select aria-label={'候选 ' + slot} value={takeId} onChange={(e) => change(e.target.value)}>
          {clip.takes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      </header>
      <SceneViewport
        work={work}
        timeline={view.timeline}
        frame={frame}
        clip={undefined}
        editable={false}
        interactive={false}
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
        <button
          disabled={locked || clip.activeTakeId === takeId}
          onClick={() => void send(command({ type: 'switch_take', clipId: clip.id, takeId }))}
        >
          {clip.activeTakeId === takeId ? '已采用' : '采用候选'}
        </button>
        <button
          disabled={locked || clip.takes.length < 2}
          onClick={() => void send(command({ type: 'remove_take', clipId: clip.id, takeId }))}
        >
          移除候选
        </button>
      </div>
    </div>
  );
}
