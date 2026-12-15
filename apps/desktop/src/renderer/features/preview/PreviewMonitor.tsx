import { Badge, Button, Icon } from '../../shared/ui';
import { useImperativeHandle, useMemo, useState, type Ref } from 'react';
import { CheckListIcon, CursorRectangleSelection01Icon } from '@hugeicons/core-free-icons';
import type { CanvasSelectionContext, WorkbenchSnapshot } from '@linetest/contracts';
import {
  auditionTracks,
  type Audition,
  frameTick,
  timecode,
  viewport,
  type ClipView,
  type Send,
  type WorkView,
} from '../../shared/model';
import { usePlaybackTransport } from './usePlaybackTransport';
import { CandidateCompareView } from './CandidateCompareView';

import { usePreparedScenes } from './usePreparedScenes';
import { useAudioPlayback } from './useAudioPlayback';
import { TransportButtons } from './TransportButtons';
import { SceneViewport } from './SceneViewport';
import { TeleprompterBar } from './TeleprompterBar';
import { PortraitControls } from './PortraitControls';
import s from './PreviewMonitor.module.css';
/** 预览监看器对外暴露的走带控制句柄。 */
export interface PreviewMonitorHandle {
  seek: (frame: number) => void;
  playFrom: (frame: number) => void;
  playLoop: (startFrame: number, endFrame: number) => void;
  /** 同步返回暂停前是否正在播放，供按住说话时冻结审片位置。 */
  pause: () => boolean;
}
interface Props {
  view: WorkView;
  audition?: Audition;
  clip: ClipView | undefined;
  frame: number;
  frameCount: number;
  setFrame: (value: number) => void;
  ref?: Ref<PreviewMonitorHandle>;
  send: Send;
  report: (e: unknown) => void;
  pick: (id: string) => void;
  attach: (ctx: CanvasSelectionContext, svg: string) => void;
  prompter: boolean;
  closePrompter: () => void;
  portraitWarnings?: WorkbenchSnapshot['portraitWarnings'];
}
/** 单帧、同帧双候选与播放传输栏共用同一播放头，视觉检查只绘制在工作台叠层。 */
export function PreviewMonitor({
  view,
  audition,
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
  portraitWarnings = [],
}: Props) {
  const transport = usePlaybackTransport(view, frame, frameCount, setFrame);
  const [muted, setMuted] = useState(false);
  const preparation = usePreparedScenes(view.work, view.timeline, report);
  const tracks = useMemo(
    () => auditionTracks(view.work.tracks, audition),
    [view.work.tracks, audition],
  );
  useAudioPlayback(
    preparation?.scene ?? null,
    view.work.assets,
    tracks,
    view.work.audioMix,
    transport.origin,
    muted,
    report,
  );
  const { pause, playing } = transport;
  useImperativeHandle(
    ref,
    () => ({
      seek: transport.seek,
      playFrom: transport.playFrom,
      playLoop: transport.playLoop,
      pause: () => {
        pause();
        return playing;
      },
    }),
    [transport.seek, transport.playFrom, transport.playLoop, pause, playing],
  );
  const [mode, setMode] = useState<'normal' | 'box' | 'compare'>('normal'),
    [inspect, setInspect] = useState(false);
  const [pair, setPair] = useState<string[]>([]);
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
    totalTick = frameTick(frameCount, view.work.fps),
    v = viewport(view.work.aspectRatio);
  const currentClock = timecode(tick).split('.')[0] ?? '00:00';
  const totalClock = timecode(totalTick).split('.')[0] ?? '00:00';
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
              playing={transport.playing}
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
          preparation={preparation}
          frame={transport.frame}
          playing={transport.playing}
          clip={clip}
          onIssueCount={setNormalIssues}
          interactive
          inspect={inspect}
          boxing={mode === 'box'}
          report={report}
          pick={pick}
          attach={(ctx, svg) => {
            setMode('normal');
            attach(ctx, svg);
          }}
          pause={() => transport.seek(transport.frame)}
        />
      )}
      <PortraitControls
        view={view}
        warnings={portraitWarnings}
        locate={(id, startFrame) => {
          pick(id);
          transport.seek(startFrame);
        }}
      />
      <footer className={s.transport} role="group" aria-label="预览走带条">
        <div className={s.clock} title={`第 ${transport.frame} 帧 · ${v.widthPx}×${v.heightPx}`}>
          <strong>{currentClock}</strong>
          <small>/ {totalClock}</small>
        </div>
        <TransportButtons transport={transport} muted={muted} toggleMute={() => setMuted(!muted)} />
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
      {prompter && <TeleprompterBar view={view} tick={tick} close={closePrompter} />}
    </section>
  );
}
