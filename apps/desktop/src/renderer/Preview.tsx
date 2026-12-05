import { useMemo, useState } from 'react';
import {
  PlayIcon,
  PauseIcon,
  PreviousIcon,
  NextIcon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ComputerVideoIcon,
} from '@hugeicons/core-free-icons';
import type { CanvasSelectionContext } from '@linetest/contracts';
import {
  activeTake,
  command,
  frameTick,
  timecode,
  viewport,
  type ClipView,
  type Send,
  type WorkView,
} from './workbench-model';
import type { useTransport } from './useTransport';
import { Icon } from './Controls';
import { SceneCanvas } from './SceneCanvas';
import { PrimitiveEditor } from './PrimitiveEditor';
import { Prompter } from './Toolbar';
import s from './Preview.module.css';
import ui from './Workbench.module.css';
interface Props {
  view: WorkView;
  clip: ClipView | undefined;
  transport: ReturnType<typeof useTransport>;
  send: Send;
  report: (e: unknown) => void;
  pick: (id: string) => void;
  attach: (ctx: CanvasSelectionContext, svg: string) => void;
  prompter: boolean;
  closePrompter: () => void;
}
function Candidate({
  view,
  clip,
  takeId,
  slot,
  change,
  transport,
  report,
  send,
  inspect,
}: Pick<Props, 'view' | 'transport' | 'report' | 'send'> & {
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
      <SceneCanvas
        work={work}
        timeline={view.timeline}
        frame={transport.frame}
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
/** 单帧、同帧双候选与播放传输栏共用同一播放头，视觉检查只绘制在工作台叠层。 */
export function Preview({
  view,
  clip,
  transport,
  send,
  report,
  pick,
  attach,
  prompter,
  closePrompter,
}: Props) {
  const [mode, setMode] = useState<'normal' | 'box' | 'compare'>('normal'),
    [inspect, setInspect] = useState(false);
  const [pair, setPair] = useState<string[]>([]),
    [editing, setEditing] = useState<{ clipId: string; takeId: string; elementId: string } | null>(
      null,
    );
  const compare = mode === 'compare' && clip && clip.takes.length > 1;
  const first = clip?.takes.find((t) => t.id === pair[0])?.id ?? clip?.activeTakeId;
  const second =
    clip?.takes.find((t) => t.id === pair[1] && t.id !== first)?.id ??
    clip?.takes.find((t) => t.id !== first)?.id;
  const tick = frameTick(transport.frame, view.work.fps),
    v = viewport(view.work.aspectRatio);
  const payload = clip && activeTake(clip)?.payload;
  const obj =
    editing?.clipId === clip?.id &&
    editing?.takeId === clip?.activeTakeId &&
    payload?.kind === 'primitive_scene'
      ? payload.objects.find((o) => o.id === editing?.elementId)
      : undefined;
  function edit(clipId: string, id: string | undefined) {
    const c = view.work.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId),
      p = c && activeTake(c)?.payload;
    if (!c || c.locks.locked || p?.kind !== 'primitive_scene') return;
    const object = p.objects.find((o) => o.id === id) ?? p.objects[0];
    if (!object || c.locks.elementIds.includes(object.id)) return;
    transport.seek(transport.frame);
    pick(clipId);
    setEditing({ clipId, takeId: c.activeTakeId, elementId: object.id });
  }
  return (
    <section className={s.preview} aria-label="成片监看">
      <header className={ui.panelHead}>
        <h2>
          <Icon icon={ComputerVideoIcon} />
          成片预览
        </h2>
        <small>
          {v.widthPx} × {v.heightPx}
        </small>
      </header>
      <div className={s.tools}>
        <button aria-pressed={inspect} onClick={() => setInspect(!inspect)}>
          排版检查
        </button>
        <button
          aria-pressed={mode === 'box'}
          onClick={() => {
            transport.seek(transport.frame);
            setMode(mode === 'box' ? 'normal' : 'box');
          }}
        >
          框选提问
        </button>
        <button
          disabled={!clip || clip.takes.length < 2}
          aria-pressed={Boolean(compare)}
          onClick={() => setMode(compare ? 'normal' : 'compare')}
        >
          A/B 对比
        </button>
      </div>
      {compare && first && second ? (
        <div className={s.comparison}>
          {(['A', 'B'] as const).map((slot, i) => (
            <Candidate
              key={slot}
              clip={clip}
              view={view}
              slot={slot}
              takeId={i === 0 ? first : second}
              change={(id) =>
                setPair(
                  i === 0
                    ? [id, id === second ? first : second]
                    : [id === first ? second : first, id],
                )
              }
              transport={transport}
              send={send}
              report={report}
              inspect={inspect}
            />
          ))}
        </div>
      ) : (
        <SceneCanvas
          work={view.work}
          timeline={view.timeline}
          frame={transport.frame}
          clip={clip}
          editable={view.status === 'base'}
          interactive
          inspect={inspect}
          boxing={mode === 'box'}
          send={send}
          report={report}
          pick={pick}
          attach={(ctx, svg) => {
            setMode('normal');
            attach(ctx, svg);
          }}
          edit={edit}
          pause={() => transport.seek(transport.frame)}
        />
      )}
      <footer className={s.transport}>
        <div className={s.clock}>
          <strong>{timecode(tick)}</strong>
          <small>
            Frame {transport.frame} · Tick {tick}
          </small>
        </div>
        <div className={ui.row}>
          {[
            {
              label: '跳至片头',
              icon: PreviousIcon,
              act: () => transport.seek(0),
              disabled: transport.frame === 0,
            },
            {
              label: '上一帧',
              icon: ArrowLeft01Icon,
              act: () => transport.seek(transport.frame - 1),
              disabled: transport.frame === 0,
            },
            {
              label: transport.playing ? '暂停' : '播放',
              icon: transport.playing ? PauseIcon : PlayIcon,
              act: transport.toggle,
              disabled: !transport.end,
            },
            {
              label: '下一帧',
              icon: ArrowRight01Icon,
              act: () => transport.seek(transport.frame + 1),
              disabled: transport.frame === transport.last,
            },
            {
              label: '跳至片尾',
              icon: NextIcon,
              act: () => transport.seek(transport.last),
              disabled: transport.frame === transport.last,
            },
          ].map((b) => (
            <button
              key={b.label}
              aria-label={b.label}
              title={b.label}
              disabled={b.disabled}
              onClick={b.act}
            >
              <Icon icon={b.icon} />
            </button>
          ))}
        </div>
      </footer>
      {obj && clip && view.status === 'base' && (
        <PrimitiveEditor
          key={obj.id}
          obj={obj}
          clip={clip}
          send={send}
          report={report}
          close={() => setEditing(null)}
        />
      )}
      {prompter && <Prompter view={view} tick={tick} close={closePrompter} />}
    </section>
  );
}
