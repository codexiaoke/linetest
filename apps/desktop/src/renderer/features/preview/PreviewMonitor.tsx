import { Badge, Button, Icon } from '../../shared/ui';
import { useImperativeHandle, useState, type Ref } from 'react';
import {
  PlayIcon,
  PauseIcon,
  PreviousIcon,
  NextIcon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  CheckListIcon,
  CursorRectangleSelection01Icon,
} from '@hugeicons/core-free-icons';
import type { CanvasSelectionContext } from '@linetest/contracts';
import {
  activeTake,
  frameTick,
  timecode,
  viewport,
  type ClipView,
  type Send,
  type WorkView,
} from '../../shared/model';
import { usePlaybackTransport } from './usePlaybackTransport';
import { CandidateCompareView } from './CandidateCompareView';

import { SceneViewport } from './SceneViewport';
import { PrimitiveQuickEditor } from './PrimitiveQuickEditor';
import { TeleprompterBar } from './TeleprompterBar';
import s from './PreviewMonitor.module.css';
interface Props {
  view: WorkView;
  clip: ClipView | undefined;
  frame: number;
  frameCount: number;
  setFrame: (value: number) => void;
  ref?: Ref<{ seek: (frame: number) => void }>;
  send: Send;
  report: (e: unknown) => void;
  pick: (id: string) => void;
  attach: (ctx: CanvasSelectionContext, svg: string) => void;
  prompter: boolean;
  closePrompter: () => void;
}
/** 单帧、同帧双候选与播放传输栏共用同一播放头，视觉检查只绘制在工作台叠层。 */
export function PreviewMonitor({
  view,
  clip,
  frame,
  frameCount,
  setFrame,
  ref,
  send,
  report,
  pick,
  attach,
  prompter,
  closePrompter,
}: Props) {
  const transport = usePlaybackTransport(view, frame, frameCount, setFrame);
  useImperativeHandle(ref, () => ({ seek: transport.seek }), [transport.seek]);
  const [mode, setMode] = useState<'normal' | 'box' | 'compare'>('normal'),
    [inspect, setInspect] = useState(false);
  const [pair, setPair] = useState<string[]>([]),
    [editing, setEditing] = useState<{ clipId: string; takeId: string; elementId: string } | null>(
      null,
    );
  const [normalIssues, setNormalIssues] = useState(0),
    [leftIssues, setLeftIssues] = useState(0),
    [rightIssues, setRightIssues] = useState(0);
  const compare = mode === 'compare' && clip && clip.takes.length > 1;
  const issueCount = compare ? leftIssues + rightIssues : normalIssues;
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
      {compare && first && second ? (
        <div className={s.comparison}>
          {(['A', 'B'] as const).map((slot, i) => (
            <CandidateCompareView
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
              frame={transport.frame}
              send={send}
              report={report}
              onIssueCount={i === 0 ? setLeftIssues : setRightIssues}
              inspect={inspect}
            />
          ))}
        </div>
      ) : (
        <SceneViewport
          work={view.work}
          timeline={view.timeline}
          frame={transport.frame}
          clip={clip}
          editable={view.status === 'base'}
          onIssueCount={setNormalIssues}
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
      <footer className={s.transport} role="group" aria-label="预览走带条">
        <div className={s.clock}>
          <strong>{timecode(tick).slice(0, -1)}</strong>
          <small>F{transport.frame}</small>
          <small className={s.resolution}>
            {v.widthPx}×{v.heightPx}
          </small>
        </div>
        <div className={s.transportButtons}>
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
            <Button
              iconOnly
              aria-pressed={b.act === transport.toggle ? transport.playing : undefined}
              data-transport={b.act === transport.toggle ? 'play' : undefined}
              key={b.label}
              aria-label={b.label}
              title={b.label}
              disabled={b.disabled}
              onClick={b.act}
            >
              <Icon icon={b.icon} />
            </Button>
          ))}
        </div>
        <div className={s.tools}>
          <Button
            size="xs"
            aria-label="框选提问"
            title="框选提问"
            aria-pressed={mode === 'box'}
            onClick={() => {
              transport.seek(transport.frame);
              setMode(mode === 'box' ? 'normal' : 'box');
            }}
          >
            <Icon icon={CursorRectangleSelection01Icon} size={13} />
            <span>框选提问</span>
          </Button>
          <Button
            size="xs"
            aria-label="排版检查"
            aria-description={issueCount ? issueCount + ' 个排版问题' : undefined}
            title="排版检查"
            aria-pressed={inspect}
            onClick={() => setInspect(!inspect)}
          >
            <Icon icon={CheckListIcon} size={13} />
            <span>排版检查</span>
            {issueCount > 0 && <Badge tone="warning">{issueCount}</Badge>}
          </Button>
          {clip && clip.takes.length >= 2 && (
            <Button
              size="xs"
              aria-label="A/B 对比"
              title="A/B 对比"
              aria-pressed={Boolean(compare)}
              onClick={() => setMode(compare ? 'normal' : 'compare')}
            >
              A/B<span>对比</span>
            </Button>
          )}
        </div>
      </footer>
      {obj && clip && view.status === 'base' && (
        <PrimitiveQuickEditor
          key={obj.id}
          obj={obj}
          clip={clip}
          send={send}
          report={report}
          close={() => setEditing(null)}
        />
      )}
      {prompter && <TeleprompterBar view={view} tick={tick} close={closePrompter} />}
    </section>
  );
}
